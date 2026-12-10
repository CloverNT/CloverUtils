import type {
    Cleanup,
    CloverStyleHandle,
    CloverVueInstance,
} from "clover:renderer";
import type {
    ChatInteractionConfig,
    CloverUtilsConfig,
    PokeStreamEvent,
} from "../../shared";
import type { ConfirmDialogMediaItem } from "../ui/confirm-dialog";
import type { RendererFeature } from "./types";

import { chat, dom, stores, ui, vue, webpack } from "clover:renderer";
import { DEFAULT_CONFIG, toAppImgUrl } from "../../shared";
import { cloverUtilsApi, rendererLog } from "../bridge-client";
import {
    disposeConfirmDialogHost,
    showConfirmDialog,
} from "../ui/confirm-dialog";

const STYLE_ID = "cloverutils-chat-interaction-styles";
const PLUS_ONE_ICON_NAME = "cu_plus_one";
const PLUS_ONE_SVG_KEY = "cu_plus_one_16";
const PLUS_ONE_ICON_SVG = "<svg viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><circle cx=\"8\" cy=\"8\" r=\"6\" stroke=\"currentColor\"/><path d=\"M4.95 8H7.65M6.3 6.65V9.35M9.4 6.75L10.55 5.75V10.25\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>";
const WINDOW_SHAKE_CONFIRM_MS = 3500;
const POKE_ANIMATION_DURATION_MS = 300;
const POKE_ELEMENT_COOLDOWN_MS = 750;
const LOCAL_POKE_ECHO_SUPPRESS_MS = 5000;
const CLICK_MEMORY_TTL_MS = 12_000;

const INTERACTION_CSS = `
.cu-shake-btn-armed {
    position: relative;
    border-radius: 6px;
    box-shadow: 0 0 0 1.5px #f59e0b !important;
    background: rgba(245, 158, 11, 0.14) !important;
    transition: box-shadow 0.15s ease, background-color 0.15s ease;
}

.message-container .avatar-span.cu-poke-tumbler-active {
    transform-origin: 50% 100%;
    will-change: transform;
}
`;

interface AuthStoreLike {
    uid?: string;
    uin?: string;
    authData?: {
        uid?: string;
        uin?: string;
    };
}

interface GroupStoreLike {
    isManager?: boolean;
}

interface AioStoreLike {
    curAioData?: {
        chatType?: number;
        header?: {
            uid?: string;
            uin?: string;
            peerName?: string;
        };
    };
}

interface MsgElementLike {
    elementId?: string;
    elementType?: number;
    textElement?: {
        content?: string;
        atType?: number;
        atUid?: string;
        atNtUid?: string;
    };
    picElement?: Record<string, unknown>;
    faceElement?: { faceText?: string; faceType?: number };
    replyElement?: { senderUid?: string; senderUidStr?: string };
    marketFaceElement?: {
        faceName?: string;
        emojiPackageId?: number;
        emojiId?: string;
        staticFacePath?: string;
        dynamicFacePath?: string;
    };
    pttElement?: Record<string, unknown>;
    videoElement?: Record<string, unknown>;
    fileElement?: {
        fileName?: string;
        filePath?: string;
        picThumbPath?: unknown;
    };
    arkElement?: Record<string, unknown>;
    multiForwardMsgElement?: Record<string, unknown>;
    [key: string]: unknown;
}

interface MsgRecordLike {
    msgId?: string;
    msgSeq?: string;
    msgRandom?: string;
    msgType?: number;
    sendStatus?: number;
    chatType?: number;
    peerUid?: string;
    peerUin?: string;
    peerName?: string;
    guildId?: string;
    senderUid?: string;
    senderUin?: string;
    sendMemberName?: string;
    sendNickName?: string;
    elements?: MsgElementLike[];
    __cloverRecalled?: unknown;
    [key: string]: unknown;
}

interface MsgStoreLike {
    getReplyItems?: (msgRecord: MsgRecordLike) => Promise<unknown[]>;
    setInsertItems?: (items: unknown[], newline?: boolean) => void;
    reply?: (msgRecord: MsgRecordLike) => Promise<void>;
}

interface WindowShakeControllerLike {
    aioStore?: AioStoreLike;
    networkStore?: {
        isOffNetwork?: boolean;
    };
    lastSendTimestamp?: Map<string, number>;
}

interface PokeSendParamsLike {
    chatType?: number;
    peerUid?: string;
    targetUid?: string;
    targetUin?: string | number;
}

interface PokeServiceLike {
    canPoke?: (params: PokeSendParamsLike) => { success?: boolean } | undefined;
}

interface ContextMenuContextLike {
    msgRecord?: MsgRecordLike;
    element?: MsgElementLike;
    sense?: string;
    options?: {
        sendable?: boolean;
        [key: string]: unknown;
    };
}

interface ContextMenuOptionsArgLike {
    sendable?: boolean;
    [key: string]: unknown;
}

interface MsgServiceLike {
    sendMsgByMsgElements?: (params: {
        peerUid?: string;
        peerName?: string;
        peerUin?: string;
        chatType?: number;
        msgElements: MsgElementLike[];
    }) => Promise<unknown>;
}

interface ForwardTargetLike {
    uid: string;
    type: number;
    groupCode?: string;
}

interface ForwardMsgServiceLike {
    forwardMsg?: (params: {
        msgRecords: MsgRecordLike[];
        selectedList: ForwardTargetLike[];
    }) => Promise<{ result?: number; errMsg?: string } | undefined>;
}

interface ContextMenuHandlerFn {
    (
        this: ContextMenuItemLike,
        msgRecord: MsgRecordLike,
        element?: MsgElementLike,
        opts?: ContextMenuOptionsArgLike,
        ...rest: unknown[]
    ): unknown;
    __cuEssenceRawHandler?: ContextMenuHandlerFn;
}

interface ContextMenuItemLike {
    type?: number;
    text?: string;
    icon?: string;
    when?: (ctx: ContextMenuContextLike) => boolean;
    handler?: ContextMenuHandlerFn;
    msgService?: MsgServiceLike;
    forwardMsgService?: ForwardMsgServiceLike;
    checkMarketFaceAuth?: (element?: MsgElementLike) => Promise<boolean>;
}

interface AnimatedAvatarElement extends HTMLElement {
    __cuPokeAnimation?: Animation | null;
    __cuLastPokeAt?: number;
}

interface OutgoingPokeMemory {
    timestamp: number;
    chatType: number;
    peerUid: string;
    targetUid: string;
    targetUin: string;
}

interface QqKitSvgConfigLike {
    base: string;
    isSameOrigin: boolean;
    iconMap: Record<string, string>;
    iconLoadingMap: Record<string, Promise<string>>;
}

