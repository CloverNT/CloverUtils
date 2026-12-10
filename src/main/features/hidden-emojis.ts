import type { Cleanup } from "@clovernt/sdk";
import type {
    ClassicSysFaceEntry,
    ClassicUnicodeEmojiEntry,
    HiddenEmojisConfig,
} from "../../shared";

import type { MainFeature, MainFeatureEnv } from "./types";
import { Buffer } from "node:buffer";
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    renameSync,
    statSync,
    writeFileSync,
} from "node:fs";
import * as https from "node:https";

import { basename, dirname, join } from "node:path";
import process from "node:process";
import {
    BRIDGE_RPC,
    CLASSIC_SYSFACE_CATALOG,
    CLASSIC_UNICODE_EMOJI_CATALOG,
} from "../../shared";

interface SysEmojiItem {
    emojiId: string;
    describe: string;
    qzoneCode: string;
    qcid: number;
    emojiType: number;
    aniStickerPackId?: number;
    aniStickerId?: number;
    associateWords?: string[];
    isHide?: boolean;
    needRefreshPanel?: boolean;
    animationWidth?: number;
    animationHeigh?: number;
    startTime?: number | string;
    endTime?: number | string;
    [key: string]: unknown;
}

interface SysEmojiGroup {
    groupName: string;
    SysEmojiList: SysEmojiItem[];
    groupType?: number;
    startTime?: number | string;
    endTime?: number | string;
    [key: string]: unknown;
}

interface SysEmojiPanelResult {
    SysEmojiGroupList: SysEmojiGroup[];
    [key: string]: unknown;
}

interface FullSysEmojisRsp {
    normalPanelResult?: SysEmojiPanelResult;
    superPanelResult?: SysEmojiPanelResult;
    redHeartPanelResult?: SysEmojiPanelResult;
    otherPanelResult?: SysEmojiPanelResult;
    [key: string]: unknown;
}

interface FullSysEmojisResult {
    result?: number;
    errMsg?: string;
    rsp?: FullSysEmojisRsp;
    [key: string]: unknown;
}

interface EmojiPathInfo {
    emojiId?: string;
    type?: number;
    pngDirPath?: string;
    apngDirPath?: string;
    lottiDirPath?: string;
    [key: string]: unknown;
}

interface DownloadEmojiResult {
    result?: number;
    errMsg?: string;
    rsp?: SysEmojiItem;
    info?: EmojiPathInfo;
    [key: string]: unknown;
}

interface TimestampRecord {
    [emojiId: string]: number;
}

interface DiscoveredCatalogRecord {
    [emojiId: string]: SysEmojiItem;
}

interface FallbackCdnEntry {
    readonly id: string;
    readonly qzoneCode: string;
    readonly emojiType: number;
    readonly isStatic: boolean;
    readonly syntheticItem: SysEmojiItem;
}

interface HttpDownloadOutcome {
    buffer: Buffer | null;
    notFound: boolean;
}

const STORAGE_UNAVAILABLE_KEY = "hiddenEmojis.unavailableIds.v2";
const STORAGE_SERVER_DISCOVERED_KEY = "hiddenEmojis.serverDiscovered.v1";
const STORAGE_SERVER_ABSENT_KEY = "hiddenEmojis.serverAbsent.v1";

const UNAVAILABLE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ABSENT_HISTORICAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ABSENT_TAIL_TTL_MS = 2 * 24 * 60 * 60 * 1000;
const ABSENT_TAIL_ID_THRESHOLD = 520;

const MIN_SERVER_PROBE_MAX_ID = 580;
const SERVER_PROBE_TAIL_MARGIN = 45;
const MAX_SERVER_PROBE_CEILING = 1200;
const SERVER_PROBE_CONCURRENCY = 8;
const CDN_DOWNLOAD_CONCURRENCY = 8;

const SYS_EMOJI_TYPE_NORMAL = 0;
const SYS_EMOJI_TYPE_SUPER = 1;
const SYS_EMOJI_TYPE_EMOJI = 4;
const GROUP_TYPE_UNSPECIFIED = 0;
const GROUP_TYPE_LIMITED = 1;

const RETIRED_DEAD_EMOJI_IDS = new Set([
    "313",
    "316",
    "321",
    "327",
    "328",
    "329",
    "330",
    "331",
]);

const qzoneHttpsAgent = new https.Agent({
    keepAlive: true,
    maxSockets: CDN_DOWNLOAD_CONCURRENCY * 2,
});

function makeSyntheticSysEmoji(entry: ClassicSysFaceEntry): SysEmojiItem {
    const isSuper
        = entry.aniType === 1
            && Boolean(entry.aniPackId)
            && Boolean(entry.aniStickerId);
    return {
        emojiId: entry.id,
        describe: entry.describe.startsWith("/")
            ? entry.describe
            : `/${entry.describe}`,
        qzoneCode: entry.qzoneCode || "",
        qcid: 0,
        emojiType: isSuper ? SYS_EMOJI_TYPE_SUPER : SYS_EMOJI_TYPE_NORMAL,
        aniStickerPackId: isSuper ? entry.aniPackId : 0,
        aniStickerId: isSuper ? entry.aniStickerId : 0,
        associateWords: [],
        isHide: false,
        needRefreshPanel: false,
    };
}

function makeSyntheticUnicodeEmoji(
    entry: ClassicUnicodeEmojiEntry,
): SysEmojiItem {
    return {
        emojiId: entry.id,
        describe: entry.describe.startsWith("/")
            ? entry.describe
            : `/${entry.describe}`,
        qzoneCode: entry.qzoneCode || "",
        qcid: entry.qcid,
        emojiType: SYS_EMOJI_TYPE_EMOJI,
        aniStickerPackId: 0,
        aniStickerId: 0,
        associateWords: [],
        isHide: false,
        needRefreshPanel: false,
    };
}

