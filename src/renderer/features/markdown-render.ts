import type { Cleanup, CloverMenuItem, CloverStyleHandle } from "clover:renderer";
import type { CloverUtilsConfig, MarkdownConfig, MarkdownMode } from "../../shared";

import type { RendererFeature } from "./types";
import {
    chat,

    dom,
    ui,
} from "clover:renderer";
import { marked } from "marked";
import { cloverUtilsApi, rendererLog } from "../bridge-client";

const STYLE_ID = "cloverutils-markdown-styles";
const HOST_CLASS = "cu-md-host";
const SOURCE_HIDDEN_CLASS = "cu-md-source-hidden";

const ALLOWED_TAGS = new Set([
    "P",
    "BR",
    "STRONG",
    "B",
    "EM",
    "I",
    "DEL",
    "S",
    "CODE",
    "PRE",
    "BLOCKQUOTE",
    "UL",
    "OL",
    "LI",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "HR",
    "A",
    "TABLE",
    "THEAD",
    "TBODY",
    "TR",
    "TH",
    "TD",
    "SPAN",
    "INPUT",
]);

const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

interface RenderedEntry {
    rawText: string;
    configSig: string;
    showRaw: boolean;
    hostEl: HTMLDivElement;
    bodyEl: HTMLDivElement;
    toggleBtn?: HTMLButtonElement;
}

