import type { Cleanup, CloverStyleHandle } from "clover:renderer";
import type { AvatarPendantQuery, CloverUtilsConfig } from "../../shared";
import type { RendererFeature } from "./types";

import { chat, dom } from "clover:renderer";
import { normalizeNumericId, setBoundedMap } from "../../shared";
import { cloverUtilsApi } from "../bridge-client";

const STYLE_ID = "cloverutils-avatar-pendant-styles";
const PENDANT_CLASS = "cu-avatar-pendant";
const PENDANT_KEY_ATTR = "data-cu-pendant-key";

const RENDERER_CACHE_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 3 * 60 * 1000;
const BATCH_FLUSH_DELAY_MS = 16;
const MAX_URL_CACHE_ENTRIES = 1024;

const AVATAR_PENDANT_CSS = `
.message-container .avatar-span {
    position: relative;
    overflow: visible !important;
}

.${PENDANT_CLASS} {
    position: absolute;
    left: 50%;
    top: 46%;
    width: 142%;
    height: 142%;
    transform: translate(-50%, -50%);
    pointer-events: none;
    user-select: none;
    z-index: 2;
    object-fit: contain;
}
`;

interface TrackedAvatarMount {
    containerEl: HTMLElement;
    avatarSpan: HTMLElement | null;
    observer: MutationObserver | null;
    rafId: number;
    currentKey: string;
}

interface CachedPendantEntry {
    url: string;
    expiresAt: number;
}

interface ExtractedAvatarIdentity {
    key: string;
    uid: string;
    uin: string;
    pendantId: string;
    guildAvatarPendant: string;
}

function extractPendantIdFromMsgAttrs(msgAttrs: unknown): string {
    if (!msgAttrs || typeof msgAttrs !== "object") {
        return "";
    }
    const values: unknown[] = msgAttrs instanceof Map
        ? [
                ...msgAttrs.values(),
            ]
        : Object.values(msgAttrs as Record<string, unknown>);

    for (const item of values) {
        if (!item || typeof item !== "object") {
            continue;
        }
        const vasMsgInfo = (item as Record<string, unknown>).vasMsgInfo;
        if (!vasMsgInfo || typeof vasMsgInfo !== "object") {
            continue;
        }
        const pendantInfo = (vasMsgInfo as Record<string, unknown>).avatarPendantInfo;
        if (!pendantInfo || typeof pendantInfo !== "object") {
            continue;
        }
        const pid = normalizeNumericId(
            (pendantInfo as Record<string, unknown>).pendantId,
        );
        if (pid) {
            return pid;
        }
    }
    return "";
}

function extractIdentity(
    containerEl: HTMLElement,
    fallbackMsg: Record<string, unknown> | null,
): ExtractedAvatarIdentity | null {
    const msg = chat.getMessage(containerEl) ?? fallbackMsg;
    if (!msg || typeof msg !== "object") {
        return null;
    }

    const uid
        = typeof msg.senderUid === "string" && msg.senderUid.trim() && msg.senderUid !== "0"
            ? msg.senderUid.trim()
            : "";
    const uin = normalizeNumericId(msg.senderUin);
    const pendantId = extractPendantIdFromMsgAttrs(msg.msgAttrs);
    const guildAvatarPendant
        = msg.chatType === 4
            && typeof msg.avatarPendant === "string"
            && msg.avatarPendant.trim()
            ? msg.avatarPendant.trim()
            : "";

    if (guildAvatarPendant) {
        return {
            key: `guild:${guildAvatarPendant}`,
            uid,
            uin,
            pendantId: "",
            guildAvatarPendant,
        };
    }
    if (pendantId) {
        return {
            key: `pid:${pendantId}`,
            uid,
            uin,
            pendantId,
            guildAvatarPendant: "",
        };
    }
    if (uid) {
        return {
            key: `uid:${uid}`,
            uid,
            uin,
            pendantId: "",
            guildAvatarPendant: "",
        };
    }
    if (uin) {
        return {
            key: `uin:${uin}`,
            uid: "",
            uin,
            pendantId: "",
            guildAvatarPendant: "",
        };
    }
    return null;
}

export class AvatarPendantRendererFeature implements RendererFeature {
    readonly id = "avatar-pendant-ui";

    private enabled = true;
    private disposed = false;
    private styleHandle: CloverStyleHandle | null = null;
    private stopChatWatch: Cleanup | null = null;

    private readonly mounts = new Set<TrackedAvatarMount>();
    private readonly mountsByKey = new Map<string, Set<TrackedAvatarMount>>();
    private readonly urlCache = new Map<string, CachedPendantEntry>();
    private readonly pendingQueries = new Map<string, AvatarPendantQuery>();
    private readonly inflightKeys = new Set<string>();
    private flushTimerId: number | null = null;

