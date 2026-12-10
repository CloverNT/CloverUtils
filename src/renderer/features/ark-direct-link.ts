import type { Cleanup } from "clover:renderer";
import type { CloverUtilsConfig } from "../../shared";
import type { RendererFeature } from "./types";

import { webpack } from "clover:renderer";
import { DEFAULT_CONFIG } from "../../shared";
import { cloverUtilsApi, rendererLog } from "../bridge-client";

const CLICK_DEDUPE_WINDOW_MS = 320;

const BLOCKED_ARK_APPS = new Set<string>([
    "com.tencent.multimsg",
    "com.tencent.mannounce",
    "com.tencent.contact.lua",
    "com.tencent.qun.pro",
    "com.tencent.intimate.space",
]);

const BLOCKED_ARK_BIZSRCS = new Set<string>([
    "mannounce.groupaio",
    "creategroupmsg.groupaio",
    "bot.card_share",
    "adelie.agent_list",
]);

const PRIMARY_DOC_URL_KEYS = [
    "qqdocurl",
    "qqdocUrl",
    "doc_url",
    "docUrl",
] as const;

const SECONDARY_DIRECT_URL_KEYS = [
    "pcJumpUrl",
    "jumpUrl",
    "targetUrl",
    "webUrl",
    "musicUrl",
    "url",
] as const;

const PREFERRED_META_SECTIONS = [
    "detail_1",
    "miniapp",
    "news",
    "detail",
    "music",
    "video",
    "content",
    "view_1",
    "gallery",
] as const;

const STATIC_ASSET_PATH_RE = /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i;

function isNativeHandledQqUrl(parsed: URL): boolean {
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();

    return (
        (host === "m.q.qq.com" && path.startsWith("/a/"))
        || (host === "h5.qzone.qq.com" && path.startsWith("/groupphoto/inqq/"))
        || (host === "mobile.qzone.qq.com" && path.startsWith("/photo/group"))
        || (host === "qun.qq.com" && path.startsWith("/essence/share"))
        || (host === "web.qun.qq.com"
            && (path.startsWith("/mannounce/detail.html")
                || path.startsWith("/qunrobot/data.html")))
            || (host === "qvideo.qq.com" && path.startsWith("/mixed/m/mqq-entry.html"))
    );
}

function unwrapInterstitialUrl(parsed: URL): URL {
    if (parsed.hostname.toLowerCase() !== "c.pc.qq.com") {
        return parsed;
    }
    for (const param of ["pfurl", "url", "target"]) {
        const inner = parsed.searchParams.get(param);
        if (inner && /^https?:\/\//i.test(inner.trim())) {
            try {
                return new URL(inner.trim());
            }
            catch {}
        }
    }
    return parsed;
}

function normalizeDirectWebUrl(
    raw: unknown,
    rejectStaticImageAsset: boolean,
): string {
    if (typeof raw !== "string") {
        return "";
    }
    let candidate = raw.trim();
    if (!candidate) {
        return "";
    }
    if (candidate.startsWith("//")) {
        candidate = `https:${candidate}`;
    }
    if (!/^https?:\/\//i.test(candidate)) {
        return "";
    }

    let parsed: URL;
    try {
        parsed = unwrapInterstitialUrl(new URL(candidate));
    }
    catch {
        return "";
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return "";
    }
    if (isNativeHandledQqUrl(parsed)) {
        return "";
    }
    if (
        rejectStaticImageAsset
        && !parsed.search
        && STATIC_ASSET_PATH_RE.test(parsed.pathname)
    ) {
        return "";
    }
    return parsed.toString();
}

