export type MarkdownMode = "smart" | "strict";
export type CjkSpacingStrategy
    = | "thin-space"
        | "hair-space"
        | "normal-space"
        | "css-only";
export type CjkSpacingScope = "chat-only" | "all-ui";

export interface HiddenEmojisConfig {
    enabled: boolean;
    unhideIsHide: boolean;
    includeSuperPanelYellowFace: boolean;
    includeSuperPanelIp: boolean;
    includeClassicHidden: boolean;
    includeClassicCmShow: boolean;
    includeOtherCached: boolean;
    unlockLimitedGroups: boolean;
}

export interface MarkdownConfig {
    enabled: boolean;
    mode: MarkdownMode;
    renderMixedMessages: boolean;
    showToggleButton: boolean;
    showCodeCopyButton: boolean;
    enableSyntaxHighlight: boolean;
    enableTables: boolean;
    openLinksExternally: boolean;
}

export interface AutoPokeConfig {
    enabled: boolean;
    groupEnabled: boolean;
    friendEnabled: boolean;
    delayMs: number;
    jitterMs: number;
    cooldownSec: number;
    probability: number;
    ignoreUins: string;
    ignoreGroups: string;
}

export interface CjkSpacingConfig {
    enabled: boolean;
    strategy: CjkSpacingStrategy;
    scope: CjkSpacingScope;
    cleanOnCopy: boolean;
    spaceNumbers: boolean;
    optimizeLineHeight: boolean;
}

export interface ReactionEmojisConfig {
    enabled: boolean;
    unlockDisplay: boolean;
    unlockPicker: boolean;
}

export interface AntiRecallConfig {
    enabled: boolean;
    interceptGroup: boolean;
    interceptPrivate: boolean;
    retainSelfRecall: boolean;
}

export interface ChatInteractionConfig {
    enablePlusOne: boolean;
    suppressReplyAt: boolean;
    confirmWindowShake: boolean;
    confirmGroupAdminRecall: boolean;
    confirmGroupEssence: boolean;
    pokeAvatarSpring: boolean;
    reactionAvatars: boolean;
}

export interface ClientEnhancementConfig {
    bypassUrlCheck: boolean;
    arkDirectLink: boolean;
    disableUpdateCheck: boolean;
    preCacheImages: boolean;
    restoreAvatarPendant: boolean;
    antiScreenCapture: boolean;
}

export interface CloverUtilsConfig {
    antiRecall: AntiRecallConfig;
    chatInteraction: ChatInteractionConfig;
    enhancement: ClientEnhancementConfig;
    hiddenEmojis: HiddenEmojisConfig;
    reactionEmojis: ReactionEmojisConfig;
    markdown: MarkdownConfig;
    autoPoke: AutoPokeConfig;
    cjkSpacing: CjkSpacingConfig;
}

export type DeepPartial<T> = {
    [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export const DEFAULT_CONFIG: CloverUtilsConfig = {
    antiRecall: {
        enabled: true,
        interceptGroup: true,
        interceptPrivate: true,
        retainSelfRecall: false,
    },
    chatInteraction: {
        enablePlusOne: true,
        suppressReplyAt: true,
        confirmWindowShake: true,
        confirmGroupAdminRecall: true,
        confirmGroupEssence: true,
        pokeAvatarSpring: true,
        reactionAvatars: true,
    },
    enhancement: {
        bypassUrlCheck: true,
        arkDirectLink: true,
        disableUpdateCheck: true,
        preCacheImages: true,
        restoreAvatarPendant: true,
        antiScreenCapture: false,
    },
    hiddenEmojis: {
        enabled: true,
        unhideIsHide: true,
        includeSuperPanelYellowFace: true,
        includeSuperPanelIp: true,
        includeClassicHidden: true,
        includeClassicCmShow: true,
        includeOtherCached: true,
        unlockLimitedGroups: true,
    },
    reactionEmojis: {
        enabled: true,
        unlockDisplay: true,
        unlockPicker: true,
    },
    markdown: {
        enabled: true,
        mode: "smart",
        renderMixedMessages: false,
        showToggleButton: true,
        showCodeCopyButton: true,
        enableSyntaxHighlight: true,
        enableTables: true,
        openLinksExternally: true,
    },
    autoPoke: {
        enabled: true,
        groupEnabled: true,
        friendEnabled: true,
        delayMs: 1200,
        jitterMs: 600,
        cooldownSec: 15,
        probability: 100,
        ignoreUins: "",
        ignoreGroups: "",
    },
    cjkSpacing: {
        enabled: true,
        strategy: "thin-space",
        scope: "chat-only",
        cleanOnCopy: true,
        spaceNumbers: true,
        optimizeLineHeight: true,
    },
};

function clampNumber(
    value: unknown,
    min: number,
    max: number,
    fallback: number,
): number {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(value)));
}

function asBool(value: unknown, fallback: boolean): boolean {
    return typeof value === "boolean"
        ? value
        : fallback;
}

function asString(value: unknown, fallback: string): string {
    return typeof value === "string"
        ? value
        : fallback;
}