function sanitizeDiscoveredSysEmoji(raw: SysEmojiItem): SysEmojiItem {
    const id = String(raw.emojiId ?? "").trim();
    const rawDesc = typeof raw.describe === "string"
        ? raw.describe.trim()
        : "";
    const describe = rawDesc
        ? rawDesc.startsWith("/")
            ? rawDesc
            : `/${rawDesc}`
        : `/${id}`;
    return {
        emojiId: id,
        describe,
        qzoneCode: typeof raw.qzoneCode === "string"
            ? raw.qzoneCode
            : "",
        qcid: typeof raw.qcid === "number"
            ? raw.qcid
            : 0,
        emojiType:
      typeof raw.emojiType === "number"
          ? raw.emojiType
          : SYS_EMOJI_TYPE_NORMAL,
        aniStickerPackId:
      typeof raw.aniStickerPackId === "number"
          ? raw.aniStickerPackId
          : 0,
        aniStickerId: typeof raw.aniStickerId === "number"
            ? raw.aniStickerId
            : 0,
        associateWords: Array.isArray(raw.associateWords)
            ? raw.associateWords
            : [],
        animationWidth:
      typeof raw.animationWidth === "number"
          ? raw.animationWidth
          : 0,
        animationHeigh:
      typeof raw.animationHeigh === "number"
          ? raw.animationHeigh
          : 0,
        startTime: "0",
        endTime: "0",
        isHide: false,
        needRefreshPanel: false,
    };
}

const FALLBACK_CDN_CATALOG: ReadonlyMap<string, FallbackCdnEntry> = (() => {
    const map = new Map<string, FallbackCdnEntry>();
    for (const entry of CLASSIC_SYSFACE_CATALOG) {
        if (RETIRED_DEAD_EMOJI_IDS.has(entry.id))
            continue;
        const syntheticItem = makeSyntheticSysEmoji(entry);
        map.set(entry.id, {
            id: entry.id,
            qzoneCode: entry.qzoneCode,
            emojiType: syntheticItem.emojiType,
            isStatic: Boolean(entry.isStatic),
            syntheticItem,
        });
    }
    for (const entry of CLASSIC_UNICODE_EMOJI_CATALOG) {
        const syntheticItem = makeSyntheticUnicodeEmoji(entry);
        map.set(entry.id, {
            id: entry.id,
            qzoneCode: entry.qzoneCode,
            emojiType: SYS_EMOJI_TYPE_EMOJI,
            isStatic: true,
            syntheticItem,
        });
    }
    return map;
})();

const CLASSIC_SYSFACE_IDS = new Set(CLASSIC_SYSFACE_CATALOG.map(e => e.id));

function isNonEmptyFile(filePath: string): boolean {
    try {
        return existsSync(filePath) && statSync(filePath).size > 32;
    }
    catch {
        return false;
    }
}

function isValidImageBuffer(buf: Buffer): boolean {
    if (buf.length <= 32)
        return false;
    const isPng
        = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;
    const isGif
        = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38;
    const isRiff
        = buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46;
    return isPng || isGif || isRiff;
}

function writeAtomicFile(targetPath: string, data: Buffer): void {
    mkdirSync(dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, data);
    renameSync(tmpPath, targetPath);
}

function extractDownloadEmojiId(
    payload: readonly unknown[] | undefined,
): string | undefined {
    if (!payload || payload.length === 0)
        return undefined;
    const first = payload[0];
    if (!first || typeof first !== "object")
        return undefined;
    const rec = first as Record<string, unknown>;
    const req = (
        rec.req && typeof rec.req === "object"
            ? rec.req
            : rec
    ) as Record<string, unknown>;
    if (typeof req.emojiId === "string" && req.emojiId) {
        return req.emojiId;
    }
    if (req.emojiInfo && typeof req.emojiInfo === "object") {
        const info = req.emojiInfo as Record<string, unknown>;
        if (typeof info.emojiId === "string" && info.emojiId) {
            return info.emojiId;
        }
    }
    return undefined;
}

function normalizeStaticOnlyPathInfo(info: EmojiPathInfo | undefined): void {
    if (!info || typeof info !== "object")
        return;
    const id = typeof info.emojiId === "string"
        ? info.emojiId
        : "";
    const pngDir = typeof info.pngDirPath === "string"
        ? info.pngDirPath
        : "";
    const apngDir = typeof info.apngDirPath === "string"
        ? info.apngDirPath
        : "";
    if (!id || !pngDir)
        return;

    const pngFile = join(pngDir, `${id}.png`);
    if (!isNonEmptyFile(pngFile))
        return;

    if (
        info.type !== SYS_EMOJI_TYPE_EMOJI
        && (!apngDir || !isNonEmptyFile(join(apngDir, `${id}.png`)))
    ) {
        info.apngDirPath = pngDir;
    }
}

function isYellowFaceGroupName(name: string): boolean {
    return name.includes("黄脸") || name.toUpperCase().includes("QQ");
}

function isUnicodeEmojiGroup(group: SysEmojiGroup): boolean {
    if (group.groupName.toLowerCase().includes("emoji")) {
        return true;
    }
    return (
        Array.isArray(group.SysEmojiList)
        && group.SysEmojiList.length > 0
        && group.SysEmojiList[0]?.emojiType === SYS_EMOJI_TYPE_EMOJI
    );
}

function fetchHttpsBuffer(
    url: string,
    timeoutMs = 7000,
): Promise<HttpDownloadOutcome> {
    return new Promise(resolve => {
        let settled = false;
        const finish = (outcome: HttpDownloadOutcome): void => {
            if (!settled) {
                settled = true;
                resolve(outcome);
            }
        };

        const req = https.get(
            url,
            {
                agent: qzoneHttpsAgent,
                timeout: timeoutMs,
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) QQNT",
                    Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                },
            },
            res => {
                const status = res.statusCode ?? 0;
                if (status === 404) {
                    res.resume();
                    finish({ buffer: null, notFound: true });
                    return;
                }
                if (status !== 200) {
                    res.resume();
                    finish({ buffer: null, notFound: false });
                    return;
                }
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => {
                    chunks.push(chunk);
                });
                res.on("end", () => {
                    const buf = Buffer.concat(chunks);
                    finish({
                        buffer: isValidImageBuffer(buf)
                            ? buf
                            : null,
                        notFound: false,
                    });
                });
                res.on("error", () => {
                    finish({ buffer: null, notFound: false });
                });
            },
        );

        req.on("timeout", () => {
            req.destroy();
            finish({ buffer: null, notFound: false });
        });
        req.on("error", () => {
            finish({ buffer: null, notFound: false });
        });
    });
}

