import type { Cleanup } from "@clovernt/sdk";
import type {
    AntiRecallConfig,
    AntiRecallStreamEvent,
    CloverUtilsConfig,
    CoreAntiRecallOptions,
    CoreAntiRecallStatus,
    CoreRecallEvent,
    RecallNotice,
} from "../../shared";

import type { MainFeature, MainFeatureEnv } from "./types";
import {
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    statSync,
    writeFileSync,
} from "node:fs";

import { join } from "node:path";
import {
    BRIDGE_RPC,
    BRIDGE_STREAM,
    CORE_BRIDGE_RPC,
    CORE_BRIDGE_STREAM,
} from "../../shared";

interface RawMessageLike {
    msgId?: string;
    __cloverRecalled?: RecallNotice;
    [key: string]: unknown;
}

const NOTICES_FILE_NAME = "anti-recall-notices.json";
const GROUP_MEMBER_CACHE_TTL_MS = 120_000;

const HISTORY_QUERY_CMD_RE
    = /(?:^|\/)(?:getAioFirstViewLatestMsgs(?:AndAddActiveChat)?|getMsgsIncludeSelf(?:AndAddActiveChat)?|getMsgs|getMsgsExt|getMsgsEx|getMsgsWithStatus|getMsgsBySeqAndCount|getMsgsBySeqList|getMsgsByMsgId|getMsgByClientSeqAndTime|getMsgsWithMsgTimeAndClientSeqForC2C|getSingleMsg|getMultiMsg|getLastMessageList|getDiscreteMsgsForGroup|getSourceOfReplyMsg(?:ByClientSeqAndTime)?|queryMsgsWithFilterEx(?:ForAIAssistant)?|queryPicOrVideoMsgs(?:Desktop)?|queryEmoticonMsgs|queryFileMsgsDesktop)$/;

const LIVE_RECV_PUSH_CMD_RE
    = /(?:^|\/)(?:onRecvMsg|onRecvActiveMsg|onAddSendMsg)$/;

function deserializeNoticesFile(rawText: string): RecallNotice[] {
    const parsed = JSON.parse(rawText) as { notices?: unknown } | undefined;
    if (!parsed || !Array.isArray(parsed.notices)) {
        return [];
    }
    return parsed.notices.filter((item): item is RecallNotice => {
        if (!item || typeof item !== "object")
            return false;
        const rec = item as Partial<RecallNotice>;
        return typeof rec.msgId === "string" && rec.msgId.length > 0;
    });
}

function extractMsgList(payload: unknown): RawMessageLike[] | null {
    if (!payload)
        return null;

    if (Array.isArray(payload)) {
        if (payload.length === 0)
            return null;
        const first: unknown = payload[0];
        if (Array.isArray(first)) {
            return first as RawMessageLike[];
        }
        if (first && typeof first === "object") {
            const firstObj = first as Record<string, unknown>;
            if (Array.isArray(firstObj.msgList)) {
                return firstObj.msgList as RawMessageLike[];
            }
            if (firstObj.msgRecord && typeof firstObj.msgRecord === "object") {
                return [firstObj.msgRecord as RawMessageLike];
            }
            if (typeof firstObj.msgId === "string") {
                return payload as RawMessageLike[];
            }
        }
        return null;
    }

    if (typeof payload === "object") {
        const obj = payload as Record<string, unknown>;
        if (Array.isArray(obj.msgList)) {
            return obj.msgList as RawMessageLike[];
        }
        if (obj.msgRecord && typeof obj.msgRecord === "object") {
            return [obj.msgRecord as RawMessageLike];
        }
        if (
            typeof obj.msgId === "string"
            && ("elements" in obj || "recallTime" in obj)
        ) {
            return [obj];
        }
    }

    return null;
}

function isExistingRegularFile(filePath: string): boolean {
    try {
        return existsSync(filePath) && statSync(filePath).isFile();
    }
    catch {
        return false;
    }
}

export class AntiRecallFeature implements MainFeature {
    readonly id = "anti-recall";

    private env!: MainFeatureEnv;
    private readonly recalledNotices = new Map<string, RecallNotice>();
    private readonly groupNameCache = new Map<
        string,
        { expiresAt: number; byUid: Map<string, string> }
    >();

