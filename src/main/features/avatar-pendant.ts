import type { Cleanup } from "@clovernt/sdk";
import type { AvatarPendantQuery } from "../../shared";
import type { MainFeature, MainFeatureEnv } from "./types";

import { BRIDGE_RPC, normalizeNumericId, toAppImgUrl } from "../../shared";

interface CachedUserPendant {
    pendantId: string;
    expiresAt: number;
}

interface CachedPendantUrl {
    url: string;
    expiresAt: number;
}

interface MessageEventWithVasLike {
    senderUid?: unknown;
    senderUin?: unknown;
    vasInfo?: {
        pendantId?: unknown;
    } | null;
}

const USER_PENDANT_TTL_MS = 15 * 60 * 1000;
const NEGATIVE_PENDANT_TTL_MS = 5 * 60 * 1000;
const PENDANT_URL_TTL_MS = 60 * 60 * 1000;
const NEGATIVE_URL_TTL_MS = 90 * 1000;
const MAX_CACHE_ENTRIES = 2048;

function normalizeHttpsUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return "";
    }
    if (
        trimmed.startsWith("http://gxh.vip.qq.com/")
        || trimmed.startsWith("http://gxh.material.qq.com/")
    ) {
        return `https://${trimmed.slice("http://".length)}`;
    }
    return trimmed.startsWith("https://") || trimmed.startsWith("http://")
        ? trimmed
        : "";
}

export class AvatarPendantFeature implements MainFeature {
    readonly id = "avatar-pendant";

    private env!: MainFeatureEnv;
    private cleanups: Cleanup[] = [];
    private userCache = new Map<string, CachedUserPendant>();
    private pendantUrlCache = new Map<string, CachedPendantUrl>();
    private guildPendantUrlCache = new Map<string, string>();
    private inflightUser = new Map<string, Promise<string>>();
    private inflightPendantUrl = new Map<string, Promise<string>>();

    init(env: MainFeatureEnv): void {
        this.env = env;
        const { ctx } = env;

        const msgEventId = ctx.events.on("message", (rawEv: unknown) => {
            if (!rawEv || typeof rawEv !== "object") {
                return;
            }
            const ev = rawEv as MessageEventWithVasLike;
            if (!ev.vasInfo || typeof ev.vasInfo !== "object") {
                return;
            }
            const pid = normalizeNumericId(ev.vasInfo.pendantId);
            if (!pid) {
                return;
            }
            const uid = typeof ev.senderUid === "string"
                ? ev.senderUid.trim()
                : "";
            const uin = normalizeNumericId(ev.senderUin);
            if (uid) {
                this.setUserCache(`uid:${uid}`, pid, USER_PENDANT_TTL_MS);
            }
            if (uin) {
                this.setUserCache(`uin:${uin}`, pid, USER_PENDANT_TTL_MS);
            }
        });
        this.cleanups.push(() => {
            ctx.events.off(msgEventId);
        });

        ctx.bridge.handle(
            BRIDGE_RPC.RESOLVE_AVATAR_PENDANTS,
            async (rawQueries: unknown): Promise<Record<string, string>> => {
                if (
                    !env.config.get().enhancement.restoreAvatarPendant
                    || !Array.isArray(rawQueries)
                ) {
                    return {};
                }
                const queries = (rawQueries as AvatarPendantQuery[]).slice(0, 64);
                const result: Record<string, string> = {};
                await Promise.all(
                    queries.map(async q => {
                        if (!q || typeof q !== "object" || typeof q.key !== "string" || !q.key) {
                            return;
                        }
                        result[q.key] = await this.resolveSingleQuery(q);
                    }),
                );
                return result;
            },
            { exposure: "renderer" },
        );
    }

    dispose(): void {
        for (const fn of this.cleanups.splice(0).toReversed()) {
            fn();
        }
        this.userCache.clear();
        this.pendantUrlCache.clear();
        this.guildPendantUrlCache.clear();
        this.inflightUser.clear();
        this.inflightPendantUrl.clear();
    }

    private setUserCache(cacheKey: string, pendantId: string, ttlMs: number): void {
        if (this.userCache.size >= MAX_CACHE_ENTRIES && !this.userCache.has(cacheKey)) {
            const oldest = this.userCache.keys().next().value;
            if (typeof oldest === "string") {
                this.userCache.delete(oldest);
            }
        }
        this.userCache.set(cacheKey, {
            pendantId,
            expiresAt: Date.now() + ttlMs,
        });
    }

    private getUserCache(cacheKey: string): string | undefined {
        const hit = this.userCache.get(cacheKey);
        if (!hit) {
            return undefined;
        }
        if (Date.now() > hit.expiresAt) {
            this.userCache.delete(cacheKey);
            return undefined;
        }
        return hit.pendantId;
    }