class AsyncSemaphore {
    private active = 0;
    private readonly queue: Array<() => void> = [];

    constructor(private readonly limit: number) {}

    async run<T>(fn: () => Promise<T>): Promise<T> {
        if (this.active >= this.limit) {
            await new Promise<void>(resolve => {
                this.queue.push(resolve);
            });
        }
        this.active += 1;
        try {
            return await fn();
        }
        finally {
            this.active -= 1;
            const next = this.queue.shift();
            if (next) {
                next();
            }
        }
    }
}

export class HiddenEmojisFeature implements MainFeature {
    readonly id = "hidden-emojis";

    private env!: MainFeatureEnv;
    private unavailableIds = new Map<string, number>();
    private serverDiscovered = new Map<string, SysEmojiItem>();
    private serverAbsent = new Map<string, number>();
    private highestSeenNumericId = MIN_SERVER_PROBE_MAX_ID;

    private emojiSystemResourceDir = "";
    private pluginEmojiCacheDir = "";
    private activeDiscoveryPromise: Promise<void> | null = null;
    private storageDirty = false;
    private storageFlushTimer: NodeJS.Timeout | null = null;

    private readonly inflightCdnDownloads = new Map<
        string,
        Promise<EmojiPathInfo | null>
    >();

    private readonly cdnSemaphore = new AsyncSemaphore(CDN_DOWNLOAD_CONCURRENCY);
    private readonly cleanups: Cleanup[] = [];
    private disposed = false;

    init(env: MainFeatureEnv): void {
        this.env = env;
        this.disposed = false;
        this.pluginEmojiCacheDir = join(env.ctx.dataDir, "classic-emojis");

        this.loadPersistentState();

        env.ctx.bridge.handle(
            BRIDGE_RPC.CLEAR_UNAVAILABLE_EMOJIS,
            (): { cleared: number } => {
                const cleared = this.unavailableIds.size + this.serverAbsent.size;
                this.unavailableIds.clear();
                this.serverAbsent.clear();
                this.saveUnavailableCache();
                this.flushDiscoveryStorageSync();
                env.ctx.logger.info(
                    `Cleared ${cleared} cached unavailable/absent emoji record(s)`,
                );
                return { cleared };
            },
            { exposure: "renderer" },
        );

        this.cleanups.push(
            env.ctx.ipc.intercept<unknown[], FullSysEmojisResult>(
                "fetchFullSysEmojis",
                {
                    onResponse: async res => {
                        const cfg = this.env.config.get().hiddenEmojis;
                        if (cfg.enabled) {
                            await this.prepareAndPatchFullSysEmojisResponse(res, cfg);
                        }
                        return res;
                    },
                },
            ),
            env.ctx.ipc.intercept<unknown[], DownloadEmojiResult>(
                "downloadBaseEmojiById",
                {
                    onRequest: (args, ipcCtx) => {
                        if (!this.env.config.get().hiddenEmojis.enabled)
                            return;
                        const requestedId = extractDownloadEmojiId(args);
                        if (!requestedId)
                            return;
                        const fallbackEntry = FALLBACK_CDN_CATALOG.get(requestedId);
                        if (!fallbackEntry)
                            return;
                        const staged = this.getExistingStagedPathInfo(fallbackEntry);
                        if (staged) {
                            ipcCtx.respond({
                                result: 0,
                                errMsg: "",
                                rsp: structuredClone(fallbackEntry.syntheticItem),
                                info: staged,
                            });
                        }
                    },
                    onResponse: async (res, args) => {
                        const cfg = this.env.config.get().hiddenEmojis;
                        if (!cfg.enabled)
                            return res;
                        return this.patchDownloadSingleEmojiResponse(
                            res,
                            extractDownloadEmojiId(args),
                            cfg,
                        );
                    },
                },
            ),
            env.ctx.ipc.intercept("getBaseEmojiPathByIds", {
                onResponse: res => {
                    if (this.env.config.get().hiddenEmojis.enabled) {
                        this.patchGetBaseEmojiPathByIdsResponse(res);
                    }
                    return res;
                },
            }),
        );

        env.ctx.onReady(() => {
            const t = env.ctx.setTimeout(() => {
                if (this.disposed)
                    return;
                const cfg = this.env.config.get().hiddenEmojis;
                if (cfg.enabled && cfg.includeOtherCached) {
                    void this.triggerServerHiddenDiscovery(new Set());
                }
            }, 1200);
            this.cleanups.push(() => clearTimeout(t));
        });

        env.ctx.logger.info(
            `HiddenEmojis initialized (discoveredServerEmojis=${this.serverDiscovered.size})`,
        );
    }

    dispose(): void {
        this.disposed = true;
        if (this.storageFlushTimer) {
            clearTimeout(this.storageFlushTimer);
            this.storageFlushTimer = null;
        }
        if (this.storageDirty) {
            this.flushDiscoveryStorageSync();
        }
        for (const off of this.cleanups.splice(0).toReversed()) {
            off();
        }
    }