    private readonly cleanups: Cleanup[] = [];

    private noticesFilePath = "";
    private saveTimer: NodeJS.Timeout | null = null;
    private noticesDirty = false;

    init(env: MainFeatureEnv): void {
        this.env = env;
        const { ctx } = env;

        this.noticesFilePath = join(ctx.dataDir, NOTICES_FILE_NAME);

        this.loadPersistedNotices();
        this.setupRendererBridgeEndpoints();
        this.connectNativeCoreUnit();
        this.installIpcHooks();

        ctx.onReady(async () => {
            await env.refreshSelf();
            void this.syncNativeCoreConfig();
        });

        ctx.logger.info(
            `AntiRecall initialized (restored ${this.recalledNotices.size} notice(s))`,
        );
    }

    onConfigChange(next: CloverUtilsConfig): void {
        void this.syncNativeCoreConfig();

        if (next.antiRecall.maxPersistCount < this.recalledNotices.size) {
            this.enforceNoticesLimit(next.antiRecall.maxPersistCount);
            this.scheduleSaveNotices();
        }
    }

    dispose(): void {
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        if (this.noticesDirty) {
            this.flushNoticesToDiskSync();
        }
        for (const off of this.cleanups.splice(0).toReversed()) {
            off();
        }
        this.groupNameCache.clear();
    }

    private connectNativeCoreUnit(): void {
        const { ctx } = this.env;

        const readyEventId = ctx.events.on(
            "core-hook-ready",
            (rawStatus: unknown) => {
                this.applyCoreHookStatus(rawStatus as CoreAntiRecallStatus | undefined);
                void this.syncNativeCoreConfig();
            },
        );
        this.cleanups.push(() => {
            ctx.events.off(readyEventId);
        });

        try {
            const subId = ctx.bridge.subscribe(
                CORE_BRIDGE_STREAM.RECALL_EVENT,
                batch => {
                    if (!Array.isArray(batch))
                        return;
                    for (const item of batch) {
                        if (item && typeof item === "object") {
                            this.handleNativeRecallEvent(item as CoreRecallEvent);
                        }
                    }
                },
            );
            this.cleanups.push(() => {
                ctx.bridge.unsubscribe(subId);
            });
        }
        catch (err) {
            ctx.logger.error(
                `[AntiRecall] Failed to subscribe native recall stream: ${String(err)}`,
            );
            return;
        }

        void this.bootstrapNativeCoreHandshake();
    }

    private async bootstrapNativeCoreHandshake(): Promise<void> {
        await this.syncNativeCoreConfig();
        try {
            const buffered = (await this.env.ctx.bridge.call(
                CORE_BRIDGE_RPC.DRAIN_BUFFERED_RECALLS,
            )) as CoreRecallEvent[] | undefined;
            if (Array.isArray(buffered)) {
                for (const ev of buffered) {
                    if (ev && typeof ev === "object") {
                        this.handleNativeRecallEvent(ev);
                    }
                }
            }
        }
        catch (err) {
            this.env.ctx.logger.debug(
                `[AntiRecall] Drain buffered recalls skipped: ${String(err)}`,
            );
        }
    }

    private async syncNativeCoreConfig(): Promise<void> {
        const ar = this.env.config.get().antiRecall;
        const selfUid = this.env.getSelf().uid || "";
        const payload: CoreAntiRecallOptions = {
            enabled: ar.enabled,
            interceptGroup: ar.interceptGroup,
            interceptPrivate: ar.interceptPrivate,
            retainSelfRecall: ar.retainSelfRecall,
            selfUid,
        };

        try {
            const status = (await this.env.ctx.bridge.call(
                CORE_BRIDGE_RPC.SYNC_ANTI_RECALL_CONFIG,
                payload,
            )) as CoreAntiRecallStatus | undefined;
            this.applyCoreHookStatus(status);
        }
        catch (err) {
            this.env.stats.antiRecallHooked = false;
            this.env.stats.antiRecallTracelessHooked = false;
            this.env.ctx.logger.debug(
                `[AntiRecall] Sync config to native unit skipped: ${String(err)}`,
            );
        }
    }