const MARKDOWN_CSS = `
.${SOURCE_HIDDEN_CLASS} {
    display: none !important;
}

.${HOST_CLASS} {
    position: relative;
    display: block;
    max-width: 100%;
    word-break: break-word;
}

.${HOST_CLASS}.cu-md-showing-raw {
    display: inline-block;
    vertical-align: top;
}

.${HOST_CLASS} .cu-md-toggle {
    position: absolute;
    top: -10px;
    right: -4px;
    z-index: 4;
    padding: 1px 6px;
    font-size: 11px;
    line-height: 16px;
    border-radius: 10px;
    border: 1px solid rgba(128, 128, 128, 0.28);
    background: var(--bg_middle_light, rgba(255, 255, 255, 0.92));
    color: var(--text_secondary, #666);
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.15s ease, background-color 0.15s ease;
    user-select: none;
}

.msg-content-container:hover .${HOST_CLASS} .cu-md-toggle,
.${HOST_CLASS}:hover .cu-md-toggle,
.${HOST_CLASS}.cu-md-showing-raw .cu-md-toggle {
    opacity: 0.92;
    pointer-events: auto;
}

.${HOST_CLASS} .cu-md-toggle:hover {
    opacity: 1;
    color: var(--brand_standard, #0099ff);
    border-color: var(--brand_standard, #0099ff);
}

body[q-theme="dark"] .${HOST_CLASS} .cu-md-toggle {
    background: rgba(40, 42, 48, 0.92);
    color: rgba(255, 255, 255, 0.78);
}

.cu-md-body {
    font-size: inherit;
    line-height: 1.58;
    color: inherit;
    user-select: text;
    max-width: 100%;
    overflow-wrap: anywhere;
}

.cu-md-body > :first-child {
    margin-top: 0 !important;
}

.cu-md-body > :last-child {
    margin-bottom: 0 !important;
}

.cu-md-body p {
    margin: 0.45em 0;
}

.cu-md-body h1,
.cu-md-body h2,
.cu-md-body h3,
.cu-md-body h4,
.cu-md-body h5,
.cu-md-body h6 {
    margin: 0.65em 0 0.35em;
    font-weight: 600;
    line-height: 1.35;
}

.cu-md-body h1 { font-size: 1.32em; border-bottom: 1px solid rgba(128, 128, 128, 0.25); padding-bottom: 0.2em; }
.cu-md-body h2 { font-size: 1.18em; border-bottom: 1px solid rgba(128, 128, 128, 0.18); padding-bottom: 0.15em; }
.cu-md-body h3 { font-size: 1.08em; }
.cu-md-body h4, .cu-md-body h5, .cu-md-body h6 { font-size: 1em; }

.cu-md-body strong, .cu-md-body b { font-weight: 650; }
.cu-md-body em, .cu-md-body i { font-style: italic; }
.cu-md-body del, .cu-md-body s { text-decoration: line-through; opacity: 0.78; }

.cu-md-body ul,
.cu-md-body ol {
    margin: 0.4em 0;
    padding-left: 1.45em;
}

.cu-md-body ul { list-style-type: disc; }
.cu-md-body ol { list-style-type: decimal; }
.cu-md-body li { margin: 0.18em 0; }
.cu-md-body li > input[type="checkbox"] {
    margin-right: 0.4em;
    vertical-align: middle;
    pointer-events: none;
}

.cu-md-body blockquote {
    margin: 0.45em 0;
    padding: 0.25em 0.75em;
    border-left: 3px solid rgba(128, 128, 128, 0.48);
    background: rgba(128, 128, 128, 0.08);
    border-radius: 0 6px 6px 0;
    opacity: 0.92;
}

.cu-md-body hr {
    border: none;
    border-top: 1px solid rgba(128, 128, 128, 0.28);
    margin: 0.65em 0;
}

.cu-md-body a.cu-md-link {
    color: var(--text_link, #0077ff);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
}

.cu-md-body code.cu-md-inline-code {
    font-family: var(--clovernt-mono-font, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 0.88em;
    padding: 0.12em 0.38em;
    margin: 0 0.1em;
    border-radius: 4px;
    background: rgba(128, 128, 128, 0.14);
}

.cu-md-code-block {
    margin: 0.5em 0;
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid rgba(128, 128, 128, 0.2);
    background: rgba(0, 0, 0, 0.045);
    max-width: 100%;
}

body[q-theme="dark"] .cu-md-code-block {
    background: rgba(0, 0, 0, 0.32);
    border-color: rgba(255, 255, 255, 0.1);
}

.cu-md-code-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 10px;
    font-size: 11px;
    background: rgba(128, 128, 128, 0.1);
    border-bottom: 1px solid rgba(128, 128, 128, 0.14);
    user-select: none;
}

.cu-md-code-lang {
    font-family: var(--clovernt-mono-font, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    opacity: 0.78;
    text-transform: lowercase;
}

.cu-md-copy-btn {
    border: none;
    background: transparent;
    color: inherit;
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 4px;
    cursor: pointer;
    opacity: 0.78;
    transition: opacity 0.15s ease, background-color 0.15s ease;
}

.cu-md-copy-btn:hover {
    opacity: 1;
    background: rgba(128, 128, 128, 0.18);
}

.cu-md-code-block pre {
    margin: 0;
    padding: 8px 10px;
    overflow-x: auto;
    font-family: var(--clovernt-mono-font, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 12.5px;
    line-height: 1.5;
    tab-size: 4;
    white-space: pre;
}

.cu-md-code-block pre code {
    font-family: inherit;
    background: transparent;
    padding: 0;
    margin: 0;
    white-space: pre;
}

.cu-hl-kw { color: #a626a4; font-weight: 500; }
.cu-hl-str { color: #50a14f; }
.cu-hl-num { color: #986801; }
.cu-hl-cmt { color: #8c8c96; font-style: italic; }
.cu-hl-type { color: #c18401; }

body[q-theme="dark"] .cu-hl-kw { color: #c678dd; }
body[q-theme="dark"] .cu-hl-str { color: #98c379; }
body[q-theme="dark"] .cu-hl-num { color: #d19a66; }
body[q-theme="dark"] .cu-hl-cmt { color: #7f848e; }
body[q-theme="dark"] .cu-hl-type { color: #e5c07b; }

.cu-md-table-wrap {
    margin: 0.5em 0;
    overflow-x: auto;
    max-width: 100%;
    border-radius: 6px;
    border: 1px solid rgba(128, 128, 128, 0.22);
}

.cu-md-body table {
    border-collapse: collapse;
    width: max-content;
    min-width: 100%;
    font-size: 0.92em;
}

.cu-md-body th,
.cu-md-body td {
    padding: 5px 10px;
    border-bottom: 1px solid rgba(128, 128, 128, 0.18);
    border-right: 1px solid rgba(128, 128, 128, 0.14);
    text-align: left;
}

.cu-md-body th:last-child,
.cu-md-body td:last-child {
    border-right: none;
}

.cu-md-body tr:last-child td {
    border-bottom: none;
}

.cu-md-body thead th {
    font-weight: 600;
    background: rgba(128, 128, 128, 0.1);
}

.container--self .cu-md-body a.cu-md-link {
    color: #e6f4ff;
    text-decoration-color: rgba(255, 255, 255, 0.72);
}

.container--self .cu-md-body code.cu-md-inline-code {
    background: rgba(0, 0, 0, 0.22);
    color: #ffffff;
}

.container--self .cu-md-body blockquote {
    border-left-color: rgba(255, 255, 255, 0.65);
    background: rgba(0, 0, 0, 0.14);
}

.container--self .cu-md-body hr,
.container--self .cu-md-body h1,
.container--self .cu-md-body h2 {
    border-color: rgba(255, 255, 255, 0.28);
}

.container--self .cu-md-code-block {
    background: rgba(15, 23, 42, 0.45);
    border-color: rgba(255, 255, 255, 0.18);
    color: #f1f5f9;
}

.container--self .cu-md-code-header {
    background: rgba(0, 0, 0, 0.22);
    border-bottom-color: rgba(255, 255, 255, 0.14);
}

.container--self .cu-hl-kw { color: #e9b5ff; }
.container--self .cu-hl-str { color: #a7f3d0; }
.container--self .cu-hl-num { color: #fde68a; }
.container--self .cu-hl-cmt { color: #cbd5e1; }
.container--self .cu-hl-type { color: #fed7aa; }

.container--self .cu-md-table-wrap,
.container--self .cu-md-body th,
.container--self .cu-md-body td {
    border-color: rgba(255, 255, 255, 0.22);
}

.container--self .cu-md-body thead th {
    background: rgba(0, 0, 0, 0.18);
}
`;

