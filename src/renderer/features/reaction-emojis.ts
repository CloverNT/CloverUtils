import type { Cleanup, CloverVueInstance } from "clover:renderer";
import type { CloverUtilsConfig, ReactionEmojisConfig } from "../../shared";
import type { RendererFeature } from "./types";

import { stores, vue, webpack } from "clover:renderer";
import { DEFAULT_CONFIG } from "../../shared";
import { rendererLog } from "../bridge-client";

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
    faceList?: {
        qqface?: QQFaceItemLike[];
        emoji?: QQFaceItemLike[];
    };
    emojiStore?: {
        sequence?: {
            faceIds?: string[];
            emojiIds?: string[];
        };
        qqEmojiMap?: Record<string, QQFaceItemLike>;
        stdEmojiMap?: Record<string, QQFaceItemLike>;
    };
    getQQFace?: (id: string) => QQFaceItemLike | null;
    getQQEmojiByCid?: (cid: string) => QQFaceItemLike | null;
}

interface ReactionDataLike {
    emojiId?: string;
    emojiType?: string | number;
}

interface FallbackReactionFaceData {
    id: string;
    label: string;
    path: string;
    type: 1 | 2;
}

interface StickerPanelInstanceLike {
    stickers?: QQFaceItemLike[];
}

interface StickerPanelOptionsLike {
    computed?: {
        panelStickers?:
      | ((this: StickerPanelInstanceLike) => QQFaceItemLike[])
      | {
          get?: (this: StickerPanelInstanceLike) => QQFaceItemLike[];
          set?: (val: unknown) => void;
      };
        panelEmojis?: unknown;
    };
    methods?: {
        toggleStickerPanel?: unknown;
    };
}

function isStickerPanelOptions(val: unknown): val is StickerPanelOptionsLike {
    if (!val || typeof val !== "object")
        return false;
    const candidate = val as StickerPanelOptionsLike;
    return Boolean(
        candidate.computed
        && typeof candidate.computed === "object"
        && "panelStickers" in candidate.computed
        && candidate.methods
        && typeof candidate.methods === "object"
        && "toggleStickerPanel" in candidate.methods,
    );
}

function isValidUnicodeCodePoint(cp: number): boolean {
    return (
        Number.isInteger(cp)
        && cp >= 0x20
        && cp <= 0x10FFFF
        && !(cp >= 0xD800 && cp <= 0xDFFF)
    );
}

function decodeReactionUnicodeEmoji(emojiId = ""): string {
    const trimmed = String(emojiId).trim();
    if (!trimmed)
        return "";

    if (/^\d+$/.test(trimmed)) {
        const cp = Number(trimmed);
        if (!isValidUnicodeCodePoint(cp))
            return "";
        const ch = String.fromCodePoint(cp);
        if (cp >= 0x2600 && cp <= 0x27BF) {
            return `${ch}\uFE0F`;
        }
        return ch;
    }

    if (/^\d+(?:-\d+)+$/.test(trimmed)) {
        const cps = trimmed.split("-").map(p => Number(p));
        if (cps.every(isValidUnicodeCodePoint)) {
            return String.fromCodePoint(...cps);
        }
        return "";
    }

    if (
        /[a-f]/i.test(trimmed)
        && /^[0-9a-f]{4,6}(?:-[0-9a-f]{2,6})*$/i.test(trimmed)
    ) {
        const cps = trimmed.split("-").map(p => Number.parseInt(p, 16));
        if (cps.every(isValidUnicodeCodePoint)) {
            return String.fromCodePoint(...cps);
        }
        return "";
    }

    if ([...trimmed].some(ch => (ch.codePointAt(0) ?? 0) > 0x7F)) {
        return trimmed;
    }

    return "";
}

function toAppImgUrl(localPath: string): string {
    if (!localPath)
        return "";
    if (/^(?:app|appimg|data|https?):/i.test(localPath))
        return localPath;
    return encodeURI(`appimg://${localPath.replaceAll("\\", "/")}`);
}

function stripLeadingSlash(name = ""): string {
    return name.replace(/^\/+/, "");
}

function buildFallbackReactionData(
    emojiId: unknown,
    emojiType: unknown,
    store: QQFaceStoreLike | null,
): FallbackReactionFaceData | null {
    const id = String(emojiId ?? "").trim();
    if (!id)
        return null;

    const numericType
        = typeof emojiType === "number"
            ? emojiType
            : Number.parseInt(String(emojiType ?? ""), 10);

    if (numericType === 2) {
        if (store) {
            const mapped
                = store.getQQEmojiByCid?.(id)
                    ?? (store.mapperQQEmojiId?.[id]
                        ? store.mapperQQEmoji?.[store.mapperQQEmojiId[id]]
                        : null);
            if (mapped?.id) {
                const labelName = stripLeadingSlash(mapped.name) || mapped.id;
                return {
                    id,
                    label: `[${labelName}]`,
                    path: mapped.id,
                    type: 2,
                };
            }
        }

        const decoded = decodeReactionUnicodeEmoji(id);
        if (decoded) {
            return {
                id,
                label: `[${decoded}]`,
                path: decoded,
                type: 2,
            };
        }

        return null;
    }

    if (numericType === 1) {
        const face = store?.getQQFace?.(id) ?? store?.dataMap?.[id] ?? null;
        if (face) {
            const rawPath = face.path || face.staticPath || "";
            const resolvedPath = rawPath
                ? toAppImgUrl(rawPath)
                : id;
            const labelName = stripLeadingSlash(face.name) || "表情";
            return {
                id,
                label: `[${labelName}]`,
                path: resolvedPath,
                type: 1,
            };
        }
        return {
            id,
            label: `[表情 ${id}]`,
            path: id,
            type: 1,
        };
    }

    return null;
}