function parseArkJsonFromMsgRecord(
    msgRecord: unknown,
): Record<string, unknown> | null {
    if (!msgRecord || typeof msgRecord !== "object") {
        return null;
    }
    const elements = (msgRecord as Record<string, unknown>).elements;
    if (!Array.isArray(elements)) {
        return null;
    }
    for (const el of elements) {
        if (!el || typeof el !== "object") {
            continue;
        }
        const arkEl = (el as Record<string, unknown>).arkElement;
        if (!arkEl || typeof arkEl !== "object") {
            continue;
        }
        const bytesData = (arkEl as Record<string, unknown>).bytesData;
        if (typeof bytesData === "string" && bytesData.trim().startsWith("{")) {
            try {
                const parsed = JSON.parse(bytesData) as unknown;
                if (parsed && typeof parsed === "object") {
                    return parsed as Record<string, unknown>;
                }
            }
            catch {}
        }
    }
    return null;
}

function collectArkPayloadObjects(rawSource: unknown): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    if (!rawSource || typeof rawSource !== "object") {
        return out;
    }
    const obj = rawSource as Record<string, unknown>;
    if ("meta" in obj || "app" in obj || "bizsrc" in obj) {
        out.push(obj);
    }
    if (obj.arkJson && typeof obj.arkJson === "object") {
        out.push(obj.arkJson as Record<string, unknown>);
    }
    const fromMsg = parseArkJsonFromMsgRecord(obj.msgRecord ?? obj);
    if (fromMsg) {
        out.push(fromMsg);
    }
    return out;
}

function collectMetaSections(meta: unknown): Record<string, unknown>[] {
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
        return [];
    }
    const metaObj = meta as Record<string, unknown>;
    const sections: Record<string, unknown>[] = [];
    const seen = new Set<object>();

    for (const key of PREFERRED_META_SECTIONS) {
        const sub = metaObj[key];
        if (sub && typeof sub === "object" && !Array.isArray(sub) && !seen.has(sub)) {
            seen.add(sub);
            sections.push(sub as Record<string, unknown>);
        }
    }

    for (const [key, sub] of Object.entries(metaObj)) {
        if (key === "picture" || key === "config") {
            continue;
        }
        if (sub && typeof sub === "object" && !Array.isArray(sub) && !seen.has(sub)) {
            seen.add(sub);
            sections.push(sub as Record<string, unknown>);
        }
    }

    sections.push(metaObj);
    return sections;
}

function resolveArkDirectUrl(arkSource: unknown, fallbackUrl?: unknown): string {
    const payloads = collectArkPayloadObjects(arkSource);
    for (const payload of payloads) {
        const app = typeof payload.app === "string"
            ? payload.app.trim()
            : "";
        const bizsrc = typeof payload.bizsrc === "string"
            ? payload.bizsrc.trim()
            : "";
        if (BLOCKED_ARK_APPS.has(app) || BLOCKED_ARK_BIZSRCS.has(bizsrc)) {
            return "";
        }
    }

    const allSections: Record<string, unknown>[] = [];
    for (const payload of payloads) {
        allSections.push(...collectMetaSections(payload.meta), payload);
    }

    for (const section of allSections) {
        for (const key of PRIMARY_DOC_URL_KEYS) {
            const url = normalizeDirectWebUrl(section[key], false);
            if (url) {
                return url;
            }
        }
    }

    for (const section of allSections) {
        for (const key of SECONDARY_DIRECT_URL_KEYS) {
            const url = normalizeDirectWebUrl(section[key], true);
            if (url) {
                return url;
            }
        }
    }

    return payloads.length > 0
        ? normalizeDirectWebUrl(fallbackUrl, true)
        : "";
}

interface ArkManagerInstanceLike {
    curArkData?: {
        cacheClickArkInfo?: unknown;
    };
}

interface RichUiArkInstanceLike {
    data?: {
        arkJson?: unknown;
    };
    msgRecord?: unknown;
    isFromPreview?: boolean;
}

export class ArkDirectLinkFeature implements RendererFeature {
    readonly id = "ark-direct-link";

    private enabled = DEFAULT_CONFIG.enhancement.arkDirectLink;
    private hooksInstalled = false;
    private cleanups: Cleanup[] = [];
    private lastOpenedUrl = "";
    private lastOpenedAt = 0;