const KEYWORDS = new Set([
    "async",
    "await",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "def",
    "default",
    "delete",
    "do",
    "elif",
    "else",
    "enum",
    "export",
    "extends",
    "false",
    "finally",
    "fn",
    "for",
    "from",
    "func",
    "function",
    "if",
    "impl",
    "import",
    "in",
    "interface",
    "let",
    "match",
    "mut",
    "namespace",
    "new",
    "None",
    "null",
    "package",
    "private",
    "protected",
    "pub",
    "public",
    "readonly",
    "return",
    "SELECT",
    "FROM",
    "WHERE",
    "JOIN",
    "INSERT",
    "UPDATE",
    "DELETE",
    "self",
    "static",
    "struct",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "True",
    "False",
    "try",
    "type",
    "typeof",
    "undefined",
    "use",
    "var",
    "void",
    "while",
    "yield",
]);

const HIGHLIGHT_TOKEN_RE
    = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?(?:e[+-]?\d+)?|0x[0-9a-fA-F]+)\b|\b([A-Za-z_]\w*)\b/g;

function highlightCodeToFragment(code: string): DocumentFragment {
    const frag = document.createDocumentFragment();
    let lastIndex = 0;
    HIGHLIGHT_TOKEN_RE.lastIndex = 0;

    let match = HIGHLIGHT_TOKEN_RE.exec(code);
    while (match !== null) {
        if (match.index > lastIndex) {
            frag.append(document.createTextNode(code.slice(lastIndex, match.index)));
        }

        const full = match[0];
        let cls: string | null = null;
        if (match[1]) {
            cls = "cu-hl-cmt";
        }
        else if (match[2]) {
            cls = "cu-hl-str";
        }
        else if (match[3]) {
            cls = "cu-hl-num";
        }
        else if (match[4]) {
            if (KEYWORDS.has(match[4])) {
                cls = "cu-hl-kw";
            }
            else if (/^[A-Z]\w*$/.test(match[4])) {
                cls = "cu-hl-type";
            }
        }

        if (cls) {
            const span = document.createElement("span");
            span.className = cls;
            span.textContent = full;
            frag.append(span);
        }
        else {
            frag.append(document.createTextNode(full));
        }

        lastIndex = HIGHLIGHT_TOKEN_RE.lastIndex;
        match = HIGHLIGHT_TOKEN_RE.exec(code);
    }

    if (lastIndex < code.length) {
        frag.append(document.createTextNode(code.slice(lastIndex)));
    }
    return frag;
}

