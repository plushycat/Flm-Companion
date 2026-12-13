import { useState, useEffect, useCallback, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { snapshot } from "../services/config";
import { FlmService, toModel } from "../services/flm";
import { NotificationService } from "../services/notification";
import { isPresetId } from "../lib/presets";
import type { FlmModel, HardwareInfo } from "../types";

interface UseModelsManagerProps {
    flmPath: string;
    isConfigLoaded: boolean;
    initialSelectedModel?: string;
}

interface UseModelsManagerReturn {
    installedModels: FlmModel[];
    runnableModels: FlmModel[];
    selectedModel: string;
    setSelectedModel: (model: string) => void;
    hardwareInfo: HardwareInfo | null;
    loadInstalledModels: (force?: boolean) => void;
    loadHardwareInfo: (force?: boolean) => Promise<void>;
}

export function useModelsManager({
    flmPath,
    isConfigLoaded,
    initialSelectedModel = "",
}: UseModelsManagerProps): UseModelsManagerReturn {
    const { t } = useTranslation();
    const [installedModels, setInstalledModels] = useState<FlmModel[]>(() => snapshot?.installed?.map(toModel) ?? []);
    const [runnableModels, setRunnableModels] = useState<FlmModel[]>(() => installedModels.filter(m => !m.isEmbed && !m.isAudio));
    const [selectedModel, setSelectedModel] = useState<string>(initialSelectedModel);
    const [hardwareInfo, setHardwareInfo] = useState<HardwareInfo | null>(snapshot?.hardware ?? null);

    // Refs for event listeners
    const installedModelsRef = useRef(installedModels);
    useEffect(() => {
        installedModelsRef.current = installedModels;
    }, [installedModels]);

    const loadInstalledModels = useCallback((force = false) => {
        FlmService.listModels("installed", force).then((models) => {
            setInstalledModels(models);

            const runnable = models.filter(m => !m.isEmbed && !m.isAudio);
            setRunnableModels(runnable);

            setSelectedModel((prev) => {
                if (prev && isPresetId(prev)) return prev;
                if (prev && runnable.some((m) => m.name === prev)) return prev;
                if (prev === "") return "";
                return runnable.length > 0 ? runnable[0].name : "";
            });
            performance.mark("inventory-verified");
            console.info("Inventory verified (ms since navigation)", performance.now());
        }).catch(console.error);
    }, []);

    const loadHardwareInfo = useCallback(async () => {
        try { setHardwareInfo(await FlmService.getHardwareInfo()); }
        catch (error) { console.error(error); }
    }, []);

    const handleDeleteModel = useCallback(async (modelName: string) => {
        try {
            await FlmService.removeModel(modelName);
            NotificationService.send(
                t("app.notification_model_delete_complete_title"),
                t("app.notification_model_delete_complete_body", { model: modelName })
            );
            loadInstalledModels(true);
        } catch {
            NotificationService.send(
                t("app.notification_model_delete_error_title"),
                t("app.notification_model_delete_error_body", { model: modelName })
            );
        }
    }, [t, loadInstalledModels]);

    const handleDownloadModel = useCallback(async (modelName: string) => {
        try {
            NotificationService.send(
                t("app.notification_model_download_start_title"),
                t("app.notification_model_download_start_body", { model: modelName })
            );
            await FlmService.pullModel(modelName, () => { });
            NotificationService.send(
                t("app.notification_model_download_complete_title"),
                t("app.notification_model_download_complete_body", { model: modelName })
            );
            loadInstalledModels(true);
        } catch {
            NotificationService.send(
                t("app.notification_model_download_error_title"),
                t("app.notification_model_download_error_body", { model: modelName })
            );
        }
    }, [t, loadInstalledModels]);

    // Load initial data when config is ready
    useEffect(() => {
        if (!isConfigLoaded) return;

        loadInstalledModels();
        loadHardwareInfo();
    }, [flmPath, isConfigLoaded, loadInstalledModels, loadHardwareInfo]);

    // Event listeners for tray menu actions
    useEffect(() => {
        const unlistenDelete = listen<string>("request-delete-model", (event) => {
            handleDeleteModel(event.payload);
        });

        const unlistenDownload = listen<string>("request-download-model", (event) => {
            handleDownloadModel(event.payload);
        });

        const unlistenCancelDownload = listen("request-cancel-download", () => {
            FlmService.cancelPullModel();
        });

        return () => {
            unlistenDelete.then((f) => f());
            unlistenDownload.then((f) => f());
            unlistenCancelDownload.then((f) => f());
        };
    }, [handleDeleteModel, handleDownloadModel]);

    return {
        installedModels,
        runnableModels,
        selectedModel,
        setSelectedModel,
        hardwareInfo,
        loadInstalledModels,
        loadHardwareInfo,
    };
}
