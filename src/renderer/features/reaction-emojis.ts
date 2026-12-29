import type { Cleanup, CloverVueInstance, JsHookTargetQuery } from "clover:renderer";
import type { CloverUtilsConfig, ReactionEmojisConfig } from "../../shared";
import type { RendererFeature } from "./types";

import { ir, stores, vue } from "clover:renderer";
import { CLASSIC_UNICODE_EMOJI_CATALOG, DEFAULT_CONFIG, toAppImgUrl } from "../../shared";
import { rendererLog } from "../bridge-client";
import { installJsHook } from "../js-hook-helper";

interface QQFaceItemLike {
    id: string;
    cid?: string;
    name?: string;
    path?: string;
    staticPath?: string;
    needHide?: boolean;
    type?: number;
    [key: string]: unknown;
}

interface QQFaceStoreLike {
    dataMap?: Record<string, QQFaceItemLike>;
    mapperQQEmoji?: Record<string, QQFaceItemLike>;
    mapperQQEmojiId?: Record<string, string>;
    emojiStore?: {
        sequence?: {
            faceIds?: string[];
            emojiIds?: string[];
        };
        qqEmojiMap?: Record<string, QQFaceItemLike>;
        stdEmojiMap?: Record<string, QQFaceItemLike>;
    };
    getQQFace?: (id: string) => QQFaceItemLike | null;
    getQQFacePath?: (id: string) => Promise<string>;
    getQQEmojiByCid?: (cid: string) => QQFaceItemLike | null;
}

interface FallbackReactionFaceData {
    id: string;
    label: string;
    path: string;
    type: 1 | 2;
}

interface RecentStickerInfoLike {
    emojiId?: string;
    emojiType?: number | string;
}

interface StickerPanelInstanceLike {
    stickers?: QQFaceItemLike[];
    emojis?: QQFaceItemLike[];
    recentStickerList?: RecentStickerInfoLike[];
    rootMenuWidth?: number;
    updateRecentStickers?: () => Promise<void>;
}

interface ReactionItemVmLike {
    reactionData?: {
        emojiId?: unknown;
        emojiType?: unknown;
    };
    qqfaceData?: {
        path?: unknown;
    } | null;
}

const QUICK_REACTION_BAR_LIMIT = 6;

const CLASSIC_UNICODE_BY_QCID = new Map<string, { char: string; name: string }>(
    CLASSIC_UNICODE_EMOJI_CATALOG.map(entry => [
        String(entry.qcid),
        {
            char: entry.id,
            name: entry.describe.replace(/^\/+/, ""),
        },
    ]),
);

const IS_POSITIVE_STICKER_QUERY: JsHookTargetQuery = {
    label: "reaction.isPositiveSticker",
    arity: 1,
    callsMethods: ["has"],
    irPattern: [
        ir.callMethod("has", 1),
        ir.any(0, 6),
        ir.callMethod("has", 1),
    ],
    enclosing: {
        hasChildren: [
            {
                hasStrings: ["default-emojis/default_config.json"],
            },
            {
                hasStrings: ["[qqface/QQFaceService]", "mcEmoji updateConfigScene"],
            },
        ],
    },
    policy: "all",
};

const GET_REACTION_BY_ID_QUERY: JsHookTargetQuery = {
    label: "reaction.getReactionById",
    arity: 2,
    readsProps: [
        "dataMap",
        "mapperQQEmojiId",
        "mapperQQEmoji",
        "staticPath",
    ],
    callsMethods: ["isPositiveSticker", "getFaceIdByAQLid"],
    policy: "all",
};

const EMOJI_REPLY_GRAY_TIP_10382_QUERY: JsHookTargetQuery = {
    label: "reaction.grayTip10382",
    arity: 1,
    isArrow: true,
    hasStrings: [
        "face_id",
        "msg_seq",
        "face_type",
        "jp_uin",
        " 回应了你的 ",
        "消息: ",
    ],
    readsProps: ["templParam", "content"],
    policy: "all",
};