function ensurePlusOneSvgIcon(): void {
    const win = window as Window & {
        PCQQKIT_SVG_CONFIG?: QqKitSvgConfigLike;
    };
    if (!win.PCQQKIT_SVG_CONFIG) {
        win.PCQQKIT_SVG_CONFIG = {
            base: "",
            isSameOrigin: true,
            iconMap: {},
            iconLoadingMap: {},
        };
    }
    if (win.PCQQKIT_SVG_CONFIG.iconMap) {
        win.PCQQKIT_SVG_CONFIG.iconMap[PLUS_ONE_SVG_KEY] = PLUS_ONE_ICON_SVG;
    }
}

function removePlusOneSvgIcon(): void {
    const win = window as Window & {
        PCQQKIT_SVG_CONFIG?: QqKitSvgConfigLike;
    };
    if (win.PCQQKIT_SVG_CONFIG?.iconMap?.[PLUS_ONE_SVG_KEY] === PLUS_ONE_ICON_SVG) {
        delete win.PCQQKIT_SVG_CONFIG.iconMap[PLUS_ONE_SVG_KEY];
    }
}

const NON_REPEATABLE_MSG_TYPES = new Set<number>([
    0, 1, 3, 5, 6, 10, 19, 20, 21, 27,
]);

function unwrapVueRaw<T>(val: T): T {
    let cur: unknown = val;
    while (cur && typeof cur === "object" && "__v_raw" in cur) {
        const next = (cur as { __v_raw?: unknown }).__v_raw;
        if (!next || next === cur)
            break;
        cur = next;
    }
    return cur as T;
}

function buildInlinePlusOneElements(
    rawElements: MsgElementLike[],
): MsgElementLike[] {
    let working = rawElements;

    if (working[0]?.elementType === 7) {
        const replyEl = unwrapVueRaw(working[0]);
        const replySenderUid = normalizeId(
            replyEl.replyElement?.senderUid ?? replyEl.replyElement?.senderUidStr,
        );
        let rest = working.slice(1);

        if (rest.length > 0 && rest[0]?.elementType === 1) {
            const firstText = unwrapVueRaw(rest[0]).textElement;
            const atUid = normalizeId(firstText?.atNtUid ?? firstText?.atUid);
            const isAutoReplyAt
                = firstText?.atType !== undefined
                    && Number(firstText.atType) !== 0
                    && (!replySenderUid || !atUid || atUid === replySenderUid);
            if (isAutoReplyAt) {
                rest = rest.slice(1);
                if (
                    rest.length > 0
                    && rest[0]?.elementType === 1
                    && (unwrapVueRaw(rest[0]).textElement?.content ?? "") === " "
                ) {
                    rest = rest.slice(1);
                }
            }
        }

        const hasMeaningfulRest = rest.some(el => {
            const raw = unwrapVueRaw(el);
            if (raw.elementType === 1) {
                return Boolean((raw.textElement?.content ?? "").trim());
            }
            return raw.elementType === 6;
        });
        if (hasMeaningfulRest) {
            working = rest;
        }
    }

    return working.map(item => {
        const rawEl = unwrapVueRaw(item);
        const cloned: MsgElementLike = {};
        for (const [key, val] of Object.entries(rawEl)) {
            if (key === "elementId") {
                cloned[key] = "";
                continue;
            }
            const rawVal = unwrapVueRaw(val);
            if (
                rawVal
                && typeof rawVal === "object"
                && !Array.isArray(rawVal)
                && !(rawVal instanceof Map)
            ) {
                cloned[key] = { ...(rawVal as Record<string, unknown>) };
            }
            else {
                cloned[key] = rawVal;
            }
        }
        return cloned;
    });
}

function normalizeId(val: unknown): string {
    if (typeof val === "string")
        return val.trim();
    if (typeof val === "number" && Number.isFinite(val) && val > 0)
        return String(Math.trunc(val));
    if (typeof val === "bigint" && val > 0n)
        return val.toString();
    return "";
}

function extractMsgRecordLight(el: Element | null): MsgRecordLike | null {
    const candidate = chat.getMessage(el);
    if (
        candidate
        && typeof candidate === "object"
        && ("senderUid" in candidate || "msgId" in candidate)
    ) {
        return candidate;
    }
    return null;
}

function stripAutoReplyAtItems(items: unknown[]): unknown[] {
    if (items.length <= 1)
        return items;
    const first = items[0];
    if (!first || typeof first !== "object" || !("reply" in first)) {
        return items;
    }

    const out: unknown[] = [first];
    for (let i = 1; i < items.length; i++) {
        const cur = items[i];
        if (!cur || typeof cur !== "object") {
            out.push(cur);
            continue;
        }
        const rec = cur as Record<string, unknown>;
        const isAtItem
            = rec.atType !== undefined
                || (typeof rec.uid === "string"
                    && typeof rec.content === "string"
                    && rec.content.startsWith("@"));
        if (isAtItem) {
            const next = items[i + 1];
            if (
                next
                && typeof next === "object"
                && typeof (next as { text?: unknown }).text === "string"
                && (next as { text: string }).text.trim() === ""
            ) {
                i += 1;
            }
            continue;
        }
        out.push(cur);
    }
    return out;
}

const IMAGE_FILE_NAME_RE = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg)$/i;

function toPreviewImgUrl(rawPathOrUrl: unknown): string {
    if (typeof rawPathOrUrl !== "string") {
        return "";
    }
    const trimmed = rawPathOrUrl.trim();
    if (!trimmed) {
        return "";
    }
    if (/^(?:appimg|app|blob|data|https?):/i.test(trimmed)) {
        return trimmed;
    }
    if (trimmed.startsWith("/gchatpic_new/")) {
        return `https://gchat.qpic.cn${trimmed}`;
    }
    if (trimmed.startsWith("//")) {
        return `https:${trimmed}`;
    }
    if (/^[a-z]:[\\/]/i.test(trimmed) || trimmed.startsWith("/")) {
        return toAppImgUrl(trimmed);
    }
    return "";
}

function collectThumbMapUrls(rawThumbMap: unknown): string[] {
    if (!rawThumbMap || typeof rawThumbMap !== "object") {
        return [];
    }
    const entries: Array<{ size: number; url: string }> = [];
    const pairs: Array<[unknown, unknown]> = rawThumbMap instanceof Map
        ? [
                ...rawThumbMap.entries(),
            ]
        : Object.entries(rawThumbMap as Record<string, unknown>);

    for (const [k, v] of pairs) {
        const url = toPreviewImgUrl(v);
        if (!url) {
            continue;
        }
        const num = Number(k);
        entries.push({
            size: Number.isFinite(num)
                ? num
                : 0,
            url,
        });
    }
    entries.sort((a, b) => b.size - a.size);
    return entries.map(it => it.url);
}

function formatVideoDuration(rawSeconds: unknown): string {
    const sec = Number(rawSeconds);
    if (!Number.isFinite(sec) || sec <= 0) {
        return "";
    }
    const total = Math.round(sec);
    const mins = Math.floor(total / 60);
    const rem = total % 60;
    return `${mins}:${String(rem).padStart(2, "0")}`;
}

