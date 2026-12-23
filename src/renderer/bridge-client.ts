import type {
    AntiRecallStreamEvent,
    AvatarPendantQuery,
    CloverUtilsConfig,
    DeepPartial,
    PluginStats,
    PluginStatus,
    PokeStreamEvent,
    ReactionUserInfo,
    ReactionUsersQuery,
    RecallNotice,
} from "../shared";

import { bridge, log } from "clover:renderer";
import { BRIDGE_RPC, BRIDGE_STREAM, PLUGIN_NAME } from "../shared";

export const rendererLog = log(PLUGIN_NAME);

const pluginBridge = bridge.plugin(PLUGIN_NAME);

export const cloverUtilsApi = {
    getStatus(): Promise<PluginStatus> {
        return pluginBridge.call<PluginStatus>(BRIDGE_RPC.GET_STATUS);
    },

    getConfig(): Promise<CloverUtilsConfig> {
        return pluginBridge.call<CloverUtilsConfig>(BRIDGE_RPC.GET_CONFIG);
    },

    patchConfig(
        partial: DeepPartial<CloverUtilsConfig>,
    ): Promise<CloverUtilsConfig> {
        return pluginBridge.call<CloverUtilsConfig>(
            BRIDGE_RPC.PATCH_CONFIG,
            partial,
        );
    },

    resetConfig(): Promise<CloverUtilsConfig> {
        return pluginBridge.call<CloverUtilsConfig>(BRIDGE_RPC.RESET_CONFIG);
    },

    getStats(): Promise<PluginStats> {
        return pluginBridge.call<PluginStats>(BRIDGE_RPC.GET_STATS);
    },

    clearUnavailableEmojis(): Promise<{ cleared: number }> {
        return pluginBridge.call<{ cleared: number }>(
            BRIDGE_RPC.CLEAR_UNAVAILABLE_EMOJIS,
        );
    },

    reloadChatWindows(): Promise<{ reloaded: number }> {
        return pluginBridge.call<{ reloaded: number }>(
            BRIDGE_RPC.RELOAD_CHAT_WINDOWS,
        );
    },

    openExternalUrl(url: string): Promise<{ ok: boolean; error?: string }> {
        return pluginBridge.call<{ ok: boolean; error?: string }>(
            BRIDGE_RPC.OPEN_EXTERNAL_URL,
            url,
        );
    },

    getRecalledByIds(msgIds: string[]): Promise<RecallNotice[]> {
        return pluginBridge.call<RecallNotice[]>(
            BRIDGE_RPC.GET_RECALLED_BY_IDS,
            msgIds,
        );
    },

    resolveAvatarPendants(
        queries: AvatarPendantQuery[],
    ): Promise<Record<string, string>> {
        return pluginBridge.call<Record<string, string>>(
            BRIDGE_RPC.RESOLVE_AVATAR_PENDANTS,
            queries,
        );
    },

    getReactionUsers(query: ReactionUsersQuery): Promise<ReactionUserInfo[]> {
        return pluginBridge.call<ReactionUserInfo[]>(
            BRIDGE_RPC.GET_REACTION_USERS,
            query,
        );
    },

    subscribeAntiRecall(
        onEvent: (ev: AntiRecallStreamEvent) => void,
    ): Promise<() => void> {
        return pluginBridge.subscribe<AntiRecallStreamEvent>(
            BRIDGE_STREAM.ANTI_RECALL_EVENT,
            batch => {
                for (const ev of batch) {
                    onEvent(ev);
                }
            },
        );
    },

    subscribeConfig(
        onChange: (cfg: CloverUtilsConfig) => void,
    ): Promise<() => void> {
        return pluginBridge.subscribe<CloverUtilsConfig>(
            BRIDGE_STREAM.CONFIG_CHANGED,
            batch => {
                const latest = batch[batch.length - 1];
                if (latest) {
                    onChange(latest);
                }
            },
        );
    },

    subscribePokeEvents(
        onEvent: (ev: PokeStreamEvent) => void,
    ): Promise<() => void> {
        return pluginBridge.subscribe<PokeStreamEvent>(
            BRIDGE_STREAM.POKE_EVENT,
            batch => {
                for (const ev of batch) {
                    onEvent(ev);
                }
            },
        );
    },
};