const POSITIVE_FACES_GETTER_QUERY: JsHookTargetQuery = {
    label: "reaction.positiveFaces",
    arity: 0,
    readsProps: ["faceList", "qqface", "emoji"],
    callsMethods: ["filter"],
    hasChildren: [
        {
            readsProps: ["animationStickerType", "collectionEmojiIds"],
            callsMethods: ["isPositiveSticker"],
        },
    ],
    policy: "all",
};

const PANEL_STICKERS_GETTER_QUERY: JsHookTargetQuery = {
    label: "reaction.panelStickers",
    arity: 0,
    readsProps: ["stickers"],
    callsMethods: ["filter"],
    hasChildren: [
        {
            readsProps: ["needHide"],
            callsMethods: ["isPositiveSticker", "includes"],
        },
    ],
    policy: "all",
};

const PANEL_EMOJIS_GETTER_QUERY: JsHookTargetQuery = {
    label: "reaction.panelEmojis",
    arity: 0,
    readsProps: ["emojis"],
    callsMethods: ["filter"],
    hasChildren: [
        {
            readsProps: ["cid", "needHide"],
            callsMethods: ["isPositiveSticker"],
        },
    ],
    policy: "all",
};

const RECENT_STICKERS_GETTER_QUERY: JsHookTargetQuery = {
    label: "reaction.recentStickers",
    arity: 0,
    readsProps: ["recentStickerList", "stickers", "emojis"],
    callsMethods: ["filter", "map"],
    policy: "all",
};

function isValidUnicodeCodePoint(cp: number): boolean {
    return (
        Number.isInteger(cp)
        && cp >= 0x20
        && cp <= 0x10FFFF
        && !(cp >= 0xD800 && cp <= 0xDFFF)
    );
}

function needsEmojiPresentationSelector(cp: number): boolean {
    return (
        cp === 0x203C
        || cp === 0x2049
        || cp === 0x2122
        || cp === 0x2139
        || (cp >= 0x2194 && cp <= 0x2199)
        || cp === 0x21A9
        || cp === 0x21AA
        || cp === 0x231A
        || cp === 0x231B
        || cp === 0x2328
        || cp === 0x23CF
        || (cp >= 0x23E9 && cp <= 0x23FA)
        || cp === 0x24C2
        || (cp >= 0x25AA && cp <= 0x27BF)
        || cp === 0x2934
        || cp === 0x2935
        || (cp >= 0x2B05 && cp <= 0x2B55)
        || cp === 0x3030
        || cp === 0x303D
        || cp === 0x3297
        || cp === 0x3299
    );
}

function formatCodePointsToEmoji(cps: number[]): string {
    if (cps.length === 1) {
        const cp = cps[0];
        const ch = String.fromCodePoint(cp);
        return needsEmojiPresentationSelector(cp)
            ? `${ch}\uFE0F`
            : ch;
    }
    if (cps.length === 2 && cps[1] === 0x20E3 && cps[0] <= 0x7F) {
        return `${String.fromCodePoint(cps[0])}\uFE0F\u20E3`;
    }
    return String.fromCodePoint(...cps);
}

function decodeReactionUnicodeEmoji(emojiId: string): string {
    if (/^\d+$/.test(emojiId)) {
        const cp = Number(emojiId);
        return isValidUnicodeCodePoint(cp)
            ? formatCodePointsToEmoji([cp])
            : "";
    }
    if (/^\d+(?:[-_,]\d+)+$/.test(emojiId)) {
        const cps = emojiId.split(/[-_,]/).map(p => Number(p));
        return cps.every(isValidUnicodeCodePoint)
            ? formatCodePointsToEmoji(cps)
            : "";
    }
    if ([...emojiId].some(ch => (ch.codePointAt(0) ?? 0) > 0x7F)) {
        return emojiId;
    }
    return "";
}

function stripLeadingSlash(name = ""): string {
    return name.replace(/^\/+/, "");
}

