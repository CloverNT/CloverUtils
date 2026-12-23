import type { ReactionUserInfo, ReactionUsersQuery } from "../../shared";
import type { MainFeature, MainFeatureEnv } from "./types";

import {
    BRIDGE_RPC,
    normalizeNumericId,
    setBoundedMap,
    toAppImgUrl,
} from "../../shared";

interface CachedAvatar {
    avatarPath: string;
    avatarUrl: string;
    expiresAt: number;
}

interface FriendName {
    remark: string;
    nickname: string;
}

interface FriendNameIndex {
    byUin: Map<string, FriendName>;
    byUid: Map<string, FriendName>;
    expiresAt: number;
}

interface GroupMemberName {
    card: string;
    nickname: string;
}

interface GroupNameIndex {
    byUin: Map<string, GroupMemberName>;
    byUid: Map<string, GroupMemberName>;
    expiresAt: number;
}

interface CachedName {
    value: string;
    expiresAt: number;
}

const MAX_USERS = 200;
const AVATAR_SIZE = 100;
const AVATAR_TTL_MS = 10 * 60 * 1000;
const NAME_TTL_MS = 5 * 60 * 1000;
const EMPTY_TTL_MS = 15 * 1000;
const MAX_AVATAR_CACHE = 1024;
const MAX_GROUP_CACHE = 64;
const MAX_NAME_CACHE = 1024;
const CHAT_TYPE_GROUP = 2;
const CHAT_TYPE_GUILD = 4;

function pickValidNick(raw: string, uin: string): string {
    const trimmed = raw.trim();
    if (!trimmed || (uin && trimmed === uin)) {
        return "";
    }
    return trimmed;
}

function parseQuery(raw: unknown): ReactionUsersQuery | null {
    if (!raw || typeof raw !== "object") {
        return null;
    }
    const q = raw as Record<string, unknown>;
    const chatType = Number(q.chatType);
    const peerUid = typeof q.peerUid === "string"
        ? q.peerUid.trim()
        : "";
    const msgSeq = typeof q.msgSeq === "string"
        ? q.msgSeq.trim()
        : "";
    const emojiId = typeof q.emojiId === "string"
        ? q.emojiId.trim()
        : "";
    if (
        !Number.isInteger(chatType)
        || chatType <= 0
        || !peerUid
        || !/^[1-9]\d*$/.test(msgSeq)
        || !/^\d+$/.test(emojiId)
    ) {
        return null;
    }
    return {
        chatType,
        peerUid,
        guildId: typeof q.guildId === "string"
            ? q.guildId
            : "",
        msgSeq,
        emojiId,
        count: Math.min(Math.max(Math.trunc(Number(q.count)) || 1, 1), MAX_USERS),
    };
}

export class ReactionUsersFeature implements MainFeature {
    readonly id = "reaction-users";

    private env!: MainFeatureEnv;
    private readonly avatarCache = new Map<string, CachedAvatar>();
    private friendIndex: FriendNameIndex | null = null;
    private friendLoading: Promise<FriendNameIndex> | null = null;
    private readonly groupIndices = new Map<string, GroupNameIndex>();
    private readonly groupLoading = new Map<string, Promise<GroupNameIndex>>();
    private readonly nameCache = new Map<string, CachedName>();
    private readonly nameLoading = new Map<string, Promise<string>>();

    init(env: MainFeatureEnv): void {
        this.env = env;
        env.ctx.bridge.handle(
            BRIDGE_RPC.GET_REACTION_USERS,
            async (raw: unknown): Promise<ReactionUserInfo[]> => {
                const query = parseQuery(raw);
                if (!query || !env.config.get().chatInteraction.reactionAvatars) {
                    return [];
                }
                return this.queryUsers(query);
            },
            { exposure: "renderer" },
        );
    }

    dispose(): void {
        this.avatarCache.clear();
        this.friendIndex = null;
        this.friendLoading = null;
        this.groupIndices.clear();
        this.groupLoading.clear();
        this.nameCache.clear();
        this.nameLoading.clear();
    }

