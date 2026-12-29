import type { Cleanup } from "@clovernt/sdk";
import type { AvatarPendantQuery } from "../../shared";
import type { MainFeature, MainFeatureEnv } from "./types";

import {
    BRIDGE_RPC,
    normalizeNumericId,
    setBoundedMap,
    toAppImgUrl,
} from "../../shared";

interface CachedString {
    value: string;
    expiresAt: number;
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
    private userCache = new Map<string, CachedString>();
    private pendantUrlCache = new Map<string, CachedString>();
    private guildPendantUrlCache = new Map<string, string>();
    private inflightUser = new Map<string, Promise<string>>();
    private inflightPendantUrl = new Map<string, Promise<string>>();

    init(env: MainFeatureEnv): void {
        this.env = env;
        const { ctx } = env;

        const recordUserPendant = (uid: string, uin: string, rawPendantId: unknown): void => {
            const pid = normalizeNumericId(rawPendantId);
            const ttl = pid ? USER_PENDANT_TTL_MS : NEGATIVE_PENDANT_TTL_MS;
            if (uid) {
                this.setUserCache(`uid:${uid}`, pid, ttl);
            }
            if (uin) {
                this.setUserCache(`uin:${uin}`, pid, ttl);
            }
        };

        const msgEventId = ctx.events.monitor("clovernt:message", ev => {
            const pid = normalizeNumericId(ev.vasInfo?.pendantId);
            if (!pid) {
                return;
            }
            recordUserPendant(ev.senderUid.trim(), normalizeNumericId(ev.senderUin), pid);
        });
        const vasEventId = ctx.events.monitor("clovernt:vas-profile-change", ev => {
            recordUserPendant(
                ev.vasInfo.uid.trim(),
                normalizeNumericId(ev.vasInfo.uin),
                ev.vasInfo.pendantId,
            );
        });
        this.cleanups.push(
            () => {
                ctx.events.off(msgEventId);
            },
            () => {
                ctx.events.off(vasEventId);
            },
        );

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

    private setTtlCache(
        cache: Map<string, CachedString>,
        key: string,
        value: string,
        ttlMs: number,
    ): void {
        setBoundedMap(cache, key, { value, expiresAt: Date.now() + ttlMs }, MAX_CACHE_ENTRIES);
    }

    private getTtlCache(
        cache: Map<string, CachedString>,
        key: string,
    ): string | undefined {
        const hit = cache.get(key);
        if (!hit) {
            return undefined;
        }
        if (Date.now() > hit.expiresAt) {
            cache.delete(key);
            return undefined;
        }
        return hit.value;
    }

    private setUserCache(cacheKey: string, pendantId: string, ttlMs: number): void {
        this.setTtlCache(this.userCache, cacheKey, pendantId, ttlMs);
    }

    private setPendantUrlCache(pendantId: string, url: string): void {
        this.setTtlCache(
            this.pendantUrlCache,
            pendantId,
            url,
            url ? PENDANT_URL_TTL_MS : NEGATIVE_URL_TTL_MS,
        );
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
                setBoundedMap(this.guildPendantUrlCache, guildMeta, normalized, MAX_CACHE_ENTRIES);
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
            const cached = this.getTtlCache(this.userCache, `uid:${uid}`);
            if (cached !== undefined) {
                return cached;
            }
        }
        if (uin) {
            const cached = this.getTtlCache(this.userCache, `uin:${uin}`);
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
        const cached = this.getTtlCache(this.pendantUrlCache, pendantId);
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