    private loadPersistentState(): void {
        const now = Date.now();

        const rawUnavail = this.env.ctx.storage.get(STORAGE_UNAVAILABLE_KEY) as
            | TimestampRecord
            | undefined;
        this.unavailableIds.clear();
        if (rawUnavail && typeof rawUnavail === "object") {
            for (const [id, ts] of Object.entries(rawUnavail)) {
                if (
                    typeof ts === "number"
                    && now - ts < UNAVAILABLE_TTL_MS
                    && !RETIRED_DEAD_EMOJI_IDS.has(id)
                ) {
                    this.unavailableIds.set(id, ts);
                }
            }
        }
        this.env.stats.unavailableEmojiCount = this.unavailableIds.size;

        const rawDiscovered = this.env.ctx.storage.get(
            STORAGE_SERVER_DISCOVERED_KEY,
        ) as DiscoveredCatalogRecord | undefined;
        this.serverDiscovered.clear();
        if (rawDiscovered && typeof rawDiscovered === "object") {
            for (const [id, item] of Object.entries(rawDiscovered)) {
                if (
                    item
                    && typeof item === "object"
                    && typeof item.emojiId === "string"
                ) {
                    this.serverDiscovered.set(id, sanitizeDiscoveredSysEmoji(item));
                    this.noteNumericEmojiId(id);
                }
            }
        }

        const rawAbsent = this.env.ctx.storage.get(STORAGE_SERVER_ABSENT_KEY) as
            | TimestampRecord
            | undefined;
        this.serverAbsent.clear();
        if (rawAbsent && typeof rawAbsent === "object") {
            for (const [id, ts] of Object.entries(rawAbsent)) {
                if (typeof ts !== "number")
                    continue;
                const numId = Number(id);
                const ttl
                    = Number.isFinite(numId) && numId >= ABSENT_TAIL_ID_THRESHOLD
                        ? ABSENT_TAIL_TTL_MS
                        : ABSENT_HISTORICAL_TTL_MS;
                if (now - ts < ttl) {
                    this.serverAbsent.set(id, ts);
                }
            }
        }
    }

    private noteNumericEmojiId(id: string): void {
        if (!/^\d+$/.test(id))
            return;
        const n = Number(id);
        if (
            Number.isFinite(n)
            && n > this.highestSeenNumericId
            && n <= MAX_SERVER_PROBE_CEILING
        ) {
            this.highestSeenNumericId = n;
        }
    }

    private saveUnavailableCache(): void {
        const obj: TimestampRecord = {};
        for (const [id, ts] of this.unavailableIds.entries()) {
            obj[id] = ts;
        }
        this.env.ctx.storage.set(STORAGE_UNAVAILABLE_KEY, obj);
        this.env.stats.unavailableEmojiCount = this.unavailableIds.size;
    }

    private scheduleSaveDiscoveryStorage(): void {
        this.storageDirty = true;
        if (this.storageFlushTimer)
            return;
        this.storageFlushTimer = this.env.ctx.setTimeout(() => {
            this.storageFlushTimer = null;
            if (this.storageDirty) {
                this.flushDiscoveryStorageSync();
            }
        }, 500);
    }

    private flushDiscoveryStorageSync(): void {
        this.storageDirty = false;
        const discObj: DiscoveredCatalogRecord = {};
        for (const [id, item] of this.serverDiscovered.entries()) {
            discObj[id] = item;
        }
        const absentObj: TimestampRecord = {};
        for (const [id, ts] of this.serverAbsent.entries()) {
            absentObj[id] = ts;
        }
        this.env.ctx.storage.set(STORAGE_SERVER_DISCOVERED_KEY, discObj);
        this.env.ctx.storage.set(STORAGE_SERVER_ABSENT_KEY, absentObj);
    }

    private markEmojiUnavailable(emojiId: string): void {
        if (!FALLBACK_CDN_CATALOG.has(emojiId))
            return;
        if (this.unavailableIds.has(emojiId))
            return;
        this.unavailableIds.set(emojiId, Date.now());
        this.saveUnavailableCache();
    }

    private markEmojiAvailable(emojiId: string): void {
        if (!this.unavailableIds.has(emojiId))
            return;
        this.unavailableIds.delete(emojiId);
        this.saveUnavailableCache();
    }

    private learnSystemResourceDirFromInfo(
        info: EmojiPathInfo | undefined,
    ): void {
        if (this.emojiSystemResourceDir || !info || typeof info !== "object")
            return;
        const pngDir
            = typeof info.pngDirPath === "string"
                ? info.pngDirPath.trim()
                : "";
        if (!pngDir)
            return;
        if (basename(pngDir).toLowerCase() !== "png")
            return;
        const idDir = dirname(pngDir);
        const rootDir = dirname(idDir);
        if (rootDir && existsSync(rootDir)) {
            this.emojiSystemResourceDir = rootDir;
        }
    }

    private getPluginBackupPaths(id: string): {
        pngFile: string;
        apngFile: string;
        pngDir: string;
        apngDir: string;
    } {
        const safeBucket = encodeURIComponent(id);
        const baseDir = join(this.pluginEmojiCacheDir, safeBucket);
        const pngDir = join(baseDir, "png");
        const apngDir = join(baseDir, "apng");
        return {
            pngDir,
            apngDir,
            pngFile: join(pngDir, `${id}.png`),
            apngFile: join(apngDir, `${id}.png`),
        };
    }

    private mirrorToSystemResourceDirIfPossible(
        entry: FallbackCdnEntry,
        backupPngFile: string,
        backupApngFile: string,
    ): EmojiPathInfo | null {
        if (!this.emojiSystemResourceDir)
            return null;
        try {
            const sysIdDir = join(this.emojiSystemResourceDir, entry.id);
            const sysPngDir = join(sysIdDir, "png");
            const sysPngFile = join(sysPngDir, `${entry.id}.png`);
            if (!isNonEmptyFile(sysPngFile)) {
                mkdirSync(sysPngDir, { recursive: true });
                copyFileSync(backupPngFile, sysPngFile);
            }

            if (entry.emojiType === SYS_EMOJI_TYPE_EMOJI) {
                return {
                    emojiId: entry.id,
                    type: SYS_EMOJI_TYPE_EMOJI,
                    pngDirPath: sysPngDir,
                    apngDirPath: "",
                    lottiDirPath: "",
                };
            }

            const sysApngDir = join(sysIdDir, "apng");
            const sysApngFile = join(sysApngDir, `${entry.id}.png`);
            if (!isNonEmptyFile(sysApngFile)) {
                mkdirSync(sysApngDir, { recursive: true });
                copyFileSync(
                    isNonEmptyFile(backupApngFile)
                        ? backupApngFile
                        : backupPngFile,
                    sysApngFile,
                );
            }

            return {
                emojiId: entry.id,
                type: entry.emojiType,
                pngDirPath: sysPngDir,
                apngDirPath: sysApngDir,
                lottiDirPath: "",
            };
        }
        catch {
            return null;
        }
    }