export function hasMarkdownSyntax(raw: string, mode: MarkdownMode, enableTables: boolean): boolean {
    const text = raw.trim();
    if (text.length < 3)
        return false;

    if (/(?:^|\n)```[\s\S]*?(?:\n```|```$)/.test(text)) {
        return true;
    }

    if (/(?:^|\n)#{1,6}[ \t]+\S/.test(text)) {
        return true;
    }

    if (enableTables && /(?:^|\n).[^\n\r|\u2028\u2029]*\|.+\n\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?/.test(text)) {
        return true;
    }

    if (/\[[^\]\n]{1,120}\]\(https?:\/\/[^\s)]+\)/.test(text)) {
        return true;
    }

    if (/\*\*(?=\S)[^\n*]+(?<=\S)\*\*/.test(text) || /~~(?=\S)[^\n~]+(?<=\S)~~/.test(text)) {
        return true;
    }

    if (/(?:^|\n)>[ \t]+[^\s>/_]/.test(text)) {
        return true;
    }

    if (text.includes("\n") && /(?:^|\n)[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*(?:\n|$)/.test(text)) {
        return true;
    }

    if (mode === "strict") {
        return false;
    }

    if (/`[^`\n]{1,200}`/.test(text)) {
        return true;
    }

    const bulletMatches = text.match(/(?:^|\n)[ \t]*[-*+][ \t]+\S/g);
    if (bulletMatches && bulletMatches.length >= 2) {
        return true;
    }
    const orderedMatches = text.match(/(?:^|\n)[ \t]*\d+\.[ \t]+\S/g);
    if (orderedMatches && orderedMatches.length >= 2) {
        return true;
    }

    return false;
}

function extractRawText(textEl: HTMLElement): string {
    let out = "";
    for (const child of Array.from(textEl.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
            out += child.textContent ?? "";
        }
        else if (child.nodeType === Node.ELEMENT_NODE) {
            const el = child as HTMLElement;
            if (el.classList.contains("link-info"))
                continue;
            if (el.classList.contains("text-normal") || el.classList.contains("text-link") || el.classList.contains("text-element--at")) {
                out += el.textContent ?? "";
            }
            else {
                out += el.textContent ?? "";
            }
        }
    }
    return out.replaceAll(/[\u2009\u200A]/g, "");
}

function isMixedMessage(textEl: HTMLElement): boolean {
    const parent = textEl.parentElement;
    if (!parent)
        return false;
    for (const sibling of Array.from(parent.children)) {
        if (sibling === textEl)
            continue;
        if (sibling.classList.contains(HOST_CLASS))
            continue;
        if (sibling.classList.contains("reply-element"))
            continue;
        if (sibling.classList.contains("text-element"))
            continue;
        return true;
    }
    return false;
}

function sanitizeAndBuildDom(
    html: string,
    cfg: MarkdownConfig,
): DocumentFragment {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${html}</div>`, "text/html");
    const root = doc.body.firstElementChild;
    const output = document.createDocumentFragment();
    if (!root)
        return output;

    const cleanNode = (node: Node): Node | null => {
        if (node.nodeType === Node.TEXT_NODE) {
            return document.createTextNode(node.textContent ?? "");
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        const el = node as HTMLElement;
        const tag = el.tagName.toUpperCase();

        if (tag === "SCRIPT" || tag === "STYLE" || tag === "IFRAME" || tag === "OBJECT" || tag === "EMBED") {
            return null;
        }

        if (!ALLOWED_TAGS.has(tag)) {
            const frag = document.createDocumentFragment();
            for (const child of Array.from(el.childNodes)) {
                const cleaned = cleanNode(child);
                if (cleaned)
                    frag.append(cleaned);
            }
            return frag;
        }

        if (tag === "PRE") {
            const codeEl = el.querySelector("code");
            const rawCode = (codeEl ? codeEl.textContent : el.textContent) ?? "";
            const langMatch = codeEl
                ? /language-([\w+-]+)/.exec(codeEl.className)
                : null;
            const lang = langMatch ? langMatch[1] : "";

            const wrapper = document.createElement("div");
            wrapper.className = "cu-md-code-block cu-cjk-skip";

            if (lang || cfg.showCodeCopyButton) {
                const header = document.createElement("div");
                header.className = "cu-md-code-header";

                const langLabel = document.createElement("span");
                langLabel.className = "cu-md-code-lang";
                langLabel.textContent = lang || "text";
                header.append(langLabel);

                if (cfg.showCodeCopyButton) {
                    const copyBtn = document.createElement("button");
                    copyBtn.type = "button";
                    copyBtn.className = "cu-md-copy-btn";
                    copyBtn.textContent = "复制";
                    copyBtn.addEventListener("click", ev => {
                        ev.stopPropagation();
                        void navigator.clipboard?.writeText(rawCode).then(() => {
                            copyBtn.textContent = "已复制 ✓";
                            ui.toast("代码已复制", "success", 1600);
                            window.setTimeout(() => {
                                copyBtn.textContent = "复制";
                            }, 1400);
                        });
                    });
                    header.append(copyBtn);
                }

                wrapper.append(header);
            }

            const pre = document.createElement("pre");
            const code = document.createElement("code");
            if (cfg.enableSyntaxHighlight) {
                code.append(highlightCodeToFragment(rawCode));
            }
            else {
                code.textContent = rawCode;
            }
            pre.append(code);
            wrapper.append(pre);
            return wrapper;
        }

        if (tag === "TABLE") {
            if (!cfg.enableTables) {
                return document.createTextNode(el.textContent ?? "");
            }
            const wrap = document.createElement("div");
            wrap.className = "cu-md-table-wrap";
            const table = document.createElement("table");
            for (const child of Array.from(el.childNodes)) {
                const cleaned = cleanNode(child);
                if (cleaned)
                    table.append(cleaned);
            }
            wrap.append(table);
            return wrap;
        }

        if (tag === "INPUT") {
            if (el.getAttribute("type")?.toLowerCase() !== "checkbox") {
                return null;
            }
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.disabled = true;
            cb.checked = el.hasAttribute("checked");
            return cb;
        }

        if (tag === "A") {
            const rawHref = el.getAttribute("href") ?? "";
            let safeUrl: string | null = null;
            try {
                const parsed = new URL(rawHref);
                if (ALLOWED_LINK_PROTOCOLS.has(parsed.protocol)) {
                    safeUrl = parsed.toString();
                }
            }
            catch {
                safeUrl = null;
            }

            if (!safeUrl) {
                return document.createTextNode(el.textContent ?? "");
            }

            const a = document.createElement("a");
            a.className = "cu-md-link";
            a.href = safeUrl;
            a.title = safeUrl;
            a.rel = "noopener noreferrer";
            a.addEventListener("click", ev => {
                ev.preventDefault();
                ev.stopPropagation();
                if (cfg.openLinksExternally) {
                    void cloverUtilsApi.openExternalUrl(safeUrl);
                }
                else {
                    window.open(safeUrl, "_blank", "noopener,noreferrer");
                }
            });
            for (const child of Array.from(el.childNodes)) {
                const cleaned = cleanNode(child);
                if (cleaned)
                    a.append(cleaned);
            }
            return a;
        }

        const outEl = document.createElement(tag.toLowerCase());
        if (tag === "CODE") {
            outEl.className = "cu-md-inline-code cu-cjk-skip";
        }
        for (const child of Array.from(el.childNodes)) {
            const cleaned = cleanNode(child);
            if (cleaned)
                outEl.append(cleaned);
        }
        return outEl;
    };

    for (const child of Array.from(root.childNodes)) {
        const cleaned = cleanNode(child);
        if (cleaned)
            output.append(cleaned);
    }
    return output;
}

export class MarkdownRenderFeature implements RendererFeature {
    readonly id = "markdown-render";

    private config!: MarkdownConfig;
    private styleHandle: CloverStyleHandle | null = null;
    private stopDomObserve: Cleanup | null = null;
    private stopChatWatch: Cleanup | null = null;
    private stopMenu: Cleanup | null = null;
    private rafId = 0;
    private readonly rendered = new Map<HTMLElement, RenderedEntry>();

    init(initialConfig: CloverUtilsConfig): void {
        this.config = initialConfig.markdown;
        this.ensureStyle();
        this.installContextMenu();

        if (this.config.enabled) {
            this.start();
        }
    }

    onConfigChange(next: CloverUtilsConfig): void {
        this.config = next.markdown;
        if (!this.config.enabled) {
            this.stopAndRestoreAll();
            return;
        }
        this.ensureStyle();
        if (this.stopDomObserve) {
            this.scheduleScan();
        }
        else {
            this.start();
        }
    }

    dispose(): void {
        this.stopAndRestoreAll();
        this.stopMenu?.();
        this.stopMenu = null;
        this.styleHandle?.();
        this.styleHandle = null;
    }

    private ensureStyle(): void {
        if (this.styleHandle)
            return;
        this.styleHandle = dom.injectStyle(MARKDOWN_CSS, {
            id: STYLE_ID,
            kinds: ["main", "chat", "guild", "record"],
        });
    }

    private installContextMenu(): void {
        if (this.stopMenu)
            return;
        this.stopMenu = chat.registerMenu("message", ({ el }) => {
            if (!this.config.enabled)
                return null;

            const matched: Array<{ textEl: HTMLElement; entry: RenderedEntry }> = [];
            for (const textEl of el.querySelectorAll<HTMLElement>(".text-element")) {
                const entry = this.rendered.get(textEl);
                if (entry) {
                    matched.push({ textEl, entry });
                }
            }
            if (matched.length === 0)
                return null;

            const allShowingRaw = matched.every(item => item.entry.showRaw);
            const combinedRaw = matched.map(item => item.entry.rawText).join("\n");

            const items: CloverMenuItem[] = [
                {
                    id: "cloverutils:md-toggle-raw",
                    label: allShowingRaw ? "渲染 Markdown 视图" : "查看 Markdown 原文",
                    onClick: () => {
                        for (const { textEl, entry } of matched) {
                            entry.showRaw = !allShowingRaw;
                            this.applyViewMode(textEl, entry);
                        }
                    },
                },
                {
                    id: "cloverutils:md-copy-raw",
                    label: "复制 Markdown 原文",
                    onClick: async () => {
                        await navigator.clipboard?.writeText(combinedRaw);
                        ui.toast("已复制 Markdown 原文", "success");
                    },
                },
            ];
            return items;
        });
    }

    private start(): void {
        if (this.stopDomObserve)
            return;

        this.stopDomObserve = dom.observe(".msg-content-container .text-element", textEl => {
            this.processSingleTextElement(textEl, this.getConfigSignature());
            return () => {
                this.restoreElement(textEl);
            };
        });

        this.stopChatWatch = chat.onMessage(({ el }) => {
            const sig = this.getConfigSignature();
            for (const textEl of el.querySelectorAll<HTMLElement>(".msg-content-container .text-element, .text-element")) {
                this.processSingleTextElement(textEl, sig);
            }
        });

        this.scheduleScan();
    }

    private stopAndRestoreAll(): void {
        if (this.rafId) {
            window.cancelAnimationFrame(this.rafId);
            this.rafId = 0;
        }
        this.stopChatWatch?.();
        this.stopChatWatch = null;
        this.stopDomObserve?.();
        this.stopDomObserve = null;

        for (const [textEl, entry] of this.rendered.entries()) {
            textEl.classList.remove(SOURCE_HIDDEN_CLASS);
            entry.hostEl.remove();
        }
        this.rendered.clear();
    }

    private scheduleScan(): void {
        if (this.rafId)
            return;
        this.rafId = window.requestAnimationFrame(() => {
            this.rafId = 0;
            this.scanChatMessages();
        });
    }

    private getConfigSignature(): string {
        const c = this.config;
        return `${c.mode}|${c.renderMixedMessages}|${c.showToggleButton}|${c.showCodeCopyButton}|${c.enableSyntaxHighlight}|${c.enableTables}|${c.openLinksExternally}`;
    }

    private processSingleTextElement(textEl: HTMLElement, sig: string): void {
        if (!this.config.enabled)
            return;

        if (
            textEl.closest("[contenteditable=\"true\"]")
            || textEl.closest(".reply-element")
            || textEl.closest(".markdown-element")
        ) {
            this.restoreElement(textEl);
            return;
        }

        if (!this.config.renderMixedMessages && isMixedMessage(textEl)) {
            this.restoreElement(textEl);
            return;
        }

        const rawText = extractRawText(textEl);
        const existing = this.rendered.get(textEl);

        if (existing && existing.rawText === rawText && existing.configSig === sig) {
            if (!existing.hostEl.isConnected) {
                textEl.insertAdjacentElement("afterend", existing.hostEl);
            }
            return;
        }

        if (!hasMarkdownSyntax(rawText, this.config.mode, this.config.enableTables)) {
            this.restoreElement(textEl);
            return;
        }

        this.renderElement(textEl, rawText, sig, existing?.showRaw ?? false);
    }

    private scanChatMessages(): void {
        if (!this.config.enabled)
            return;

        for (const [textEl, entry] of this.rendered.entries()) {
            if (!textEl.isConnected) {
                entry.hostEl.remove();
                this.rendered.delete(textEl);
            }
        }

        const elements = document.querySelectorAll<HTMLElement>(
            ".msg-content-container .text-element",
        );
        const sig = this.getConfigSignature();

        for (const textEl of elements) {
            this.processSingleTextElement(textEl, sig);
        }
    }

    private restoreElement(textEl: HTMLElement): void {
        const entry = this.rendered.get(textEl);
        if (!entry)
            return;
        textEl.classList.remove(SOURCE_HIDDEN_CLASS);
        entry.hostEl.remove();
        this.rendered.delete(textEl);
    }

    private renderElement(
        textEl: HTMLElement,
        rawText: string,
        configSig: string,
        preserveShowRaw: boolean,
    ): void {
        let html: string;
        try {
            const parsed = marked.parse(rawText, {
                gfm: true,
                breaks: true,
                async: false,
            });
            html = typeof parsed === "string"
                ? parsed
                : "";
        }
        catch (err) {
            rendererLog.warn(`[Markdown] parse error: ${String(err)}`);
            this.restoreElement(textEl);
            return;
        }

        if (!html.trim()) {
            this.restoreElement(textEl);
            return;
        }

        let entry = this.rendered.get(textEl);
        if (!entry) {
            const hostEl = document.createElement("div");
            hostEl.className = HOST_CLASS;
            hostEl.dataset.cuMd = "1";

            const bodyEl = document.createElement("div");
            bodyEl.className = "cu-md-body";
            hostEl.append(bodyEl);

            entry = {
                rawText,
                configSig,
                showRaw: preserveShowRaw,
                hostEl,
                bodyEl,
            };
            this.rendered.set(textEl, entry);
            textEl.insertAdjacentElement("afterend", hostEl);
        }

        entry.rawText = rawText;
        entry.configSig = configSig;
        entry.showRaw = preserveShowRaw;

        entry.bodyEl.replaceChildren(sanitizeAndBuildDom(html, this.config));

        if (this.config.showToggleButton) {
            if (!entry.toggleBtn) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "cu-md-toggle cu-cjk-skip";
                btn.addEventListener("click", ev => {
                    ev.stopPropagation();
                    const cur = this.rendered.get(textEl);
                    if (!cur)
                        return;
                    cur.showRaw = !cur.showRaw;
                    this.applyViewMode(textEl, cur);
                });
                entry.hostEl.prepend(btn);
                entry.toggleBtn = btn;
            }
        }
        else if (entry.toggleBtn) {
            entry.toggleBtn.remove();
            entry.toggleBtn = undefined;
            entry.showRaw = false;
        }

        this.applyViewMode(textEl, entry);
    }

    private applyViewMode(textEl: HTMLElement, entry: RenderedEntry): void {
        if (entry.showRaw) {
            textEl.classList.remove(SOURCE_HIDDEN_CLASS);
            entry.bodyEl.hidden = true;
            entry.hostEl.classList.add("cu-md-showing-raw");
            if (entry.toggleBtn)
                entry.toggleBtn.textContent = "MD";
        }
        else {
            textEl.classList.add(SOURCE_HIDDEN_CLASS);
            entry.bodyEl.hidden = false;
            entry.hostEl.classList.remove("cu-md-showing-raw");
            if (entry.toggleBtn)
                entry.toggleBtn.textContent = "原文";
        }
    }
}