function findLiveMessageContainer(
    msgId: string,
    recentContainer: HTMLElement | null,
): HTMLElement | null {
    if (recentContainer?.isConnected) {
        if (!msgId) {
            return recentContainer;
        }
        const recentMsg = extractMsgRecordLight(recentContainer);
        const recentId = normalizeId(recentMsg?.msgId);
        if (!recentId || recentId === msgId) {
            return recentContainer;
        }
    }
    if (!msgId) {
        return null;
    }
    const byListItem = document.getElementById(msgId);
    if (!byListItem) {
        return null;
    }
    return byListItem.classList.contains("message-container")
        ? byListItem
        : byListItem.querySelector<HTMLElement>(".message-container");
}

function collectDomMediaSources(containerEl: HTMLElement | null): string[] {
    if (!containerEl?.isConnected) {
        return [];
    }
    const contentRoot
        = containerEl.querySelector<HTMLElement>(".message-content__wrapper")
            ?? containerEl;
    const urls: string[] = [];

    const imgs = contentRoot.querySelectorAll<HTMLImageElement>("img");
    for (const img of imgs) {
        if (
            img.closest(".avatar-span, .reply-element, .message-tips, .reaction-panel")
            || img.classList.contains("cu-avatar-pendant")
        ) {
            continue;
        }
        const w = img.naturalWidth || img.width || img.clientWidth;
        const h = img.naturalHeight || img.height || img.clientHeight;
        if (w > 0 && h > 0 && w <= 28 && h <= 28) {
            continue;
        }
        const src = toPreviewImgUrl(img.currentSrc || img.getAttribute("src") || img.src);
        if (src && !urls.includes(src)) {
            urls.push(src);
        }
    }

    const videos = contentRoot.querySelectorAll<HTMLVideoElement>("video[poster]");
    for (const video of videos) {
        if (video.closest(".reply-element")) {
            continue;
        }
        const poster = toPreviewImgUrl(video.getAttribute("poster") || video.poster);
        if (poster && !urls.includes(poster)) {
            urls.push(poster);
        }
    }

    return urls;
}

function truncatePreviewText(parts: string[]): string {
    const joined = parts.filter(Boolean).join(" ").trim();
    if (!joined) {
        return "";
    }
    return joined.length > 96
        ? `${joined.slice(0, 96)}...`
        : joined;
}

function buildMessageConfirmPreview(
    msg: MsgRecordLike | null | undefined,
    recentContainer: HTMLElement | null,
): {
    preview: string;
    fallbackPreview: string;
    mediaItems: ConfirmDialogMediaItem[];
} {
    const rawElements = msg?.elements;
    if (!Array.isArray(rawElements) || rawElements.length === 0) {
        return { preview: "", fallbackPreview: "", mediaItems: [] };
    }

    const msgId = normalizeId(msg?.msgId);
    const liveContainer = findLiveMessageContainer(msgId, recentContainer);
    const domMediaSrcs = collectDomMediaSources(liveContainer);
    let domCursor = 0;

    const takeDomMedia = (): string =>
        domCursor < domMediaSrcs.length
            ? domMediaSrcs[domCursor++]
            : "";
    const uniqueUrls = (items: string[]): string[] =>
        [
            ...new Set(items.filter(Boolean)),
        ];

    const fullParts: string[] = [];
    const captionParts: string[] = [];
    const mediaItems: ConfirmDialogMediaItem[] = [];

    for (const rawEl of rawElements) {
        const el = unwrapVueRaw(rawEl);
        if (!el || typeof el !== "object")
            continue;

        if (el.textElement?.content) {
            const text = el.textElement.content.replaceAll(/\s+/g, " ").trim();
            if (text) {
                fullParts.push(text);
                captionParts.push(text);
            }
        }
        else if (el.picElement) {
            fullParts.push("[图片]");
            const pic = unwrapVueRaw(el.picElement);
            const unique = uniqueUrls([
                takeDomMedia(),
                ...collectThumbMapUrls(pic.thumbPath),
                toPreviewImgUrl(pic.sourcePath),
                toPreviewImgUrl(pic.originImageUrl),
            ]);
            if (unique.length > 0) {
                mediaItems.push({
                    kind: Number(pic.picSubType) === 1
                        ? "sticker"
                        : "image",
                    src: unique[0],
                    fallbackSrcs: unique.slice(1),
                });
            }
        }
        else if (el.marketFaceElement) {
            const mf = unwrapVueRaw(el.marketFaceElement);
            fullParts.push(mf.faceName || "[商城表情]");
            const unique = uniqueUrls([
                takeDomMedia(),
                toPreviewImgUrl(mf.dynamicFacePath),
                toPreviewImgUrl(mf.staticFacePath),
            ]);
            if (unique.length > 0) {
                mediaItems.push({
                    kind: "sticker",
                    src: unique[0],
                    fallbackSrcs: unique.slice(1),
                });
            }
        }
        else if (el.videoElement) {
            const vid = unwrapVueRaw(el.videoElement);
            const fileName = typeof vid.fileName === "string"
                ? vid.fileName.trim()
                : "";
            const label = fileName
                ? `[视频] ${fileName}`
                : "[视频]";
            fullParts.push(label);
            const unique = uniqueUrls([
                takeDomMedia(),
                ...collectThumbMapUrls(vid.thumbPath),
            ]);
            if (unique.length > 0) {
                mediaItems.push({
                    kind: "video",
                    src: unique[0],
                    fallbackSrcs: unique.slice(1),
                    badgeText: formatVideoDuration(vid.fileTime),
                });
            }
            else {
                captionParts.push(label);
            }
        }
        else if (el.faceElement) {
            const faceLabel = el.faceElement.faceText || "[表情]";
            fullParts.push(faceLabel);
            captionParts.push(faceLabel);
        }
        else if (el.fileElement) {
            const fe = unwrapVueRaw(el.fileElement);
            const fileName = fe.fileName?.trim() || "";
            const label = fileName
                ? `[文件] ${fileName}`
                : "[文件]";
            fullParts.push(label);
            captionParts.push(label);
            if (fileName && IMAGE_FILE_NAME_RE.test(fileName)) {
                const candidates = uniqueUrls([
                    ...collectThumbMapUrls(fe.picThumbPath),
                    toPreviewImgUrl(fe.filePath),
                ]);
                if (candidates.length > 0) {
                    mediaItems.push({
                        kind: "image",
                        src: candidates[0],
                        fallbackSrcs: candidates.slice(1),
                    });
                }
            }
        }
        else if (el.pttElement) {
            fullParts.push("[语音]");
            captionParts.push("[语音]");
        }
        else if (el.multiForwardMsgElement) {
            fullParts.push("[合并转发]");
            captionParts.push("[合并转发]");
        }
        else if (el.arkElement) {
            fullParts.push("[卡片消息]");
            captionParts.push("[卡片消息]");
        }
    }

    const fallbackPreview = truncatePreviewText(fullParts);
    const preview = mediaItems.length > 0
        ? truncatePreviewText(captionParts)
        : fallbackPreview;

    return {
        preview,
        fallbackPreview,
        mediaItems,
    };
}

