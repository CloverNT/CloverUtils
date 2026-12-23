import type { Cleanup, FriendPokeEvent, GroupPokeEvent } from "@clovernt/sdk";
import type { PokeStreamEvent } from "../../shared";

import type { MainFeature, MainFeatureEnv } from "./types";
import { BRIDGE_STREAM, normalizeNumericId, parseIdSet } from "../../shared";

const MAX_EVENT_AGE_MS = 60_000;
const DEDUPE_TTL_MS = 30_000;
const ECHO_SUPPRESS_TTL_MS = 6_000;

function toTimestampMs(raw: unknown): number {
    let n = 0;
    if (typeof raw === "bigint") {
        n = Number(raw);
    }
    else if (typeof raw === "number") {
        n = raw;
    }
    else if (typeof raw === "string" && raw.trim()) {
        n = Number(raw.trim());
    }
    if (!Number.isFinite(n) || n <= 0)
        return 0;
    return n < 1_000_000_000_000
        ? n * 1000
        : n;
}

function isFreshTimestamp(tsMs: number): boolean {
    if (tsMs <= 0)
        return true;
    return Math.abs(Date.now() - tsMs) <= MAX_EVENT_AGE_MS;
}

export class AutoPokeFeature implements MainFeature {
    readonly id = "auto-poke";

    private env!: MainFeatureEnv;
    private readonly cooldownMap = new Map<string, number>();
    private readonly seenPokeFingerprints = new Map<string, number>();
    private readonly recentAutoSentEchoKeys = new Map<string, number>();
    private readonly uinToUidCache = new Map<string, string>();
    private readonly cleanups: Cleanup[] = [];

    init(env: MainFeatureEnv): void {
        this.env = env;

        env.ctx.bridge.createStream(BRIDGE_STREAM.POKE_EVENT, {
            exposure: "renderer",
            capacity: 64,
            maxBatchSize: 16,
            overflow: "dropOldest",
        });

        const groupEventId = env.ctx.events.on(
            "clovernt:group-poke",
            (ev: GroupPokeEvent) => {
                void this.handleGroupPokeEvent(ev);
            },
        );
        const friendEventId = env.ctx.events.on(
            "clovernt:friend-poke",
            (ev: FriendPokeEvent) => {
                void this.handleFriendPokeEvent(ev);
            },
        );

        this.cleanups.push(
            () => env.ctx.events.off(groupEventId),
            () => env.ctx.events.off(friendEventId),
        );
    }

    dispose(): void {
        this.cooldownMap.clear();
        this.seenPokeFingerprints.clear();
        this.recentAutoSentEchoKeys.clear();
        this.uinToUidCache.clear();
        for (const off of this.cleanups.splice(0).toReversed()) {
            off();
        }
    }

    private async resolveUidForUin(uin: string, selfUin: string, selfUid: string): Promise<string> {
        if (!uin) {
            return "";
        }
        if (selfUin && uin === selfUin && selfUid) {
            return selfUid;
        }
        const cached = this.uinToUidCache.get(uin);
        if (cached) {
            return cached;
        }
        try {
            const syncUid = this.env.ctx.nt.user.getCachedUid(uin);
            if (typeof syncUid === "string" && syncUid.trim()) {
                const trimmed = syncUid.trim();
                this.uinToUidCache.set(uin, trimmed);
                return trimmed;
            }
            const resolved = await this.env.ctx.nt.user.resolveUid(uin);
            if (typeof resolved === "string" && resolved.trim()) {
                const trimmed = resolved.trim();
                this.uinToUidCache.set(uin, trimmed);
                return trimmed;
            }
        }
        catch {}
        return "";
    }