function resolveUnicodeEmojiInfo(
    rawEmojiId: unknown,
    store: QQFaceStoreLike | null,
): { char: string; name: string } | null {
    const id = String(rawEmojiId ?? "").trim();
    if (!id) {
        return null;
    }

    if (store) {
        const mapped
            = store.getQQEmojiByCid?.(id)
                ?? (store.mapperQQEmojiId?.[id]
                    ? store.mapperQQEmoji?.[store.mapperQQEmojiId[id]]
                    : null)
                ?? Object.values(store.emojiStore?.stdEmojiMap ?? {}).find(
                    item => item?.cid === id || item?.id === id,
                )
                ?? null;
        if (mapped?.id) {
            return {
                char: mapped.id,
                name: stripLeadingSlash(mapped.name) || mapped.id,
            };
        }
    }

    const classic = CLASSIC_UNICODE_BY_QCID.get(id);
    if (classic) {
        return classic;
    }

    const decoded = decodeReactionUnicodeEmoji(id);
    return decoded
        ? { char: decoded, name: decoded }
        : null;
}

function buildFallbackReactionData(
    emojiId: unknown,
    emojiType: unknown,
    store: QQFaceStoreLike | null,
): FallbackReactionFaceData | null {
    const id = String(emojiId ?? "").trim();
    if (!id) {
        return null;
    }

    const numericType = Number(emojiType);
    if (numericType === 2) {
        const resolved = resolveUnicodeEmojiInfo(id, store);
        return resolved
            ? {
                    id: resolved.char,
                    label: `[${resolved.name}]`,
                    path: resolved.char,
                    type: 2,
                }
            : null;
    }

    if (numericType === 1) {
        const face
            = store?.getQQFace?.(id)
                ?? store?.dataMap?.[id]
                ?? store?.emojiStore?.qqEmojiMap?.[id]
                ?? null;
        const rawPath = face?.path || face?.staticPath || "";
        if (!rawPath && typeof store?.getQQFacePath === "function") {
            void store.getQQFacePath(id).catch(() => {});
        }
        return {
            id,
            label: `[${stripLeadingSlash(face?.name) || `表情 ${id}`}]`,
            path: rawPath
                ? toAppImgUrl(rawPath)
                : id,
            type: 1,
        };
    }

    return null;
}

function fillEmojiReplyGrayTipScheme(
    scheme: unknown,
    xmlElement: unknown,
    isDisplayActive: () => boolean,
    getStore: () => QQFaceStoreLike | null,
): unknown {
    if (!isDisplayActive() || !Array.isArray(scheme) || scheme.length === 0) {
        return scheme;
    }
    if (!xmlElement || typeof xmlElement !== "object") {
        return scheme;
    }
    const tail: unknown = scheme.at(-1);
    if (!tail || typeof tail !== "object" || Reflect.get(tail, "value") !== undefined) {
        return scheme;
    }
    const param: unknown = Reflect.get(xmlElement, "templParam");
    if (!(param instanceof Map) || Number(param.get("face_type")) !== 2) {
        return scheme;
    }
    const resolved = resolveUnicodeEmojiInfo(param.get("face_id"), getStore());
    if (resolved) {
        Reflect.set(tail, "value", resolved.char);
    }
    return scheme;
}

export class ReactionEmojisFeature implements RendererFeature {
    readonly id = "reaction-emojis";

    private config: ReactionEmojisConfig = { ...DEFAULT_CONFIG.reactionEmojis };
    private hooked = false;
    private disposed = false;

    private qqFaceStore: QQFaceStoreLike | null = null;
    private readonly cleanups: Cleanup[] = [];

