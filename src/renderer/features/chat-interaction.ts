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
import type { RendererFeature } from "./types";

import { dom, stores, ui, vue, webpack } from "clover:renderer";
import { DEFAULT_CONFIG } from "../../shared";
import { cloverUtilsApi, rendererLog } from "../bridge-client";
import {
    disposeConfirmDialogHost,
    showConfirmDialog,
} from "../ui/confirm-dialog";

const STYLE_ID = "cloverutils-chat-interaction-styles";
const WINDOW_SHAKE_CONFIRM_MS = 3500;
const POKE_ANIMATION_DURATION_MS = 300;
const POKE_DEDUPE_MS = 220;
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
    };
    pttElement?: Record<string, unknown>;
    videoElement?: Record<string, unknown>;
    fileElement?: { fileName?: string };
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

interface ContextMenuItemLike {
    type?: number;
    text?: string;
    icon?: string;
    when?: (ctx: ContextMenuContextLike) => boolean;
    handler?: (
        msgRecord: MsgRecordLike,
        element?: MsgElementLike,
        opts?: ContextMenuOptionsArgLike,
        ...rest: unknown[]
    ) => unknown;
    msgService?: MsgServiceLike;
    forwardMsgService?: ForwardMsgServiceLike;
    checkMarketFaceAuth?: (element?: MsgElementLike) => Promise<boolean>;
}

interface AnimatedAvatarElement extends HTMLElement {
    __cuPokeAnimation?: Animation | null;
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
    if (!el)
        return null;

