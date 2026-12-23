import type { CloverUtilsConfig } from "../../shared";
import type { RendererFeature } from "./types";

import { DEFAULT_CONFIG } from "../../shared";
import { cloverUtilsApi, rendererLog } from "../bridge-client";

const CLICK_DEDUPE_WINDOW_MS = 320;
const BARE_DOMAIN_URL_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{1,5})?(?:[/?#]\S*)?$/i;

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

function isNativeHandledQqLink(parsed: URL): boolean {
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    return host === "qm.qq.com" && path === "/cgi-bin/qm/qr";
}

function resolveTextLinkUrl(linkEl: HTMLElement): string {
    const raw = (linkEl.getAttribute("href") || linkEl.textContent || "").trim();
    if (!raw || /\s/.test(raw)) {
        return "";
    }

    let candidate = raw;
    if (candidate.startsWith("//")) {
        candidate = `https:${candidate}`;
    }
    else if (!/^https?:\/\//i.test(candidate)) {
        if (!BARE_DOMAIN_URL_RE.test(candidate)) {
            return "";
        }
        candidate = `https://${candidate}`;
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
    if (isNativeHandledQqLink(parsed)) {
        return "";
    }
    return parsed.toString();
}

export class UrlDirectOpenFeature implements RendererFeature {
    readonly id = "url-direct-open";

    private enabled = DEFAULT_CONFIG.enhancement.bypassUrlCheck;
    private listening = false;
    private lastOpenedUrl = "";
    private lastOpenedAt = 0;

    private readonly handleDocumentClick = (event: MouseEvent): void => {
        if (
            !this.enabled
            || event.button !== 0
            || event.metaKey
            || event.ctrlKey
            || event.shiftKey
            || event.altKey
        ) {
            return;
        }

        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
            return;
        }

        const targetEl = event.target instanceof Element
            ? event.target
            : event.target instanceof Node
                ? event.target.parentElement
                : null;
        const linkEl = targetEl?.closest<HTMLElement>(".text-link");
        if (!linkEl) {
            return;
        }

        const directUrl = resolveTextLinkUrl(linkEl);
        if (!directUrl) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        this.openDirectUrl(directUrl);
    };

    installHooks(): void {
        if (this.listening) {
            return;
        }
        this.listening = true;
        document.addEventListener("click", this.handleDocumentClick, true);
    }

    init(config: CloverUtilsConfig): void {
        this.enabled = config.enhancement.bypassUrlCheck;
        this.installHooks();
    }

    onConfigChange(next: CloverUtilsConfig): void {
        this.enabled = next.enhancement.bypassUrlCheck;
    }

    dispose(): void {
        if (!this.listening) {
            return;
        }
        document.removeEventListener("click", this.handleDocumentClick, true);
        this.listening = false;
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
                rendererLog.warn(`Failed to open direct URL: ${res.error}`);
            }
        });
    }
}
