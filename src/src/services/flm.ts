import { Command, Child, TerminatedPayload } from "@tauri-apps/plugin-shell";
import { invoke, Channel } from "@tauri-apps/api/core";
import { ConfigService } from "./config";
import { RESPONSE_PRESETS, type FlmModel, type FlmStatus, type HardwareInfo, type ServerOptions } from "../types";

// Re-export types for compatibility
export type { FlmModel, FlmStatus, HardwareInfo, ServerOptions };

interface ModelJsonEntry {
    name: string;
    url: string;
    modified_at: string;
    size: number;
    footprint?: number;
    default_context_length: number;
    max_context_length?: number;
    max_prefill_len?: number;
    vlm?: boolean;
    details: {
        format: string;
        family: string;
        think: boolean;
        parameter_size: string;
        quantization_level: string;
    };
}

export interface InventoryItem { name: string; entry: ModelJsonEntry | null }

export function toModel({ name, entry }: InventoryItem): FlmModel {
    const base = { name, isEmbed: name.toLowerCase().includes("embed"), isAudio: name.toLowerCase().includes("whisper") };
    if (!entry?.details) return { ...base, size: name.split(":").pop() || "-", modified: "-" };
    const bytes = entry.footprint != null ? entry.footprint * 1024 ** 3 : entry.size;
    return {
        ...base, realSize: bytes, modified: entry.modified_at, description: entry.name,
        size: entry.footprint != null || bytes > 1024 ** 3
            ? (bytes / 1024 ** 3).toFixed(1) + "GB" : (bytes / 1024 ** 2).toFixed(0) + "MB",
        family: entry.details.family, isThink: entry.details.think, isVlm: entry.vlm || false,
        contextLength: entry.default_context_length, maxContextLength: entry.max_context_length,
        maxPrefillLength: entry.max_prefill_len, quantization: entry.details.quantization_level,
        url: entry.url, parameterSize: entry.details.parameter_size,
    };
}

let downloadProcess: Child | null = null;

// Global flag to indicate if FLM is available
let isFlmAvailable = true;

/**
 * Met à jour le flag de disponibilité de FLM
 * Appelé par le système de startup checks
 */
export function setFlmAvailability(available: boolean): void {
    isFlmAvailable = available;
    if (!available) {
        console.warn('[FLM] FLM is not available - operations will be blocked');
    }
}

/**
 * Vérifie si une opération FLM peut être exécutée
 * Lance une erreur si FLM n'est pas disponible
 */
function ensureFlmAvailable(operation: string): void {
    if (!isFlmAvailable) {
        throw new Error(`Cannot ${operation}: FLM is not installed or version is too old`);
    }
}