    private consumeDuplicateOrRecordPoke(info: {
        isGroup: boolean;
        groupId?: string;
        senderUin: string;
        targetUin: string;
        tsMs: number;
    }): boolean {
        const now = Date.now();
        const echoKey = `${
            info.isGroup
                ? `g:${info.groupId}`
                : "f"
        }:${info.senderUin}:${info.targetUin}`;
        const autoSentAt = this.recentAutoSentEchoKeys.get(echoKey);
        if (autoSentAt !== undefined) {
            if (now - autoSentAt < ECHO_SUPPRESS_TTL_MS) {
                this.recentAutoSentEchoKeys.delete(echoKey);
                return true;
            }
            this.recentAutoSentEchoKeys.delete(echoKey);
        }

        const tsBucket
            = info.tsMs > 0
                ? Math.floor(info.tsMs / 1000)
                : Math.floor(now / 2000);
        const fp = `${echoKey}:${tsBucket}`;
        const prevSeen = this.seenPokeFingerprints.get(fp);
        if (prevSeen !== undefined && now - prevSeen < DEDUPE_TTL_MS) {
            return true;
        }
        this.seenPokeFingerprints.set(fp, now);
        if (this.seenPokeFingerprints.size > 256) {
            for (const [k, t] of this.seenPokeFingerprints.entries()) {
                if (now - t > DEDUPE_TTL_MS) {
                    this.seenPokeFingerprints.delete(k);
                }
            }
        }
        return false;
    }

    private async handleGroupPokeEvent(ev: GroupPokeEvent): Promise<void> {
        const self = await this.env.refreshSelf();
        const groupId = normalizeNumericId(ev.groupId);
        const senderUin = normalizeNumericId(ev.senderUin);
        const targetUin = normalizeNumericId(ev.targetUin);
        const tsMs = toTimestampMs(ev.timestamp);

        if (!groupId || !senderUin || !targetUin)
            return;
        if (!isFreshTimestamp(tsMs))
            return;

        if (
            this.consumeDuplicateOrRecordPoke({
                isGroup: true,
                groupId,
                senderUin,
                targetUin,
                tsMs,
            })
        ) {
            return;
        }

        const targetUid = await this.resolveUidForUin(targetUin, self.uin, self.uid);
        this.pushPokeStream({
            isGroup: true,
            groupId,
            peerUid: groupId,
            senderUin,
            targetUin,
            targetUid: targetUid || undefined,
            timestamp: tsMs || Date.now(),
        });

        if (!self.uin || targetUin !== self.uin || senderUin === self.uin)
            return;

        this.scheduleAutoPokeBack({
            isGroup: true,
            groupId,
            senderUin,
        });
    }

    private async handleFriendPokeEvent(ev: FriendPokeEvent): Promise<void> {
        const self = await this.env.refreshSelf();
        const senderUin = normalizeNumericId(ev.senderUin);
        const targetUin = normalizeNumericId(ev.targetUin);
        const tsMs = toTimestampMs(ev.timestamp);

        if (!senderUin || !targetUin)
            return;
        if (!isFreshTimestamp(tsMs))
            return;

        if (
            this.consumeDuplicateOrRecordPoke({
                isGroup: false,
                senderUin,
                targetUin,
                tsMs,
            })
        ) {
            return;
        }

        const otherUin = self.uin && senderUin === self.uin
            ? targetUin
            : senderUin;
        const [peerUid, targetUid] = await Promise.all([
            this.resolveUidForUin(otherUin, self.uin, self.uid),
            this.resolveUidForUin(targetUin, self.uin, self.uid),
        ]);

        this.pushPokeStream({
            isGroup: false,
            peerUid: peerUid || undefined,
            senderUin,
            targetUin,
            targetUid: targetUid || undefined,
            timestamp: tsMs || Date.now(),
        });

        if (!self.uin || targetUin !== self.uin || senderUin === self.uin)
            return;

        this.scheduleAutoPokeBack({
            isGroup: false,
            senderUin,
        });
    }

    private pushPokeStream(payload: PokeStreamEvent): void {
        if (!this.env.config.get().chatInteraction.pokeAvatarSpring)
            return;
        try {
            this.env.ctx.bridge.pushStream(BRIDGE_STREAM.POKE_EVENT, payload);
        }
        catch {}
    }

    private scheduleAutoPokeBack(info: {
        isGroup: boolean;
        groupId?: string;
        senderUin: string;
    }): void {
        const cooldownKey = info.isGroup
            ? `group:${info.groupId}:${info.senderUin}`
            : `friend:${info.senderUin}`;

        if (!this.shouldTrigger(cooldownKey, info.senderUin, info.groupId)) {
            return;
        }

        const delayMs = this.computeDelayMs();
        if (info.isGroup && info.groupId) {
            const { groupId } = info;
            this.env.ctx.setTimeout(() => {
                void this.executeGroupPoke(groupId, info.senderUin);
            }, delayMs);
        }
        else {
            this.env.ctx.setTimeout(() => {
                void this.executeFriendPoke(info.senderUin);
            }, delayMs);
        }
    }

