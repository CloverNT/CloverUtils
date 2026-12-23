import type {
    Cleanup,
    CloverMenuItem,
    CloverStyleHandle,
} from "clover:renderer";
import type {
    AntiRecallConfig,
    CloverUtilsConfig,
    RecallNotice,
} from "../../shared";

import type { RendererFeature } from "./types";
import { chat, dom, ui } from "clover:renderer";
import { cloverUtilsApi, rendererLog } from "../bridge-client";

const STYLE_ID = "cloverutils-anti-recall-styles";
const RECALLED_MSG_CLASS = "cu-recalled-msg";
const RECALLED_ATTR = "data-clover-recalled";
const RECALLED_BAR_CLASS = "cu-recalled-bar";
const RECALLED_BAR_SELF_CLASS = "cu-recalled-bar--self";
const RECALLED_BADGE_CLASS = "cu-recalled-badge";
const MAX_RENDERER_NOTICE_CACHE = 4096;
const MAX_CHECKED_MSG_IDS = 8192;
const LOOKUP_BATCH_DELAY_MS = 16;

const RECALL_ICON_SVG = `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 3.5L2.5 6.5L5.5 9.5"/><path d="M3 6.5H9.75C11.8211 6.5 13.5 8.17893 13.5 10.25C13.5 12.3211 11.8211 14 9.75 14H6.5"/></svg>`;

const RECALLED_SEL = `:is(.message-container[${RECALLED_ATTR}="1"], .${RECALLED_MSG_CLASS})`;

const ANTI_RECALL_CSS = `
${RECALLED_SEL} .avatar-span,
${RECALLED_SEL} .message-container__avatar,
${RECALLED_SEL} .user-name,
${RECALLED_SEL} .message-content__wrapper > :not(.${RECALLED_BAR_CLASS}),
${RECALLED_SEL}:not(:has(.message-content__wrapper)) > :not(.message-tips):not(.${RECALLED_BAR_CLASS}) {
    opacity: 0.48;
    filter: saturate(0.7);
    transition: opacity 0.18s ease, filter 0.18s ease;
}

${RECALLED_SEL}:hover .avatar-span,
${RECALLED_SEL}:hover .message-container__avatar,
${RECALLED_SEL}:hover .user-name,
${RECALLED_SEL}:hover .message-content__wrapper > :not(.${RECALLED_BAR_CLASS}),
${RECALLED_SEL}:not(:has(.message-content__wrapper)):hover > :not(.message-tips):not(.${RECALLED_BAR_CLASS}) {
    opacity: 0.92;
    filter: none;
}

${RECALLED_SEL} .message-tips {
    flex-wrap: wrap;
    align-items: center;
}

:is(.message-container--align-right, .message-container--self)${RECALLED_SEL} .message-tips {
    justify-self: end;
    justify-content: flex-end;
}

${RECALLED_SEL} .message-content__wrapper:has(> .${RECALLED_BAR_CLASS}) {
    flex-wrap: wrap !important;
}

.${RECALLED_BAR_CLASS} {
    width: 100%;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    margin-top: 4px;
    user-select: none;
    pointer-events: auto;
}

.${RECALLED_BAR_SELF_CLASS},
.message-container--self .${RECALLED_BAR_CLASS},
.message-container--align-right .${RECALLED_BAR_CLASS} {
    justify-content: flex-end;
}

.${RECALLED_BADGE_CLASS} {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    padding: 1px 8px;
    border-radius: 10px;
    font-size: 11px;
    line-height: 17px;
    font-weight: 500;
    letter-spacing: 0.1px;
    color: #cf3f33;
    background: rgba(229, 77, 66, 0.12);
    border: 1px solid rgba(229, 77, 66, 0.26);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: default;
}

.${RECALLED_BADGE_CLASS} svg {
    flex-shrink: 0;
    opacity: 0.9;
}

body[q-theme="dark"] .${RECALLED_BADGE_CLASS} {
    color: #ff938a;
    background: rgba(255, 107, 94, 0.16);
    border-color: rgba(255, 107, 94, 0.3);
}
`;

interface TrackedMessageMount {
    el: HTMLElement;
    isSelf: boolean;
    msgId: string;
    rafId: number;
    attrObserver: MutationObserver | null;
    guardObserver: MutationObserver | null;
    syncing: boolean;
}

