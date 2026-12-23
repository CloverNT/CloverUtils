import type { Cleanup, TypedSqliteDatabase } from "@clovernt/sdk";
import type {
    AntiRecallConfig,
    AntiRecallStreamEvent,
    CoreAntiRecallOptions,
    CoreAntiRecallStatus,
    CoreRecallEvent,
    RecallNotice,
} from "../../shared";
import type { MainFeature, MainFeatureEnv } from "./types";

import {
    existsSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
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

interface RecallNoticeRow {
    msg_id: string;
    msg_seq: string;
    chat_type: number;
    peer_uid: string;
    recalled_at: number;
    operator_uid: string;
    operator_name: string;
    orig_sender_uid: string;
    is_self_recall: number;
    is_admin_recall: number;
    is_traceless: number;
    wording: string;
}

interface CountRow {
    count: number;
}

const RECALL_DB_FILE_NAME = "anti-recall.db";
const LEGACY_NOTICES_FILE_NAME = "anti-recall-notices.json";
const GROUP_MEMBER_CACHE_TTL_MS = 120_000;
const SQL_BATCH_SIZE = 400;

const SELECT_NOTICE_COLUMNS = `
    msg_id,
    msg_seq,
    chat_type,
    peer_uid,
    recalled_at,
    operator_uid,
    operator_name,
    orig_sender_uid,
    is_self_recall,
    is_admin_recall,
    is_traceless,
    wording
`;

const UPSERT_NOTICE_SQL = `
    INSERT INTO recalled_notices (
        msg_id,
        msg_seq,
        chat_type,
        peer_uid,
        recalled_at,
        operator_uid,
        operator_name,
        orig_sender_uid,
        is_self_recall,
        is_admin_recall,
        is_traceless,
        wording
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(msg_id) DO UPDATE SET
        msg_seq = excluded.msg_seq,
        chat_type = excluded.chat_type,
        peer_uid = excluded.peer_uid,
        recalled_at = excluded.recalled_at,
        operator_uid = excluded.operator_uid,
        operator_name = CASE
            WHEN excluded.operator_name != '' THEN excluded.operator_name
            ELSE recalled_notices.operator_name
        END,
        orig_sender_uid = excluded.orig_sender_uid,
        is_self_recall = excluded.is_self_recall,
        is_admin_recall = excluded.is_admin_recall,
        is_traceless = excluded.is_traceless,
        wording = excluded.wording
`;

const INSERT_LEGACY_NOTICE_SQL = `
    INSERT OR IGNORE INTO recalled_notices (
        msg_id,
        msg_seq,
        chat_type,
        peer_uid,
        recalled_at,
        operator_uid,
        operator_name,
        orig_sender_uid,
        is_self_recall,
        is_admin_recall,
        is_traceless,
        wording
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const HISTORY_QUERY_CMD_RE
    = /(?:^|\/)(?:getAioFirstViewLatestMsgs(?:AndAddActiveChat)?|getMsgsIncludeSelf(?:AndAddActiveChat)?|getMsgs|getMsgsExt|getMsgsEx|getMsgsWithStatus|getMsgsBySeqAndCount|getMsgsBySeqList|getMsgsByMsgId|getMsgByClientSeqAndTime|getMsgsWithMsgTimeAndClientSeqForC2C|getSingleMsg|getMultiMsg|getLastMessageList|getDiscreteMsgsForGroup|getSourceOfReplyMsg(?:ByClientSeqAndTime)?|queryMsgsWithFilterEx(?:ForAIAssistant)?|queryPicOrVideoMsgs(?:Desktop)?|queryEmoticonMsgs|queryFileMsgsDesktop)$/;

const LIVE_RECV_PUSH_CMD_RE
    = /(?:^|\/)(?:onRecvMsg|onRecvActiveMsg|onAddSendMsg)$/;

function rowToNotice(row: RecallNoticeRow): RecallNotice {
    return {
        msgId: row.msg_id,
        msgSeq: row.msg_seq,
        chatType: Number(row.chat_type) || 0,
        peerUid: row.peer_uid,
        recalledAt: Number(row.recalled_at) || 0,
        operatorUid: row.operator_uid,
        operatorName: row.operator_name,
        origSenderUid: row.orig_sender_uid,
        isSelfRecall: Boolean(row.is_self_recall),
        isAdminRecall: Boolean(row.is_admin_recall),
        isTraceless: Boolean(row.is_traceless),
        wording: row.wording,
    };
}

function noticeToParams(notice: RecallNotice) {
    return [
        notice.msgId,
        notice.msgSeq ?? "",
        notice.chatType,
        notice.peerUid,
        notice.recalledAt,
        notice.operatorUid,
        notice.operatorName,
        notice.origSenderUid,
        notice.isSelfRecall ? 1 : 0,
        notice.isAdminRecall ? 1 : 0,
        notice.isTraceless ? 1 : 0,
        notice.wording,
    ] as const;
}

function deserializeLegacyNoticesFile(rawText: string): RecallNotice[] {
    const parsed = JSON.parse(rawText) as { notices?: unknown } | undefined;
    if (!parsed || !Array.isArray(parsed.notices)) {
        return [];
    }
    const out: RecallNotice[] = [];
    for (const item of parsed.notices) {
        if (!item || typeof item !== "object") {
            continue;
        }
        const rec = item as Partial<RecallNotice>;
        const msgId = typeof rec.msgId === "string"
            ? rec.msgId.trim()
            : "";
        if (!msgId) {
            continue;
        }
        out.push({
            msgId,
            msgSeq: typeof rec.msgSeq === "string"
                ? rec.msgSeq
                : "",
            chatType: typeof rec.chatType === "number" && Number.isFinite(rec.chatType)
                ? rec.chatType
                : 0,
            peerUid: typeof rec.peerUid === "string"
                ? rec.peerUid
                : "",
            recalledAt: typeof rec.recalledAt === "number" && Number.isFinite(rec.recalledAt)
                ? rec.recalledAt
                : 0,
            operatorUid: typeof rec.operatorUid === "string"
                ? rec.operatorUid
                : "",
            operatorName: typeof rec.operatorName === "string"
                ? rec.operatorName
                : "",
            origSenderUid: typeof rec.origSenderUid === "string"
                ? rec.origSenderUid
                : "",
            isSelfRecall: Boolean(rec.isSelfRecall),
            isAdminRecall: Boolean(rec.isAdminRecall),
            isTraceless: Boolean(rec.isTraceless),
            wording: typeof rec.wording === "string"
                ? rec.wording
                : "",
        });
    }
    return out;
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
    private db: TypedSqliteDatabase | null = null;
    private readonly groupNameCache = new Map<
        string,
        { expiresAt: number; byUid: Map<string, string> }
    >();

    private readonly cleanups: Cleanup[] = [];

    init(env: MainFeatureEnv): void {
        this.env = env;
        const { ctx } = env;

        this.initDatabase();
        this.setupRendererBridgeEndpoints();
        this.connectNativeCoreUnit();
        this.installIpcHooks();

        ctx.onReady(async () => {
            await env.refreshSelf();
            void this.syncNativeCoreConfig();
        });

        ctx.logger.info(
            `AntiRecall initialized with SQLite (${this.env.stats.persistedRecallCount} notice(s))`,
        );
    }

    onConfigChange(): void {
        void this.syncNativeCoreConfig();
    }

    dispose(): void {
        for (const off of this.cleanups.splice(0).toReversed()) {
            off();
        }
        this.groupNameCache.clear();
        if (this.db) {
            try {
                this.db.close();
            }
            catch {}
            this.db = null;
        }
    }

    private initDatabase(): void {
        const db = this.env.ctx.sqlite(RECALL_DB_FILE_NAME);
        db.exec(`
            CREATE TABLE IF NOT EXISTS recalled_notices (
                msg_id TEXT PRIMARY KEY,
                msg_seq TEXT NOT NULL DEFAULT '',
                chat_type INTEGER NOT NULL DEFAULT 0,
                peer_uid TEXT NOT NULL DEFAULT '',
                recalled_at INTEGER NOT NULL DEFAULT 0,
                operator_uid TEXT NOT NULL DEFAULT '',
                operator_name TEXT NOT NULL DEFAULT '',
                orig_sender_uid TEXT NOT NULL DEFAULT '',
                is_self_recall INTEGER NOT NULL DEFAULT 0,
                is_admin_recall INTEGER NOT NULL DEFAULT 0,
                is_traceless INTEGER NOT NULL DEFAULT 0,
                wording TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_recalled_notices_recalled_at
                ON recalled_notices (recalled_at DESC);
            CREATE INDEX IF NOT EXISTS idx_recalled_notices_peer
                ON recalled_notices (peer_uid, recalled_at DESC);
        `);
        this.db = db;
        this.migrateLegacyJsonIfPresent();
        this.env.stats.persistedRecallCount = this.countPersistedNotices();
    }

    private migrateLegacyJsonIfPresent(): void {
        if (!this.db) {
            return;
        }
        const legacyPath = join(this.env.ctx.dataDir, LEGACY_NOTICES_FILE_NAME);
        if (!isExistingRegularFile(legacyPath)) {
            return;
        }
        try {
            const raw = readFileSync(legacyPath, "utf8");
            const notices = deserializeLegacyNoticesFile(raw);
            if (notices.length > 0) {
                this.db.transaction(() => {
                    for (const notice of notices) {
                        this.db!.run(
                            INSERT_LEGACY_NOTICE_SQL,
                            noticeToParams(notice),
                        );
                    }
                });
            }
            const bakPath = `${legacyPath}.bak`;
            rmSync(bakPath, { force: true });
            renameSync(legacyPath, bakPath);
            this.env.ctx.logger.info(
                `[AntiRecall] Migrated ${notices.length} legacy JSON notice(s) into SQLite`,
            );
        }
        catch (err) {
            this.env.ctx.logger.warn(
                `[AntiRecall] Failed to migrate legacy JSON notices: ${String(err)}`,
            );
        }
    }

    private countPersistedNotices(): number {
        if (!this.db) {
            return 0;
        }
        try {
            const row = this.db.queryOne<CountRow>(
                "SELECT COUNT(*) AS count FROM recalled_notices",
            );
            return row && Number.isFinite(Number(row.count))
                ? Number(row.count)
                : 0;
        }
        catch {
            return 0;
        }
    }

    private getNoticeById(msgId: string): RecallNotice | null {
        if (!this.db || !msgId) {
            return null;
        }
        try {
            const row = this.db.queryOne<RecallNoticeRow>(
                `SELECT ${SELECT_NOTICE_COLUMNS} FROM recalled_notices WHERE msg_id = ?`,
                [msgId],
            );
            return row
                ? rowToNotice(row)
                : null;
        }
        catch (err) {
            this.env.ctx.logger.warn(
                `[AntiRecall] SQLite lookup failed (msgId=${msgId}): ${String(err)}`,
            );
            return null;
        }
    }

    private getNoticesByIds(rawIds: readonly string[]): Map<string, RecallNotice> {
        const result = new Map<string, RecallNotice>();
        if (!this.db || rawIds.length === 0) {
            return result;
        }
        const uniqueIds = Array.from(
            new Set(rawIds.map(id => id.trim()).filter(Boolean)),
        );
        if (uniqueIds.length === 0) {
            return result;
        }
        try {
            for (let i = 0; i < uniqueIds.length; i += SQL_BATCH_SIZE) {
                const chunk = uniqueIds.slice(i, i + SQL_BATCH_SIZE);
                const placeholders = chunk.map(() => "?").join(", ");
                const rows = this.db.query<RecallNoticeRow>(
                    `SELECT ${SELECT_NOTICE_COLUMNS} FROM recalled_notices WHERE msg_id IN (${placeholders})`,
                    chunk,
                );
                for (const row of rows) {
                    const notice = rowToNotice(row);
                    result.set(notice.msgId, notice);
                }
            }
        }
        catch (err) {
            this.env.ctx.logger.warn(
                `[AntiRecall] SQLite batch lookup failed: ${String(err)}`,
            );
        }
        return result;
    }

    private upsertNotice(notice: RecallNotice): void {
        if (!this.db) {
            return;
        }
        try {
            this.db.run(UPSERT_NOTICE_SQL, noticeToParams(notice));
        }
        catch (err) {
            this.env.ctx.logger.warn(
                `[AntiRecall] SQLite upsert failed (msgId=${notice.msgId}): ${String(err)}`,
            );
        }
    }

    private updateOperatorName(msgId: string, operatorName: string): boolean {
        if (!this.db || !msgId || !operatorName) {
            return false;
        }
        try {
            const res = this.db.run(
                "UPDATE recalled_notices SET operator_name = ? WHERE msg_id = ? AND operator_name != ?",
                [operatorName, msgId, operatorName],
            );
            return res.changes > 0;
        }
        catch (err) {
            this.env.ctx.logger.warn(
                `[AntiRecall] SQLite operator update failed (msgId=${msgId}): ${String(err)}`,
            );
            return false;
        }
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

        const existing = this.getNoticeById(msgId);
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
        this.upsertNotice(notice);

        if (isNew) {
            this.env.stats.interceptedRecallCount += 1;
            this.env.stats.persistedRecallCount += 1;
            this.env.ctx.logger.info(
                `[AntiRecall] Intercepted recall msgId=${msgId} (chatType=${notice.chatType}, peer=${notice.peerUid}, self=${notice.isSelfRecall}, admin=${notice.isAdminRecall}, traceless=${notice.isTraceless})`,
            );
        }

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

            if (!this.updateOperatorName(notice.msgId, resolvedName))
                return;

            const updatedNotice = this.getNoticeById(notice.msgId);
            if (!updatedNotice)
                return;

            this.pushAntiRecallEvent({
                type: "recalled",
                notice: updatedNotice,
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
            BRIDGE_RPC.GET_RECALLED_BY_IDS,
            (rawIds: unknown): RecallNotice[] => {
                if (!this.env.config.get().antiRecall.enabled || !Array.isArray(rawIds)) {
                    return [];
                }
                const ids = rawIds.filter(
                    (id): id is string => typeof id === "string" && id.trim().length > 0,
                );
                if (ids.length === 0) {
                    return [];
                }
                return Array.from(this.getNoticesByIds(ids).values());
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
        if (!cfg.enabled || msgList.length === 0)
            return;

        const pendingMsgs: RawMessageLike[] = [];
        const pendingIds: string[] = [];
        for (const msg of msgList) {
            if (
                !msg
                || typeof msg.msgId !== "string"
                || !msg.msgId
                || msg.__cloverRecalled
            ) {
                continue;
            }
            pendingMsgs.push(msg);
            pendingIds.push(msg.msgId);
        }
        if (pendingIds.length === 0)
            return;

        const matched = this.getNoticesByIds(pendingIds);
        if (matched.size === 0)
            return;

        for (const msg of pendingMsgs) {
            const knownNotice = matched.get(msg.msgId!);
            if (knownNotice) {
                msg.__cloverRecalled = knownNotice;
            }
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