    private shouldTrigger(
        cooldownKey: string,
        senderUinStr: string,
        groupIdStr?: string,
    ): boolean {
        const cfg = this.env.config.get().autoPoke;
        if (!cfg.enabled)
            return false;

        if (groupIdStr) {
            if (!cfg.groupEnabled || parseIdSet(cfg.ignoreGroups).has(groupIdStr))
                return false;
        }
        else if (!cfg.friendEnabled) {
            return false;
        }

        if (parseIdSet(cfg.ignoreUins).has(senderUinStr))
            return false;

        const now = Date.now();
        const cooldownMs = cfg.cooldownSec * 1000;
        if (cooldownMs > 0) {
            const last = this.cooldownMap.get(cooldownKey) ?? 0;
            if (now - last < cooldownMs) {
                return false;
            }
        }

        if (cfg.probability < 100 && Math.random() * 100 >= cfg.probability) {
            return false;
        }

        this.cooldownMap.set(cooldownKey, now);
        if (this.cooldownMap.size > 256) {
            const maxAge = Math.max(cooldownMs, 60_000);
            for (const [k, ts] of this.cooldownMap.entries()) {
                if (now - ts > maxAge) {
                    this.cooldownMap.delete(k);
                }
            }
        }
        return true;
    }

    private computeDelayMs(): number {
        const cfg = this.env.config.get().autoPoke;
        const jitter
            = cfg.jitterMs > 0
                ? Math.floor(Math.random() * (cfg.jitterMs + 1))
                : 0;
        return Math.max(0, cfg.delayMs + jitter);
    }

    private async executeGroupPoke(
        groupIdStr: string,
        targetUinStr: string,
    ): Promise<void> {
        if (!this.env.config.get().autoPoke.enabled)
            return;
        try {
            const self = this.env.getSelf();
            await this.env.ctx.nt.message.sendGroupPoke(groupIdStr, targetUinStr);
            this.env.stats.autoPokeCount += 1;
            this.env.stats.autoPokeGroupCount += 1;
            this.env.stats.lastPokeBackTime = Date.now();
            if (self.uin) {
                this.recentAutoSentEchoKeys.set(
                    `g:${groupIdStr}:${self.uin}:${targetUinStr}`,
                    Date.now(),
                );
            }
            const targetUid = await this.resolveUidForUin(targetUinStr, self.uin, self.uid);
            this.pushPokeStream({
                isGroup: true,
                groupId: groupIdStr,
                peerUid: groupIdStr,
                senderUin: self.uin,
                targetUin: targetUinStr,
                targetUid: targetUid || undefined,
                timestamp: Date.now(),
            });
        }
        catch (err) {
            this.env.ctx.logger.warn(
                `[AutoPoke] Failed to send group poke (${groupIdStr} -> ${targetUinStr}): ${String(err)}`,
            );
        }
    }

    private async executeFriendPoke(targetUinStr: string): Promise<void> {
        if (!this.env.config.get().autoPoke.enabled)
            return;
        try {
            const self = this.env.getSelf();
            await this.env.ctx.nt.message.sendFriendPoke(targetUinStr);
            this.env.stats.autoPokeCount += 1;
            this.env.stats.autoPokeFriendCount += 1;
            this.env.stats.lastPokeBackTime = Date.now();
            if (self.uin) {
                this.recentAutoSentEchoKeys.set(
                    `f:${self.uin}:${targetUinStr}`,
                    Date.now(),
                );
            }
            const targetUid = await this.resolveUidForUin(targetUinStr, self.uin, self.uid);
            this.pushPokeStream({
                isGroup: false,
                peerUid: targetUid || undefined,
                senderUin: self.uin,
                targetUin: targetUinStr,
                targetUid: targetUid || undefined,
                timestamp: Date.now(),
            });
        }
        catch (err) {
            this.env.ctx.logger.warn(
                `[AutoPoke] Failed to send friend poke (${targetUinStr}): ${String(err)}`,
            );
        }
    }
}
