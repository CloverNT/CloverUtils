import type { Cleanup, CloverStyleHandle, CloverVueInstance } from "clover:renderer";
import type { CloverUtilsConfig, ReactionUserInfo } from "../../shared";
import type { RendererFeature } from "./types";

import { dom, vue } from "clover:renderer";
import { setBoundedMap } from "../../shared";
import { cloverUtilsApi } from "../bridge-client";

interface ReactionQuery {
    chatType: number;
    peerUid: string;
    guildId: string;
    msgSeq: string;
    emojiId: string;
    count: number;
}

interface UserCacheEntry {
    users: ReactionUserInfo[] | null;
    promise: Promise<ReactionUserInfo[]>;
    at: number;
}

const STYLE_ID = "cloverutils-reaction-avatars-styles";
const CHIP_CLASS = "reaction-item";
const STACK_CLASS = "cu-reaction-stack";
const MAX_STACK = 3;
const LIST_FETCH_LIMIT = 200;
const CACHE_TTL_MS = 5 * 60 * 1000;
const EMPTY_CACHE_TTL_MS = 15 * 1000;
const CACHE_MAX_ENTRIES = 600;
const MAX_CONCURRENT_FETCH = 4;

const REACTION_AVATAR_CSS = `
.${CHIP_CLASS}:has(> .${STACK_CLASS}) .reaction-item-text {
    display: none !important;
}

.${STACK_CLASS} {
    position: relative;
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    margin-left: 4px;
    pointer-events: none;
}

.cu-reaction-avatar {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    overflow: hidden;
    box-sizing: border-box;
    background: var(--fill_standard_secondary, rgba(128, 128, 128, 0.28));
    color: var(--text_secondary, rgba(0, 0, 0, 0.54));
    font-size: 11px;
    line-height: 1;
    user-select: none;
}

.cu-reaction-avatar img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
}

.cu-reaction-avatar.is-placeholder {
    opacity: 0.55;
}

.${STACK_CLASS}[data-count="2"] .cu-reaction-avatar + .cu-reaction-avatar {
    margin-left: 3px;
}

.${STACK_CLASS}[data-count="3"] .cu-reaction-avatar {
    box-shadow: 0 0 0 1.5px var(--cu-reaction-ring, var(--bg_bottom_standard, #f5f6f7));
}

.${STACK_CLASS}[data-count="3"] .cu-reaction-avatar + .cu-reaction-avatar {
    margin-left: -8px;
}

body[q-theme="dark"] .${STACK_CLASS}[data-count="3"] .cu-reaction-avatar {
    box-shadow: 0 0 0 1.5px var(--cu-reaction-ring, var(--bg_bottom_standard, #2b2b2b));
}

.cu-reaction-panel {
    position: fixed;
    z-index: 999998;
    width: 216px;
    max-height: 296px;
    display: flex;
    flex-direction: column;
    border-radius: 10px;
    background: var(--bg_top_light, #ffffff);
    color: var(--text_primary, #1f2329);
    border: 1px solid var(--border_primary, rgba(0, 0, 0, 0.08));
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.18), 0 2px 8px rgba(0, 0, 0, 0.1);
    box-sizing: border-box;
    overflow: hidden;
    user-select: none;
    animation: cu-reaction-panel-in 0.12s ease-out;
}

body[q-theme="dark"] .cu-reaction-panel {
    background: var(--bg_top_light, #303030);
    color: var(--text_primary, rgba(255, 255, 255, 0.9));
    border-color: var(--border_primary, rgba(255, 255, 255, 0.14));
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.3);
}

.cu-reaction-panel-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    padding: 10px 14px 8px;
    font-size: 13px;
    font-weight: 600;
    border-bottom: 1px solid var(--border_secondary, rgba(128, 128, 128, 0.16));
}

.cu-reaction-panel-emoji {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    font-size: 16px;
    line-height: 1;
}

.cu-reaction-panel-emoji > * {
    max-width: 20px;
    max-height: 20px;
}

.cu-reaction-panel-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 6px 6px;
}

.cu-reaction-row {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 5px 8px;
    border-radius: 6px;
    font-size: 13px;
}

.cu-reaction-row:hover {
    background: var(--overlay_hover, rgba(128, 128, 128, 0.12));
}

.cu-reaction-row .cu-reaction-avatar {
    width: 24px;
    height: 24px;
    font-size: 12px;
}

.cu-reaction-row-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.cu-reaction-panel-status {
    padding: 18px 8px;
    text-align: center;
    font-size: 12.5px;
    color: var(--text_secondary, rgba(0, 0, 0, 0.54));
}

@keyframes cu-reaction-panel-in {
    from {
        opacity: 0;
        transform: translateY(-3px);
    }
    to {
        opacity: 1;
        transform: translateY(0);
    }
}
`;