function formatShortTime(tsMs: number): string {
    if (!Number.isFinite(tsMs) || tsMs <= 0)
        return "";
    return new Date(tsMs).toLocaleTimeString("zh-CN", {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
    });
}

function formatFullDateTime(tsMs: number): string {
    if (!Number.isFinite(tsMs) || tsMs <= 0)
        return "未知时间";
    return new Date(tsMs).toLocaleString("zh-CN", { hour12: false });
}

function formatBadgeLabel(notice: RecallNotice): string {
    const shortTime = formatShortTime(notice.recalledAt);
    const timeSuffix = shortTime
        ? ` ${shortTime}`
        : "";
    const shortWording
        = notice.wording && notice.wording.length <= 18
            ? ` ${notice.wording}`
            : "";
    const actionWord = notice.isTraceless ? "无痕撤回" : "撤回";

    if (notice.isSelfRecall) {
        return `你已${actionWord}${timeSuffix}${shortWording}`;
    }
    if (notice.isAdminRecall) {
        const op = notice.operatorName
            ? `已被 ${notice.operatorName} ${actionWord}`
            : `已被管理员${actionWord}`;
        return `${op}${timeSuffix}${shortWording}`;
    }
    return `已${actionWord}${timeSuffix}${shortWording}`;
}

function formatBadgeTooltip(notice: RecallNotice): string {
    const fullTime = formatFullDateTime(notice.recalledAt);
    const actionWord = notice.isTraceless ? "无痕撤回" : "撤回";
    const extra = notice.wording
        ? `，撤回提示：${notice.wording}`
        : "";
    if (notice.isSelfRecall) {
        return `你于 ${fullTime} ${actionWord}了该消息${extra}`;
    }
    if (notice.isAdminRecall) {
        const who = notice.operatorName || notice.operatorUid || "管理员";
        return `该消息于 ${fullTime} 被 ${who} ${actionWord}${extra}`;
    }
    const who = notice.operatorName
        ? `被 ${notice.operatorName} `
        : "被对方";
    return `该消息于 ${fullTime} ${who}${actionWord}${extra}`;
}

function extractInlineRecallNotice(
    message: Record<string, unknown> | null,
): RecallNotice | null {
    if (!message || typeof message !== "object")
        return null;
    const inline = message.__cloverRecalled;
    if (!inline || typeof inline !== "object")
        return null;
    const candidate = inline as Partial<RecallNotice>;
    if (typeof candidate.msgId === "string" && candidate.msgId) {
        return candidate as RecallNotice;
    }
    return null;
}

function findVirtualRowElement(el: HTMLElement): HTMLElement | null {
    let cur: HTMLElement | null = el;
    while (cur && cur !== document.body) {
        if (
            cur.classList.contains("ml-item")
            || cur.classList.contains("multi-item")
            || (cur.id && /^\d{10,}$/.test(cur.id))
        ) {
            return cur;
        }
        cur = cur.parentElement;
    }
    return null;
}

function resolveMsgIdFromDomOrRecord(
    el: HTMLElement,
    message: Record<string, unknown> | null,
    allowLiveLookup = false,
): string {
    const rowEl = findVirtualRowElement(el);
    if (rowEl?.id && /^\d+$/.test(rowEl.id)) {
        return rowEl.id;
    }

    const fromRecord = message?.msgId;
    if (
        typeof fromRecord === "string"
        && fromRecord.trim()
        && fromRecord !== "0"
    ) {
        return fromRecord.trim();
    }

    if (allowLiveLookup) {
        const liveMsg = chat.getMessage(el);
        const liveId = liveMsg?.msgId;
        if (typeof liveId === "string" && liveId.trim() && liveId !== "0") {
            return liveId.trim();
        }
    }
    return "";
}

export class AntiRecallRendererFeature implements RendererFeature {
    readonly id = "anti-recall-ui";

    private config!: AntiRecallConfig;
    private styleHandle: CloverStyleHandle | null = null;
    private stopChatWatch: Cleanup | null = null;
    private stopMenu: Cleanup | null = null;
    private stopStream: Cleanup | null = null;
    private disposed = false;

    private readonly recalledMap = new Map<string, RecallNotice>();
    private readonly checkedMsgIds = new Set<string>();
    private readonly pendingLookupIds = new Set<string>();
    private lookupFlushTimer: number | null = null;
    private readonly allMounts = new Set<TrackedMessageMount>();
    private readonly mountsByEl = new Map<HTMLElement, TrackedMessageMount>();
    private readonly mountsByMsgId = new Map<string, Set<TrackedMessageMount>>();

