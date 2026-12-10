import type { CloverStyleHandle } from "clover:renderer";
import type {
    CjkSpacingConfig,
    CjkSpacingStrategy,
    CloverUtilsConfig,
} from "../../shared";
import type { RendererFeature } from "./types";
import { dom } from "clover:renderer";

const STYLE_ID = "cloverutils-cjk-spacing-styles";
const THIN_SPACE = "\u2009";
const HAIR_SPACE = "\u200A";

const CJK_CLASS = String.raw`\u2E80-\u2EFF\u2F00-\u2FDF\u3040-\u309F\u30A0-\u30FF\u3100-\u312F\u3200-\u32FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF`;

const CJK_BEFORE_ALNUM = new RegExp(`([${CJK_CLASS}])([a-z0-9])`, "gi");
const ALNUM_BEFORE_CJK = new RegExp(`([a-z0-9])([${CJK_CLASS}])`, "gi");
const CJK_BEFORE_ALPHA = new RegExp(`([${CJK_CLASS}])([a-z])`, "gi");
const ALPHA_BEFORE_CJK = new RegExp(`([a-z])([${CJK_CLASS}])`, "gi");

const URL_OR_EMAIL_RE
    = /https?:\/\/[\w\-.~:/?#[\]@!$&'()*+,;=%]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g;

const SKIP_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "TEXTAREA",
    "INPUT",
    "SELECT",
    "OPTION",
    "CODE",
    "PRE",
    "KBD",
    "SAMP",
    "NOSCRIPT",
    "SVG",
    "CANVAS",
]);

interface TrackedTextState {
    original: string;
    formatted: string;
}

function getSpaceChar(strategy: CjkSpacingStrategy): string | null {
    switch (strategy) {
        case "thin-space":
            return THIN_SPACE;
        case "hair-space":
            return HAIR_SPACE;
        case "normal-space":
            return " ";
        case "css-only":
            return null;
    }
}

function applySpacingSegment(
    text: string,
    spaceChar: string,
    spaceNumbers: boolean,
): string {
    if (spaceNumbers) {
        return text
            .replaceAll(CJK_BEFORE_ALNUM, `$1${spaceChar}$2`)
            .replaceAll(ALNUM_BEFORE_CJK, `$1${spaceChar}$2`);
    }
    return text
        .replaceAll(CJK_BEFORE_ALPHA, `$1${spaceChar}$2`)
        .replaceAll(ALPHA_BEFORE_CJK, `$1${spaceChar}$2`);
}

export function formatCjkMixedText(
    input: string,
    strategy: CjkSpacingStrategy,
    spaceNumbers: boolean,
): string {
    const spaceChar = getSpaceChar(strategy);
    if (!spaceChar || input.length < 2) {
        return input;
    }

    if (!input.includes("://") && !input.includes("@")) {
        return applySpacingSegment(input, spaceChar, spaceNumbers);
    }

    URL_OR_EMAIL_RE.lastIndex = 0;
    let result = "";
    let last = 0;
    let match = URL_OR_EMAIL_RE.exec(input);
    while (match !== null) {
        if (match.index > last) {
            result += applySpacingSegment(
                input.slice(last, match.index),
                spaceChar,
                spaceNumbers,
            );
        }
        result += match[0];
        last = URL_OR_EMAIL_RE.lastIndex;
        match = URL_OR_EMAIL_RE.exec(input);
    }
    if (last < input.length) {
        result += applySpacingSegment(input.slice(last), spaceChar, spaceNumbers);
    }
    return result;
}

function shouldSkipElement(el: HTMLElement | null): boolean {
    if (!el)
        return true;
    if (SKIP_TAGS.has(el.tagName))
        return true;
    if (el.isContentEditable)
        return true;
    if (
        el.closest(
            "input, textarea, [contenteditable=\"true\"], code, pre, kbd, samp, .cu-cjk-skip, .cu-md-source-hidden, .text-link, .text-element--at",
        )
    ) {
        return true;
    }
    return false;
}

export class CjkSpacingFeature implements RendererFeature {
    readonly id = "cjk-spacing";

    private config!: CjkSpacingConfig;
    private observer: MutationObserver | null = null;
    private styleHandle: CloverStyleHandle | null = null;
    private rafId = 0;
    private isApplying = false;

    private readonly tracked = new WeakMap<Text, TrackedTextState>();
    private readonly liveNodes = new Set<Text>();
    private readonly copyHandler = (ev: ClipboardEvent) => this.onCopy(ev);

    init(initialConfig: CloverUtilsConfig): void {
        this.config = initialConfig.cjkSpacing;
        document.addEventListener("copy", this.copyHandler, true);

        if (this.config.enabled) {
            this.applyStyles();
            this.startObserver();
            this.scheduleFullScan();
        }
    }

    onConfigChange(next: CloverUtilsConfig, prev: CloverUtilsConfig): void {
        const nextCfg = next.cjkSpacing;
        const prevCfg = prev.cjkSpacing;
        this.config = nextCfg;

        if (!nextCfg.enabled) {
            this.stopObserver();
            this.restoreAllTextNodes();
            this.removeStyles();
            return;
        }

        const needsReset
            = prevCfg.strategy !== nextCfg.strategy
                || prevCfg.scope !== nextCfg.scope
                || prevCfg.spaceNumbers !== nextCfg.spaceNumbers;

        if (needsReset) {
            this.restoreAllTextNodes();
        }

        this.applyStyles();
        if (!this.observer) {
            this.startObserver();
        }
        this.scheduleFullScan();
    }