    private getPendantUrlCache(pendantId: string): string | undefined {
        const hit = this.pendantUrlCache.get(pendantId);
        if (!hit) {
            return undefined;
        }
        if (Date.now() > hit.expiresAt) {
            this.pendantUrlCache.delete(pendantId);
            return undefined;
        }
        return hit.url;
    }

    private setPendantUrlCache(pendantId: string, url: string): void {
        this.pendantUrlCache.set(pendantId, {
            url,
            expiresAt: Date.now() + (url ? PENDANT_URL_TTL_MS : NEGATIVE_URL_TTL_MS),
        });
    }

    private async resolveSingleQuery(q: AvatarPendantQuery): Promise<string> {
        const guildMeta
            = typeof q.guildAvatarPendant === "string"
                ? q.guildAvatarPendant.trim()
                : "";
        if (guildMeta) {
            const cachedGuild = this.guildPendantUrlCache.get(guildMeta);
            if (cachedGuild !== undefined) {
                return cachedGuild;
            }
            try {
                const rawUrl = await this.env.ctx.nt.guild.getFullAvatarPendantUrl(guildMeta);
                const normalized = normalizeHttpsUrl(rawUrl);
                this.guildPendantUrlCache.set(guildMeta, normalized);
                return normalized;
            }
            catch {
                return "";
            }
        }

        let pendantId = normalizeNumericId(q.pendantId);
        const uid = typeof q.uid === "string"
            ? q.uid.trim()
            : "";
        const uin = normalizeNumericId(q.uin);

        if (pendantId) {
            if (uid) {
                this.setUserCache(`uid:${uid}`, pendantId, USER_PENDANT_TTL_MS);
            }
            if (uin) {
                this.setUserCache(`uin:${uin}`, pendantId, USER_PENDANT_TTL_MS);
            }
        }
        else {
            pendantId = await this.lookupUserPendantId(uid, uin);
        }

        return pendantId
            ? this.resolvePendantImageUrl(pendantId)
            : "";
    }

    private async lookupUserPendantId(uid: string, uin: string): Promise<string> {
        if (uid) {
            const cached = this.getUserCache(`uid:${uid}`);
            if (cached !== undefined) {
                return cached;
            }
        }
        if (uin) {
            const cached = this.getUserCache(`uin:${uin}`);
            if (cached !== undefined) {
                return cached;
            }
        }

        const dedupeKey = uid
            ? `uid:${uid}`
            : uin
                ? `uin:${uin}`
                : "";
        if (!dedupeKey) {
            return "";
        }

        const existing = this.inflightUser.get(dedupeKey);
        if (existing) {
            return existing;
        }

        const task = (async (): Promise<string> => {
            try {
                if (!this.env.ctx.nt.isReady()) {
                    return "";
                }
                const info = uid
                    ? await this.env.ctx.nt.vas.getUserVasInfoByUid(uid, false)
                    : await this.env.ctx.nt.vas.getUserVasInfo(uin, false);
                const pid = info
                    ? normalizeNumericId(info.pendantId)
                    : "";
                const ttl = pid ? USER_PENDANT_TTL_MS : NEGATIVE_PENDANT_TTL_MS;
                if (uid) {
                    this.setUserCache(`uid:${uid}`, pid, ttl);
                }
                if (uin) {
                    this.setUserCache(`uin:${uin}`, pid, ttl);
                }
                return pid;
            }
            catch {
                if (uid) {
                    this.setUserCache(`uid:${uid}`, "", NEGATIVE_PENDANT_TTL_MS);
                }
                if (uin) {
                    this.setUserCache(`uin:${uin}`, "", NEGATIVE_PENDANT_TTL_MS);
                }
                return "";
            }
            finally {
                this.inflightUser.delete(dedupeKey);
            }
        })();

        this.inflightUser.set(dedupeKey, task);
        return task;
    }

    private async resolvePendantImageUrl(pendantId: string): Promise<string> {
        const cached = this.getPendantUrlCache(pendantId);
        if (cached !== undefined) {
            return cached;
        }

        const existing = this.inflightPendantUrl.get(pendantId);
        if (existing) {
            return existing;
        }

        const task = (async (): Promise<string> => {
            try {
                if (!this.env.ctx.nt.isReady()) {
                    return "";
                }
                const res = await this.env.ctx.nt.vas.getAvatarPendantResource(
                    pendantId,
                    true,
                );
                let url = "";
                if (res && typeof res.localStaticPath === "string" && res.localStaticPath.trim()) {
                    url = toAppImgUrl(res.localStaticPath);
                }
                else if (res && typeof res.staticUrl === "string" && res.staticUrl.trim()) {
                    url = normalizeHttpsUrl(res.staticUrl);
                }
                this.setPendantUrlCache(pendantId, url);
                return url;
            }
            catch {
                this.setPendantUrlCache(pendantId, "");
                return "";
            }
            finally {
                this.inflightPendantUrl.delete(pendantId);
            }
        })();

        this.inflightPendantUrl.set(pendantId, task);
        return task;
    }
}