    private getExistingStagedPathInfo(
        entry: FallbackCdnEntry,
    ): EmojiPathInfo | null {
        if (this.emojiSystemResourceDir) {
            const sysIdDir = join(this.emojiSystemResourceDir, entry.id);
            const sysPngDir = join(sysIdDir, "png");
            const sysPngFile = join(sysPngDir, `${entry.id}.png`);
            if (isNonEmptyFile(sysPngFile)) {
                if (entry.emojiType === SYS_EMOJI_TYPE_EMOJI) {
                    return {
                        emojiId: entry.id,
                        type: SYS_EMOJI_TYPE_EMOJI,
                        pngDirPath: sysPngDir,
                        apngDirPath: "",
                        lottiDirPath: "",
                    };
                }
                const sysApngDir = join(sysIdDir, "apng");
                const sysApngFile = join(sysApngDir, `${entry.id}.png`);
                return {
                    emojiId: entry.id,
                    type: entry.emojiType,
                    pngDirPath: sysPngDir,
                    apngDirPath: isNonEmptyFile(sysApngFile)
                        ? sysApngDir
                        : sysPngDir,
                    lottiDirPath: "",
                };
            }
        }

        const backup = this.getPluginBackupPaths(entry.id);
        if (!isNonEmptyFile(backup.pngFile)) {
            return null;
        }

        const mirrored = this.mirrorToSystemResourceDirIfPossible(
            entry,
            backup.pngFile,
            backup.apngFile,
        );
        if (mirrored) {
            return mirrored;
        }

        return {
            emojiId: entry.id,
            type: entry.emojiType,
            pngDirPath: backup.pngDir,
            apngDirPath:
        entry.emojiType === SYS_EMOJI_TYPE_EMOJI
            ? ""
            : isNonEmptyFile(backup.apngFile)
                ? backup.apngDir
                : backup.pngDir,
            lottiDirPath: "",
        };
    }

    private downloadClassicFromQzoneCdn(
        entry: FallbackCdnEntry,
    ): Promise<EmojiPathInfo | null> {
        const cached = this.getExistingStagedPathInfo(entry);
        if (cached) {
            return Promise.resolve(cached);
        }

        const inflight = this.inflightCdnDownloads.get(entry.id);
        if (inflight) {
            return inflight;
        }

        const task = this.cdnSemaphore
            .run(async (): Promise<EmojiPathInfo | null> => {
                const recheck = this.getExistingStagedPathInfo(entry);
                if (recheck)
                    return recheck;

                if (!entry.qzoneCode)
                    return null;

                const pngUrl = `https://qzonestyle.gtimg.cn/qzone/em/e${entry.qzoneCode}.png`;
                const gifUrl = `https://qzonestyle.gtimg.cn/qzone/em/e${entry.qzoneCode}.gif`;

                const [pngOutcome, gifOutcome] = await Promise.all([
                    fetchHttpsBuffer(pngUrl),
                    entry.isStatic || entry.emojiType === SYS_EMOJI_TYPE_EMOJI
                        ? Promise.resolve<HttpDownloadOutcome>({
                                buffer: null,
                                notFound: false,
                            })
                        : fetchHttpsBuffer(gifUrl),
                ]);

                const staticBuf = pngOutcome.buffer ?? gifOutcome.buffer;
                const animBuf = gifOutcome.buffer ?? pngOutcome.buffer;

                if (!staticBuf) {
                    const both404
                        = pngOutcome.notFound
                            && (entry.isStatic
                                || entry.emojiType === SYS_EMOJI_TYPE_EMOJI
                                || gifOutcome.notFound);
                    if (both404) {
                        this.markEmojiUnavailable(entry.id);
                    }
                    return null;
                }

                try {
                    const backup = this.getPluginBackupPaths(entry.id);
                    writeAtomicFile(backup.pngFile, staticBuf);
                    if (entry.emojiType !== SYS_EMOJI_TYPE_EMOJI) {
                        writeAtomicFile(backup.apngFile, animBuf ?? staticBuf);
                    }
                    this.markEmojiAvailable(entry.id);
                    return this.getExistingStagedPathInfo(entry);
                }
                catch (err) {
                    this.env.ctx.logger.warn(
                        `[HiddenEmojis] Failed to stage classic emoji ${entry.id}: ${String(err)}`,
                    );
                    return null;
                }
            })
            .finally(() => {
                this.inflightCdnDownloads.delete(entry.id);
            });

        this.inflightCdnDownloads.set(entry.id, task);
        return task;
    }

    private async patchDownloadSingleEmojiResponse(
        res: DownloadEmojiResult | undefined,
        requestedId: string | undefined,
        cfg: HiddenEmojisConfig,
    ): Promise<DownloadEmojiResult | undefined> {
        if (!res || typeof res !== "object")
            return res;

        this.learnSystemResourceDirFromInfo(res.info);
        const emojiId = res.rsp?.emojiId || requestedId;

        if (res.result === 0 && res.rsp) {
            if (cfg.unhideIsHide && res.rsp.isHide) {
                res.rsp.isHide = false;
            }
            normalizeStaticOnlyPathInfo(res.info);
            if (emojiId) {
                this.markEmojiAvailable(emojiId);
                this.noteNumericEmojiId(emojiId);
            }
            return res;
        }

        if (emojiId) {
            const fallbackEntry = FALLBACK_CDN_CATALOG.get(emojiId);
            if (fallbackEntry) {
                const stagedInfo
                    = await this.downloadClassicFromQzoneCdn(fallbackEntry);
                if (stagedInfo) {
                    return {
                        ...res,
                        result: 0,
                        errMsg: "",
                        rsp: structuredClone(fallbackEntry.syntheticItem),
                        info: stagedInfo,
                    };
                }
            }
        }

        return res;
    }