    private applyCoreHookStatus(status: CoreAntiRecallStatus | undefined): void {
        if (!status || typeof status !== "object")
            return;
        this.env.stats.antiRecallHooked = Boolean(status.recallHooked);
        this.env.stats.antiRecallTracelessHooked = Boolean(status.tracelessHooked);
    }

    private handleNativeRecallEvent(ev: CoreRecallEvent): void {
        const msgId = String(ev.msgId ?? "").trim();
        if (!msgId)
            return;

        const existing = this.recalledNotices.get(msgId);
        const notice: RecallNotice = {
            msgId,
            msgSeq: String(ev.msgSeq ?? existing?.msgSeq ?? ""),
            chatType: Number(ev.chatType ?? existing?.chatType ?? 0),
            peerUid: String(ev.peerUid ?? existing?.peerUid ?? ""),
            recalledAt:
        Number(ev.recalledAt) > 0
            ? Number(ev.recalledAt)
            : Date.now(),
            operatorUid: String(ev.operatorUid ?? existing?.operatorUid ?? ""),
            operatorName: existing?.operatorName ?? "",
            origSenderUid: String(ev.origSenderUid ?? existing?.origSenderUid ?? ""),
            isSelfRecall: Boolean(ev.isSelfRecall),
            isAdminRecall: Boolean(ev.isAdminRecall),
            isTraceless: Boolean(ev.isTraceless),
            wording: typeof ev.wording === "string"
                ? ev.wording.trim()
                : "",
        };

        const isNew = !existing;
        if (existing) {
            this.recalledNotices.delete(msgId);
        }
        this.recalledNotices.set(msgId, notice);

        const cfg = this.env.config.get().antiRecall;
        this.enforceNoticesLimit(cfg.maxPersistCount);

        if (isNew) {
            this.env.stats.interceptedRecallCount += 1;
            this.env.ctx.logger.info(
                `[AntiRecall] Intercepted recall msgId=${msgId} (chatType=${notice.chatType}, peer=${notice.peerUid}, self=${notice.isSelfRecall}, admin=${notice.isAdminRecall}, traceless=${notice.isTraceless})`,
            );
        }
        this.env.stats.persistedRecallCount = this.recalledNotices.size;
        this.scheduleSaveNotices();

        this.pushAntiRecallEvent({
            type: "recalled",
            notice,
        });

        if (
            notice.chatType === 2
            && notice.isAdminRecall
            && notice.peerUid
            && notice.operatorUid
            && !notice.operatorName
        ) {
            void this.enrichAdminOperatorName(notice);
        }
    }

    private async enrichAdminOperatorName(notice: RecallNotice): Promise<void> {
        const groupId = notice.peerUid;
        const targetUid = notice.operatorUid;
        if (!groupId || !targetUid || !/^\d+$/.test(groupId))
            return;

        try {
            const now = Date.now();
            let cached = this.groupNameCache.get(groupId);
            if (!cached || cached.expiresAt <= now) {
                const members = await this.env.ctx.nt.group.getMemberList(
                    groupId,
                    false,
                );
                const byUid = new Map<string, string>();
                if (Array.isArray(members)) {
                    for (const m of members) {
                        const displayName = String(m.card || m.nickname || "").trim();
                        if (m.uid && displayName) {
                            byUid.set(m.uid, displayName);
                        }
                    }
                }
                cached = { expiresAt: now + GROUP_MEMBER_CACHE_TTL_MS, byUid };
                this.groupNameCache.set(groupId, cached);
            }

            const resolvedName = cached.byUid.get(targetUid);
            if (!resolvedName)
                return;

            const liveNotice = this.recalledNotices.get(notice.msgId);
            if (!liveNotice || liveNotice.operatorName === resolvedName)
                return;

            liveNotice.operatorName = resolvedName;
            this.scheduleSaveNotices();
            this.pushAntiRecallEvent({
                type: "recalled",
                notice: { ...liveNotice },
            });
        }
        catch {}
    }

