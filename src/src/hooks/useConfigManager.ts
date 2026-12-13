import { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ConfigService } from "../services/config";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Theme, AppConfig, ServerOptions, ResponsePreset, ReasoningEffort } from "../types";


interface UseConfigManagerReturn {
    theme: Theme;
    setTheme: (theme: Theme) => void;
    startMinimized: boolean;
    setStartMinimized: (value: boolean) => void;
    autoModelAlias: boolean;
    setAutoModelAlias: (value: boolean) => void;
    flmPath: string;
    setFlmPath: (path: string) => void;
    isConfigLoaded: boolean;
    chatResponsePreset: ResponsePreset;
    setChatResponsePreset: (preset: ResponsePreset) => void;
    reasoningEffort: ReasoningEffort;
    setReasoningEffort: (effort: ReasoningEffort) => void;
    saveExternalConfig: (selectedModel: string, serverOptions: ServerOptions) => void;
}

export function useConfigManager(): UseConfigManagerReturn {
    const [initial] = useState(ConfigService.current);
    const [theme, setTheme] = useState<Theme>(initial.theme);
    const [startMinimized, setStartMinimized] = useState<boolean>(initial.startMinimized);
    const [autoModelAlias, setAutoModelAlias] = useState<boolean>(initial.autoModelAlias ?? false);
    const [flmPath, setFlmPath] = useState<string>(initial.flmPath);
    const isConfigLoaded = true;
    const [chatResponsePreset, setChatResponsePreset] = useState<ResponsePreset>(initial.chatResponsePreset);
    const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(initial.reasoningEffort);

    const [externalSelectedModel, setExternalSelectedModel] = useState<string>(initial.lastSelectedModel);
    const [externalServerOptions, setExternalServerOptions] = useState<ServerOptions>(initial.serverOptions);

    useEffect(() => {
        if (!initial.startMinimized) {
            const win = getCurrentWindow();
            void win.show().then(() => win.setFocus()).catch(console.error);
        }
    }, [initial.startMinimized]);

    // Apply theme to document
    useEffect(() => {
        const root = window.document.documentElement;
        root.classList.remove("light", "dark");

        if (theme === "system") {
            const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches
                ? "dark"
                : "light";
            root.classList.add(systemTheme);
            return;
        }

        root.classList.add(theme);
    }, [theme]);

    // Sync static API model alias toggle to backend proxy
    useEffect(() => {
        if (!isConfigLoaded) return;
        invoke("set_auto_model_alias", { enabled: autoModelAlias }).catch(console.error);
    }, [autoModelAlias, isConfigLoaded]);

    // Save config when settings change
    useEffect(() => {
        if (!isConfigLoaded) return;

        const saveSettings = async () => {
            // Load current config to preserve presetsConfig
            const currentConfig = ConfigService.current;
            
            const config: AppConfig = {
                ...currentConfig,
                theme,
                startMinimized,
                autoModelAlias,
                flmPath,
                lastSelectedModel: externalSelectedModel,
                serverOptions: externalServerOptions,
                chatResponsePreset,
                reasoningEffort,
                presetsConfig: currentConfig.presetsConfig, // Preserve presets
            };
            if (JSON.stringify(config) !== JSON.stringify(currentConfig)) await ConfigService.saveConfig(config).catch(console.error);
        };

        const timeoutId = setTimeout(saveSettings, 500);
        return () => clearTimeout(timeoutId);
    }, [theme, startMinimized, autoModelAlias, flmPath, externalSelectedModel, externalServerOptions, chatResponsePreset, reasoningEffort, isConfigLoaded]);

    const saveExternalConfig = useCallback((selectedModel: string, serverOptions: ServerOptions) => {
        setExternalSelectedModel(selectedModel);
        setExternalServerOptions(serverOptions);
    }, []);

    return {
        theme,
        setTheme,
        startMinimized,
        setStartMinimized,
        autoModelAlias,
        setAutoModelAlias,
        flmPath,
        setFlmPath,
        isConfigLoaded,
        chatResponsePreset,
        setChatResponsePreset,
        reasoningEffort,
        setReasoningEffort,
        saveExternalConfig,
    };
}