function buildTumblerSpringKeyframes(direction: 1 | -1): Keyframe[] {
    const maxAngleDeg = 9.5;
    const peakOffset = 0.09;
    const steps = 24;
    const frames: Keyframe[] = [];

    for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        let angle = 0;

        if (i > 0 && i < steps) {
            if (u <= peakOffset) {
                const p = u / peakOffset;
                angle = maxAngleDeg * (1 - (1 - p) ** 2);
            }
            else {
                const s = (u - peakOffset) / (1 - peakOffset);
                angle
                    = maxAngleDeg
                        * Math.exp(-2.85 * s)
                        * (1 - s ** 3)
                        * Math.cos(3.5 * Math.PI * s);
            }
        }

        const signedAngle = direction * angle;
        frames.push({
            offset: u,
            transform:
        i === 0 || i === steps
            ? "rotate(0deg)"
            : `rotate(${signedAngle.toFixed(2)}deg)`,
        });
    }

    return frames;
}

const LEFT_TUMBLER_FRAMES = buildTumblerSpringKeyframes(-1);
const RIGHT_TUMBLER_FRAMES = buildTumblerSpringKeyframes(1);

function playTumblerSpringAnimation(avatarSpan: HTMLElement): void {
    const target = avatarSpan as AnimatedAvatarElement;
    const now = Date.now();
    if (
        typeof target.__cuLastPokeAt === "number"
        && now - target.__cuLastPokeAt < POKE_ELEMENT_COOLDOWN_MS
    ) {
        return;
    }
    target.__cuLastPokeAt = now;
    target.__cuPokeAnimation?.cancel();

    const isRightAligned = Boolean(
        avatarSpan.closest(
            ".message-container--align-right, .message-container--self",
        ),
    );
    const frames = isRightAligned ? RIGHT_TUMBLER_FRAMES : LEFT_TUMBLER_FRAMES;

    target.classList.add("cu-poke-tumbler-active");
    target.style.transformOrigin = "50% 100%";

    if (typeof target.animate !== "function")
        return;

    const anim = target.animate(frames, {
        duration: POKE_ANIMATION_DURATION_MS,
        easing: "linear",
    });
    target.__cuPokeAnimation = anim;

    const cleanup = (): void => {
        if (target.__cuPokeAnimation === anim) {
            target.__cuPokeAnimation = null;
            target.classList.remove("cu-poke-tumbler-active");
        }
    };
    anim.addEventListener("finish", cleanup, { once: true });
    anim.addEventListener("cancel", cleanup, { once: true });
}

function isElementInChatViewport(el: HTMLElement): boolean {
    if (!el.isConnected)
        return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0)
        return false;
    return rect.bottom >= 0 && rect.top <= window.innerHeight;
}

export class ChatInteractionFeature implements RendererFeature {
    readonly id = "chat-interaction";

    private config: ChatInteractionConfig = { ...DEFAULT_CONFIG.chatInteraction };
    private hooked = false;
    private disposed = false;

    private authStore: AuthStoreLike | null = null;
    private groupStore: GroupStoreLike | null = null;
    private aioStore: AioStoreLike | null = null;

    private styleHandle: CloverStyleHandle | null = null;
    private stopPokeStream: Cleanup | null = null;
    private readonly cleanups: Cleanup[] = [];

    private armedShakePeerKey = "";
    private armedShakeTimer = 0;
    private armedShakeBtnEl: HTMLElement | null = null;
    private lastPointerBtnEl: HTMLElement | null = null;
    private lastPointerAt = 0;

    private lastOperatedAvatarEl: HTMLElement | null = null;
    private lastOperatedAvatarAt = 0;
    private lastContextMsgContainerEl: HTMLElement | null = null;
    private lastContextMsgAt = 0;
    private readonly recentOutgoingPokes: OutgoingPokeMemory[] = [];

    installHooks(): void {
        if (this.hooked || this.disposed)
            return;
        this.hooked = true;

        this.installReplyAtHooks();
        this.installWindowShakeHook();
        this.installGroupAdminConfirmHooks();
        this.installPokeServiceHook();
    }

    init(initialConfig: CloverUtilsConfig): void {
        this.disposed = false;
        this.config = { ...initialConfig.chatInteraction };
        ensurePlusOneSvgIcon();
        this.installHooks();
        this.ensureStyle();
        this.installPassiveStoreWatchers();
        this.installDomTrackers();
        void this.subscribePokeStream();
    }

    onConfigChange(next: CloverUtilsConfig): void {
        this.config = { ...next.chatInteraction };
        if (!this.config.confirmWindowShake) {
            this.clearArmedWindowShake();
        }
    }

    dispose(): void {
        this.disposed = true;
        this.clearArmedWindowShake();
        disposeConfirmDialogHost();

        this.stopPokeStream?.();
        this.stopPokeStream = null;

        for (const off of this.cleanups.splice(0).toReversed()) {
            off();
        }

        this.styleHandle?.();
        this.styleHandle = null;
        removePlusOneSvgIcon();
        this.recentOutgoingPokes.length = 0;
        this.lastOperatedAvatarEl = null;
        this.lastContextMsgContainerEl = null;
    }

    private ensureStyle(): void {
        if (this.styleHandle)
            return;
        this.styleHandle = dom.injectStyle(INTERACTION_CSS, {
            id: STYLE_ID,
            kinds: ["main", "chat", "guild"],
        });
    }

    private installPassiveStoreWatchers(): void {
        this.cleanups.push(
            stores.onReady<AuthStoreLike>(
                {
                    props: ["authData"],
                },
                store => {
                    this.authStore = store;
                },
            ),
            stores.onReady<GroupStoreLike>(
                {
                    props: ["isManager", "isGroupEssenceMsg"],
                },
                store => {
                    this.groupStore = store;
                },
            ),
            stores.onReady<AioStoreLike>(
                {
                    props: ["curAioData"],
                },
                store => {
                    this.aioStore = store;
                },
            ),
        );
    }

    private installDomTrackers(): void {
        const recordAvatarFromTarget = (target: Element | null): void => {
            const avatarSpan
                = target?.closest<HTMLElement>(".message-container .avatar-span") ?? null;
            if (avatarSpan) {
                this.lastOperatedAvatarEl = avatarSpan;
                this.lastOperatedAvatarAt = Date.now();
            }
        };

        const onContextMenu = (ev: MouseEvent): void => {
            const target = ev.target instanceof Element
                ? ev.target
                : null;
            recordAvatarFromTarget(target);
            const msgContainer
                = target?.closest<HTMLElement>(".message-container") ?? null;
            if (msgContainer) {
                this.lastContextMsgContainerEl = msgContainer;
                this.lastContextMsgAt = Date.now();
            }
        };

        const onDblClick = (ev: MouseEvent): void => {
            const target = ev.target instanceof Element
                ? ev.target
                : null;
            recordAvatarFromTarget(target);
        };

        const onPointerDown = (ev: PointerEvent): void => {
            const target = ev.target instanceof Element
                ? ev.target
                : null;
            recordAvatarFromTarget(target);
            const btn
                = target?.closest<HTMLElement>(
                    "[aria-label*=\"窗口抖动\"], [title*=\"窗口抖动\"], .bar-icon, button",
                ) ?? null;
            if (btn) {
                this.lastPointerBtnEl = btn;
                this.lastPointerAt = Date.now();
            }
        };

        document.addEventListener("contextmenu", onContextMenu, true);
        document.addEventListener("dblclick", onDblClick, true);
        document.addEventListener("pointerdown", onPointerDown, true);
        this.cleanups.push(() => {
            document.removeEventListener("contextmenu", onContextMenu, true);
            document.removeEventListener("dblclick", onDblClick, true);
            document.removeEventListener("pointerdown", onPointerDown, true);
        });
    }