    private setupRendererBridgeEndpoints(): void {
        const { ctx } = this.env;

        ctx.bridge.createStream(BRIDGE_STREAM.ANTI_RECALL_EVENT, {
            exposure: "renderer",
            capacity: 128,
            maxBatchSize: 32,
            overflow: "dropOldest",
        });

        ctx.bridge.handle(
            BRIDGE_RPC.GET_RECALLED_LIST,
            (): RecallNotice[] => {
                if (!this.env.config.get().antiRecall.enabled) {
                    return [];
                }
                return Array.from(this.recalledNotices.values());
            },
            { exposure: "renderer" },
        );
    }

    private installIpcHooks(): void {
        const { ctx } = this.env;

        this.cleanups.push(
            ctx.ipc.onPush(LIVE_RECV_PUSH_CMD_RE, rawPayload => {
                const msgList = extractMsgList(rawPayload);
                if (!msgList)
                    return;
                this.tagKnownRecalledMessages(
                    msgList,
                    this.env.config.get().antiRecall,
                );
            }),
            ctx.ipc.intercept(HISTORY_QUERY_CMD_RE, {
                onResponse: res => {
                    const msgList = extractMsgList(res);
                    if (msgList) {
                        this.tagKnownRecalledMessages(
                            msgList,
                            this.env.config.get().antiRecall,
                        );
                    }
                    return res;
                },
            }),
        );
    }

    private tagKnownRecalledMessages(
        msgList: RawMessageLike[],
        cfg: AntiRecallConfig,
    ): void {
        if (!cfg.enabled)
            return;
        for (const msg of msgList) {
            if (
                !msg
                || typeof msg.msgId !== "string"
                || !msg.msgId
                || msg.__cloverRecalled
            ) {
                continue;
            }
            const knownNotice = this.recalledNotices.get(msg.msgId);
            if (knownNotice) {
                msg.__cloverRecalled = knownNotice;
            }
        }
    }

    private enforceNoticesLimit(maxCount: number): void {
        while (this.recalledNotices.size > maxCount) {
            const oldestKey = this.recalledNotices.keys().next().value;
            if (oldestKey === undefined)
                break;
            this.recalledNotices.delete(oldestKey);
        }
        this.env.stats.persistedRecallCount = this.recalledNotices.size;
    }

    private loadPersistedNotices(): void {
        this.recalledNotices.clear();

        if (isExistingRegularFile(this.noticesFilePath)) {
            try {
                const raw = readFileSync(this.noticesFilePath, "utf8");
                for (const notice of deserializeNoticesFile(raw)) {
                    this.recalledNotices.set(notice.msgId, notice);
                }
            }
            catch (err) {
                this.env.ctx.logger.warn(
                    `Failed to read anti-recall notices file: ${String(err)}`,
                );
            }
        }

        this.enforceNoticesLimit(this.env.config.get().antiRecall.maxPersistCount);
        this.env.stats.persistedRecallCount = this.recalledNotices.size;
    }

    private scheduleSaveNotices(): void {
        this.noticesDirty = true;
        if (this.saveTimer)
            return;
        this.saveTimer = this.env.ctx.setTimeout(() => {
            this.saveTimer = null;
            if (this.noticesDirty) {
                this.flushNoticesToDiskSync();
            }
        }, 400);
    }

    private flushNoticesToDiskSync(): void {
        try {
            mkdirSync(this.env.ctx.dataDir, { recursive: true });
            const notices = Array.from(this.recalledNotices.values());
            const json = JSON.stringify({ version: 2, notices });
            const tmpPath = `${this.noticesFilePath}.tmp`;
            writeFileSync(tmpPath, json, "utf8");
            renameSync(tmpPath, this.noticesFilePath);
            this.noticesDirty = false;
        }
        catch (err) {
            this.env.ctx.logger.warn(
                `Failed to save anti-recall notices file: ${String(err)}`,
            );
        }
    }

    private pushAntiRecallEvent(event: AntiRecallStreamEvent): void {
        try {
            this.env.ctx.bridge.pushStream(BRIDGE_STREAM.ANTI_RECALL_EVENT, event);
        }
        catch (err) {
            this.env.ctx.logger.debug(
                `Failed to push anti-recall event: ${String(err)}`,
            );
        }
    }
}
