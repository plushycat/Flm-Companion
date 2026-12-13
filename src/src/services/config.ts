import { invoke } from "@tauri-apps/api/core";
import type { HardwareInfo } from "../types";
import type { InventoryItem } from "./flm";
import packageJson from "../../package.json";
import {
    AppConfig,
    ServerOptions,
    DEFAULT_APP_CONFIG,
    ServerPreset,
    PresetsConfig,
    DEFAULT_PRESETS_CONFIG,
} from "../types";

// Re-export types for compatibility
export type { AppConfig, ServerOptions };

async function bootstrap() {
    const snapshot = await invoke<{
        config: Partial<AppConfig> | null;
        installed: InventoryItem[] | null;
        hardware: HardwareInfo | null;
        readOnly: boolean;
    }>("startup_snapshot");
    if (!Array.isArray(snapshot.installed) || snapshot.installed.some(row => typeof row?.name !== "string")) {
        snapshot.installed = [];
    }
    const config = snapshot.config;
    settings = {
        ...DEFAULT_APP_CONFIG, ...config,
        flmPath: config?.flmPath || "flm",
        serverOptions: { ...DEFAULT_APP_CONFIG.serverOptions, ...config?.serverOptions },
        presetsConfig: { system: DEFAULT_PRESETS_CONFIG.system, user: config?.presetsConfig?.user || [] },
    };
    readOnly = snapshot.readOnly;
    if (readOnly) console.error("Cannot read config.json. Saving disabled to preserve original.");
    return snapshot;
}

let settings = DEFAULT_APP_CONFIG;
let readOnly = true;
export let snapshot: Awaited<ReturnType<typeof bootstrap>> | undefined;
export async function initialize() {
    snapshot = await bootstrap();
}

export const ConfigService = {
    getAppVersion(): string {
        return packageJson.version;
    },

    get current() { return settings; },

    async loadConfig(): Promise<AppConfig> {
        return structuredClone(settings);
    },

    async saveConfig(config: AppConfig): Promise<void> {
        if (readOnly) throw new Error("Settings unavailable");
        settings = config;
        await invoke("save_settings", { config });
    },

    async getPresetsConfig(): Promise<PresetsConfig> {
        const config = await this.loadConfig();
        return config.presetsConfig ?? DEFAULT_PRESETS_CONFIG;
    },

    async saveUserPreset(preset: ServerPreset): Promise<void> {
        try {
            const config = await this.loadConfig();
            const presetsConfig = config.presetsConfig ?? DEFAULT_PRESETS_CONFIG;
            
            // Check if preset with this ID already exists
            const existingIndex = presetsConfig.user.findIndex(p => p.id === preset.id);
            
            if (existingIndex >= 0) {
                // Update existing preset
                presetsConfig.user[existingIndex] = preset;
            } else {
                // Add new preset
                presetsConfig.user.push(preset);
            }
            
            config.presetsConfig = presetsConfig;
            await this.saveConfig(config);
        } catch (error) {
            console.error("Failed to save user preset:", error);
            throw error;
        }
    },

    async deleteUserPreset(presetId: string): Promise<void> {
        try {
            const config = await this.loadConfig();
            const presetsConfig = config.presetsConfig ?? DEFAULT_PRESETS_CONFIG;
            
            presetsConfig.user = presetsConfig.user.filter(p => p.id !== presetId);
            
            config.presetsConfig = presetsConfig;
            await this.saveConfig(config);
        } catch (error) {
            console.error("Failed to delete user preset:", error);
            throw error;
        }
    },
};