    private patchGetBaseEmojiPathByIdsResponse(res: unknown): void {
        if (!res)
            return;

        const entries: EmojiPathInfo[] = [];
        if (res instanceof Map) {
            for (const info of res.values()) {
                if (info && typeof info === "object") {
                    entries.push(info as EmojiPathInfo);
                }
            }
        }
        else if (typeof res === "object") {
            for (const info of Object.values(res as Record<string, unknown>)) {
                if (info && typeof info === "object") {
                    entries.push(info as EmojiPathInfo);
                }
            }
        }

        for (const info of entries) {
            this.learnSystemResourceDirFromInfo(info);
            if (this.emojiSystemResourceDir)
                break;
        }

        for (const info of entries) {
            normalizeStaticOnlyPathInfo(info);
            const id = typeof info.emojiId === "string"
                ? info.emojiId
                : "";
            if (!id)
                continue;

            const hasValidPng = Boolean(
                info.pngDirPath && isNonEmptyFile(join(info.pngDirPath, `${id}.png`)),
            );
            if (hasValidPng)
                continue;

            const fallbackEntry = FALLBACK_CDN_CATALOG.get(id);
            if (!fallbackEntry)
                continue;

            const staged = this.getExistingStagedPathInfo(fallbackEntry);
            if (staged) {
                info.pngDirPath = staged.pngDirPath;
                info.apngDirPath = staged.apngDirPath;
                if (info.type === undefined) {
                    info.type = staged.type;
                }
            }
        }
    }

    private async callKernelDownloadBaseEmoji(
        emojiId: string,
    ): Promise<DownloadEmojiResult | null> {
        if (!this.env.ctx.nt.isReady())
            return null;

        try {
            const rawPromise = this.env.ctx.nt.callWrapperService(
                "BaseEmojiService",
                "downloadBaseEmojiById",
                [
                    {
                        emojiId,
                        qzoneCode: "",
                        groupName: "",
                        panelCategory: 0,
                        emojiInfo: {
                            idType: 0,
                            emojiId,
                            qzoneCode: "",
                        },
                    },
                ],
            ) as Promise<DownloadEmojiResult> | undefined;

            if (!rawPromise || typeof rawPromise.then !== "function") {
                return null;
            }

            const timeoutPromise = new Promise<null>(resolve => {
                const timer = setTimeout(resolve, 5000, null);
                timer.unref?.();
            });

            return await Promise.race([rawPromise, timeoutPromise]);
        }
        catch {
            return null;
        }
    }

    private triggerServerHiddenDiscovery(
        alreadyInPanels: ReadonlySet<string>,
    ): Promise<void> {
        if (this.activeDiscoveryPromise) {
            return this.activeDiscoveryPromise;
        }

        const run = async (): Promise<void> => {
            if (!this.env.ctx.nt.isReady() || this.disposed)
                return;

            let maxTargetId = Math.min(
                MAX_SERVER_PROBE_CEILING,
                Math.max(
                    MIN_SERVER_PROBE_MAX_ID,
                    this.highestSeenNumericId + SERVER_PROBE_TAIL_MARGIN,
                ),
            );

            const queued = new Set<number>();
            const pendingQueue: number[] = [];

            const enqueueRange = (fromId: number, toId: number): void => {
                for (let n = fromId; n <= toId; n += 1) {
                    if (queued.has(n))
                        continue;
                    queued.add(n);
                    const idStr = String(n);
                    if (
                        alreadyInPanels.has(idStr)
                        || CLASSIC_SYSFACE_IDS.has(idStr)
                        || RETIRED_DEAD_EMOJI_IDS.has(idStr)
                        || this.serverDiscovered.has(idStr)
                        || this.serverAbsent.has(idStr)
                    ) {
                        continue;
                    }
                    pendingQueue.push(n);
                }
            };

            enqueueRange(1, maxTargetId);
            if (pendingQueue.length === 0)
                return;

            let newlyFound = 0;

            const worker = async (): Promise<void> => {
                while (!this.disposed) {
                    const nextNum = pendingQueue.shift();
                    if (nextNum === undefined)
                        return;

                    const idStr = String(nextNum);
                    const res = await this.callKernelDownloadBaseEmoji(idStr);
                    if (!res)
                        continue;

                    this.learnSystemResourceDirFromInfo(res.info);

                    if (res.result === 0 && res.rsp?.emojiId) {
                        const clean = sanitizeDiscoveredSysEmoji(res.rsp);
                        this.serverDiscovered.set(clean.emojiId, clean);
                        this.serverAbsent.delete(clean.emojiId);
                        this.noteNumericEmojiId(clean.emojiId);
                        newlyFound += 1;
                        this.scheduleSaveDiscoveryStorage();

                        const expandedCeiling = Math.min(
                            MAX_SERVER_PROBE_CEILING,
                            nextNum + SERVER_PROBE_TAIL_MARGIN,
                        );
                        if (expandedCeiling > maxTargetId) {
                            const prevMax = maxTargetId;
                            maxTargetId = expandedCeiling;
                            enqueueRange(prevMax + 1, maxTargetId);
                        }
                    }
                    else if (res.result === 4 || res.result === 11000) {
                        this.serverAbsent.set(idStr, Date.now());
                        this.scheduleSaveDiscoveryStorage();
                    }
                }
            };

            await Promise.all(
                Array.from({ length: SERVER_PROBE_CONCURRENCY }, () => worker()),
            );

            if (newlyFound > 0) {
                this.env.ctx.logger.info(
                    `[HiddenEmojis] Discovered ${newlyFound} server hidden emoji(s) (total discovered=${this.serverDiscovered.size})`,
                );
            }
        };

        const p = run().finally(() => {
            if (this.activeDiscoveryPromise === p) {
                this.activeDiscoveryPromise = null;
            }
        });
        this.activeDiscoveryPromise = p;
        return p;
    }

