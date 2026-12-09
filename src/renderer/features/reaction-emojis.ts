import type { Cleanup, CloverVueInstance } from "clover:renderer";

import type { CloverUtilsConfig, ReactionEmojisConfig } from "../../shared";
import type { RendererFeature } from "./types";
import {

    stores,
    vue,
    webpack,
} from "clover:renderer";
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

interface StaticEmojiEntry {
    QSid: string;
    QCid?: string;
    QDes: string;
    [key: string]: unknown;
}

function isValidUnicodeCodePoint(cp: number): boolean {
    return Number.isInteger(cp) && cp >= 0x20 && cp <= 0x10FFFF && !(cp >= 0xD800 && cp <= 0xDFFF);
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

    if (/[a-f]/i.test(trimmed) && /^[0-9a-f]{4,6}(?:-[0-9a-f]{2,6})*$/i.test(trimmed)) {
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

function stripLeadingSlash(name = ""): string {
    return name.replace(/^\/+/, "");
}

function buildFallbackReactionData(
    emojiId: unknown,
    emojiType: unknown,
    store: QQFaceStoreLike | null,
    toUrl?: (localPath: string) => string,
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
            const resolvedPath = rawPath && toUrl
                ? toUrl(rawPath)
                : rawPath || id;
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

    private pathToUrlFn: ((localPath: string) => string) | null = null;
    private readonly cleanups: Cleanup[] = [];
    private readonly blacklistSets: Array<{ set: Set<string>; snapshot: string[] }> = [];
    private readonly blacklistArrays: Array<{ arr: string[]; snapshot: string[] }> = [];

    installHooks(): void {
        if (this.hooked || this.disposed)
            return;
        this.hooked = true;

        this.cleanups.push(
            webpack.patchExport(
                {
                    label: "reaction-static-emoji-lookup",
                    code: ["QCid", "QSid", "128522"],
                },
                val => {
                    if (typeof val !== "function")
                        return;
                    const origLookup = val as (id: string) => StaticEmojiEntry | undefined;

                    let isCidLookup = false;
                    let isSidLookup = false;
                    try {
                        isCidLookup = Boolean(origLookup("128522"));
                        if (!isCidLookup) {
                            isSidLookup = Boolean(origLookup("14") ?? origLookup("1"));
                        }
                    }
                    catch {
                        return;
                    }

                    if (isCidLookup) {
                        return (cid: string): StaticEmojiEntry | undefined => {
                            const found = origLookup(cid);
                            if (found || !this.isDisplayUnlockActive()) {
                                return found;
                            }
                            const fallback = buildFallbackReactionData(
                                cid,
                                2,
                                this.getQQFaceStore(),
                                this.getPathToUrl(),
                            );
                            if (!fallback)
                                return found;
                            return {
                                QSid: fallback.path,
                                QCid: String(cid),
                                QDes: `/${fallback.label.replaceAll(/^\[|\]$/g, "")}`,
                            };
                        };
                    }

                    if (isSidLookup) {
                        return (sid: string): StaticEmojiEntry | undefined => {
                            const found = origLookup(sid);
                            if (found || !this.isDisplayUnlockActive()) {
                                return found;
                            }
                            const store = this.getQQFaceStore();
                            const face = store?.getQQFace?.(String(sid)) ?? store?.dataMap?.[String(sid)];
                            if (!face)
                                return found;
                            return {
                                QSid: String(face.id ?? sid),
                                QDes: `/${stripLeadingSlash(face.name) || "表情"}`,
                            };
                        };
                    }
                },
            ),
        );

        this.cleanups.push(
            webpack.patchExport(
                {
                    label: "guild-reaction-lookup",
                    code: ["getReactionById", "EmojiMapTypeEnum"],
                },
                (val, { key }) => {
                    if (key !== "getReactionById" || typeof val !== "function") {
                        return;
                    }
                    const origFn = val as (
                        emojiId: string,
                        emojiType: number,
                    ) => FallbackReactionFaceData | null;
                    return (emojiId: string, emojiType: number): FallbackReactionFaceData | null => {
                        const found = origFn(emojiId, emojiType);
                        if (found || !this.isDisplayUnlockActive()) {
                            return found;
                        }
                        return buildFallbackReactionData(
                            emojiId,
                            emojiType,
                            this.getQQFaceStore(),
                            this.getPathToUrl(),
                        );
                    };
                },
            ),
        );

        this.cleanups.push(
            webpack.onLoad(
                {
                    label: "reaction-picker-blacklist",
                    code: ["\"128525\"", "\"128169\"", "\"358\""],
                },
                mod => {
                    for (const exported of Object.values(mod.exports)) {
                        if (exported instanceof Set && exported.size > 0) {
                            const strSet = exported as Set<string>;
                            if (
                                (strSet.has("128525") || strSet.has("128169") || strSet.has("1"))
                                && !this.blacklistSets.some(item => item.set === strSet)
                            ) {
                                this.blacklistSets.push({
                                    set: strSet,
                                    snapshot: Array.from(strSet),
                                });
                            }
                        }
                        else if (
                            Array.isArray(exported)
                            && exported.includes("358")
                            && !this.blacklistArrays.some(item => item.arr === exported)
                        ) {
                            const strArr = exported as string[];
                            this.blacklistArrays.push({
                                arr: strArr,
                                snapshot: [...strArr],
                            });
                        }
                    }
                    this.applyBlacklistState();
                },
            ),
        );

        const isPickerActive = (): boolean => this.isPickerUnlockActive();

        this.cleanups.push(
            webpack.patchProto<unknown, [string], boolean>(
                {
                    label: "reaction-positive-sticker",
                    proto: ["isPositiveSticker", "isEmoji"],
                },
                "isPositiveSticker",
                orig => function (this: unknown, id: string): boolean {
                    if (isPickerActive()) {
                        return true;
                    }
                    return orig.call(this, id);
                },
            ),
        );

        const buildPatchedPositiveFacesGetter = (
            origGet: (this: QQFaceStoreLike) => { qqface: QQFaceItemLike[]; emoji: QQFaceItemLike[] },
        ) => {
            const wrapped = function (this: QQFaceStoreLike) {
                if (!isPickerActive()) {
                    return origGet.call(this);
                }

                const emojiStore = this.emojiStore;
                const rawQqFaces: QQFaceItemLike[]
                    = emojiStore?.sequence?.faceIds && emojiStore.qqEmojiMap
                        ? emojiStore.sequence.faceIds
                                .map(id => emojiStore.qqEmojiMap?.[id])
                                .filter((item): item is QQFaceItemLike => Boolean(item))
                        : this.faceList?.qqface ?? [];

                const rawEmojis: QQFaceItemLike[]
                    = emojiStore?.sequence?.emojiIds && emojiStore.stdEmojiMap
                        ? emojiStore.sequence.emojiIds
                                .map(id => emojiStore.stdEmojiMap?.[id])
                                .filter((item): item is QQFaceItemLike => Boolean(item))
                        : this.faceList?.emoji ?? [];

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
            (wrapped as { __cloverUtilsPositiveFaces?: boolean }).__cloverUtilsPositiveFaces = true;
            return wrapped;
        };

        this.cleanups.push(
            webpack.patchProto<QQFaceStoreLike, [], { qqface: QQFaceItemLike[]; emoji: QQFaceItemLike[] }>(
                {
                    label: "reaction-positive-faces-proto",
                    code: ["positiveFaces", "mapperQQEmojiId"],
                },
                "positiveFaces",
                {
                    get: buildPatchedPositiveFacesGetter,
                },
            ),
            stores.onReady<QQFaceStoreLike>(
                {
                    props: ["positiveFaces", "mapperQQEmojiId"],
                },
                store => {
                    const ownDesc = Object.getOwnPropertyDescriptor(store, "positiveFaces");
                    const origGetter = ownDesc
                        ? (ownDesc as { get?: (this: QQFaceStoreLike) => { qqface: QQFaceItemLike[]; emoji: QQFaceItemLike[] } }).get
                        : undefined;
                    if (!ownDesc || !ownDesc.configurable || typeof origGetter !== "function") {
                        return;
                    }
                    if ((origGetter as { __cloverUtilsPositiveFaces?: boolean }).__cloverUtilsPositiveFaces) {
                        return;
                    }
                    const patchedGet = buildPatchedPositiveFacesGetter(origGetter);
                    Object.defineProperty(store, "positiveFaces", {
                        ...ownDesc,
                        get: patchedGet,
                    });
                    return () => {
                        const curDesc = Object.getOwnPropertyDescriptor(store, "positiveFaces");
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
            const fallback = buildFallbackReactionData(
                reactionData.emojiId,
                reactionData.emojiType,
                this.getQQFaceStore(),
                this.getPathToUrl(),
            );
            if (fallback) {
                vm.qqfaceData = fallback;
            }
        };

        this.cleanups.push(
            vue.onComponent(
                {
                    props: ["reactionData"],
                },
                {
                    created: ensureReactionItemData,
                    beforeRender: ensureReactionItemData,
                },
            ),
        );

        rendererLog.info("[ReactionEmojis] Installed cross-version CloverCore hooks");
    }

    init(config: CloverUtilsConfig): void {
        this.config = { ...config.reactionEmojis };
        this.installHooks();
        this.applyBlacklistState();
    }

    onConfigChange(next: CloverUtilsConfig): void {
        this.config = { ...next.reactionEmojis };
        this.applyBlacklistState();
        vue.forceUpdate({
            props: ["reactionData"],
        });
    }

    dispose(): void {
        this.disposed = true;
        this.config = { enabled: false, unlockDisplay: false, unlockPicker: false };
        this.applyBlacklistState();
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

    private getQQFaceStore(): QQFaceStoreLike | null {
        return (
            stores.get<QQFaceStoreLike>({
                props: ["mapperQQEmojiId"],
            })
            ?? stores.get<QQFaceStoreLike>("QQFaceStore")
            ?? null
        );
    }

    private getPathToUrl(): ((localPath: string) => string) | undefined {
        if (this.pathToUrlFn) {
            return this.pathToUrlFn;
        }
        const found = webpack.find<(localPath: string) => string>(
            val => typeof val === "function"
                && val.length <= 2
                && Function.prototype.toString.call(val).includes("appimg://"),
        );
        if (found) {
            this.pathToUrlFn = found;
        }
        return this.pathToUrlFn ?? undefined;
    }

    private applyBlacklistState(): void {
        if (this.isPickerUnlockActive()) {
            for (const { set } of this.blacklistSets) {
                set.clear();
            }
            for (const { arr } of this.blacklistArrays) {
                arr.splice(0, arr.length);
            }
        }
        else {
            for (const { set, snapshot } of this.blacklistSets) {
                set.clear();
                for (const id of snapshot) {
                    set.add(id);
                }
            }
            for (const { arr, snapshot } of this.blacklistArrays) {
                arr.splice(0, arr.length, ...snapshot);
            }
        }
    }
}