    let curInst = vue.getInstance(el, { closest: true });
    while (curInst) {
        for (const bag of [curInst.props, curInst.setupState]) {
            if (!bag || typeof bag !== "object")
                continue;
            const candidate = (bag.msgRecord ?? bag.message ?? bag.msg) as
                | MsgRecordLike
                | undefined;
            if (
                candidate
                && typeof candidate === "object"
                && ("senderUid" in candidate || "msgId" in candidate)
            ) {
                return candidate;
            }
        }
        curInst = curInst.parent;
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

function summarizeMessagePreview(
    msg: MsgRecordLike | null | undefined,
): string {
    const elements = msg?.elements;
    if (!Array.isArray(elements) || elements.length === 0)
        return "";

    const parts: string[] = [];
    for (const el of elements) {
        if (!el || typeof el !== "object")
            continue;
        if (el.textElement?.content) {
            parts.push(el.textElement.content.replaceAll(/\s+/g, " ").trim());
        }
        else if (el.picElement) {
            parts.push("[图片]");
        }
        else if (el.marketFaceElement) {
            parts.push(el.marketFaceElement.faceName || "[商城表情]");
        }
        else if (el.faceElement) {
            parts.push(el.faceElement.faceText || "[表情]");
        }
        else if (el.fileElement) {
            parts.push(
                el.fileElement.fileName
                    ? `[文件] ${el.fileElement.fileName}`
                    : "[文件]",
            );
        }
        else if (el.videoElement) {
            parts.push("[视频]");
        }
        else if (el.pttElement) {
            parts.push("[语音]");
        }
        else if (el.multiForwardMsgElement) {
            parts.push("[合并转发]");
        }
        else if (el.arkElement) {
            parts.push("[卡片消息]");
        }
    }

    const joined = parts.filter(Boolean).join(" ").trim();
    if (!joined)
        return "";
    return joined.length > 56
        ? `${joined.slice(0, 56)}...`
        : joined;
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

    private lastContextAvatarEl: HTMLElement | null = null;
    private lastContextAvatarAt = 0;
    private readonly recentPokeAnimByTarget = new Map<string, number>();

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
        this.recentPokeAnimByTarget.clear();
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
        const onContextMenu = (ev: MouseEvent): void => {
            const target = ev.target instanceof Element
                ? ev.target
                : null;
            const avatarSpan
                = target?.closest<HTMLElement>(".message-container .avatar-span") ?? null;
            if (avatarSpan) {
                this.lastContextAvatarEl = avatarSpan;
                this.lastContextAvatarAt = Date.now();
            }
        };

        const onPointerDown = (ev: PointerEvent): void => {
            const target = ev.target instanceof Element
                ? ev.target
                : null;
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
        document.addEventListener("pointerdown", onPointerDown, true);
        this.cleanups.push(() => {
            document.removeEventListener("contextmenu", onContextMenu, true);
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
                        if (shouldConfirmRecall(msgRecord)) {
                            const selfUid = readSelfUid();
                            const senderUid = normalizeId(msgRecord?.senderUid);
                            const isOtherMember = Boolean(
                                selfUid && senderUid && senderUid !== selfUid,
                            );
                            const senderName = String(
                                msgRecord?.sendMemberName || msgRecord?.sendNickName || "",
                            ).trim();

                            const confirmed = await showConfirmDialog({
                                title: isOtherMember ? "撤回成员消息" : "撤回群消息",
                                message: isOtherMember
                                    ? `确定撤回群成员${
                                        senderName
                                            ? `「${senderName}」`
                                            : ""
                                    }的这条消息吗？`
                                    : "确定撤回这条群消息吗？",
                                preview: summarizeMessagePreview(msgRecord),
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
            if (!item || typeof item !== "object")
                return null;
            const candidate = item as ContextMenuItemLike;
            if (
                candidate.text !== "设为精华"
                || typeof candidate.handler !== "function"
            ) {
                return null;
            }

            const proto = Object.getPrototypeOf(
                candidate,
            ) as ContextMenuItemLike | null;
            const host
                = proto
                    && proto !== Object.prototype
                    && typeof proto.handler === "function"
                    ? proto
                    : candidate;
            const origHandler = host.handler;
            if (
                typeof origHandler !== "function"
                || (origHandler as { __cuEssencePatched?: boolean }).__cuEssencePatched
            ) {
                return null;
            }

            const wrapped = async function (
                this: ContextMenuItemLike,
                msgRecord: MsgRecordLike,
                element?: MsgElementLike,
                opts?: ContextMenuOptionsArgLike,
                ...rest: unknown[]
            ): Promise<unknown> {
                if (shouldConfirmEssence(msgRecord)) {
                    const senderName = String(
                        msgRecord?.sendMemberName || msgRecord?.sendNickName || "",
                    ).trim();
                    const confirmed = await showConfirmDialog({
                        title: "设为群精华",
                        message: senderName
                            ? `确定将「${senderName}」的消息设为群精华吗？`
                            : "确定将这条消息设为群精华吗？",
                        preview: summarizeMessagePreview(msgRecord),
                        confirmText: "设为精华",
                        danger: false,
                    });
                    if (!confirmed) {
                        return undefined;
                    }
                }
                return origHandler.call(this, msgRecord, element, opts, ...rest);
            };
            (wrapped as { __cuEssencePatched?: boolean }).__cuEssencePatched = true;
            host.handler = wrapped;

            return () => {
                if (host.handler === wrapped) {
                    host.handler = origHandler;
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
                        const plusOneItem: ContextMenuItemLike = {
                            type: 1,
                            text: "+1",
                            icon: "add",
                            when(ctx: ContextMenuContextLike): boolean {
                                if (!isPlusOneEnabled() || ctx?.sense !== "aio")
                                    return false;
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
            this.animateAvatarsForPoke({
                chatType: params?.chatType,
                peerUid: normalizeId(params?.peerUid),
                targetUid: normalizeId(params?.targetUid),
                targetUin: normalizeId(params?.targetUin),
                preferClickedAvatar: true,
            });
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

    private handleRemotePokeEvent(ev: PokeStreamEvent): void {
        const curAio = this.aioStore?.curAioData;
        const curChatType = Number(curAio?.chatType ?? 0);
        const curPeerUid = normalizeId(curAio?.header?.uid);
        const curPeerUin = normalizeId(curAio?.header?.uin);

        if (ev.isGroup) {
            if (
                curChatType === 2
                && curPeerUid
                && ev.groupId
                && curPeerUid !== ev.groupId
            ) {
                return;
            }
        }
        else if (curChatType === 1 && curPeerUin) {
            if (curPeerUin !== ev.senderUin && curPeerUin !== ev.targetUin) {
                return;
            }
        }

        const selfUin = this.getSelfUin();
        const selfUid = this.getSelfUid();
        const targetUid = selfUin && ev.targetUin === selfUin
            ? selfUid
            : "";

        this.animateAvatarsForPoke({
            chatType: ev.isGroup ? 2 : 1,
            peerUid: ev.isGroup
                ? normalizeId(ev.groupId)
                : "",
            targetUid,
            targetUin: normalizeId(ev.targetUin),
            preferClickedAvatar: false,
        });
    }

    private animateAvatarsForPoke(opts: {
        chatType?: number;
        peerUid: string;
        targetUid: string;
        targetUin: string;
        preferClickedAvatar: boolean;
    }): void {
        const dedupeKey = `${opts.peerUid}:${opts.targetUid || opts.targetUin}`;
        const now = Date.now();
        const prevAt = this.recentPokeAnimByTarget.get(dedupeKey) ?? 0;
        if (now - prevAt < POKE_DEDUPE_MS) {
            return;
        }

        const matchedAvatars = new Set<HTMLElement>();

        if (
            opts.preferClickedAvatar
            && this.lastContextAvatarEl?.isConnected
            && now - this.lastContextAvatarAt <= CLICK_MEMORY_TTL_MS
        ) {
            const container
                = this.lastContextAvatarEl.closest<HTMLElement>(".message-container");
            const msg = extractMsgRecordLight(container);
            const clickedUid = normalizeId(msg?.senderUid);
            const clickedUin = normalizeId(msg?.senderUin);
            const matchesTarget
                = (!opts.targetUid && !opts.targetUin)
                    || (opts.targetUid && (!clickedUid || clickedUid === opts.targetUid))
                    || (opts.targetUin && (!clickedUin || clickedUin === opts.targetUin));
            if (matchesTarget) {
                matchedAvatars.add(this.lastContextAvatarEl);
            }
        }

        const selfUid = this.getSelfUid();
        const selfUin = this.getSelfUin();
        const isTargetingSelf = Boolean(
            (opts.targetUid && selfUid && opts.targetUid === selfUid)
            || (opts.targetUin && selfUin && opts.targetUin === selfUin),
        );

        const containers
            = document.querySelectorAll<HTMLElement>(".message-container");
        for (const container of containers) {
            if (!isElementInChatViewport(container))
                continue;
            const avatarSpan = container.querySelector<HTMLElement>(".avatar-span");
            if (!avatarSpan)
                continue;

            const msg = extractMsgRecordLight(container);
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
            else if (opts.chatType === 1 && !isTargetingSelf && !isSelfDom) {
                matched = true;
            }

            if (matched) {
                matchedAvatars.add(avatarSpan);
            }
        }

        if (matchedAvatars.size === 0)
            return;

        this.recentPokeAnimByTarget.set(dedupeKey, now);
        if (this.recentPokeAnimByTarget.size > 128) {
            for (const [k, ts] of this.recentPokeAnimByTarget.entries()) {
                if (now - ts > 10_000) {
                    this.recentPokeAnimByTarget.delete(k);
                }
            }
        }

        for (const avatarEl of matchedAvatars) {
            playTumblerSpringAnimation(avatarEl);
        }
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