export const FlmService = {
    async getSupportedBackends(): Promise<string[]> {
        try {
            const backends = new Set<string>();
            for (const args of [["serve", "--help"], ["--help"]]) {
                try {
                    const output = await Command.create("flm", args).execute();
                    const help = `${output.stdout}\n${output.stderr}`;
                    for (const line of help.split(/\r?\n/)) {
                        if (!/^\s*flm\s+(?:run|serve)\b/i.test(line)) continue;
                        const match = line.match(/--backend(?:\s+|=)([a-z][a-z0-9_-]*)/i);
                        if (match) backends.add(match[1]);
                    }
                } catch {
                    // Older FLM versions may not support every help command.
                }
            }
            return [...backends];
        } catch (error) {
            console.error("Failed to discover FLM backends:", error);
            return [];
        }
    },

    async getVersion(force = false): Promise<string> {
        return import.meta.env.VITE_DEBUG_FLM_VERSION ||
            invoke<string>("flm_version", { force }).catch(() => "Unknown");
    },

    getHardwareInfo(): Promise<HardwareInfo> {
        return invoke("hardware_info");
    },

    async listModels(filter = "installed", force = false): Promise<FlmModel[]> {
        const rows = await invoke<InventoryItem[]>("list_models", {
            filter, force, directory: ConfigService.current.flmPath,
        });
        return rows.map(toModel);
    },

    async startServer(modelName: string, options: ServerOptions, onLog: (log: string, status?: "running" | "stopped") => void): Promise<void> {
        ensureFlmAvailable('start server');

        const args: string[] = [];
        if (options.pmode) args.push("--pmode", options.pmode);
        if (options.ctxLen && options.ctxLen > 0) args.push("--ctx-len", options.ctxLen.toString());
        if (options.backend && options.backend !== "auto") args.push("--backend", options.backend);
        if (options.decision) args.push("--decision", options.decision);
        if (options.prefillChunkLen && options.prefillChunkLen > 0) args.push("--prefill-chunk-len", options.prefillChunkLen.toString());
        if (options.prefixCacheMb !== undefined) args.push("--prefix-cache-mb", options.prefixCacheMb.toString());
        if (options.prefixSlots !== undefined) args.push("--prefix-slots", options.prefixSlots.toString());
        if (options.prefixMinGain !== undefined) args.push("--prefix-min-gain", options.prefixMinGain.toString());
        if (options.imgPreResize !== undefined) args.push("--img-pre-resize", options.imgPreResize.toString());
        if (options.port && options.port > 0) args.push("--port", options.port.toString());
        if (options.host) args.push("--host", options.host);
        if (options.socket && options.socket > 0) args.push("--socket", options.socket.toString());
        if (options.qLen && options.qLen > 0) args.push("--q-len", options.qLen.toString());

        // Boolean flags that take 0 or 1
        if (options.asr !== undefined) args.push("--asr", options.asr ? "1" : "0");
        if (options.embed !== undefined) args.push("--embed", options.embed ? "1" : "0");
        if (options.cors !== undefined) args.push("--cors", options.cors ? "1" : "0");
        if (options.preemption !== undefined) args.push("--preemption", options.preemption ? "1" : "0");

        const events = new Channel<{ log: string; status?: "running" | "stopped" }>();
        events.onmessage = ({ log, status }) => onLog(log, status);
        const preset = options.responsePreset || (options.caveman ? "caveman" : "balanced");
        onLog(`[SYSTEM] Executing: flm serve ${modelName} ${args.join(" ")}`);
        const pid = await invoke<number>("start_server", {
            args, events, targetPort: options.port || 52625, model: modelName,
            caveman: preset === "caveman", temperature: RESPONSE_PRESETS[preset].temperature,
            topP: RESPONSE_PRESETS[preset].topP,
        });
        onLog(`[SYSTEM] Server process started (PID: ${pid})`);
    },

    async stopServer(onLog?: (log: string) => void): Promise<void> {
        onLog?.("[SYSTEM] Stopping server...");
        await invoke("stop_owned_flm_process");
    },

    /**
     * Pull a new model
     */
    pullModel(modelName: string, onProgress: (data: string) => void): Promise<void> {
        ensureFlmAvailable('pull model');

        return new Promise((resolve, reject) => {
            let errorOutput = "";

            try {
                const command = Command.create("flm", ["pull", modelName]);

                command.on('close', (data: TerminatedPayload) => {
                    downloadProcess = null;
                    if (data.code === 0) {
                        resolve();
                    } else {
                        reject(new Error(errorOutput || `Process exited with code ${data.code}`));
                    }
                });

                command.on('error', (error: string) => {
                    downloadProcess = null;
                    reject(new Error(error));
                });

                command.stdout.on('data', (line: string) => {
                    onProgress(line.toString());
                });

                command.stderr.on('data', (line: string) => {
                    const text = line.toString();
                    errorOutput += text;
                    onProgress(text);
                });

                command.spawn().then((process) => {
                    downloadProcess = process;
                }).catch(reject);
            } catch (error) {
                reject(error);
            }
        });
    },

    async cancelPullModel(): Promise<void> {
        await downloadProcess?.kill();
    },

    /**
     * Remove a model
     */
    async removeModel(modelName: string): Promise<void> {
        ensureFlmAvailable('remove model');

        const command = Command.create("flm", ["remove", modelName]);
        const output = await command.execute();
        if (output.code !== 0) {
            throw new Error(output.stderr);
        }
    },

};