    private async prepareAndPatchFullSysEmojisResponse(
        res: FullSysEmojisResult | undefined,
        cfg: HiddenEmojisConfig,
    ): Promise<void> {
        if (
            !res
            || typeof res !== "object"
            || !res.rsp
            || typeof res.rsp !== "object"
        ) {
            return;
        }

        const rsp = res.rsp;
        const panels = [
            rsp.normalPanelResult,
            rsp.superPanelResult,
            rsp.redHeartPanelResult,
            rsp.otherPanelResult,
        ];

        const panelKnownIds = new Set<string>();
        for (const panel of panels) {
            for (const group of panel?.SysEmojiGroupList ?? []) {
                for (const item of group?.SysEmojiList ?? []) {
                    if (item?.emojiId) {
                        const id = String(item.emojiId);
                        panelKnownIds.add(id);
                        this.noteNumericEmojiId(id);
                    }
                }
            }
        }

        for (const group of rsp.otherPanelResult?.SysEmojiGroupList ?? []) {
            for (const item of group?.SysEmojiList ?? []) {
                if (item?.emojiId) {
                    const id = String(item.emojiId);
                    if (!this.serverDiscovered.has(id)) {
                        this.serverDiscovered.set(id, sanitizeDiscoveredSysEmoji(item));
                        this.scheduleSaveDiscoveryStorage();
                    }
                }
            }
        }

        if (cfg.includeOtherCached) {
            const discovery = this.triggerServerHiddenDiscovery(panelKnownIds);
            await Promise.race([
                discovery,
                new Promise<void>(resolve => {
                    const timer = setTimeout(resolve, 6500);
                    timer.unref?.();
                }),
            ]);
        }

        this.patchFetchFullSysEmojisResponse(res, cfg);
    }

