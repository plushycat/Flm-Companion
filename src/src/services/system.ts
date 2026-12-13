import { FlmService } from "./flm";
import { invoke } from "@tauri-apps/api/core";

export interface SystemInfo {
    npuDriverVersion: string;
}

interface NpuStats {
    usage: number;
    memory_used: number;
    memory_total: number;
}

export const SystemService = {
    async getNpuDriverVersion(): Promise<string> {
        return (await FlmService.getHardwareInfo()).npuDriver;
    },

    async getSystemStats(includeActivity = true): Promise<{ memory: { used: number, total: number, percentage: number, flmProcess: number }, cpu: { usage: number }, npu: { usage: number, memory: number } }> {
        let memory = { used: 0, total: 0, percentage: 0, flmProcess: 0 };
        let cpu = { usage: 0 };
        let npu = { usage: 0, memory: 0 };

        try {
            const stats = await invoke<{ memory_used_mb: number, memory_total_mb: number, memory_percentage: number, flm_process_mb: number, cpu_usage: number }>("get_system_stats", { includeCpu: includeActivity });
            memory = {
                used: stats.memory_used_mb,
                total: stats.memory_total_mb,
                percentage: stats.memory_percentage,
                flmProcess: stats.flm_process_mb
            };
            cpu = { usage: stats.cpu_usage };
        } catch (error) {
            console.error("Failed to get system stats:", error);
        }

        if (includeActivity) try {
            const npuStats = await invoke<NpuStats>("get_npu_info");
            npu = { usage: npuStats.usage, memory: npuStats.memory_used };
        } catch (error) {
            console.error("Failed to get NPU stats:", error);
        }

        return { memory, cpu, npu };
    }
};