    private installReplyAtHooks(): void {
        const isSuppressActive = (): boolean =>
            !this.disposed && this.config.suppressReplyAt;

        this.cleanups.push(
            webpack.patchProto<MsgStoreLike, [MsgRecordLike], Promise<unknown[]>>(
                {
                    proto: ["getReplyItems", "setInsertItems", "reply"],
                },
                "getReplyItems",
                orig =>
                    async function (
                        this: MsgStoreLike,
                        msgRecord: MsgRecordLike,
                    ): Promise<unknown[]> {
                        const items = await orig.call(this, msgRecord);
                        if (!isSuppressActive() || !Array.isArray(items)) {
                            return items;
                        }
                        return stripAutoReplyAtItems(items);
                    },
            ),
            vue.onComponent(
                {
                    props: ["curGuildId", "curChannelId"],
                    where: (inst: CloverVueInstance) =>
                        typeof inst.proxy?.replyTo === "function"
                        && typeof inst.proxy?.removeReply === "function",
                },
                {
                    created(inst) {
                        const vm = inst.proxy as {
                            replyTo?: ((target: unknown) => void) & {
                                __cuGuildReplyPatched?: boolean;
                            };
                            replyInfo?: unknown;
                            editor?: { focus?: () => void };
                        } | null;
                        const origReplyTo = vm?.replyTo;
                        if (
                            !vm
                            || typeof origReplyTo !== "function"
                            || origReplyTo.__cuGuildReplyPatched
                        ) {
                            return;
                        }

                        const wrapped = function (
                            this: typeof vm,
                            replyTarget: unknown,
                        ): void {
                            if (!isSuppressActive()) {
                                origReplyTo.call(this, replyTarget);
                                return;
                            }
                            this.replyInfo = replyTarget;
                            this.editor?.focus?.();
                        };
                        wrapped.__cuGuildReplyPatched = true;
                        vm.replyTo = wrapped;
                    },
                },
            ),
        );
    }

    private installWindowShakeHook(): void {
        const isConfirmShakeActive = (): boolean =>
            !this.disposed && this.config.confirmWindowShake;
        const consumeOrArm = (peerKey: string): boolean =>
            this.consumeOrArmWindowShake(peerKey);

        this.cleanups.push(
            webpack.patchProto<
                WindowShakeControllerLike,
                unknown[],
                Promise<unknown>
            >(
                {
                    proto: ["handleWindowShake"],
                },
                "handleWindowShake",
                orig =>
                    async function (
                        this: WindowShakeControllerLike,
                        ...args: unknown[]
                    ): Promise<unknown> {
                        if (!isConfirmShakeActive()) {
                            return orig.apply(this, args);
                        }

                        const curAio = this.aioStore?.curAioData;
                        const chatType = curAio?.chatType;
                        if (chatType !== undefined && Number(chatType) !== 1) {
                            return orig.apply(this, args);
                        }

                        if (this.networkStore?.isOffNetwork) {
                            return orig.apply(this, args);
                        }

                        const peerUid = normalizeId(curAio?.header?.uid);
                        if (peerUid && this.lastSendTimestamp instanceof Map) {
                            const prevTs = this.lastSendTimestamp.get(peerUid);
                            if (typeof prevTs === "number" && Date.now() - prevTs < 10_000) {
                                return orig.apply(this, args);
                            }
                        }

                        const peerKey = peerUid || "__c2c_shake__";
                        if (!consumeOrArm(peerKey)) {
                            return undefined;
                        }

                        return orig.apply(this, args);
                    },
            ),
        );
    }

    private consumeOrArmWindowShake(peerKey: string): boolean {
        if (this.armedShakePeerKey === peerKey && this.armedShakeTimer !== 0) {
            this.clearArmedWindowShake();
            return true;
        }

        this.clearArmedWindowShake();
        this.armedShakePeerKey = peerKey;

        if (
            this.lastPointerBtnEl?.isConnected
            && Date.now() - this.lastPointerAt < 1500
        ) {
            this.armedShakeBtnEl = this.lastPointerBtnEl;
            this.armedShakeBtnEl.classList.add("cu-shake-btn-armed");
        }

        ui.toast("再按一次发送窗口抖动", "info", 2800);

        this.armedShakeTimer = window.setTimeout(() => {
            this.clearArmedWindowShake();
        }, WINDOW_SHAKE_CONFIRM_MS);

        return false;
    }

    private clearArmedWindowShake(): void {
        if (this.armedShakeTimer) {
            window.clearTimeout(this.armedShakeTimer);
            this.armedShakeTimer = 0;
        }
        this.armedShakePeerKey = "";
        if (this.armedShakeBtnEl) {
            this.armedShakeBtnEl.classList.remove("cu-shake-btn-armed");
            this.armedShakeBtnEl = null;
        }
    }

