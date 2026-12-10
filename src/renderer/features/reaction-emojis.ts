import type { Cleanup, CloverVueInstance } from "clover:renderer";
import type { CloverUtilsConfig, ReactionEmojisConfig } from "../../shared";
import type { RendererFeature } from "./types";

import { stores, vue, webpack } from "clover:renderer";
import { CLASSIC_UNICODE_EMOJI_CATALOG, DEFAULT_CONFIG, toAppImgUrl } from "../../shared";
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
}

type ComputedPropDef<TInst, TRet>
    = | ((this: TInst) => TRet)
        | {
            get?: (this: TInst) => TRet;
            set?: (val: unknown) => void;
        };

interface VueOptionsLike {
    computed?: Record<string, unknown>;
    methods?: Record<string, unknown>;
    props?: Record<string, unknown>;
    components?: Record<string, unknown>;
    created?: (...args: unknown[]) => unknown;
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

const CLASSIC_UNICODE_BY_QCID = new Map<string, { char: string; name: string }>(
    CLASSIC_UNICODE_EMOJI_CATALOG.map(entry => [
        String(entry.qcid),
        {
            char: entry.id,
            name: entry.describe.replace(/^\/+/, ""),
        },
    ]),
);

function resolveVueComponentOptions(val: unknown): VueOptionsLike | null {
    if (!val) {
        return null;
    }
    if (typeof val === "function") {
        if ("__c" in val || "__o" in val) {
            const vccOpts = (val as { __vccOpts?: unknown }).__vccOpts;
            return vccOpts && typeof vccOpts === "object"
                ? (vccOpts)
                : null;
        }
        return null;
    }
    return typeof val === "object"
        ? (val)
        : null;
}

function resolveReactionPanelOrBarOptions(val: unknown): VueOptionsLike | null {
    const opts = resolveVueComponentOptions(val);
    if (!opts?.computed || typeof opts.computed !== "object") {
        return null;
    }
    if ("panelStickers" in opts.computed && "panelEmojis" in opts.computed) {
        return opts;
    }
    if (
        "recentStickers" in opts.computed
        && "isEmoji" in opts.computed
        && opts.methods
        && typeof opts.methods === "object"
        && "updateRecentStickers" in opts.methods
    ) {
        return opts;
    }
    return null;
}

function resolveXmlGrayTipOptions(val: unknown): VueOptionsLike | null {
    const opts = resolveVueComponentOptions(val);
    return opts?.computed
        && typeof opts.computed === "object"
        && "scheme" in opts.computed
        && "elementData" in opts.computed
        && opts.methods
        && typeof opts.methods === "object"
        && "getViewProfileStatus" in opts.methods
        ? opts
        : null;
}

function extractReactionItemOptions(
    val: unknown,
): (VueOptionsLike & { created: (...args: unknown[]) => unknown }) | null {
    const opts = resolveVueComponentOptions(val);
    const candidate = opts?.components?.ReactionItem
        ? resolveVueComponentOptions(opts.components.ReactionItem)
        : opts;
    return candidate
        && typeof candidate.created === "function"
        && candidate.props
        && typeof candidate.props === "object"
        && "reactionData" in candidate.props
        ? (candidate as VueOptionsLike & { created: (...args: unknown[]) => unknown })
        : null;
}

function onMatchingVueOptions<TTarget extends object>(
    resolveTarget: (val: unknown) => TTarget | null,
    patchTarget: (target: TTarget) => Cleanup | null,
): Cleanup {
    const patched = new WeakSet<object>();
    return webpack.onLoad(
        {
            where: exportsObj =>
                resolveTarget(exportsObj) !== null
                || Object.values(exportsObj).some(entry => resolveTarget(entry) !== null),
        },
        mod => {
            const restores: Cleanup[] = [];
            for (const candidate of [
                mod.exports,
                ...Object.values(mod.exports),
            ]) {
                const target = resolveTarget(candidate);
                if (!target || patched.has(target)) {
                    continue;
                }
                patched.add(target);
                const off = patchTarget(target);
                if (off) {
                    restores.push(() => {
                        patched.delete(target);
                        off();
                    });
                }
            }
            return () => {
                for (const off of restores.toReversed()) {
                    off();
                }
            };
        },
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
    if (String(Reflect.get(xmlElement, "templId") ?? "") !== "10382") {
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

function findPropertyOwnerAndDescriptor(
    obj: object,
    prop: string,
): { owner: object; desc: PropertyDescriptor } | null {
    let cur: object | null = obj;
    while (cur && cur !== Object.prototype) {
        const desc = Object.getOwnPropertyDescriptor(cur, prop);
        if (desc) {
            return { owner: cur, desc };
        }
        cur = Object.getPrototypeOf(cur) as object | null;
    }
    return null;
}

function wrapComputedProperty<TInst, TRet>(
    computedBag: Record<string, unknown>,
    propName: string,
    createReplacement: (origGetter: (this: TInst) => TRet) => (this: TInst) => TRet,
): Cleanup | null {
    const entry = computedBag[propName] as ComputedPropDef<TInst, TRet> | undefined;
    if (!entry) {
        return null;
    }
    if (typeof entry === "function") {
        const origFn = entry;
        const wrapped = createReplacement(origFn);
        computedBag[propName] = wrapped;
        return () => {
            if (computedBag[propName] === wrapped) {
                computedBag[propName] = origFn;
            }
        };
    }
    if (typeof entry === "object" && typeof entry.get === "function") {
        const origGet = entry.get;
        const wrappedGet = createReplacement(origGet);
        entry.get = wrappedGet;
        return () => {
            if (entry.get === wrappedGet) {
                entry.get = origGet;
            }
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
                        if (found || !isDisplayActive()) {
                            return found;
                        }
                        return buildFallbackReactionData(emojiId, emojiType, getStore());
                    };
                },
            ),
            webpack.patchProto<unknown, unknown[], unknown>(
                {
                    proto: ["isPositiveSticker", "isEmoji"],
                },
                "isPositiveSticker",
                orig =>
                    function (this: unknown, ...args: unknown[]): unknown {
                        if (isPickerActive() || isDisplayActive()) {
                            return true;
                        }
                        return orig.apply(this, args);
                    },
            ),
            webpack.patchProto<object, [], unknown>(
                {
                    proto: ["getViewProfileStatus", "getModifyCardNamePermission"],
                },
                "scheme",
                {
                    get: origGet =>
                        function (this: object): unknown {
                            const propsObj: unknown = Reflect.get(this, "props");
                            const msgEl: unknown
                                = propsObj && typeof propsObj === "object"
                                    ? Reflect.get(propsObj, "msgElement")
                                    : undefined;
                            const grayEl: unknown
                                = msgEl && typeof msgEl === "object"
                                    ? Reflect.get(msgEl, "grayTipElement")
                                    : undefined;
                            const xmlEl: unknown
                                = grayEl && typeof grayEl === "object"
                                    ? Reflect.get(grayEl, "xmlElement")
                                    : undefined;
                            return fillEmojiReplyGrayTipScheme(
                                origGet.call(this),
                                xmlEl,
                                isDisplayActive,
                                getStore,
                            );
                        },
                },
            ),
            webpack.patchProto<unknown, unknown[], unknown>(
                {
                    props: ["getGrayTipContent", "getGrayTipReadonly", "xmlHandler"],
                },
                "xmlHandler",
                orig =>
                    function (this: unknown, ...args: unknown[]): unknown {
                        const firstArg = args[0];
                        const xmlEl: unknown
                            = firstArg && typeof firstArg === "object"
                                ? Reflect.get(firstArg, "xmlElement")
                                : undefined;
                        return fillEmojiReplyGrayTipScheme(
                            orig.apply(this, args),
                            xmlEl,
                            isDisplayActive,
                            getStore,
                        );
                    },
            ),
            onMatchingVueOptions(resolveXmlGrayTipOptions, comp => {
                if (!comp.computed) {
                    return null;
                }
                return wrapComputedProperty<{ elementData?: unknown }, unknown>(
                    comp.computed,
                    "scheme",
                    orig =>
                        function (this: { elementData?: unknown }): unknown {
                            return fillEmojiReplyGrayTipScheme(
                                orig.call(this),
                                this.elementData,
                                isDisplayActive,
                                getStore,
                            );
                        },
                );
            }),
            onMatchingVueOptions(resolveReactionPanelOrBarOptions, comp => {
                const computedBag = comp.computed;
                if (!computedBag) {
                    return null;
                }
                const restores: Cleanup[] = [];

                const offStickers = wrapComputedProperty<
                    StickerPanelInstanceLike,
                    QQFaceItemLike[]
                >(computedBag, "panelStickers", orig => {
                    return function (this: StickerPanelInstanceLike): QQFaceItemLike[] {
                        if (!isPickerActive()) {
                            return orig.call(this);
                        }
                        return Array.isArray(this.stickers)
                            ? this.stickers.filter(item => Boolean(item?.staticPath || item?.path))
                            : [];
                    };
                });
                if (offStickers) {
                    restores.push(offStickers);
                }

                const offEmojis = wrapComputedProperty<
                    StickerPanelInstanceLike,
                    QQFaceItemLike[]
                >(computedBag, "panelEmojis", orig => {
                    return function (this: StickerPanelInstanceLike): QQFaceItemLike[] {
                        if (!isPickerActive()) {
                            return orig.call(this);
                        }
                        return Array.isArray(this.emojis)
                            ? this.emojis
                            : [];
                    };
                });
                if (offEmojis) {
                    restores.push(offEmojis);
                }

                const offRecent = wrapComputedProperty<
                    StickerPanelInstanceLike,
                    QQFaceItemLike[]
                >(computedBag, "recentStickers", orig => {
                    return function (this: StickerPanelInstanceLike): QQFaceItemLike[] {
                        const base = orig.call(this);
                        if (!isPickerActive() || !Array.isArray(this.recentStickerList)) {
                            return base;
                        }
                        const pool = [
                            ...(Array.isArray(this.stickers)
                                ? this.stickers
                                : []),
                            ...(Array.isArray(this.emojis)
                                ? this.emojis
                                : []),
                        ];
                        const out: QQFaceItemLike[] = [];
                        for (const recent of this.recentStickerList) {
                            const id = String(recent?.emojiId ?? "").trim();
                            if (!id) {
                                continue;
                            }
                            const eType = Number(recent?.emojiType ?? 0);
                            const hit = pool.find(item =>
                                eType === 1
                                    ? item.type === 1 && item.id === id
                                    : item.type === 2 && (item.cid === id || item.id === id),
                            );
                            if (hit) {
                                out.push(hit);
                            }
                            else if (eType === 2) {
                                const resolved = resolveUnicodeEmojiInfo(id, getStore());
                                if (resolved) {
                                    out.push({
                                        id: resolved.char,
                                        cid: id,
                                        name: resolved.name,
                                        type: 2,
                                        needHide: false,
                                    });
                                }
                            }
                        }
                        return out;
                    };
                });
                if (offRecent) {
                    restores.push(offRecent);
                }

                return restores.length > 0
                    ? () => {
                            for (const off of restores.toReversed()) {
                                off();
                            }
                        }
                    : null;
            }),
            onMatchingVueOptions(extractReactionItemOptions, opts => {
                const origCreated = opts.created;
                const wrappedCreated = function (
                    this: ReactionItemVmLike,
                    ...args: unknown[]
                ): unknown {
                    const ret = origCreated.apply(this, args);
                    applyFallbackToReactionVm(this);
                    return ret;
                };
                opts.created = wrappedCreated;
                return () => {
                    if (opts.created === wrappedCreated) {
                        opts.created = origCreated;
                    }
                };
            }),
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
                    const found = findPropertyOwnerAndDescriptor(store, "positiveFaces");
                    if (!found || !found.desc.configurable) {
                        return;
                    }
                    const rawGetter: unknown = Reflect.get(found.desc, "get");
                    if (typeof rawGetter !== "function") {
                        return;
                    }
                    const origGetter = rawGetter as (this: QQFaceStoreLike) => {
                        qqface: QQFaceItemLike[];
                        emoji: QQFaceItemLike[];
                    };
                    if (
                        (origGetter as { __cloverUtilsPositiveFaces?: boolean })
                            .__cloverUtilsPositiveFaces
                    ) {
                        return;
                    }

                    const { owner, desc } = found;
                    const patchedGet = function (this: QQFaceStoreLike): {
                        qqface: QQFaceItemLike[];
                        emoji: QQFaceItemLike[];
                    } {
                        if (!isPickerActive()) {
                            return origGetter.call(this);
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
                    };
                    (
                        patchedGet as { __cloverUtilsPositiveFaces?: boolean }
                    ).__cloverUtilsPositiveFaces = true;

                    Object.defineProperty(owner, "positiveFaces", {
                        ...desc,
                        get: patchedGet,
                    });
                    return () => {
                        const curDesc = Object.getOwnPropertyDescriptor(
                            owner,
                            "positiveFaces",
                        );
                        const curGetter = curDesc
                            ? Reflect.get(curDesc, "get")
                            : undefined;
                        if (curGetter === patchedGet) {
                            Object.defineProperty(owner, "positiveFaces", desc);
                        }
                    };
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