    private async queryUsers(query: ReactionUsersQuery): Promise<ReactionUserInfo[]> {
        try {
            const list = await this.env.ctx.nt.message.getEmojiLikesList(
                {
                    chatType: query.chatType,
                    peerUid: query.peerUid,
                    guildId: query.guildId ?? "",
                },
                Number(query.msgSeq),
                query.emojiId,
                query.count,
            );
            if (list.length === 0) {
                return [];
            }

            const isGroup = query.chatType === CHAT_TYPE_GROUP && /^\d+$/.test(query.peerUid);
            const [friendIndex, groupIndex] = query.chatType === CHAT_TYPE_GUILD
                ? [null, null]
                : await Promise.all([
                        this.getFriendIndex(),
                        isGroup
                            ? this.getGroupIndex(query.peerUid)
                            : Promise.resolve(null),
                    ]);
            const self = this.env.getSelf();

            return await Promise.all(
                list.map(async item => {
                    const uin = normalizeNumericId(item.uin);
                    const uid = item.uid.trim();
                    const [avatar, nickName] = await Promise.all([
                        this.resolveAvatar(uin),
                        this.resolveNickName(
                            query,
                            uin,
                            uid,
                            item.nickName,
                            friendIndex,
                            groupIndex,
                            self,
                        ),
                    ]);
                    return {
                        uid,
                        uin,
                        nickName,
                        avatarPath: avatar.avatarPath,
                        avatarUrl: avatar.avatarUrl,
                    };
                }),
            );
        }
        catch (err) {
            this.env.ctx.logger.warn(
                `[ReactionUsers] getEmojiLikesList failed (${query.chatType}:${query.peerUid}:${query.msgSeq}:${query.emojiId}): ${String(err)}`,
            );
            return [];
        }
    }

    private async getFriendIndex(): Promise<FriendNameIndex> {
        const now = Date.now();
        if (this.friendIndex && this.friendIndex.expiresAt > now) {
            return this.friendIndex;
        }
        if (this.friendLoading) {
            return this.friendLoading;
        }

        const task = (async (): Promise<FriendNameIndex> => {
            const byUin = new Map<string, FriendName>();
            const byUid = new Map<string, FriendName>();
            try {
                const friends = await this.env.ctx.nt.friend.getList(false);
                for (const friend of friends) {
                    const remark = friend.remark.trim();
                    const nickname = friend.nickname.trim();
                    if (!remark && !nickname) {
                        continue;
                    }
                    const entry: FriendName = { remark, nickname };
                    const uin = normalizeNumericId(friend.uin);
                    const uid = friend.uid.trim();
                    if (uin) {
                        byUin.set(uin, entry);
                    }
                    if (uid) {
                        byUid.set(uid, entry);
                    }
                }
            }
            catch {}

            const index: FriendNameIndex = {
                byUin,
                byUid,
                expiresAt: Date.now() + (byUin.size > 0 || byUid.size > 0
                    ? NAME_TTL_MS
                    : EMPTY_TTL_MS),
            };
            this.friendIndex = index;
            return index;
        })();

        this.friendLoading = task;
        try {
            return await task;
        }
        finally {
            if (this.friendLoading === task) {
                this.friendLoading = null;
            }
        }
    }

    private async getGroupIndex(groupId: string): Promise<GroupNameIndex> {
        const now = Date.now();
        const cached = this.groupIndices.get(groupId);
        if (cached && cached.expiresAt > now) {
            return cached;
        }
        const pending = this.groupLoading.get(groupId);
        if (pending) {
            return pending;
        }

        const task = (async (): Promise<GroupNameIndex> => {
            const byUin = new Map<string, GroupMemberName>();
            const byUid = new Map<string, GroupMemberName>();
            try {
                const members = await this.env.ctx.nt.group.getMemberList(groupId, false);
                for (const member of members) {
                    const card = member.card.trim();
                    const nickname = member.nickname.trim();
                    if (!card && !nickname) {
                        continue;
                    }
                    const entry: GroupMemberName = { card, nickname };
                    const uin = normalizeNumericId(member.uin);
                    const uid = member.uid.trim();
                    if (uin) {
                        byUin.set(uin, entry);
                    }
                    if (uid) {
                        byUid.set(uid, entry);
                    }
                }
            }
            catch {}

            const index: GroupNameIndex = {
                byUin,
                byUid,
                expiresAt: Date.now() + (byUin.size > 0 || byUid.size > 0
                    ? NAME_TTL_MS
                    : EMPTY_TTL_MS),
            };
            setBoundedMap(this.groupIndices, groupId, index, MAX_GROUP_CACHE);
            return index;
        })();

        this.groupLoading.set(groupId, task);
        try {
            return await task;
        }
        finally {
            if (this.groupLoading.get(groupId) === task) {
                this.groupLoading.delete(groupId);
            }
        }
    }