    init(config: CloverUtilsConfig): void {
        this.disposed = false;
        this.enabled = config.enhancement.restoreAvatarPendant;

        this.styleHandle = dom.injectStyle(AVATAR_PENDANT_CSS, {
            id: STYLE_ID,
            kinds: ["main", "chat", "guild", "record"],
        });

        this.stopChatWatch = chat.onMessage(({ el, message }) => {
            return this.trackMessageContainer(el, message);
        });
    }

    onConfigChange(next: CloverUtilsConfig, prev: CloverUtilsConfig): void {
        this.enabled = next.enhancement.restoreAvatarPendant;
        if (this.enabled === prev.enhancement.restoreAvatarPendant) {
            return;
        }
        if (!this.enabled) {
            for (const mount of this.mounts) {
                this.clearMountPendant(mount);
            }
            return;
        }
        for (const mount of this.mounts) {
            this.syncMount(mount, null);
        }
    }

    dispose(): void {
        this.disposed = true;
        if (this.flushTimerId !== null) {
            window.clearTimeout(this.flushTimerId);
            this.flushTimerId = null;
        }
        this.stopChatWatch?.();
        this.stopChatWatch = null;

        for (const mount of [...this.mounts]) {
            this.teardownMount(mount);
        }
        this.mounts.clear();
        this.mountsByKey.clear();
        this.pendingQueries.clear();
        this.inflightKeys.clear();
        this.urlCache.clear();

        this.styleHandle?.();
        this.styleHandle = null;
    }

    private trackMessageContainer(
        containerEl: HTMLElement,
        initialMsg: Record<string, unknown> | null,
    ): Cleanup {
        const mount: TrackedAvatarMount = {
            containerEl,
            avatarSpan: containerEl.querySelector<HTMLElement>(".avatar-span"),
            observer: null,
            rafId: 0,
            currentKey: "",
        };
        this.mounts.add(mount);

        const scheduleSync = (): void => {
            if (this.disposed || mount.rafId !== 0) {
                return;
            }
            mount.rafId = window.requestAnimationFrame(() => {
                mount.rafId = 0;
                if (!this.disposed && this.mounts.has(mount)) {
                    this.syncMount(mount, null);
                }
            });
        };

        const observer = new MutationObserver(mutations => {
            if (!this.enabled) {
                return;
            }
            for (const m of mutations) {
                const targetEl = m.target instanceof HTMLElement
                    ? m.target
                    : null;
                if (targetEl?.classList.contains(PENDANT_CLASS)) {
                    continue;
                }
                const nodes = [
                    ...m.addedNodes,
                    ...m.removedNodes,
                ];
                if (
                    m.type === "childList"
                    && nodes.length > 0
                    && nodes.every(
                        n => n instanceof HTMLElement && n.classList.contains(PENDANT_CLASS),
                    )
                ) {
                    continue;
                }
                scheduleSync();
                break;
            }
        });

        observer.observe(mount.avatarSpan ?? containerEl, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["src", "style", "class"],
        });
        mount.observer = observer;

        this.syncMount(mount, initialMsg);