    dispose(): void {
        document.removeEventListener("copy", this.copyHandler, true);
        this.stopObserver();
        this.restoreAllTextNodes();
        this.removeStyles();
    }

    private applyStyles(): void {
        const rules: string[] = [];
        const selector
            = this.config.scope === "all-ui"
                ? "body, .msg-content-container, .cu-md-body"
                : ".msg-content-container .text-normal, .cu-md-body, .reply-element";

        if (this.config.strategy === "css-only") {
            rules.push(`${selector} { text-autospace: normal; }`);
        }

        if (this.config.optimizeLineHeight) {
            rules.push(`
.msg-content-container .text-normal,
.cu-md-body {
    text-rendering: optimizeLegibility;
    font-kerning: normal;
    line-height: 1.56;
}
`);
        }

        if (rules.length === 0) {
            this.removeStyles();
            return;
        }

        const nextCss = rules.join("\n");
        if (this.styleHandle) {
            this.styleHandle.update(nextCss);
        }
        else {
            this.styleHandle = dom.injectStyle(nextCss, {
                id: STYLE_ID,
                kinds: ["main", "chat", "guild", "record"],
            });
        }
    }

    private removeStyles(): void {
        this.styleHandle?.();
        this.styleHandle = null;
    }

    private startObserver(): void {
        if (this.observer)
            return;
        this.observer = new MutationObserver(() => {
            if (this.isApplying)
                return;
            if (this.config.strategy === "css-only")
                return;
            this.scheduleFullScan();
        });

        const root = document.body || document.documentElement;
        if (root) {
            this.observer.observe(root, {
                childList: true,
                subtree: true,
                characterData: true,
            });
        }
    }

    private stopObserver(): void {
        if (this.rafId) {
            window.cancelAnimationFrame(this.rafId);
            this.rafId = 0;
        }
        this.observer?.disconnect();
        this.observer = null;
    }

    private scheduleFullScan(): void {
        if (
            this.rafId
            || !this.config.enabled
            || this.config.strategy === "css-only"
        ) {
            return;
        }
        this.rafId = window.requestAnimationFrame(() => {
            this.rafId = 0;
            this.scan();
        });
    }

    private scan(): void {
        if (!this.config.enabled || this.config.strategy === "css-only") {
            return;
        }

        for (const node of this.liveNodes) {
            if (!node.isConnected) {
                this.liveNodes.delete(node);
            }
        }

        this.isApplying = true;
        try {
            if (this.config.scope === "all-ui") {
                if (document.body) {
                    this.walkContainer(document.body);
                }
            }
            else {
                const containers = document.querySelectorAll<HTMLElement>(
                    ".msg-content-container .text-normal, .cu-md-body, .reply-element .reply-content",
                );
                for (const container of containers) {
                    this.walkContainer(container);
                }
            }
        }
        finally {
            this.isApplying = false;
        }
    }

    private walkContainer(root: HTMLElement): void {
        if (shouldSkipElement(root))
            return;

        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let current = walker.nextNode();
        while (current) {
            const textNode = current as Text;
            this.processTextNode(textNode);
            current = walker.nextNode();
        }
    }

    private processTextNode(node: Text): void {
        const parent = node.parentElement;
        if (shouldSkipElement(parent))
            return;

        const cur = node.data;
        if (cur.length < 2)
            return;

        const state = this.tracked.get(node);
        if (state && state.formatted === cur) {
            return;
        }

        const original = cur.replaceAll(/[\u2009\u200A]/g, "");
        const formatted = formatCjkMixedText(
            original,
            this.config.strategy,
            this.config.spaceNumbers,
        );

        if (formatted !== cur) {
            node.data = formatted;
            this.tracked.set(node, { original, formatted });
            this.liveNodes.add(node);
        }
        else if (state) {
            this.tracked.delete(node);
            this.liveNodes.delete(node);
        }
    }

    private restoreAllTextNodes(): void {
        this.isApplying = true;
        try {
            for (const node of this.liveNodes) {
                if (!node.isConnected)
                    continue;
                const state = this.tracked.get(node);
                if (state && node.data === state.formatted) {
                    node.data = state.original;
                }
                this.tracked.delete(node);
            }
            this.liveNodes.clear();
        }
        finally {
            this.isApplying = false;
        }
    }

    private onCopy(ev: ClipboardEvent): void {
        if (!this.config.enabled || !this.config.cleanOnCopy)
            return;
        if (
            this.config.strategy !== "thin-space"
            && this.config.strategy !== "hair-space"
        ) {
            return;
        }

        const selection = window.getSelection();
        const selected = selection?.toString();
        if (
            !selected
            || (!selected.includes(THIN_SPACE) && !selected.includes(HAIR_SPACE))
        ) {
            return;
        }

        const active = document.activeElement as HTMLElement | null;
        if (
            active
            && (active.tagName === "INPUT"
                || active.tagName === "TEXTAREA"
                || active.isContentEditable)
        ) {
            return;
        }

        const cleaned = selected.replaceAll(/[\u2009\u200A]/g, "");
        if (ev.clipboardData) {
            ev.clipboardData.setData("text/plain", cleaned);
            ev.preventDefault();
        }
    }
}