    init(initialConfig: CloverUtilsConfig): void {
        this.disposed = false;
        this.config = initialConfig.antiRecall;

        this.styleHandle = dom.injectStyle(ANTI_RECALL_CSS, {
            id: STYLE_ID,
            kinds: ["main", "chat", "guild", "record"],
        });

        this.stopChatWatch = chat.onMessage(({ el, message, isSelf }) => {
            return this.registerMessageContainer(el, message, isSelf);
        });

        this.stopMenu = chat.registerMenu(
            "message",
            ({ el, message }): CloverMenuItem | null => {
                if (!this.config.enabled)
                    return null;
                const msgRecord = message ?? null;
                const msgId = resolveMsgIdFromDomOrRecord(el, msgRecord, true);
                const notice
                    = (msgId
                        ? this.recalledMap.get(msgId)
                        : undefined)
                    ?? extractInlineRecallNotice(msgRecord);
                if (!notice)
                    return null;

                return {
                    id: "cloverutils:copy-recall-info",
                    label: "复制撤回信息",
                    onClick: async () => {
                        const summary = `[防撤回记录] msgId=${notice.msgId} ${formatBadgeTooltip(notice)}`;
                        await navigator.clipboard?.writeText(summary);
                        ui.toast("已复制撤回详情", "success", 1600);
                    },
                };
            },
        );

        void this.bootstrapRemoteState();
    }

    onConfigChange(next: CloverUtilsConfig, prev: CloverUtilsConfig): void {
        this.config = next.antiRecall;
        if (this.config.enabled && !prev.antiRecall.enabled) {
            this.checkedMsgIds.clear();
            for (const mount of this.allMounts) {
                if (mount.msgId && !this.recalledMap.has(mount.msgId)) {
                    this.queueLookup(mount.msgId);
                }
            }
        }
        this.syncAllMounts();
    }

    dispose(): void {
        this.disposed = true;
        if (this.lookupFlushTimer !== null) {
            window.clearTimeout(this.lookupFlushTimer);
            this.lookupFlushTimer = null;
        }
        this.pendingLookupIds.clear();
        this.checkedMsgIds.clear();
        this.stopStream?.();
        this.stopStream = null;
        this.stopMenu?.();
        this.stopMenu = null;
        this.stopChatWatch?.();
        this.stopChatWatch = null;

        for (const mount of Array.from(this.allMounts)) {
            this.teardownMount(mount);
        }
        this.mountsByEl.clear();
        this.mountsByMsgId.clear();
        this.recalledMap.clear();

        this.styleHandle?.();
        this.styleHandle = null;
    }

    private registerMessageContainer(
        el: HTMLElement,
        message: Record<string, unknown> | null,
        isSelf: boolean,
    ): Cleanup {
        const existing = this.mountsByEl.get(el);
        if (existing) {
            this.syncMountDecoration(existing);
            return () => {
                this.teardownMount(existing);
            };
        }

        const inlineNotice = extractInlineRecallNotice(message);
        if (inlineNotice) {
            this.rememberNotice(inlineNotice);
        }

        const mount: TrackedMessageMount = {
            el,
            isSelf,
            msgId: "",
            rafId: 0,
            attrObserver: null,
            guardObserver: null,
            syncing: false,
        };
        this.allMounts.add(mount);
        this.mountsByEl.set(el, mount);

        const bindAndSync = (): void => {
            const nextId = resolveMsgIdFromDomOrRecord(el, message, true);
            this.updateMountMsgId(mount, nextId);
            this.syncMountDecoration(mount);
        };

        bindAndSync();

        if (
            !mount.msgId
            || !el.querySelector(".message-tips, .message-content__wrapper")
        ) {
            mount.rafId = window.requestAnimationFrame(() => {
                mount.rafId = 0;
                if (!this.disposed && this.allMounts.has(mount)) {
                    bindAndSync();
                }
            });
        }

        const rowEl = findVirtualRowElement(el);
        if (rowEl) {
            const obs = new MutationObserver(() => {
                if (!this.disposed && this.allMounts.has(mount)) {
                    bindAndSync();
                }
            });
            obs.observe(rowEl, {
                attributes: true,
                attributeFilter: ["id", "data-msg-id"],
            });
            mount.attrObserver = obs;
        }

        return () => {
            this.teardownMount(mount);
        };
    }