    installHooks(): void {
        if (this.hooksInstalled) {
            return;
        }
        this.hooksInstalled = true;

        const isEnabled = (): boolean => this.enabled;
        const openDirect = (url: string): void => {
            this.openDirectUrl(url);
        };

        this.cleanups.push(
            webpack.patchProto<unknown, [unknown, unknown], unknown>(
                {
                    proto: ["getStrategyProcessor"],
                },
                "getStrategyProcessor",
                orig =>
                    function (
                        this: unknown,
                        type: unknown,
                        context: unknown,
                    ): unknown {
                        if (isEnabled() && context && typeof context === "object") {
                            const directUrl = resolveArkDirectUrl(
                                Reflect.get(context, "clickArkInfo"),
                                Reflect.get(context, "url"),
                            );
                            if (directUrl) {
                                return {
                                    execute: () => {
                                        openDirect(directUrl);
                                    },
                                };
                            }
                        }
                        return orig.call(this, type, context);
                    },
            ),
            webpack.patchProto<ArkManagerInstanceLike, [unknown], unknown>(
                {
                    proto: ["handleArkClickOpenUrl", "arkManagerInit"],
                },
                "handleArkClickOpenUrl",
                orig =>
                    function (
                        this: ArkManagerInstanceLike,
                        payload: unknown,
                    ): unknown {
                        if (isEnabled()) {
                            const rawUrl: unknown
                                = payload && typeof payload === "object"
                                    ? Reflect.get(payload, "url")
                                    : undefined;
                            const directUrl = resolveArkDirectUrl(
                                this.curArkData?.cacheClickArkInfo,
                                rawUrl,
                            );
                            if (directUrl) {
                                openDirect(directUrl);
                                return Promise.resolve();
                            }
                        }
                        return orig.call(this, payload);
                    },
            ),
            webpack.patchProto<RichUiArkInstanceLike, [unknown, unknown?], unknown>(
                {
                    proto: [
                        "openServiceNotificationDialog",
                        "publicAccountTianshuReportClk",
                    ],
                },
                "openUrl",
                orig =>
                    function (
                        this: RichUiArkInstanceLike,
                        schemaUrl: unknown,
                        clickEvent?: unknown,
                    ): unknown {
                        if (
                            isEnabled()
                            && !this.isFromPreview
                            && schemaUrl !== "picture_preview"
                            && !(
                                typeof schemaUrl === "string"
                                && schemaUrl.startsWith("mqqapi://service_notification/")
                            )
                        ) {
                            const directUrl = resolveArkDirectUrl(
                                {
                                    arkJson: this.data?.arkJson,
                                    msgRecord: this.msgRecord,
                                },
                                schemaUrl,
                            );
                            if (directUrl) {
                                openDirect(directUrl);
                                return undefined;
                            }
                        }
                        return orig.call(this, schemaUrl, clickEvent);
                    },
            ),
        );
    }

    init(config: CloverUtilsConfig): void {
        this.enabled = config.enhancement.arkDirectLink;
        this.installHooks();
    }

    onConfigChange(next: CloverUtilsConfig): void {
        this.enabled = next.enhancement.arkDirectLink;
    }

    dispose(): void {
        for (const fn of this.cleanups.splice(0).toReversed()) {
            fn();
        }
        this.hooksInstalled = false;
    }

    private openDirectUrl(url: string): void {
        const now = Date.now();
        if (
            url === this.lastOpenedUrl
            && now - this.lastOpenedAt < CLICK_DEDUPE_WINDOW_MS
        ) {
            return;
        }
        this.lastOpenedUrl = url;
        this.lastOpenedAt = now;
        void cloverUtilsApi.openExternalUrl(url).then(res => {
            if (!res.ok && res.error) {
                rendererLog.warn(`Failed to open Ark direct URL: ${res.error}`);
            }
        });
    }
}