    private async resolveNickName(
        query: ReactionUsersQuery,
        uin: string,
        uid: string,
        rawNickName: string,
        friendIndex: FriendNameIndex | null,
        groupIndex: GroupNameIndex | null,
        self: { uin: string; uid: string; nickname: string },
    ): Promise<string> {
        const rawNick = pickValidNick(rawNickName, uin);
        if (query.chatType === CHAT_TYPE_GUILD) {
            return rawNick;
        }

        const friend = (uin
            ? friendIndex?.byUin.get(uin)
            : undefined)
        ?? (uid
            ? friendIndex?.byUid.get(uid)
            : undefined);
        const member = (uin
            ? groupIndex?.byUin.get(uin)
            : undefined)
        ?? (uid
            ? groupIndex?.byUid.get(uid)
            : undefined);
        const isSelf = (uin !== "" && uin === self.uin)
            || (uid !== "" && uid === self.uid);
        const selfNick = isSelf
            ? pickValidNick(self.nickname, uin)
            : "";

        const fast = query.chatType === CHAT_TYPE_GROUP
            ? friend?.remark || member?.card || member?.nickname || friend?.nickname || selfNick || rawNick
            : friend?.remark || friend?.nickname || selfNick || rawNick;
        if (fast) {
            return fast;
        }

        return this.resolveFallbackName(query, uin, uid);
    }

    private async resolveFallbackName(
        query: ReactionUsersQuery,
        uin: string,
        uid: string,
    ): Promise<string> {
        const idKey = uin || uid;
        if (!idKey) {
            return "";
        }
        const isGroup = query.chatType === CHAT_TYPE_GROUP && /^\d+$/.test(query.peerUid);
        const cacheKey = isGroup
            ? `${query.peerUid}:${idKey}`
            : idKey;

        const now = Date.now();
        const cached = this.nameCache.get(cacheKey);
        if (cached && cached.expiresAt > now) {
            return cached.value;
        }
        const pending = this.nameLoading.get(cacheKey);
        if (pending) {
            return pending;
        }

        const task = (async (): Promise<string> => {
            let resolved = "";
            if (isGroup && uin) {
                try {
                    const member = await this.env.ctx.nt.group.getMemberInfo(
                        query.peerUid,
                        uin,
                        false,
                    );
                    resolved = pickValidNick(member.card, uin)
                        || pickValidNick(member.nickname, uin);
                }
                catch {}
            }
            if (!resolved && (uid || uin)) {
                try {
                    const profile = uid
                        ? await this.env.ctx.nt.user.getProfileByUid(uid, false)
                        : await this.env.ctx.nt.user.getProfile(uin, false);
                    resolved = pickValidNick(profile.remark, uin)
                        || pickValidNick(profile.nickname, uin);
                }
                catch {}
            }

            setBoundedMap(
                this.nameCache,
                cacheKey,
                {
                    value: resolved,
                    expiresAt: Date.now() + (resolved
                        ? NAME_TTL_MS
                        : EMPTY_TTL_MS),
                },
                MAX_NAME_CACHE,
            );
            return resolved;
        })();

        this.nameLoading.set(cacheKey, task);
        try {
            return await task;
        }
        finally {
            if (this.nameLoading.get(cacheKey) === task) {
                this.nameLoading.delete(cacheKey);
            }
        }
    }

    private async resolveAvatar(uin: string): Promise<CachedAvatar> {
        if (!uin) {
            return { avatarPath: "", avatarUrl: "", expiresAt: 0 };
        }
        const cached = this.avatarCache.get(uin);
        if (cached && cached.expiresAt > Date.now()) {
            return cached;
        }

        let avatarPath = "";
        try {
            avatarPath = toAppImgUrl(
                await this.env.ctx.nt.avatar.getUserAvatarPath(uin, AVATAR_SIZE),
            );
        }
        catch {}

        const entry: CachedAvatar = {
            avatarPath,
            avatarUrl: this.env.ctx.nt.user.getAvatarUrl(uin, AVATAR_SIZE),
            expiresAt: Date.now() + AVATAR_TTL_MS,
        };
        setBoundedMap(this.avatarCache, uin, entry, MAX_AVATAR_CACHE);
        return entry;
    }
}