    private patchFetchFullSysEmojisResponse(
        res: FullSysEmojisResult | undefined,
        cfg: HiddenEmojisConfig,
    ): void {
        if (
            !res
            || typeof res !== "object"
            || !res.rsp
            || typeof res.rsp !== "object"
        ) {
            return;
        }

        const rsp = res.rsp;
        const panels = [
            rsp.normalPanelResult,
            rsp.superPanelResult,
            rsp.redHeartPanelResult,
            rsp.otherPanelResult,
        ];

        let unhiddenCount = 0;
        let unlockedLimitedCount = 0;
        let addedHiddenUnicodeCount = 0;

        if (cfg.unhideIsHide) {
            for (const panel of panels) {
                if (!panel || !Array.isArray(panel.SysEmojiGroupList))
                    continue;
                for (const group of panel.SysEmojiGroupList) {
                    if (!Array.isArray(group?.SysEmojiList))
                        continue;
                    for (const item of group.SysEmojiList) {
                        if (item && item.isHide) {
                            item.isHide = false;
                            unhiddenCount += 1;
                        }
                    }
                }
            }
        }

        if (!rsp.normalPanelResult) {
            rsp.normalPanelResult = { SysEmojiGroupList: [] };
        }
        if (!Array.isArray(rsp.normalPanelResult.SysEmojiGroupList)) {
            rsp.normalPanelResult.SysEmojiGroupList = [];
        }

        const normalGroups = rsp.normalPanelResult.SysEmojiGroupList;

        if (cfg.unlockLimitedGroups) {
            for (const group of normalGroups) {
                if (group && group.groupType === GROUP_TYPE_LIMITED) {
                    group.groupType = GROUP_TYPE_UNSPECIFIED;
                    group.startTime = 0;
                    group.endTime = 0;
                    unlockedLimitedCount += 1;
                }
            }
        }

        const existingNormalIds = new Set<string>();
        for (const group of normalGroups) {
            if (!Array.isArray(group?.SysEmojiList))
                continue;
            for (const item of group.SysEmojiList) {
                if (item?.emojiId) {
                    existingNormalIds.add(String(item.emojiId));
                }
            }
        }

        if (cfg.unhideIsHide) {
            const unicodeGroup = normalGroups.find(isUnicodeEmojiGroup);
            if (unicodeGroup && Array.isArray(unicodeGroup.SysEmojiList)) {
                for (const entry of CLASSIC_UNICODE_EMOJI_CATALOG) {
                    if (
                        existingNormalIds.has(entry.id)
                        || this.unavailableIds.has(entry.id)
                    ) {
                        continue;
                    }
                    existingNormalIds.add(entry.id);
                    unicodeGroup.SysEmojiList.push(makeSyntheticUnicodeEmoji(entry));
                    addedHiddenUnicodeCount += 1;
                }
            }
        }

        const redHeartIds = new Set<string>();
        for (const group of rsp.redHeartPanelResult?.SysEmojiGroupList ?? []) {
            if (!Array.isArray(group?.SysEmojiList))
                continue;
            for (const item of group.SysEmojiList) {
                if (item?.emojiId) {
                    redHeartIds.add(String(item.emojiId));
                }
            }
        }

        const extraGroups: SysEmojiGroup[] = [];
        let addedSuperYellowCount = 0;
        let addedSuperIpCount = 0;
        let addedFullHiddenCount = 0;
        let addedClassicCount = 0;
        let addedCmShowCount = 0;

        for (const group of rsp.superPanelResult?.SysEmojiGroupList ?? []) {
            if (!Array.isArray(group?.SysEmojiList))
                continue;
            const isYellow = isYellowFaceGroupName(group.groupName || "");
            if (isYellow && !cfg.includeSuperPanelYellowFace)
                continue;
            if (!isYellow && !cfg.includeSuperPanelIp)
                continue;

            const missingItems: SysEmojiItem[] = [];
            for (const item of group.SysEmojiList) {
                if (!item?.emojiId)
                    continue;
                const id = String(item.emojiId);
                if (existingNormalIds.has(id))
                    continue;
                existingNormalIds.add(id);
                if (cfg.unhideIsHide) {
                    item.isHide = false;
                }
                missingItems.push(item);
            }

            if (missingItems.length > 0) {
                if (isYellow) {
                    addedSuperYellowCount += missingItems.length;
                    extraGroups.push({
                        groupName: "超级黄脸表情",
                        groupType: GROUP_TYPE_UNSPECIFIED,
                        SysEmojiList: missingItems,
                    });
                }
                else {
                    addedSuperIpCount += missingItems.length;
                    extraGroups.push({
                        groupName: `超级表情 ${group.groupName}`,
                        groupType: GROUP_TYPE_UNSPECIFIED,
                        SysEmojiList: missingItems,
                    });
                }
            }
        }

        if (cfg.includeOtherCached) {
            const fullHiddenMap = new Map<string, SysEmojiItem>();

            for (const group of rsp.otherPanelResult?.SysEmojiGroupList ?? []) {
                if (!Array.isArray(group?.SysEmojiList))
                    continue;
                for (const item of group.SysEmojiList) {
                    if (!item?.emojiId)
                        continue;
                    const id = String(item.emojiId);
                    if (RETIRED_DEAD_EMOJI_IDS.has(id))
                        continue;
                    fullHiddenMap.set(
                        id,
                        cfg.unhideIsHide
                            ? { ...item, isHide: false }
                            : item,
                    );
                }
            }

            for (const [id, discovered] of this.serverDiscovered.entries()) {
                if (RETIRED_DEAD_EMOJI_IDS.has(id) || CLASSIC_SYSFACE_IDS.has(id))
                    continue;
                if (!fullHiddenMap.has(id)) {
                    fullHiddenMap.set(id, structuredClone(discovered));
                }
            }

            const sortedIds = Array.from(fullHiddenMap.keys()).sort((a, b) => {
                const na = Number(a);
                const nb = Number(b);
                if (Number.isFinite(na) && Number.isFinite(nb))
                    return na - nb;
                return a.localeCompare(b);
            });

            const fullHiddenItems: SysEmojiItem[] = [];
            for (const id of sortedIds) {
                if (existingNormalIds.has(id) || redHeartIds.has(id))
                    continue;
                const item = fullHiddenMap.get(id);
                if (!item)
                    continue;
                existingNormalIds.add(id);
                fullHiddenItems.push(item);
            }

            if (fullHiddenItems.length > 0) {
                addedFullHiddenCount = fullHiddenItems.length;
                extraGroups.push({
                    groupName: "历史与活动表情",
                    groupType: GROUP_TYPE_UNSPECIFIED,
                    SysEmojiList: fullHiddenItems,
                });
            }
        }

        if (cfg.includeClassicHidden || cfg.includeClassicCmShow) {
            const classicYellowItems: SysEmojiItem[] = [];
            const classicCmItems: SysEmojiItem[] = [];

            for (const entry of CLASSIC_SYSFACE_CATALOG) {
                if (RETIRED_DEAD_EMOJI_IDS.has(entry.id))
                    continue;
                if (existingNormalIds.has(entry.id) || redHeartIds.has(entry.id))
                    continue;
                if (this.unavailableIds.has(entry.id))
                    continue;

                if (entry.isCM) {
                    if (!cfg.includeClassicCmShow)
                        continue;
                    existingNormalIds.add(entry.id);
                    classicCmItems.push(makeSyntheticSysEmoji(entry));
                }
                else {
                    if (!cfg.includeClassicHidden)
                        continue;
                    existingNormalIds.add(entry.id);
                    classicYellowItems.push(makeSyntheticSysEmoji(entry));
                }
            }

            if (classicYellowItems.length > 0) {
                addedClassicCount = classicYellowItems.length;
                extraGroups.push({
                    groupName: "经典隐藏小黄脸",
                    groupType: GROUP_TYPE_UNSPECIFIED,
                    SysEmojiList: classicYellowItems,
                });
            }

            if (classicCmItems.length > 0) {
                addedCmShowCount = classicCmItems.length;
                extraGroups.push({
                    groupName: "经典厘米秀表情",
                    groupType: GROUP_TYPE_UNSPECIFIED,
                    SysEmojiList: classicCmItems,
                });
            }
        }

        if (extraGroups.length > 0) {
            const unicodeIdx = normalGroups.findIndex(isUnicodeEmojiGroup);
            if (unicodeIdx >= 0) {
                normalGroups.splice(unicodeIdx, 0, ...extraGroups);
            }
            else {
                normalGroups.push(...extraGroups);
            }
        }

        const totalAdded
            = unhiddenCount
                + addedSuperYellowCount
                + addedSuperIpCount
                + addedFullHiddenCount
                + addedClassicCount
                + addedCmShowCount
                + addedHiddenUnicodeCount;

        const summary
            = totalAdded > 0 || unlockedLimitedCount > 0
                ? [
                        totalAdded > 0
                            ? `已补充 ${totalAdded} 个表情`
                            : null,
                        unlockedLimitedCount > 0
                            ? `已开放 ${unlockedLimitedCount} 个限时分组`
                            : null,
                    ]
                        .filter(Boolean)
                        .join("，")
                : "已就绪";

        this.env.stats.lastEmojiPatchSummary = summary;
        this.env.ctx.logger.info(
            `[HiddenEmojis] Patched emoji panel (unhidden=${unhiddenCount}, superYellow=${addedSuperYellowCount}, superRole=${addedSuperIpCount}, history=${addedFullHiddenCount}, classic=${addedClassicCount}, cmShow=${addedCmShowCount}, unicode=${addedHiddenUnicodeCount}, limitedGroups=${unlockedLimitedCount})`,
        );
    }
}
