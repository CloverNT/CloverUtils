import type { Cleanup, Peer } from "@clovernt/sdk";
import type { MainFeature, MainFeatureEnv } from "./types";

import { existsSync } from "node:fs";

interface RawPicElement {
    sourcePath?: unknown;
}

interface RawMsgElement {
    elementId?: unknown;
    elementType?: unknown;
    picElement?: RawPicElement | null;
}

interface RawMsgRecord {
    msgId?: unknown;
    chatType?: unknown;
    peerUid?: unknown;
    guildId?: unknown;
    elements?: unknown;
}

interface DownloadTask {
    key: string;
    peer: Peer;
    msgId: string;
    elementId: string;
}

const MAX_CONCURRENT_DOWNLOADS = 2;
const MAX_QUEUE_SIZE = 256;
const MAX_SEEN_CACHE = 2048;

function extractMsgRecords(payload: unknown): RawMsgRecord[] {
    if (!payload) {
        return [];
    }
    if (Array.isArray(payload)) {
        const out: RawMsgRecord[] = [];
        for (const item of payload) {
            out.push(...extractMsgRecords(item));
        }
        return out;
    }
    if (typeof payload === "object") {
        const msgList = (payload as { msgList?: unknown }).msgList;
        if (Array.isArray(msgList)) {
            return msgList.filter(
                (m): m is RawMsgRecord => Boolean(m && typeof m === "object"),
            );
        }
    }
    return [];
}

export class ImagePreCacheFeature implements MainFeature {
    readonly id = "image-precache";

    private env!: MainFeatureEnv;
    private unsubPush: Cleanup | null = null;
    private queue: DownloadTask[] = [];
    private seenKeys = new Set<string>();
    private activeWorkers = 0;
    private disposed = false;

    init(env: MainFeatureEnv): void {
        this.env = env;
        this.disposed = false;

        this.unsubPush = env.ctx.ipc.onPush(
            /(?:^|\/)(?:onRecvMsg|onRecvActiveMsg)$/,
            payload => {
                if (this.disposed || !env.config.get().enhancement.preCacheImages) {
                    return;
                }
                const records = extractMsgRecords(payload);
                for (const rec of records) {
                    this.inspectRecord(rec);
                }
            },
        );
    }

    onConfigChange(): void {
        if (!this.env.config.get().enhancement.preCacheImages) {
            this.queue.length = 0;
        }
    }

    dispose(): void {
        this.disposed = true;
        this.unsubPush?.();
        this.unsubPush = null;
        this.queue.length = 0;
        this.seenKeys.clear();
    }

    private rememberKey(key: string): boolean {
        if (this.seenKeys.has(key)) {
            return false;
        }
        if (this.seenKeys.size >= MAX_SEEN_CACHE) {
            const oldest = this.seenKeys.values().next().value;
            if (typeof oldest === "string") {
                this.seenKeys.delete(oldest);
            }
        }
        this.seenKeys.add(key);
        return true;
    }

    private inspectRecord(rec: RawMsgRecord): void {
        const msgId = typeof rec.msgId === "string"
            ? rec.msgId.trim()
            : "";
        const peerUid = typeof rec.peerUid === "string"
            ? rec.peerUid.trim()
            : "";
        const chatType = typeof rec.chatType === "number"
            ? rec.chatType
            : 0;
        if (!msgId || !peerUid || chatType <= 0 || !Array.isArray(rec.elements)) {
            return;
        }
        const guildId = typeof rec.guildId === "string"
            ? rec.guildId
            : "";

        for (const rawEl of rec.elements as RawMsgElement[]) {
            if (!rawEl || typeof rawEl !== "object" || rawEl.elementType !== 2) {
                continue;
            }
            const pic = rawEl.picElement;
            if (!pic || typeof pic !== "object") {
                continue;
            }
            const elementId
                = typeof rawEl.elementId === "string"
                    ? rawEl.elementId.trim()
                    : "";
            if (!elementId || elementId === "0") {
                continue;
            }

            const sourcePath
                = typeof pic.sourcePath === "string"
                    ? pic.sourcePath.trim()
                    : "";
            if (sourcePath) {
                try {
                    if (existsSync(sourcePath)) {
                        continue;
                    }
                }
                catch {}
            }

            const key = `${msgId}:${elementId}`;
            if (!this.rememberKey(key)) {
                continue;
            }

            if (this.queue.length >= MAX_QUEUE_SIZE) {
                this.queue.shift();
            }

            const peer: Peer = {
                chatType,
                peerUid,
                guildId,
            };

            this.queue.push({
                key,
                peer,
                msgId,
                elementId,
            });
        }

        this.pumpQueue();
    }

    private pumpQueue(): void {
        while (
            !this.disposed
            && this.activeWorkers < MAX_CONCURRENT_DOWNLOADS
            && this.queue.length > 0
        ) {
            const task = this.queue.shift();
            if (!task) {
                break;
            }
            this.activeWorkers += 1;
            void this.runTask(task).finally(() => {
                this.activeWorkers -= 1;
                if (!this.disposed) {
                    this.pumpQueue();
                }
            });
        }
    }

    private async runTask(task: DownloadTask): Promise<void> {
        if (this.disposed || !this.env.config.get().enhancement.preCacheImages) {
            return;
        }
        try {
            const savedPath = await this.env.ctx.nt.richMedia.downloadMessageMedia(
                task.peer,
                task.msgId,
                task.elementId,
                1,
                0,
                "",
            );
            if (savedPath) {
                this.env.stats.preCachedImageCount += 1;
            }
        }
        catch (err) {
            this.env.ctx.logger.debug(
                `Pre-cache image skipped (${task.key}): ${String(err)}`,
            );
        }
    }
}