function readQuery(inst: CloverVueInstance): ReactionQuery | null {
    const data = inst.props.reactionData as Record<string, unknown> | undefined;
    const msg = inst.props.msgRecord as Record<string, unknown> | undefined;
    if (!data || !msg) {
        return null;
    }
    const count = Number.parseInt(String(data.likesCnt), 10);
    const emojiId = String(data.emojiId ?? "").trim();
    const peerUid = String(msg.peerUid ?? "").trim();
    const msgSeq = String(msg.msgSeq ?? "").trim();
    const chatType = Number(msg.chatType);
    if (
        !Number.isFinite(count)
        || count < 1
        || !emojiId
        || !peerUid
        || !msgSeq
        || !chatType
    ) {
        return null;
    }
    return {
        chatType,
        peerUid,
        guildId: String(msg.guildId ?? ""),
        msgSeq,
        emojiId,
        count,
    };
}

function displayName(user: ReactionUserInfo): string {
    return user.nickName.trim() || user.uin;
}

function createAvatar(user: ReactionUserInfo | null): HTMLElement {
    const avatar = document.createElement("span");
    avatar.className = "cu-reaction-avatar";
    if (!user) {
        avatar.classList.add("is-placeholder");
        return avatar;
    }

    const letter = [
        ...displayName(user),
    ][0] ?? "?";
    const sources = [user.avatarPath, user.avatarUrl].filter(Boolean);
    if (sources.length === 0) {
        avatar.textContent = letter;
        return avatar;
    }

    const img = document.createElement("img");
    img.alt = "";
    img.draggable = false;
    let cursor = 0;
    img.addEventListener("error", () => {
        cursor += 1;
        if (cursor < sources.length) {
            img.src = sources[cursor]!;
            return;
        }
        img.remove();
        avatar.textContent = letter;
    });
    img.src = sources[0]!;
    avatar.append(img);
    return avatar;
}

function cloneExpression(chip: HTMLElement): Node | null {
    const source = chip.querySelector<HTMLElement>(".reaction-item-expression");
    if (!source) {
        return null;
    }
    if (source instanceof HTMLCanvasElement) {
        const copy = document.createElement("canvas");
        copy.width = source.width;
        copy.height = source.height;
        copy.getContext("2d")?.drawImage(source, 0, 0);
        return copy;
    }
    return source.cloneNode(true);
}

export class ReactionAvatarsFeature implements RendererFeature {
    readonly id = "reaction-avatars";

    private enabled = true;
    private disposed = false;
    private styleHandle: CloverStyleHandle | null = null;
    private readonly cleanups: Cleanup[] = [];
    private readonly tracked = new Set<CloverVueInstance>();
    private readonly cache = new Map<string, UserCacheEntry>();
    private readonly waiting: Array<() => void> = [];
    private activeFetches = 0;

    private panelCleanup: Cleanup | null = null;
    private panelToken = 0;

    init(config: CloverUtilsConfig): void {
        this.disposed = false;
        this.enabled = config.chatInteraction.reactionAvatars;
        this.styleHandle = dom.injectStyle(REACTION_AVATAR_CSS, {
            id: STYLE_ID,
            kinds: ["main", "chat", "guild", "record"],
        });

        this.cleanups.push(
            vue.onComponent(
                {
                    props: ["reactionData", "msgRecord"],
                },
                {
                    mounted: inst => {
                        this.sync(inst);
                    },
                    updated: inst => {
                        this.sync(inst);
                    },
                    unmounted: inst => {
                        this.tracked.delete(inst);
                    },
                },
            ),
        );

        const onContextMenu = (ev: MouseEvent): void => {
            if (!this.enabled) {
                return;
            }
            const target = ev.target instanceof Element
                ? ev.target
                : null;
            const chip = target?.closest<HTMLElement>(`.${CHIP_CLASS}`);
            if (!chip) {
                return;
            }
            const inst = vue.getInstance(chip);
            if (!inst || inst.el !== chip || !readQuery(inst)) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            void this.openMemberList(inst, chip);
        };
        document.addEventListener("contextmenu", onContextMenu, true);
        this.cleanups.push(() => {
            document.removeEventListener("contextmenu", onContextMenu, true);
        });
    }