    private installGroupAdminConfirmHooks(): void {
        const shouldConfirmRecall = (msgRecord: MsgRecordLike): boolean =>
            !this.disposed
            && this.config.confirmGroupAdminRecall
            && Number(msgRecord?.chatType) === 2
            && this.isCurrentUserGroupAdmin();

        const shouldConfirmEssence = (msgRecord: MsgRecordLike): boolean =>
            !this.disposed
            && this.config.confirmGroupEssence
            && (msgRecord?.chatType === undefined || Number(msgRecord.chatType) === 2);

        const readSelfUid = (): string => this.getSelfUid();
        const getRecentContextContainer = (): HTMLElement | null =>
            Date.now() - this.lastContextMsgAt <= CLICK_MEMORY_TTL_MS
                ? this.lastContextMsgContainerEl
                : null;

        this.cleanups.push(
            webpack.patchProto<unknown, [MsgRecordLike], Promise<unknown>>(
                {
                    proto: ["recallMsg", "removeMsg", "recallNudge"],
                },
                "recallMsg",
                orig =>
                    async function (
                        this: unknown,
                        msgRecord: MsgRecordLike,
                    ): Promise<unknown> {
                        const rawMsg = unwrapVueRaw(msgRecord);
                        if (shouldConfirmRecall(rawMsg)) {
                            const selfUid = readSelfUid();
                            const senderUid = normalizeId(rawMsg?.senderUid);
                            const isOtherMember = Boolean(
                                selfUid && senderUid && senderUid !== selfUid,
                            );
                            const senderName = String(
                                rawMsg?.sendMemberName || rawMsg?.sendNickName || "",
                            ).trim();
                            const previewData = buildMessageConfirmPreview(
                                rawMsg,
                                getRecentContextContainer(),
                            );

                            const confirmed = await showConfirmDialog({
                                title: isOtherMember ? "撤回成员消息" : "撤回群消息",
                                message: isOtherMember
                                    ? `确定撤回群成员${
                                        senderName
                                            ? `「${senderName}」`
                                            : ""
                                    }的这条消息吗？`
                                    : "确定撤回这条群消息吗？",
                                preview: previewData.preview,
                                fallbackPreview: previewData.fallbackPreview,
                                mediaItems: previewData.mediaItems,
                                confirmText: "确定撤回",
                                danger: true,
                            });
                            if (!confirmed) {
                                return undefined;
                            }
                        }
                        return orig.call(this, msgRecord);
                    },
            ),
        );

        const wrapSetEssenceMenuItem = (item: unknown): Cleanup | null => {
            const rawItem = unwrapVueRaw(item);
            if (!rawItem || typeof rawItem !== "object")
                return null;
            const candidate = rawItem as ContextMenuItemLike;
            if (candidate.text !== "设为精华")
                return null;

            const prevOwnDesc = Object.getOwnPropertyDescriptor(
                candidate,
                "handler",
            );
            const proto = Object.getPrototypeOf(
                candidate,
            ) as ContextMenuItemLike | null;
            const hasProtoOwn
                = Boolean(proto && proto !== Object.prototype && Object.hasOwn(proto, "handler"));
            const prevProtoDesc = hasProtoOwn && proto
                ? Object.getOwnPropertyDescriptor(proto, "handler")
                : undefined;

            const currentHandler = candidate.handler;
            if (typeof currentHandler !== "function")
                return null;

            const origHandler = currentHandler.__cuEssenceRawHandler ?? currentHandler;

            const wrapped: ContextMenuHandlerFn = async function (
                this: ContextMenuItemLike,
                msgRecord: MsgRecordLike,
                element?: MsgElementLike,
                opts?: ContextMenuOptionsArgLike,
                ...rest: unknown[]
            ): Promise<unknown> {
                const rawMsg = unwrapVueRaw(msgRecord);
                if (shouldConfirmEssence(rawMsg)) {
                    const senderName = String(
                        rawMsg?.sendMemberName || rawMsg?.sendNickName || "",
                    ).trim();
                    const previewData = buildMessageConfirmPreview(
                        rawMsg,
                        getRecentContextContainer(),
                    );
                    const confirmed = await showConfirmDialog({
                        title: "设为群精华",
                        message: senderName
                            ? `确定将「${senderName}」的消息设为群精华吗？`
                            : "确定将这条消息设为群精华吗？",
                        preview: previewData.preview,
                        fallbackPreview: previewData.fallbackPreview,
                        mediaItems: previewData.mediaItems,
                        confirmText: "设为精华",
                        danger: false,
                    });
                    if (!confirmed) {
                        return undefined;
                    }
                }
                return origHandler.call(this, msgRecord, element, opts, ...rest);
            };
            wrapped.__cuEssenceRawHandler = origHandler;

            Object.defineProperty(candidate, "handler", {
                configurable: true,
                enumerable: false,
                writable: true,
                value: wrapped,
            });
            if (hasProtoOwn && proto) {
                Object.defineProperty(proto, "handler", {
                    configurable: true,
                    enumerable: prevProtoDesc?.enumerable ?? false,
                    writable: true,
                    value: wrapped,
                });
            }

            return () => {
                if (candidate.handler === wrapped) {
                    if (prevOwnDesc) {
                        Object.defineProperty(candidate, "handler", prevOwnDesc);
                    }
                    else {
                        Reflect.deleteProperty(candidate, "handler");
                    }
                }
                if (hasProtoOwn && proto && proto.handler === wrapped && prevProtoDesc) {
                    Object.defineProperty(proto, "handler", prevProtoDesc);
                }
            };
        };

        const isPlusOneEnabled = (): boolean =>
            !this.disposed && this.config.enablePlusOne;
        const executePlusOne = async (
            msgRecord: MsgRecordLike,
            element: MsgElementLike | undefined,
            opts: ContextMenuOptionsArgLike | undefined,
            forwardHost: ContextMenuItemLike,
        ): Promise<void> => {
            await this.repeatMessagePlusOne(msgRecord, element, opts, forwardHost);
        };

        this.cleanups.push(
            webpack.onLoad(
                {
                    where: exportsObj =>
                        "CtxMenuConfig" in exportsObj
                        && "UserCtxMenuConfig" in exportsObj
                        && Array.isArray(exportsObj.CtxMenuConfig),
                },
                mod => {
                    const list = mod.exports.CtxMenuConfig;
                    if (!Array.isArray(list))
                        return;

                    const cleanups: Cleanup[] = [];
                    for (const item of list) {
                        const off = wrapSetEssenceMenuItem(item);
                        if (off) {
                            cleanups.push(off);
                        }
                    }

                    const forwardHost = list.find((entry): entry is ContextMenuItemLike =>
                        Boolean(
                            entry
                            && typeof entry === "object"
                            && (entry as ContextMenuItemLike).text === "转发",
                        ),
                    );

                    if (
                        forwardHost
                        && !list.some(entry =>
                            Boolean(
                                entry
                                && typeof entry === "object"
                                && (entry as ContextMenuItemLike).text === "+1",
                            ),
                        )
                    ) {
                        ensurePlusOneSvgIcon();
                        const plusOneItem: ContextMenuItemLike = {
                            type: 1,
                            text: "+1",
                            icon: PLUS_ONE_ICON_NAME,
                            when(ctx: ContextMenuContextLike): boolean {
                                if (!isPlusOneEnabled() || ctx?.sense !== "aio")
                                    return false;
                                ensurePlusOneSvgIcon();
                                const msg = unwrapVueRaw(ctx.msgRecord);
                                if (!msg || Boolean(msg.__cloverRecalled))
                                    return false;
                                const elements = msg.elements;
                                if (!Array.isArray(elements) || elements.length === 0)
                                    return false;
                                const msgType = Number(msg.msgType ?? 0);
                                if (NON_REPEATABLE_MSG_TYPES.has(msgType))
                                    return false;
                                if (
                                    msg.sendStatus !== undefined
                                    && Number(msg.sendStatus) !== 2
                                ) {
                                    return false;
                                }

                                const isInlineOnly
                                    = msgType !== 8
                                        && elements.every(el => {
                                            const et = Number(unwrapVueRaw(el)?.elementType ?? 0);
                                            return et === 1 || et === 6 || et === 7;
                                        });
                                if (isInlineOnly)
                                    return true;

                                if (typeof forwardHost.when !== "function")
                                    return false;
                                try {
                                    return Boolean(forwardHost.when(ctx));
                                }
                                catch {
                                    return false;
                                }
                            },
                            async handler(
                                msgRecord: MsgRecordLike,
                                element?: MsgElementLike,
                                opts?: ContextMenuOptionsArgLike,
                            ): Promise<void> {
                                await executePlusOne(msgRecord, element, opts, forwardHost);
                            },
                        };

                        const copyIdx = list.findIndex(entry =>
                            Boolean(
                                entry
                                && typeof entry === "object"
                                && (entry as ContextMenuItemLike).text === "复制",
                            ),
                        );
                        const insertIdx = copyIdx >= 0
                            ? copyIdx + 1
                            : 0;
                        list.splice(insertIdx, 0, plusOneItem);
                        cleanups.push(() => {
                            const idx = list.indexOf(plusOneItem);
                            if (idx >= 0) {
                                list.splice(idx, 1);
                            }
                        });
                    }

                    return () => {
                        for (const off of cleanups.toReversed()) {
                            off();
                        }
                    };
                },
            ),
        );
    }

