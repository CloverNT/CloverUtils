import type { Cleanup, JsHookTargetQuery } from "clover:renderer";
import type { CloverUtilsConfig } from "../../shared";
import type { RendererFeature } from "./types";

import { DEFAULT_CONFIG, unwrapInterstitialUrl } from "../../shared";
import { cloverUtilsApi, rendererLog } from "../bridge-client";
import { installJsHook } from "../js-hook-helper";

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

function extractSchemaFallbackUrl(raw: unknown): unknown {
    if (typeof raw !== "string") {
        return raw;
    }
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{")) {
        return raw;
    }
    try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (parsed && typeof parsed === "object") {
            return parsed.pcJumpUrl ?? parsed.jumpUrl ?? raw;
        }
    }
    catch {}
    return raw;
}

const ARK_STRATEGY_PROCESSOR_QUERY: JsHookTargetQuery = {
    label: "ark.getStrategyProcessor",
    arity: 2,
    readsProps: ["arkStrategyMap"],
    hasStrings: [
        "[message/ArkStrategyMapService]",
        "getStrategyProcessor arkEventProcessor is null",
    ],
    policy: "all",
};

const ARK_HANDLE_CLICK_OPEN_URL_QUERY: JsHookTargetQuery = {
    label: "ark.handleArkClickOpenUrl",
    arity: 1,
    isAsync: true,
    hasStrings: [
        "[message/ArkManagerService]",
        "openUrl is preview black click",
        "strategyKey target, open with processor",
    ],
    callsMethods: ["getStrategyProcessor", "checkBizSrcJumpUrlInWhite"],
    policy: "all",
};

const ARK_RICH_UI_SCHEMA_CLICK_QUERY: JsHookTargetQuery = {
    label: "ark.handleSchemaClick",
    arity: 2,
    isAsync: true,
    hasStrings: [
        "onSchemaClick:",
        "mqqapi://service_notification/open_authorization_dialog",
    ],
    callsMethods: ["publicAccountTianshuReportClk", "getStrategyProcessor"],
    policy: "all",
};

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
            installJsHook<unknown, [unknown, unknown], unknown>(
                ARK_STRATEGY_PROCESSOR_QUERY,
                function (orig, type, context) {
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
            installJsHook<ArkManagerInstanceLike, [unknown], unknown>(
                ARK_HANDLE_CLICK_OPEN_URL_QUERY,
                function (orig, payload) {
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
            installJsHook<RichUiArkInstanceLike, [unknown, unknown?], unknown>(
                ARK_RICH_UI_SCHEMA_CLICK_QUERY,
                function (orig, schemaUrl, clickEvent) {
                    const fallbackUrl = extractSchemaFallbackUrl(schemaUrl);
                    if (
                        isEnabled()
                        && !this.isFromPreview
                        && fallbackUrl !== "picture_preview"
                        && !(
                            typeof fallbackUrl === "string"
                            && fallbackUrl.startsWith("mqqapi://service_notification/")
                        )
                    ) {
                        const directUrl = resolveArkDirectUrl(
                            {
                                arkJson: this.data?.arkJson,
                                msgRecord: this.msgRecord,
                            },
                            fallbackUrl,
                        );
                        if (directUrl) {
                            openDirect(directUrl);
                            return Promise.resolve();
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