function asOneOf<T extends string>(
    value: unknown,
    allowed: readonly T[],
    fallback: T,
): T {
    return typeof value === "string"
        && (allowed as readonly string[]).includes(value)
        ? (value as T)
        : fallback;
}

export function normalizeConfig(
    raw:
        | DeepPartial<CloverUtilsConfig>
        | Record<string, unknown>
        | undefined
        | null,
    base: CloverUtilsConfig = DEFAULT_CONFIG,
): CloverUtilsConfig {
    const src = (raw && typeof raw === "object"
        ? raw
        : {}) as Record<
        string,
        unknown
    >;
    const ar = (
        src.antiRecall && typeof src.antiRecall === "object"
            ? src.antiRecall
            : {}
    ) as Record<string, unknown>;
    const ci = (
        src.chatInteraction && typeof src.chatInteraction === "object"
            ? src.chatInteraction
            : {}
    ) as Record<string, unknown>;
    const enh = (
        src.enhancement && typeof src.enhancement === "object"
            ? src.enhancement
            : {}
    ) as Record<string, unknown>;
    const he = (
        src.hiddenEmojis && typeof src.hiddenEmojis === "object"
            ? src.hiddenEmojis
            : {}
    ) as Record<string, unknown>;
    const re = (
        src.reactionEmojis && typeof src.reactionEmojis === "object"
            ? src.reactionEmojis
            : {}
    ) as Record<string, unknown>;
    const md = (
        src.markdown && typeof src.markdown === "object"
            ? src.markdown
            : {}
    ) as Record<string, unknown>;
    const ap = (
        src.autoPoke && typeof src.autoPoke === "object"
            ? src.autoPoke
            : {}
    ) as Record<string, unknown>;
    const cjk = (
        src.cjkSpacing && typeof src.cjkSpacing === "object"
            ? src.cjkSpacing
            : {}
    ) as Record<string, unknown>;

    return {
        antiRecall: {
            enabled: asBool(ar.enabled, base.antiRecall.enabled),
            interceptGroup: asBool(ar.interceptGroup, base.antiRecall.interceptGroup),
            interceptPrivate: asBool(
                ar.interceptPrivate,
                base.antiRecall.interceptPrivate,
            ),
            retainSelfRecall: asBool(
                ar.retainSelfRecall,
                base.antiRecall.retainSelfRecall,
            ),
        },
        chatInteraction: {
            enablePlusOne: asBool(
                ci.enablePlusOne,
                base.chatInteraction.enablePlusOne,
            ),
            suppressReplyAt: asBool(
                ci.suppressReplyAt,
                base.chatInteraction.suppressReplyAt,
            ),
            confirmWindowShake: asBool(
                ci.confirmWindowShake,
                base.chatInteraction.confirmWindowShake,
            ),
            confirmGroupAdminRecall: asBool(
                ci.confirmGroupAdminRecall,
                base.chatInteraction.confirmGroupAdminRecall,
            ),
            confirmGroupEssence: asBool(
                ci.confirmGroupEssence,
                base.chatInteraction.confirmGroupEssence,
            ),
            pokeAvatarSpring: asBool(
                ci.pokeAvatarSpring,
                base.chatInteraction.pokeAvatarSpring,
            ),
            reactionAvatars: asBool(
                ci.reactionAvatars,
                base.chatInteraction.reactionAvatars,
            ),
        },
        enhancement: {
            bypassUrlCheck: asBool(
                enh.bypassUrlCheck,
                base.enhancement.bypassUrlCheck,
            ),
            arkDirectLink: asBool(
                enh.arkDirectLink,
                base.enhancement.arkDirectLink,
            ),
            disableUpdateCheck: asBool(
                enh.disableUpdateCheck,
                base.enhancement.disableUpdateCheck,
            ),
            preCacheImages: asBool(
                enh.preCacheImages,
                base.enhancement.preCacheImages,
            ),
            restoreAvatarPendant: asBool(
                enh.restoreAvatarPendant,
                base.enhancement.restoreAvatarPendant,
            ),
            antiScreenCapture: asBool(
                enh.antiScreenCapture,
                base.enhancement.antiScreenCapture,
            ),
        },
        hiddenEmojis: {
            enabled: asBool(he.enabled, base.hiddenEmojis.enabled),
            unhideIsHide: asBool(he.unhideIsHide, base.hiddenEmojis.unhideIsHide),
            includeSuperPanelYellowFace: asBool(
                he.includeSuperPanelYellowFace,
                base.hiddenEmojis.includeSuperPanelYellowFace,
            ),
            includeSuperPanelIp: asBool(
                he.includeSuperPanelIp,
                base.hiddenEmojis.includeSuperPanelIp,
            ),
            includeClassicHidden: asBool(
                he.includeClassicHidden,
                base.hiddenEmojis.includeClassicHidden,
            ),
            includeClassicCmShow: asBool(
                he.includeClassicCmShow,
                base.hiddenEmojis.includeClassicCmShow,
            ),
            includeOtherCached: asBool(
                he.includeOtherCached,
                base.hiddenEmojis.includeOtherCached,
            ),
            unlockLimitedGroups: asBool(
                he.unlockLimitedGroups,
                base.hiddenEmojis.unlockLimitedGroups,
            ),
        },
        reactionEmojis: {
            enabled: asBool(re.enabled, base.reactionEmojis.enabled),
            unlockDisplay: asBool(
                re.unlockDisplay,
                base.reactionEmojis.unlockDisplay,
            ),
            unlockPicker: asBool(re.unlockPicker, base.reactionEmojis.unlockPicker),
        },
        markdown: {
            enabled: asBool(md.enabled, base.markdown.enabled),
            mode: asOneOf(md.mode, ["smart", "strict"] as const, base.markdown.mode),
            renderMixedMessages: asBool(
                md.renderMixedMessages,
                base.markdown.renderMixedMessages,
            ),
            showToggleButton: asBool(
                md.showToggleButton,
                base.markdown.showToggleButton,
            ),
            showCodeCopyButton: asBool(
                md.showCodeCopyButton,
                base.markdown.showCodeCopyButton,
            ),
            enableSyntaxHighlight: asBool(
                md.enableSyntaxHighlight,
                base.markdown.enableSyntaxHighlight,
            ),
            enableTables: asBool(md.enableTables, base.markdown.enableTables),
            openLinksExternally: asBool(
                md.openLinksExternally,
                base.markdown.openLinksExternally,
            ),
        },
        autoPoke: {
            enabled: asBool(ap.enabled, base.autoPoke.enabled),
            groupEnabled: asBool(ap.groupEnabled, base.autoPoke.groupEnabled),
            friendEnabled: asBool(ap.friendEnabled, base.autoPoke.friendEnabled),
            delayMs: clampNumber(ap.delayMs, 0, 10_000, base.autoPoke.delayMs),
            jitterMs: clampNumber(ap.jitterMs, 0, 5_000, base.autoPoke.jitterMs),
            cooldownSec: clampNumber(
                ap.cooldownSec,
                0,
                3600,
                base.autoPoke.cooldownSec,
            ),
            probability: clampNumber(
                ap.probability,
                1,
                100,
                base.autoPoke.probability,
            ),
            ignoreUins: asString(ap.ignoreUins, base.autoPoke.ignoreUins),
            ignoreGroups: asString(ap.ignoreGroups, base.autoPoke.ignoreGroups),
        },
        cjkSpacing: {
            enabled: asBool(cjk.enabled, base.cjkSpacing.enabled),
            strategy: asOneOf(
                cjk.strategy,
                [
                    "thin-space",
                    "hair-space",
                    "normal-space",
                    "css-only",
                ] as const,
                base.cjkSpacing.strategy,
            ),
            scope: asOneOf(
                cjk.scope,
                ["chat-only", "all-ui"] as const,
                base.cjkSpacing.scope,
            ),
            cleanOnCopy: asBool(cjk.cleanOnCopy, base.cjkSpacing.cleanOnCopy),
            spaceNumbers: asBool(cjk.spaceNumbers, base.cjkSpacing.spaceNumbers),
            optimizeLineHeight: asBool(
                cjk.optimizeLineHeight,
                base.cjkSpacing.optimizeLineHeight,
            ),
        },
    };
}

