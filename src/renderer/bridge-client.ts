import type { AntiRecallStreamEvent, CloverUtilsConfig, DeepPartial, PluginStats, PluginStatus, PokeStreamEvent, RecallNotice } from "../shared";

import { bridge, log } from "clover:renderer";
import {

    BRIDGE_RPC,
    BRIDGE_STREAM,

    DEFAULT_CONFIG,
    normalizeConfig,
    PLUGIN_NAME,

} from "../shared";

export const rendererLog = log(PLUGIN_NAME);

const pluginBridge = bridge.plugin(PLUGIN_NAME);

export const cloverUtilsApi = {
    getStatus(): Promise<PluginStatus> {
        return pluginBridge.call<PluginStatus>(BRIDGE_RPC.GET_STATUS);
    },

    async getConfig(): Promise<CloverUtilsConfig> {
        try {
            const raw = await pluginBridge.call<CloverUtilsConfig>(BRIDGE_RPC.GET_CONFIG);
            return normalizeConfig(raw);
        }
        catch (err) {
            rendererLog.warn(`Failed to fetch config, using defaults: ${String(err)}`);
            return structuredClone(DEFAULT_CONFIG);
        }
    },

    async patchConfig(partial: DeepPartial<CloverUtilsConfig>): Promise<CloverUtilsConfig> {
        const next = await pluginBridge.call<CloverUtilsConfig>(BRIDGE_RPC.PATCH_CONFIG, partial);
        return normalizeConfig(next);
    },

    async resetConfig(): Promise<CloverUtilsConfig> {
        const next = await pluginBridge.call<CloverUtilsConfig>(BRIDGE_RPC.RESET_CONFIG);
        return normalizeConfig(next);
    },

    getStats(): Promise<PluginStats> {
        return pluginBridge.call<PluginStats>(BRIDGE_RPC.GET_STATS);
    },

    clearUnavailableEmojis(): Promise<{ cleared: number }> {
        return pluginBridge.call<{ cleared: number }>(BRIDGE_RPC.CLEAR_UNAVAILABLE_EMOJIS);
    },

    reloadChatWindows(): Promise<{ reloaded: number }> {
        return pluginBridge.call<{ reloaded: number }>(BRIDGE_RPC.RELOAD_CHAT_WINDOWS);
    },

    openExternalUrl(url: string): Promise<{ ok: boolean; error?: string }> {
        return pluginBridge.call<{ ok: boolean; error?: string }>(
            BRIDGE_RPC.OPEN_EXTERNAL_URL,
            url,
        );
    },

    async getRecalledList(): Promise<RecallNotice[]> {
        try {
            const list = await pluginBridge.call<RecallNotice[]>(BRIDGE_RPC.GET_RECALLED_LIST);
            return Array.isArray(list)
                ? list
                : [];
        }
        catch (err) {
            rendererLog.warn(`Failed to fetch recalled message list: ${String(err)}`);
            return [];
        }
    },

    subscribeAntiRecall(onEvent: (ev: AntiRecallStreamEvent) => void): Promise<() => void> {
        return pluginBridge.subscribe<AntiRecallStreamEvent>(
            BRIDGE_STREAM.ANTI_RECALL_EVENT,
            batch => {
                if (!Array.isArray(batch))
                    return;
                for (const ev of batch) {
                    if (ev && typeof ev === "object" && "type" in ev) {
                        onEvent(ev);
                    }
                }
            },
        );
    },

    subscribeConfig(onChange: (cfg: CloverUtilsConfig) => void): Promise<() => void> {
        return pluginBridge.subscribe<CloverUtilsConfig>(
            BRIDGE_STREAM.CONFIG_CHANGED,
            batch => {
                if (!Array.isArray(batch) || batch.length === 0)
                    return;
                const latest = batch[batch.length - 1];
                if (latest) {
                    onChange(normalizeConfig(latest));
                }
            },
        );
    },

    subscribePokeEvents(onEvent: (ev: PokeStreamEvent) => void): Promise<() => void> {
        return pluginBridge.subscribe<PokeStreamEvent>(
            BRIDGE_STREAM.POKE_EVENT,
            batch => {
                if (!Array.isArray(batch))
                    return;
                for (const ev of batch) {
                    if (ev && typeof ev === "object" && typeof ev.targetUin === "string") {
                        onEvent(ev);
                    }
                }
            },
        );
    },
};