    installHooks(): void {
        if (this.hooked || this.disposed) {
            return;
        }
        this.hooked = true;

        const isPickerActive = (): boolean => this.isPickerUnlockActive();
        const isDisplayActive = (): boolean => this.isDisplayUnlockActive();
        const getStore = (): QQFaceStoreLike | null => this.qqFaceStore;

        const applyFallbackToReactionVm = (
            vm: ReactionItemVmLike,
            propReactionData?: unknown,
        ): void => {
            if (!isDisplayActive()) {
                return;
            }
            const reactionData = propReactionData ?? vm.reactionData;
            if (!reactionData || typeof reactionData !== "object") {
                return;
            }
            const currentData = vm.qqfaceData;
            if (currentData && typeof currentData.path === "string" && currentData.path) {
                return;
            }
            const fallback = buildFallbackReactionData(
                Reflect.get(reactionData, "emojiId"),
                Reflect.get(reactionData, "emojiType"),
                getStore(),
            );
            if (fallback) {
                try {
                    vm.qqfaceData = fallback;
                }
                catch {}
            }
        };

        this.cleanups.push(
            installJsHook<unknown, [string], boolean>(
                IS_POSITIVE_STICKER_QUERY,
                function (orig, stickerId) {
                    if (isPickerActive() || isDisplayActive()) {
                        return true;
                    }
                    return orig.call(this, stickerId);
                },
            ),
            installJsHook<unknown, [string, number], FallbackReactionFaceData | null>(
                GET_REACTION_BY_ID_QUERY,
                function (orig, emojiId, emojiType) {
                    const found = orig.call(this, emojiId, emojiType);
                    if (found || !isDisplayActive()) {
                        return found;
                    }
                    return buildFallbackReactionData(emojiId, emojiType, getStore());
                },
            ),
            installJsHook<unknown, [unknown], unknown>(
                EMOJI_REPLY_GRAY_TIP_10382_QUERY,
                function (orig, xmlElement) {
                    return fillEmojiReplyGrayTipScheme(
                        orig.call(this, xmlElement),
                        xmlElement,
                        isDisplayActive,
                        getStore,
                    );
                },
            ),
            installJsHook<
                QQFaceStoreLike,
                [],
                { qqface: QQFaceItemLike[]; emoji: QQFaceItemLike[] }
            >(
                POSITIVE_FACES_GETTER_QUERY,
                function (orig) {
                    if (!isPickerActive()) {
                        return orig.call(this);
                    }

                    const emojiStore = this.emojiStore;
                    const qqMap = emojiStore?.qqEmojiMap ?? this.dataMap ?? {};
                    const stdMap = emojiStore?.stdEmojiMap ?? this.mapperQQEmoji ?? {};

                    const seenFaceIds = new Set<string>();
                    const rawQqFaces: QQFaceItemLike[] = [];
                    for (const id of emojiStore?.sequence?.faceIds ?? []) {
                        const item = qqMap[id];
                        if (item && !seenFaceIds.has(id)) {
                            seenFaceIds.add(id);
                            rawQqFaces.push(item);
                        }
                    }
                    for (const item of Object.values(qqMap)) {
                        if (item?.id && !seenFaceIds.has(item.id)) {
                            seenFaceIds.add(item.id);
                            rawQqFaces.push(item);
                        }
                    }

                    const seenEmojiCids = new Set<string>();
                    const rawEmojis: QQFaceItemLike[] = [];
                    for (const id of emojiStore?.sequence?.emojiIds ?? []) {
                        const item = stdMap[id];
                        const dedupe = item?.cid || item?.id;
                        if (item && dedupe && !seenEmojiCids.has(dedupe)) {
                            seenEmojiCids.add(dedupe);
                            rawEmojis.push(item);
                        }
                    }
                    for (const item of Object.values(stdMap)) {
                        const dedupe = item?.cid || item?.id;
                        if (item && dedupe && !seenEmojiCids.has(dedupe)) {
                            seenEmojiCids.add(dedupe);
                            rawEmojis.push(item);
                        }
                    }
                    for (const entry of CLASSIC_UNICODE_EMOJI_CATALOG) {
                        const cid = String(entry.qcid);
                        if (!seenEmojiCids.has(cid)) {
                            seenEmojiCids.add(cid);
                            rawEmojis.push({
                                id: entry.id,
                                cid,
                                name: entry.describe.replace(/^\/+/, ""),
                                type: 2,
                                path: "",
                                needHide: false,
                            });
                        }
                    }

                    const qqface: QQFaceItemLike[] = [];
                    for (const item of rawQqFaces) {
                        if (item.animationStickerType === 3) {
                            continue;
                        }
                        const imgPath = item.staticPath || item.path;
                        if (!imgPath) {
                            continue;
                        }
                        qqface.push(
                            item.needHide || !item.staticPath
                                ? { ...item, needHide: false, staticPath: imgPath }
                                : item,
                        );
                    }

                    const emoji = rawEmojis.map(item =>
                        item.needHide
                            ? { ...item, needHide: false }
                            : item,
                    );

                    return { qqface, emoji };
                },
            ),
            installJsHook<StickerPanelInstanceLike, [], QQFaceItemLike[]>(
                PANEL_STICKERS_GETTER_QUERY,
                function (orig) {
                    if (!isPickerActive()) {
                        return orig.call(this);
                    }
                    return Array.isArray(this.stickers)
                        ? this.stickers.filter(item => Boolean(item?.staticPath || item?.path))
                        : [];
                },
            ),
            installJsHook<StickerPanelInstanceLike, [], QQFaceItemLike[]>(
                PANEL_EMOJIS_GETTER_QUERY,
                function (orig) {
                    if (!isPickerActive()) {
                        return orig.call(this);
                    }
                    return Array.isArray(this.emojis)
                        ? this.emojis
                        : [];
                },
            ),
            installJsHook<StickerPanelInstanceLike, [], QQFaceItemLike[]>(
                RECENT_STICKERS_GETTER_QUERY,
                function (orig) {
                    const base = orig.call(this);
                    if (!isPickerActive() || !Array.isArray(this.recentStickerList)) {
                        return base;
                    }
                    const isQuickBar
                        = this.rootMenuWidth !== undefined
                            || typeof this.updateRecentStickers === "function";
                    const pool = [
                        ...(Array.isArray(this.stickers)
                            ? this.stickers
                            : []),
                        ...(Array.isArray(this.emojis)
                            ? this.emojis
                            : []),
                    ];
                    const out: QQFaceItemLike[] = [];
                    const seen = new Set<string>();
                    for (const recent of this.recentStickerList) {
                        const id = String(recent?.emojiId ?? "").trim();
                        if (!id) {
                            continue;
                        }
                        const eType = Number(recent?.emojiType ?? 0);
                        const key = `${eType}:${id}`;
                        if (seen.has(key)) {
                            continue;
                        }
                        const hit = pool.find(item =>
                            eType === 1
                                ? item.type === 1 && item.id === id
                                : item.type === 2 && (item.cid === id || item.id === id),
                        );
                        if (hit) {
                            seen.add(key);
                            out.push(hit);
                        }
                        else if (eType === 2) {
                            const resolved = resolveUnicodeEmojiInfo(id, getStore());
                            if (resolved) {
                                seen.add(key);
                                out.push({
                                    id: resolved.char,
                                    cid: id,
                                    name: resolved.name,
                                    type: 2,
                                    needHide: false,
                                });
                            }
                        }
                        if (isQuickBar && out.length >= QUICK_REACTION_BAR_LIMIT) {
                            break;
                        }
                    }
                    return out;
                },
            ),
            vue.onComponent(
                {
                    props: ["reactionData"],
                },
                {
                    beforeRender: (inst: CloverVueInstance) => {
                        const vm = inst.proxy as ReactionItemVmLike | null;
                        if (vm) {
                            applyFallbackToReactionVm(vm, inst.props.reactionData);
                        }
                    },
                },
            ),
            stores.onReady<QQFaceStoreLike>(
                {
                    props: ["positiveFaces", "mapperQQEmojiId"],
                },
                store => {
                    this.qqFaceStore = store;
                },
            ),
        );

        rendererLog.info("[ReactionEmojis] Installed hooks");
    }

    init(config: CloverUtilsConfig): void {
        this.disposed = false;
        this.config = { ...config.reactionEmojis };
        this.installHooks();
    }

    onConfigChange(next: CloverUtilsConfig): void {
        this.config = { ...next.reactionEmojis };
        vue.forceUpdate({
            props: ["reactionData"],
        });
        vue.forceUpdate({
            props: ["msgElement"],
        });
    }

    dispose(): void {
        this.disposed = true;
        this.config = { enabled: false, unlockDisplay: false, unlockPicker: false };
        for (const off of this.cleanups.splice(0).toReversed()) {
            off();
        }
        this.hooked = false;
    }

    private isDisplayUnlockActive(): boolean {
        return !this.disposed && this.config.enabled && this.config.unlockDisplay;
    }

    private isPickerUnlockActive(): boolean {
        return !this.disposed && this.config.enabled && this.config.unlockPicker;
    }
}