    onConfigChange(next: CloverUtilsConfig): void {
        const enabled = next.chatInteraction.reactionAvatars;
        if (enabled === this.enabled) {
            return;
        }
        this.enabled = enabled;
        if (!enabled) {
            this.closeMemberList();
        }
        for (const inst of this.tracked) {
            this.sync(inst);
        }
    }

    dispose(): void {
        this.disposed = true;
        this.closeMemberList();
        for (const off of this.cleanups.splice(0).toReversed()) {
            off();
        }
        for (const inst of this.tracked) {
            if (inst.el instanceof HTMLElement) {
                this.removeStack(inst.el);
            }
        }
        this.tracked.clear();
        this.cache.clear();
        this.waiting.length = 0;
        this.styleHandle?.();
        this.styleHandle = null;
    }

    private sync(inst: CloverVueInstance): void {
        const el = inst.el;
        if (!(el instanceof HTMLElement) || !el.classList.contains(CHIP_CLASS)) {
            return;
        }
        this.tracked.add(inst);

        const query = this.enabled
            ? readQuery(inst)
            : null;
        if (!query || query.count > MAX_STACK) {
            this.removeStack(el);
            return;
        }

        const { key, entry } = this.getEntry(query);
        const stack = this.findStack(el);

        if (entry.users) {
            if (entry.users.length === 0) {
                this.removeStack(el);
            }
            else if (stack?.dataset.key !== key || stack.dataset.ready !== "1") {
                this.paint(el, key, entry.users);
            }
            return;
        }

        if (stack?.dataset.key === key) {
            return;
        }
        this.paintPlaceholders(el, key, query.count);
        void entry.promise.then(users => {
            if (this.disposed || !el.isConnected || this.findStack(el)?.dataset.key !== key) {
                return;
            }
            if (users.length === 0) {
                this.removeStack(el);
            }
            else {
                this.paint(el, key, users);
            }
        });
    }

    private getCacheKey(query: ReactionQuery): string {
        return `${query.chatType}:${query.peerUid}:${query.msgSeq}:${query.emojiId}:${query.count}`;
    }

    private readFreshCache(key: string): UserCacheEntry | null {
        const existing = this.cache.get(key);
        if (!existing) {
            return null;
        }
        const ttl = existing.users?.length === 0
            ? EMPTY_CACHE_TTL_MS
            : CACHE_TTL_MS;
        if (Date.now() - existing.at <= ttl) {
            return existing;
        }
        this.cache.delete(key);
        return null;
    }

    private getEntry(query: ReactionQuery): { key: string; entry: UserCacheEntry } {
        const key = this.getCacheKey(query);
        const existing = this.readFreshCache(key);
        if (existing) {
            return { key, entry: existing };
        }

        const entry: UserCacheEntry = {
            users: null,
            promise: this.fetchUsers(query, query.count).then(users => {
                entry.users = users;
                return users;
            }),
            at: Date.now(),
        };
        setBoundedMap(this.cache, key, entry, CACHE_MAX_ENTRIES);
        return { key, entry };
    }

    private async fetchUsers(query: ReactionQuery, count: number): Promise<ReactionUserInfo[]> {
        await this.acquire();
        try {
            return await cloverUtilsApi.getReactionUsers({
                chatType: query.chatType,
                peerUid: query.peerUid,
                guildId: query.guildId,
                msgSeq: query.msgSeq,
                emojiId: query.emojiId,
                count,
            });
        }
        catch {
            return [];
        }
        finally {
            this.release();
        }
    }

    private async acquire(): Promise<void> {
        if (this.activeFetches < MAX_CONCURRENT_FETCH) {
            this.activeFetches += 1;
            return;
        }
        await new Promise<void>(resolve => {
            this.waiting.push(resolve);
        });
    }

    private release(): void {
        const next = this.waiting.shift();
        if (next) {
            next();
            return;
        }
        this.activeFetches -= 1;
    }

    private findStack(el: HTMLElement): HTMLElement | null {
        return el.querySelector<HTMLElement>(`:scope > .${STACK_CLASS}`);
    }

    private ensureStack(el: HTMLElement): HTMLElement {
        const existing = this.findStack(el);
        if (existing) {
            return existing;
        }
        const stack = document.createElement("span");
        stack.className = STACK_CLASS;
        el.append(stack);
        return stack;
    }