    private installPokeServiceHook(): void {
        const isPokeSpringActive = (): boolean =>
            !this.disposed && this.config.pokeAvatarSpring;
        const triggerPokeAnim = (params: PokeSendParamsLike): void => {
            const curAio = this.aioStore?.curAioData;
            const chatType = Number(params?.chatType ?? curAio?.chatType ?? 0);
            const peerUid
                = normalizeId(params?.peerUid) || normalizeId(curAio?.header?.uid);
            const targetUid = normalizeId(params?.targetUid);
            const targetUin = normalizeId(params?.targetUin);

            const animated = this.animateSingleAvatarForPoke({
                chatType,
                peerUid,
                targetUid,
                targetUin,
                preferOperatedAvatar: true,
            });
            if (animated) {
                this.recordOutgoingPoke({
                    timestamp: Date.now(),
                    chatType,
                    peerUid,
                    targetUid,
                    targetUin,
                });
            }
        };

        this.cleanups.push(
            webpack.patchProto<
                PokeServiceLike,
                [PokeSendParamsLike],
                Promise<unknown>
            >(
                {
                    proto: ["sendPoke", "recallPoke", "canPoke"],
                },
                "sendPoke",
                orig =>
                    async function (
                        this: PokeServiceLike,
                        params: PokeSendParamsLike,
                    ): Promise<unknown> {
                        if (isPokeSpringActive()) {
                            let allowed = true;
                            try {
                                if (typeof this.canPoke === "function") {
                                    allowed = this.canPoke(params)?.success !== false;
                                }
                            }
                            catch {
                                allowed = true;
                            }
                            if (allowed) {
                                triggerPokeAnim(params);
                            }
                        }
                        return orig.call(this, params);
                    },
            ),
        );
    }

    private async subscribePokeStream(): Promise<void> {
        try {
            const unsub = await cloverUtilsApi.subscribePokeEvents(
                (ev: PokeStreamEvent) => {
                    if (this.disposed || !this.config.pokeAvatarSpring)
                        return;
                    this.handleRemotePokeEvent(ev);
                },
            );
            if (this.disposed) {
                unsub();
                return;
            }
            this.stopPokeStream = unsub;
        }
        catch (err) {
            rendererLog.debug(
                `[ChatInteraction] Failed to subscribe poke stream: ${String(err)}`,
            );
        }
    }

    private recordOutgoingPoke(entry: OutgoingPokeMemory): void {
        const now = entry.timestamp;
        for (let i = this.recentOutgoingPokes.length - 1; i >= 0; i--) {
            if (now - this.recentOutgoingPokes[i].timestamp > LOCAL_POKE_ECHO_SUPPRESS_MS) {
                this.recentOutgoingPokes.splice(i, 1);
            }
        }
        this.recentOutgoingPokes.push(entry);
    }

    private consumeMatchingOutgoingPoke(opts: {
        chatType: number;
        peerUid: string;
        targetUid: string;
        targetUin: string;
    }): boolean {
        const now = Date.now();
        for (let i = 0; i < this.recentOutgoingPokes.length; i++) {
            const item = this.recentOutgoingPokes[i];
            if (now - item.timestamp > LOCAL_POKE_ECHO_SUPPRESS_MS) {
                this.recentOutgoingPokes.splice(i, 1);
                i -= 1;
                continue;
            }
            if (item.chatType && opts.chatType && item.chatType !== opts.chatType) {
                continue;
            }
            if (item.peerUid && opts.peerUid && item.peerUid !== opts.peerUid) {
                continue;
            }
            const uidConflict = Boolean(
                item.targetUid && opts.targetUid && item.targetUid !== opts.targetUid,
            );
            const uinConflict = Boolean(
                item.targetUin && opts.targetUin && item.targetUin !== opts.targetUin,
            );
            if (uidConflict || uinConflict) {
                continue;
            }
            this.recentOutgoingPokes.splice(i, 1);
            return true;
        }
        return false;
    }

    private isActivePrivateConversationMatching(
        curPeerUid: string,
        curPeerUin: string,
        evPeerUid: string,
        expectedPeerUin: string,
    ): boolean {
        if (evPeerUid && curPeerUid) {
            return curPeerUid === evPeerUid;
        }
        if (curPeerUin && expectedPeerUin) {
            return curPeerUin === expectedPeerUin;
        }
        if (!expectedPeerUin) {
            return false;
        }
        const firstMsg = extractMsgRecordLight(
            document.querySelector(".message-container"),
        );
        return Boolean(
            firstMsg
            && Number(firstMsg.chatType) === 1
            && normalizeId(firstMsg.peerUin) === expectedPeerUin,
        );
    }

    private handleRemotePokeEvent(ev: PokeStreamEvent): void {
        if (document.visibilityState === "hidden") {
            return;
        }

        const curAio = this.aioStore?.curAioData;
        const curChatType = Number(curAio?.chatType ?? 0);
        const expectedChatType = ev.isGroup ? 2 : 1;
        if (curChatType !== expectedChatType) {
            return;
        }

        const curPeerUid = normalizeId(curAio?.header?.uid);
        const curPeerUin = normalizeId(curAio?.header?.uin);
        const selfUin = this.getSelfUin();
        const selfUid = this.getSelfUid();
        const senderUin = normalizeId(ev.senderUin);
        const targetUin = normalizeId(ev.targetUin);
        const evPeerUid = normalizeId(ev.peerUid);

        if (ev.isGroup) {
            const groupId = normalizeId(ev.groupId);
            if (!groupId) {
                return;
            }
            if (curPeerUid !== groupId && curPeerUin !== groupId) {
                return;
            }
        }
        else {
            if (selfUin && senderUin !== selfUin && targetUin !== selfUin) {
                return;
            }
            const expectedPeerUin = selfUin && senderUin === selfUin
                ? targetUin
                : senderUin;
            if (
                !this.isActivePrivateConversationMatching(
                    curPeerUid,
                    curPeerUin,
                    evPeerUid,
                    expectedPeerUin,
                )
            ) {
                return;
            }
        }

        const targetUid
            = normalizeId(ev.targetUid)
                || (selfUin && targetUin === selfUin
                    ? selfUid
                    : "");
        const resolvedPeerUid = ev.isGroup
            ? normalizeId(ev.groupId)
            : evPeerUid || curPeerUid;

        if (!selfUin || senderUin === selfUin) {
            if (
                this.consumeMatchingOutgoingPoke({
                    chatType: expectedChatType,
                    peerUid: resolvedPeerUid,
                    targetUid,
                    targetUin,
                })
            ) {
                return;
            }
        }

        this.animateSingleAvatarForPoke({
            chatType: expectedChatType,
            peerUid: resolvedPeerUid,
            targetUid,
            targetUin,
            preferOperatedAvatar: false,
        });
    }