    private async bootstrapRemoteState(): Promise<void> {
        if (this.disposed)
            return;

        try {
            const unsub = await cloverUtilsApi.subscribeAntiRecall(ev => {
                if (this.disposed)
                    return;
                if (ev.type === "recalled" && ev.notice?.msgId) {
                    const { msgId } = ev.notice;
                    this.rememberNotice(ev.notice);
                    this.decorateByMsgId(msgId);
                    window.requestAnimationFrame(() => {
                        if (!this.disposed) {
                            this.decorateByMsgId(msgId);
                        }
                    });
                }
            });
            if (this.disposed) {
                unsub();
                return;
            }
            this.stopStream = unsub;
        }
        catch (err) {
            rendererLog.warn(
                `Failed to subscribe anti-recall stream: ${String(err)}`,
            );
        }
    }

    private rememberNotice(notice: RecallNotice): void {
        if (!this.recalledMap.has(notice.msgId) && this.recalledMap.size >= MAX_RENDERER_NOTICE_CACHE) {
            const oldest = this.recalledMap.keys().next().value;
            if (typeof oldest === "string") {
                this.recalledMap.delete(oldest);
                this.checkedMsgIds.delete(oldest);
            }
        }
        this.recalledMap.set(notice.msgId, notice);
        this.markChecked(notice.msgId);
    }

    private markChecked(msgId: string): void {
        if (this.checkedMsgIds.has(msgId)) {
            return;
        }
        if (this.checkedMsgIds.size >= MAX_CHECKED_MSG_IDS) {
            const oldest = this.checkedMsgIds.values().next().value;
            if (typeof oldest === "string") {
                this.checkedMsgIds.delete(oldest);
            }
        }
        this.checkedMsgIds.add(msgId);
    }

    private queueLookup(msgId: string): void {
        if (
            this.disposed
            || !this.config.enabled
            || !msgId
            || this.recalledMap.has(msgId)
            || this.checkedMsgIds.has(msgId)
        ) {
            return;
        }
        this.pendingLookupIds.add(msgId);
        if (this.lookupFlushTimer !== null) {
            return;
        }
        this.lookupFlushTimer = window.setTimeout(() => {
            this.lookupFlushTimer = null;
            void this.flushPendingLookups();
        }, LOOKUP_BATCH_DELAY_MS);
    }

    private async flushPendingLookups(): Promise<void> {
        if (this.disposed || !this.config.enabled || this.pendingLookupIds.size === 0) {
            this.pendingLookupIds.clear();
            return;
        }
        const batch = Array.from(this.pendingLookupIds);
        this.pendingLookupIds.clear();
        for (const id of batch) {
            this.markChecked(id);
        }
        try {
            const list = await cloverUtilsApi.getRecalledByIds(batch);
            if (this.disposed) {
                return;
            }
            for (const notice of list) {
                if (notice?.msgId) {
                    this.rememberNotice(notice);
                    this.decorateByMsgId(notice.msgId);
                }
            }
        }
        catch (err) {
            for (const id of batch) {
                this.checkedMsgIds.delete(id);
            }
            rendererLog.warn(`Failed to query recalled messages: ${String(err)}`);
        }
    }

    private updateMountMsgId(mount: TrackedMessageMount, nextId: string): void {
        if (mount.msgId === nextId)
            return;
        if (mount.msgId) {
            const prevSet = this.mountsByMsgId.get(mount.msgId);
            if (prevSet) {
                prevSet.delete(mount);
                if (prevSet.size === 0) {
                    this.mountsByMsgId.delete(mount.msgId);
                }
            }
        }
        mount.msgId = nextId;
        if (nextId) {
            let set = this.mountsByMsgId.get(nextId);
            if (!set) {
                set = new Set();
                this.mountsByMsgId.set(nextId, set);
            }
            set.add(mount);
            this.queueLookup(nextId);
        }
    }

    private decorateByMsgId(msgId: string): void {
        const tracked = this.mountsByMsgId.get(msgId);
        if (tracked && tracked.size > 0) {
            for (const mount of tracked) {
                this.syncMountDecoration(mount);
            }
            return;
        }

        for (const mount of this.allMounts) {
            if (!mount.msgId) {
                const resolved = resolveMsgIdFromDomOrRecord(mount.el, null, true);
                if (resolved) {
                    this.updateMountMsgId(mount, resolved);
                }
            }
            if (mount.msgId === msgId) {
                this.syncMountDecoration(mount);
            }
        }
    }