        return () => {
            this.teardownMount(mount);
        };
    }

    private teardownMount(mount: TrackedAvatarMount): void {
        if (mount.rafId !== 0) {
            window.cancelAnimationFrame(mount.rafId);
            mount.rafId = 0;
        }
        mount.observer?.disconnect();
        mount.observer = null;
        this.unbindMountKey(mount);
        this.removePendantElement(mount.avatarSpan);
        this.mounts.delete(mount);
    }

    private bindMountKey(mount: TrackedAvatarMount, nextKey: string): void {
        if (mount.currentKey === nextKey) {
            return;
        }
        this.unbindMountKey(mount);
        mount.currentKey = nextKey;
        if (!nextKey) {
            return;
        }
        let bucket = this.mountsByKey.get(nextKey);
        if (!bucket) {
            bucket = new Set();
            this.mountsByKey.set(nextKey, bucket);
        }
        bucket.add(mount);
    }

    private unbindMountKey(mount: TrackedAvatarMount): void {
        if (!mount.currentKey) {
            return;
        }
        const bucket = this.mountsByKey.get(mount.currentKey);
        if (bucket) {
            bucket.delete(mount);
            if (bucket.size === 0) {
                this.mountsByKey.delete(mount.currentKey);
            }
        }
        mount.currentKey = "";
    }

    private clearMountPendant(mount: TrackedAvatarMount): void {
        this.unbindMountKey(mount);
        this.removePendantElement(mount.avatarSpan);
    }

    private removePendantElement(avatarSpan: HTMLElement | null): void {
        avatarSpan?.querySelector<HTMLElement>(`:scope > .${PENDANT_CLASS}`)?.remove();
    }

    private applyPendantImage(
        avatarSpan: HTMLElement,
        key: string,
        url: string,
    ): void {
        if (!url) {
            this.removePendantElement(avatarSpan);
            return;
        }
        let img = avatarSpan.querySelector<HTMLImageElement>(
            `:scope > img.${PENDANT_CLASS}`,
        );
        if (
            img
            && img.getAttribute(PENDANT_KEY_ATTR) === key
            && img.getAttribute("src") === url
        ) {
            return;
        }
        if (!img) {
            img = document.createElement("img");
            img.className = PENDANT_CLASS;
            img.alt = "";
            img.draggable = false;
            img.decoding = "async";
            img.addEventListener("error", () => {
                img?.remove();
            });
            avatarSpan.appendChild(img);
        }
        img.setAttribute(PENDANT_KEY_ATTR, key);
        img.src = url;
    }

    private getCachedUrl(key: string): string | undefined {
        const hit = this.urlCache.get(key);
        if (!hit) {
            return undefined;
        }
        if (Date.now() > hit.expiresAt) {
            this.urlCache.delete(key);
            return undefined;
        }
        return hit.url;
    }

    private syncMount(
        mount: TrackedAvatarMount,
        fallbackMsg: Record<string, unknown> | null,
    ): void {
        if (!this.enabled) {
            this.clearMountPendant(mount);
            return;
        }

        if (!mount.avatarSpan || !mount.avatarSpan.isConnected) {
            mount.avatarSpan = mount.containerEl.querySelector<HTMLElement>(".avatar-span");
        }
        const avatarSpan = mount.avatarSpan;
        if (!avatarSpan) {
            return;
        }

        const identity = extractIdentity(mount.containerEl, fallbackMsg);
        if (!identity) {
            this.clearMountPendant(mount);
            return;
        }

        this.bindMountKey(mount, identity.key);

        const cachedUrl = this.getCachedUrl(identity.key);
        if (cachedUrl !== undefined) {
            this.applyPendantImage(avatarSpan, identity.key, cachedUrl);
            return;
        }

        const existingImg = avatarSpan.querySelector<HTMLImageElement>(
            `:scope > img.${PENDANT_CLASS}`,
        );
        if (existingImg && existingImg.getAttribute(PENDANT_KEY_ATTR) !== identity.key) {
            existingImg.remove();
        }

        this.enqueueLookup(identity);
    }

    private enqueueLookup(identity: ExtractedAvatarIdentity): void {
        if (this.inflightKeys.has(identity.key) || this.pendingQueries.has(identity.key)) {
            return;
        }
        this.pendingQueries.set(identity.key, {
            key: identity.key,
            uid: identity.uid || undefined,
            uin: identity.uin || undefined,
            pendantId: identity.pendantId || undefined,
            guildAvatarPendant: identity.guildAvatarPendant || undefined,
        });

        if (this.flushTimerId === null) {
            this.flushTimerId = window.setTimeout(() => {
                this.flushTimerId = null;
                void this.flushPendingQueries();
            }, BATCH_FLUSH_DELAY_MS);
        }
    }

    private async flushPendingQueries(): Promise<void> {
        if (this.disposed || !this.enabled || this.pendingQueries.size === 0) {
            this.pendingQueries.clear();
            return;
        }

        const batch = [
            ...this.pendingQueries.values(),
        ].slice(0, 48);
        for (const item of batch) {
            this.pendingQueries.delete(item.key);
            this.inflightKeys.add(item.key);
        }

        if (this.pendingQueries.size > 0 && this.flushTimerId === null) {
            this.flushTimerId = window.setTimeout(() => {
                this.flushTimerId = null;
                void this.flushPendingQueries();
            }, BATCH_FLUSH_DELAY_MS);
        }

        try {
            const resolved = await cloverUtilsApi.resolveAvatarPendants(batch);
            if (this.disposed) {
                return;
            }
            const now = Date.now();
            for (const item of batch) {
                const url = typeof resolved[item.key] === "string"
                    ? resolved[item.key].trim()
                    : "";
                setBoundedMap(
                    this.urlCache,
                    item.key,
                    {
                        url,
                        expiresAt: now + (url ? RENDERER_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS),
                    },
                    MAX_URL_CACHE_ENTRIES,
                );

                if (!this.enabled) {
                    continue;
                }
                const waitingMounts = this.mountsByKey.get(item.key);
                if (!waitingMounts) {
                    continue;
                }
                for (const mount of waitingMounts) {
                    if (mount.avatarSpan && mount.currentKey === item.key) {
                        this.applyPendantImage(mount.avatarSpan, item.key, url);
                    }
                }
            }
        }
        catch {}
        finally {
            for (const item of batch) {
                this.inflightKeys.delete(item.key);
            }
        }
    }
}