    private animateSingleAvatarForPoke(opts: {
        chatType: number;
        peerUid: string;
        targetUid: string;
        targetUin: string;
        preferOperatedAvatar: boolean;
    }): boolean {
        const now = Date.now();

        if (
            opts.preferOperatedAvatar
            && this.lastOperatedAvatarEl?.isConnected
            && now - this.lastOperatedAvatarAt <= CLICK_MEMORY_TTL_MS
        ) {
            const container
                = this.lastOperatedAvatarEl.closest<HTMLElement>(".message-container");
            const msg = extractMsgRecordLight(container);
            const clickedPeerUid = normalizeId(msg?.peerUid);
            const peerOk
                = !opts.peerUid || !clickedPeerUid || clickedPeerUid === opts.peerUid;
            if (peerOk) {
                const clickedUid = normalizeId(msg?.senderUid);
                const clickedUin = normalizeId(msg?.senderUin);
                const matchesTarget
                    = (!opts.targetUid && !opts.targetUin)
                        || (opts.targetUid && (!clickedUid || clickedUid === opts.targetUid))
                        || (opts.targetUin && (!clickedUin || clickedUin === opts.targetUin));
                if (matchesTarget) {
                    playTumblerSpringAnimation(this.lastOperatedAvatarEl);
                    return true;
                }
            }
        }

        const selfUid = this.getSelfUid();
        const selfUin = this.getSelfUin();
        const isTargetingSelf = Boolean(
            (opts.targetUid && selfUid && opts.targetUid === selfUid)
            || (opts.targetUin && selfUin && opts.targetUin === selfUin),
        );

        let bestAvatar: HTMLElement | null = null;
        let bestTop = -Infinity;

        const containers
            = document.querySelectorAll<HTMLElement>(".message-container");
        for (const container of containers) {
            if (!isElementInChatViewport(container))
                continue;
            const avatarSpan = container.querySelector<HTMLElement>(".avatar-span");
            if (!avatarSpan)
                continue;

            const msg = extractMsgRecordLight(container);
            if (opts.chatType && msg?.chatType && Number(msg.chatType) !== opts.chatType) {
                continue;
            }
            if (
                opts.peerUid
                && msg?.peerUid
                && normalizeId(msg.peerUid) !== opts.peerUid
            ) {
                continue;
            }

            const senderUid = normalizeId(msg?.senderUid);
            const senderUin = normalizeId(msg?.senderUin);
            const isSelfDom
                = container.classList.contains("message-container--self")
                    || container.classList.contains("message-container--align-right");

            let matched = false;
            if (opts.targetUid && senderUid && senderUid === opts.targetUid) {
                matched = true;
            }
            else if (opts.targetUin && senderUin && senderUin === opts.targetUin) {
                matched = true;
            }
            else if (isTargetingSelf && isSelfDom) {
                matched = true;
            }
            else if (opts.chatType === 1 && !isTargetingSelf && !isSelfDom && (opts.targetUid || opts.targetUin)) {
                matched = true;
            }

            if (matched) {
                const top = avatarSpan.getBoundingClientRect().top;
                if (top >= bestTop) {
                    bestTop = top;
                    bestAvatar = avatarSpan;
                }
            }
        }

        if (!bestAvatar) {
            return false;
        }

        playTumblerSpringAnimation(bestAvatar);
        return true;
    }

    private async repeatMessagePlusOne(
        msgRecord: MsgRecordLike,
        element: MsgElementLike | undefined,
        opts: ContextMenuOptionsArgLike | undefined,
        forwardHost: ContextMenuItemLike,
    ): Promise<void> {
        if (this.disposed || !this.config.enablePlusOne)
            return;

        if (opts?.sendable === false) {
            ui.toast("当前网络已断开", "error");
            return;
        }

        const rawMsg = unwrapVueRaw(msgRecord);
        const rawEl = element
            ? unwrapVueRaw(element)
            : undefined;
        const rawElements = Array.isArray(rawMsg?.elements)
            ? unwrapVueRaw(rawMsg.elements)
            : [];
        const peerUid = normalizeId(rawMsg?.peerUid);
        const chatType = Number(rawMsg?.chatType ?? 0);
        if (!peerUid || !chatType || rawElements.length === 0)
            return;

        const msgType = Number(rawMsg.msgType ?? 0);
        const isInlineOnly
            = msgType !== 8
                && rawElements.every(el => {
                    const et = Number(unwrapVueRaw(el)?.elementType ?? 0);
                    return et === 1 || et === 6 || et === 7;
                });

        try {
            if (isInlineOnly) {
                const msgService = forwardHost.msgService;
                if (typeof msgService?.sendMsgByMsgElements !== "function")
                    return;
                await msgService.sendMsgByMsgElements({
                    peerUid,
                    peerName: rawMsg.peerName,
                    peerUin: rawMsg.peerUin,
                    chatType,
                    msgElements: buildInlinePlusOneElements(rawElements),
                });
                return;
            }

            const marketFaceEl
                = rawElements.find(
                    el => Number(unwrapVueRaw(el)?.elementType) === 11,
                ) ?? rawEl;
            if (
                Number(marketFaceEl?.elementType) === 11
                && typeof forwardHost.checkMarketFaceAuth === "function"
            ) {
                const authorized = await forwardHost.checkMarketFaceAuth(marketFaceEl);
                if (!authorized) {
                    return;
                }
            }

            const forwardMsgService = forwardHost.forwardMsgService;
            if (typeof forwardMsgService?.forwardMsg !== "function")
                return;

            const res = await forwardMsgService.forwardMsg({
                msgRecords: [rawMsg],
                selectedList: [
                    {
                        uid: peerUid,
                        type: chatType,
                        groupCode: chatType === 2
                            ? peerUid
                            : undefined,
                    },
                ],
            });
            if (res?.result !== undefined && Number(res.result) !== 0) {
                ui.toast(res.errMsg || "发送失败", "error");
            }
        }
        catch (err) {
            rendererLog.error(`[ChatInteraction] +1 send failed: ${String(err)}`);
            ui.toast("发送失败", "error");
        }
    }

    private isCurrentUserGroupAdmin(): boolean {
        return this.groupStore?.isManager === true;
    }

    private getSelfUid(): string {
        return normalizeId(this.authStore?.uid ?? this.authStore?.authData?.uid);
    }

    private getSelfUin(): string {
        return normalizeId(this.authStore?.uin ?? this.authStore?.authData?.uin);
    }
}