export class ReactionEmojisFeature implements RendererFeature {
    readonly id = "reaction-emojis";

    private config: ReactionEmojisConfig = { ...DEFAULT_CONFIG.reactionEmojis };
    private hooked = false;
    private disposed = false;

    private qqFaceStore: QQFaceStoreLike | null = null;
    private readonly cleanups: Cleanup[] = [];

    installHooks(): void {
        if (this.hooked || this.disposed)
            return;
        this.hooked = true;

        const isPickerActive = (): boolean => this.isPickerUnlockActive();

        this.cleanups.push(
            webpack.patchExport(
                {
                    where: exportsObj =>
                        "getReactionById" in exportsObj && "EmojiMapTypeEnum" in exportsObj,
                },
                (val, { key }) => {
                    if (key !== "getReactionById" || typeof val !== "function") {
                        return;
                    }
                    const origFn = val as (
                        emojiId: string,
                        emojiType: number,
                    ) => FallbackReactionFaceData | null;
                    return (
                        emojiId: string,
                        emojiType: number,
                    ): FallbackReactionFaceData | null => {
                        const found = origFn(emojiId, emojiType);
                        if (found || !this.isDisplayUnlockActive()) {
                            return found;
                        }
                        return buildFallbackReactionData(
                            emojiId,
                            emojiType,
                            this.qqFaceStore,
                        );
                    };
                },
            ),
            webpack.patchProto<unknown, [string], boolean>(
                {
                    proto: ["isPositiveSticker", "isEmoji"],
                },
                "isPositiveSticker",
                orig =>
                    function (this: unknown, id: string): boolean {
                        if (isPickerActive()) {
                            return true;
                        }
                        return orig.call(this, id);
                    },
            ),
            webpack.onLoad(
                {
                    props: ["computed", "methods"],
                    where: exportsObj =>
                        isStickerPanelOptions(exportsObj)
                        || Object.values(exportsObj).some(isStickerPanelOptions),
                },
                mod => {
                    const targets: StickerPanelOptionsLike[] = [];
                    if (isStickerPanelOptions(mod.exports)) {
                        targets.push(mod.exports);
                    }
                    for (const val of Object.values(mod.exports)) {
                        if (isStickerPanelOptions(val) && !targets.includes(val)) {
                            targets.push(val);
                        }
                    }

                    const restores: Cleanup[] = [];
                    for (const comp of targets) {
                        const computedBag = comp.computed;
                        const entry = computedBag?.panelStickers;
                        if (!computedBag || !entry)
                            continue;

                        if (typeof entry === "function") {
                            const origFn = entry;
                            const wrapped = function (
                                this: StickerPanelInstanceLike,
                            ): QQFaceItemLike[] {
                                if (!isPickerActive()) {
                                    return origFn.call(this);
                                }
                                return Array.isArray(this.stickers)
                                    ? this.stickers.filter(item => !item.needHide)
                                    : [];
                            };
                            computedBag.panelStickers = wrapped;
                            restores.push(() => {
                                if (computedBag.panelStickers === wrapped) {
                                    computedBag.panelStickers = origFn;
                                }
                            });
                        }
                        else if (
                            typeof entry === "object"
                            && typeof entry.get === "function"
                        ) {
                            const origGet = entry.get;
                            const wrappedGet = function (
                                this: StickerPanelInstanceLike,
                            ): QQFaceItemLike[] {
                                if (!isPickerActive()) {
                                    return origGet.call(this);
                                }
                                return Array.isArray(this.stickers)
                                    ? this.stickers.filter(item => !item.needHide)
                                    : [];
                            };
                            entry.get = wrappedGet;
                            restores.push(() => {
                                if (entry.get === wrappedGet) {
                                    entry.get = origGet;
                                }
                            });
                        }
                    }

                    return () => {
                        for (const off of restores.toReversed()) {
                            off();
                        }
                    };
                },
            ),
            stores.onReady<QQFaceStoreLike>(
                {
                    props: ["positiveFaces", "mapperQQEmojiId"],
                },
                store => {
                    this.qqFaceStore = store;
                    const ownDesc = Object.getOwnPropertyDescriptor(
                        store,
                        "positiveFaces",
                    );
                    const origGetter = ownDesc
                        ? (
                                ownDesc as {
                                    get?: (this: QQFaceStoreLike) => {
                                        qqface: QQFaceItemLike[];
                                        emoji: QQFaceItemLike[];
                                    };
                                }
                            ).get
                        : undefined;
                    if (
                        !ownDesc
                        || !ownDesc.configurable
                        || typeof origGetter !== "function"
                    ) {
                        return;
                    }
                    if (
                        (origGetter as { __cloverUtilsPositiveFaces?: boolean })
                            .__cloverUtilsPositiveFaces
                    ) {
                        return;
                    }

                    const patchedGet = function (this: QQFaceStoreLike) {
                        if (!isPickerActive()) {
                            return origGetter.call(this);
                        }

                        const emojiStore = this.emojiStore;
                        const rawQqFaces: QQFaceItemLike[]
                            = emojiStore?.sequence?.faceIds && emojiStore.qqEmojiMap
                                ? emojiStore.sequence.faceIds
                                        .map(id => emojiStore.qqEmojiMap?.[id])
                                        .filter((item): item is QQFaceItemLike => Boolean(item))
                                : (this.faceList?.qqface ?? []);

                        const rawEmojis: QQFaceItemLike[]
                            = emojiStore?.sequence?.emojiIds && emojiStore.stdEmojiMap
                                ? emojiStore.sequence.emojiIds
                                        .map(id => emojiStore.stdEmojiMap?.[id])
                                        .filter((item): item is QQFaceItemLike => Boolean(item))
                                : (this.faceList?.emoji ?? []);

                        const qqface: QQFaceItemLike[] = [];
                        for (const item of rawQqFaces) {
                            const imgPath = item.staticPath || item.path;
                            if (!imgPath)
                                continue;
                            if (item.needHide || !item.staticPath) {
                                qqface.push({ ...item, needHide: false, staticPath: imgPath });
                            }
                            else {
                                qqface.push(item);
                            }
                        }

                        const emoji: QQFaceItemLike[] = [];
                        for (const item of rawEmojis) {
                            if (item.needHide) {
                                emoji.push({ ...item, needHide: false });
                            }
                            else {
                                emoji.push(item);
                            }
                        }

                        return { qqface, emoji };
                    };
                    (
                        patchedGet as { __cloverUtilsPositiveFaces?: boolean }
                    ).__cloverUtilsPositiveFaces = true;

                    Object.defineProperty(store, "positiveFaces", {
                        ...ownDesc,
                        get: patchedGet,
                    });
                    return () => {
                        const curDesc = Object.getOwnPropertyDescriptor(
                            store,
                            "positiveFaces",
                        );
                        const curGetter = curDesc
                            ? (curDesc as { get?: unknown }).get
                            : undefined;
                        if (curGetter === patchedGet) {
                            Object.defineProperty(store, "positiveFaces", ownDesc);
                        }
                    };
                },
            ),
        );

        const ensureReactionItemData = (inst: CloverVueInstance): void => {
            if (!this.isDisplayUnlockActive())
                return;
            const vm = inst.proxy;
            if (!vm || vm.qqfaceData)
                return;
            const reactionData = (inst.props.reactionData ?? vm.reactionData) as
                | ReactionDataLike
                | undefined;
            if (!reactionData)
                return;
            const rawTarget
                = inst.setupState && "qqfaceData" in inst.setupState
                    ? inst.setupState
                    : vm;
            const desc = Object.getOwnPropertyDescriptor(rawTarget, "qqfaceData");
            if (desc && !desc.writable && !desc.set)
                return;
            const fallback = buildFallbackReactionData(
                reactionData.emojiId,
                reactionData.emojiType,
                this.qqFaceStore,
            );
            if (fallback) {
                try {
                    vm.qqfaceData = fallback;
                }
                catch {}
            }
        };

        this.cleanups.push(
            vue.onComponent(
                {
                    props: ["reactionData"],
                },
                {
                    created: ensureReactionItemData,
                    mounted: ensureReactionItemData,
                },
            ),
        );

        rendererLog.info("[ReactionEmojis] Installed hooks");
    }

    init(config: CloverUtilsConfig): void {
        this.config = { ...config.reactionEmojis };
        this.installHooks();
    }

    onConfigChange(next: CloverUtilsConfig): void {
        this.config = { ...next.reactionEmojis };
        vue.forceUpdate({
            props: ["reactionData"],
        });
    }

    dispose(): void {
        this.disposed = true;
        this.config = { enabled: false, unlockDisplay: false, unlockPicker: false };
        for (const off of this.cleanups.splice(0).toReversed()) {
            off();
        }
    }

    private isDisplayUnlockActive(): boolean {
        return !this.disposed && this.config.enabled && this.config.unlockDisplay;
    }

    private isPickerUnlockActive(): boolean {
        return !this.disposed && this.config.enabled && this.config.unlockPicker;
    }
}
