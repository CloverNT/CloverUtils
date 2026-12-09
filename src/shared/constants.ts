export const PLUGIN_NAME = "CloverUtils";
export const PLUGIN_VERSION = "0.1.0";

export const BRIDGE_RPC = {
    GET_STATUS: "getStatus",
    GET_CONFIG: "getConfig",
    PATCH_CONFIG: "patchConfig",
    RESET_CONFIG: "resetConfig",
    GET_STATS: "getStats",
    CLEAR_UNAVAILABLE_EMOJIS: "clearUnavailableEmojis",
    RELOAD_CHAT_WINDOWS: "reloadChatWindows",
    OPEN_EXTERNAL_URL: "openExternalUrl",
    GET_RECALLED_LIST: "getRecalledList",
} as const;

export const CORE_BRIDGE_RPC = {
    SYNC_ANTI_RECALL_CONFIG: "coreSyncAntiRecallConfig",
    DRAIN_BUFFERED_RECALLS: "coreDrainBufferedRecalls",
} as const;

export const CORE_BRIDGE_STREAM = {
    RECALL_EVENT: "core-recall-stream",
} as const;

export const BRIDGE_STREAM = {
    CONFIG_CHANGED: "config-changed",
    ANTI_RECALL_EVENT: "anti-recall-event",
    POKE_EVENT: "poke-event",
} as const;

export interface CoreAntiRecallOptions {
    enabled: boolean;
    interceptGroup: boolean;
    interceptPrivate: boolean;
    retainSelfRecall: boolean;
    selfUid: string;
}

export interface CoreAntiRecallStatus {
    wrapperLoaded: boolean;
    recallHooked: boolean;
    tracelessHooked: boolean;
}

export interface CoreRecallEvent {
    msgId: string;
    msgSeq: string;
    chatType: number;
    peerUid: string;
    recalledAt: number;
    operatorUid: string;
    origSenderUid: string;
    isSelfRecall: boolean;
    isAdminRecall: boolean;
    isTraceless: boolean;
    wording: string;
}

export interface RecallNotice {
    msgId: string;
    msgSeq?: string;
    chatType: number;
    peerUid: string;
    recalledAt: number;
    operatorUid: string;
    operatorName: string;
    origSenderUid: string;
    isSelfRecall: boolean;
    isAdminRecall: boolean;
    isTraceless?: boolean;
    wording: string;
}

export interface AntiRecallStreamEvent {
    type: "recalled";
    notice: RecallNotice;
}

export interface PokeStreamEvent {
    isGroup: boolean;
    groupId?: string;
    senderUin: string;
    targetUin: string;
    timestamp: number;
}

export interface PluginStatus {
    name: string;
    pluginVersion: string;
    coreVersion: string;
    qqVersion: string;
    mode: string;
    selfUin: string;
    selfNickname: string;
}

export interface PluginStats {
    interceptedRecallCount: number;
    persistedRecallCount: number;
    antiRecallHooked: boolean;
    antiRecallTracelessHooked: boolean;
    autoPokeCount: number;
    autoPokeGroupCount: number;
    autoPokeFriendCount: number;
    lastPokeBackTime: number;
    lastEmojiPatchSummary: string;
    unavailableEmojiCount: number;
}