    private removeStack(el: HTMLElement): void {
        this.findStack(el)?.remove();
    }

    private paintPlaceholders(el: HTMLElement, key: string, count: number): void {
        const stack = this.ensureStack(el);
        const size = Math.min(count, MAX_STACK);
        stack.dataset.key = key;
        stack.dataset.ready = "0";
        stack.dataset.count = String(size);
        stack.replaceChildren(...Array.from({ length: size }, () => createAvatar(null)));
    }

    private paint(el: HTMLElement, key: string, users: ReactionUserInfo[]): void {
        const shown = users.slice(0, MAX_STACK);
        const stack = this.ensureStack(el);
        stack.dataset.key = key;
        stack.dataset.ready = "1";
        stack.dataset.count = String(shown.length);
        stack.replaceChildren(...shown.map(user => createAvatar(user)));
    }

    private async openMemberList(inst: CloverVueInstance, chip: HTMLElement): Promise<void> {
        const query = readQuery(inst);
        if (!query) {
            return;
        }
        this.closeMemberList();
        const token = this.panelToken;

        const root = document.createElement("div");
        root.className = "cu-reaction-panel cu-cjk-skip";

        const head = document.createElement("div");
        head.className = "cu-reaction-panel-head";
        const emojiHolder = document.createElement("span");
        emojiHolder.className = "cu-reaction-panel-emoji";
        const expression = cloneExpression(chip);
        if (expression) {
            emojiHolder.append(expression);
        }
        const title = document.createElement("span");
        title.textContent = `${query.count} 人贴了表情`;
        head.append(emojiHolder, title);

        const body = document.createElement("div");
        body.className = "cu-reaction-panel-body";
        const status = document.createElement("div");
        status.className = "cu-reaction-panel-status";
        status.textContent = "加载中";
        body.append(status);

        root.append(head, body);
        document.body.append(root);
        this.placePanel(root, chip);

        const onOutside = (ev: Event): void => {
            if (!(ev.target instanceof Node) || !root.contains(ev.target)) {
                this.closeMemberList();
            }
        };
        const onKeyDown = (ev: KeyboardEvent): void => {
            if (ev.key === "Escape") {
                this.closeMemberList();
            }
        };
        const onDismiss = (): void => {
            this.closeMemberList();
        };
        document.addEventListener("pointerdown", onOutside, true);
        document.addEventListener("wheel", onOutside, true);
        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("blur", onDismiss);
        window.addEventListener("resize", onDismiss);
        this.panelCleanup = () => {
            document.removeEventListener("pointerdown", onOutside, true);
            document.removeEventListener("wheel", onOutside, true);
            window.removeEventListener("keydown", onKeyDown, true);
            window.removeEventListener("blur", onDismiss);
            window.removeEventListener("resize", onDismiss);
            root.remove();
        };

        const cached = query.count <= MAX_STACK
            ? this.readFreshCache(this.getCacheKey(query))
            : null;
        const users = cached?.users && cached.users.length > 0
            ? cached.users
            : await this.fetchUsers(query, Math.min(query.count, LIST_FETCH_LIMIT));
        if (token !== this.panelToken || !root.isConnected) {
            return;
        }

        if (users.length === 0) {
            status.textContent = "暂无数据";
            return;
        }
        body.replaceChildren(...users.map(user => {
            const row = document.createElement("div");
            row.className = "cu-reaction-row";
            const name = document.createElement("span");
            name.className = "cu-reaction-row-name";
            const label = displayName(user);
            name.textContent = label;
            name.title = label;
            row.append(createAvatar(user), name);
            return row;
        }));
        this.placePanel(root, chip);
    }

    private placePanel(root: HTMLElement, chip: HTMLElement): void {
        const anchor = chip.getBoundingClientRect();
        const size = root.getBoundingClientRect();
        const margin = 8;
        const left = Math.min(
            Math.max(margin, anchor.left),
            window.innerWidth - size.width - margin,
        );
        let top = anchor.bottom + 6;
        if (top + size.height > window.innerHeight - margin) {
            top = Math.max(margin, anchor.top - size.height - 6);
        }
        root.style.left = `${Math.round(left)}px`;
        root.style.top = `${Math.round(top)}px`;
    }

    private closeMemberList(): void {
        this.panelToken += 1;
        this.panelCleanup?.();
        this.panelCleanup = null;
    }
}
