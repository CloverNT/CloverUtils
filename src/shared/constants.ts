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
    GET_RECALLED_BY_IDS: "getRecalledByIds",
    RESOLVE_AVATAR_PENDANTS: "resolveAvatarPendants",
    GET_REACTION_USERS: "getReactionUsers",
} as const;

export const CORE_BRIDGE_RPC = {
    SYNC_ANTI_RECALL_CONFIG: "coreSyncAntiRecallConfig",
    DRAIN_BUFFERED_RECALLS: "coreDrainBufferedRecalls",
    SYNC_SCREEN_CAPTURE: "coreSyncScreenCapture",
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

export interface CoreScreenCaptureStatus {
    supported: boolean;
    enabled: boolean;
    appliedCount: number;
}

export interface AvatarPendantQuery {
    key: string;
    uid?: string;
    uin?: string;
    pendantId?: string;
    guildAvatarPendant?: string;
}

export interface ReactionUsersQuery {
    chatType: number;
    peerUid: string;
    guildId?: string;
    msgSeq: string;
    emojiId: string;
    count: number;
}

export interface ReactionUserInfo {
    uid: string;
    uin: string;
    nickName: string;
    avatarPath: string;
    avatarUrl: string;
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
    peerUid?: string;
    senderUin: string;
    targetUin: string;
    targetUid?: string;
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
    preCachedImageCount: number;
}