export function parseIdSet(raw: string): Set<string> {
    const out = new Set<string>();
    for (const part of raw.split(/[\s,，;；]+/)) {
        const trimmed = part.trim();
        if (trimmed) {
            out.add(trimmed);
        }
    }
    return out;
}

export function normalizeNumericId(raw: unknown): string {
    if (typeof raw === "bigint") {
        return raw > 0n
            ? raw.toString()
            : "";
    }
    if (typeof raw === "number") {
        return Number.isFinite(raw) && raw > 0
            ? Math.trunc(raw).toString()
            : "";
    }
    if (typeof raw === "string") {
        const trimmed = raw.trim();
        return /^[1-9]\d*$/.test(trimmed)
            ? trimmed
            : "";
    }
    return "";
}

export function toAppImgUrl(localPath: string): string {
    const trimmed = localPath.trim();
    if (!trimmed) {
        return "";
    }
    if (/^(?:app|appimg|blob|data|https?):/i.test(trimmed)) {
        return trimmed;
    }
    return encodeURI(`appimg://${trimmed.replaceAll("\\", "/")}`);
}

export function setBoundedMap<K, V>(
    map: Map<K, V>,
    key: K,
    value: V,
    limit: number,
): void {
    if (!map.has(key) && map.size >= limit) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) {
            map.delete(oldest);
        }
    }
    map.set(key, value);
}

export function unwrapInterstitialUrl(parsed: URL): URL {
    if (parsed.hostname.toLowerCase() !== "c.pc.qq.com") {
        return parsed;
    }
    for (const param of ["pfurl", "url", "target"]) {
        const inner = parsed.searchParams.get(param);
        if (inner && /^https?:\/\//i.test(inner.trim())) {
            try {
                return new URL(inner.trim());
            }
            catch {}
        }
    }
    return parsed;
}