    private syncAllMounts(): void {
        for (const mount of this.allMounts) {
            this.syncMountDecoration(mount);
        }
    }

    private ensureGuardObserver(
        mount: TrackedMessageMount,
        enable: boolean,
    ): void {
        if (!enable) {
            mount.guardObserver?.disconnect();
            mount.guardObserver = null;
            return;
        }
        if (mount.guardObserver)
            return;

        const obs = new MutationObserver(() => {
            if (this.disposed || mount.syncing || !this.allMounts.has(mount))
                return;
            const hasAttr = mount.el.getAttribute(RECALLED_ATTR) === "1";
            const hasBar = Boolean(mount.el.querySelector(`.${RECALLED_BAR_CLASS}`));
            if (
                !hasAttr
                || !hasBar
                || !mount.el.classList.contains(RECALLED_MSG_CLASS)
            ) {
                this.syncMountDecoration(mount);
            }
        });
        obs.observe(mount.el, {
            attributes: true,
            attributeFilter: ["class", RECALLED_ATTR],
            childList: true,
            subtree: true,
        });
        mount.guardObserver = obs;
    }

    private syncMountDecoration(mount: TrackedMessageMount): void {
        if (mount.syncing)
            return;
        mount.syncing = true;
        try {
            const notice
                = this.config.enabled && mount.msgId
                    ? this.recalledMap.get(mount.msgId)
                    : undefined;

            if (!notice) {
                this.ensureGuardObserver(mount, false);
                this.stripDecoration(mount.el);
                return;
            }

            mount.el.setAttribute(RECALLED_ATTR, "1");
            mount.el.classList.add(RECALLED_MSG_CLASS);

            const host
                = mount.el.querySelector<HTMLElement>(".message-tips")
                    ?? mount.el.querySelector<HTMLElement>(".message-content__wrapper")
                    ?? mount.el;

            const isSelfAligned
                = mount.isSelf
                    || mount.el.classList.contains("message-container--self")
                    || mount.el.classList.contains("message-container--align-right");

            let bar = mount.el.querySelector<HTMLDivElement>(
                `.${RECALLED_BAR_CLASS}`,
            );
            if (bar && bar.parentElement !== host) {
                bar.remove();
                bar = null;
            }

            if (!bar) {
                bar = document.createElement("div");
                bar.className = `${RECALLED_BAR_CLASS} cu-cjk-skip`;
                const badge = document.createElement("span");
                badge.className = RECALLED_BADGE_CLASS;
                bar.append(badge);
                host.append(bar);
            }

            bar.classList.toggle(RECALLED_BAR_SELF_CLASS, isSelfAligned);

            const badge = bar.querySelector<HTMLSpanElement>(
                `.${RECALLED_BADGE_CLASS}`,
            );
            if (badge) {
                const label = formatBadgeLabel(notice);
                const tooltip = formatBadgeTooltip(notice);
                if (badge.dataset.label !== label) {
                    badge.dataset.label = label;
                    badge.innerHTML = RECALL_ICON_SVG;
                    const textSpan = document.createElement("span");
                    textSpan.textContent = label;
                    badge.append(textSpan);
                }
                badge.title = tooltip;
            }

            this.ensureGuardObserver(mount, true);
        }
        finally {
            mount.syncing = false;
        }
    }

    private stripDecoration(el: HTMLElement): void {
        el.removeAttribute(RECALLED_ATTR);
        el.classList.remove(RECALLED_MSG_CLASS);
        for (const bar of el.querySelectorAll(`.${RECALLED_BAR_CLASS}`)) {
            bar.remove();
        }
    }

    private teardownMount(mount: TrackedMessageMount): void {
        if (mount.rafId) {
            window.cancelAnimationFrame(mount.rafId);
            mount.rafId = 0;
        }
        mount.attrObserver?.disconnect();
        mount.attrObserver = null;
        mount.guardObserver?.disconnect();
        mount.guardObserver = null;
        this.updateMountMsgId(mount, "");
        this.allMounts.delete(mount);
        this.mountsByEl.delete(mount.el);
        this.stripDecoration(mount.el);
    }
}
