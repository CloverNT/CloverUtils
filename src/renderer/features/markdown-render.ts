import type {
    Cleanup,
    CloverMenuItem,
    CloverStyleHandle,
} from "clover:renderer";
import type {
    CloverUtilsConfig,
    MarkdownConfig,
    MarkdownMode,
} from "../../shared";
import type { RendererFeature } from "./types";

import { chat, dom, ui } from "clover:renderer";
import { marked } from "marked";
import { cloverUtilsApi, rendererLog } from "../bridge-client";
import { highlightCode } from "./code-highlight";

const STYLE_ID = "cloverutils-markdown-styles";
const HOST_CLASS = "cu-md-host";
const SOURCE_HIDDEN_CLASS = "cu-md-source-hidden";
const SVG_NS = "http://www.w3.org/2000/svg";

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

const BLOCK_STRUCTURE_TAGS = new Set([
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "UL",
    "OL",
    "BLOCKQUOTE",
    "HR",
]);

const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

interface RenderedEntry {
    rawText: string;
    configSig: string;
    showRaw: boolean;
    isSingleCode: boolean;
    hasBlockStructure: boolean;
    hostEl: HTMLDivElement;
    bodyEl: HTMLDivElement;
    footerEl: HTMLDivElement;
    footerLabelEl: HTMLSpanElement;
    footerToggleBtn: HTMLButtonElement;
}

const MARKDOWN_CSS = `
.${SOURCE_HIDDEN_CLASS} {
    display: none !important;
}

.msg-content-container.mix-message__container:not(.container--personalization):has(.${HOST_CLASS}.cu-md-flush-code:not(.cu-md-showing-raw)) {
    padding: 0 !important;
    background: transparent !important;
}

.${HOST_CLASS} {
    position: relative;
    display: block;
    width: 100%;
    max-width: 100%;
    word-break: break-word;
}

.${HOST_CLASS}.cu-md-showing-raw {
    margin-top: 6px;
}

.cu-md-body {
    font-size: inherit;
    line-height: 1.6;
    color: inherit;
    user-select: text;
    max-width: 100%;
    overflow-wrap: anywhere;
}

.cu-md-body[hidden],
.cu-md-footer[hidden] {
    display: none !important;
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
    margin: 0.7em 0 0.35em;
    font-weight: 650;
    line-height: 1.35;
}

.cu-md-body h1 {
    font-size: 1.3em;
    border-bottom: 1px solid rgba(128, 128, 128, 0.24);
    padding-bottom: 0.22em;
}

.cu-md-body h2 {
    font-size: 1.16em;
    border-bottom: 1px solid rgba(128, 128, 128, 0.18);
    padding-bottom: 0.16em;
}

.cu-md-body h3 {
    font-size: 1.06em;
}

.cu-md-body h4,
.cu-md-body h5,
.cu-md-body h6 {
    font-size: 1em;
}

.cu-md-body strong,
.cu-md-body b {
    font-weight: 650;
}

.cu-md-body em,
.cu-md-body i {
    font-style: italic;
}

.cu-md-body del,
.cu-md-body s {
    text-decoration: line-through;
    opacity: 0.76;
}

.cu-md-body ul,
.cu-md-body ol {
    margin: 0.42em 0;
    padding-left: 1.45em;
}

.cu-md-body ul {
    list-style-type: disc;
}

.cu-md-body ol {
    list-style-type: decimal;
}

.cu-md-body li {
    margin: 0.2em 0;
}

.cu-md-body li > input[type="checkbox"] {
    margin-right: 0.42em;
    vertical-align: middle;
    pointer-events: none;
}

.cu-md-body blockquote {
    margin: 0.48em 0;
    padding: 0.3em 0.8em;
    border-left: 3px solid var(--brand_standard, #0099ff);
    background: rgba(128, 128, 128, 0.09);
    border-radius: 0 6px 6px 0;
    opacity: 0.94;
}

.cu-md-body hr {
    border: none;
    border-top: 1px solid rgba(128, 128, 128, 0.25);
    margin: 0.65em 0;
}

.cu-md-body a.cu-md-link {
    color: var(--text_link, #0969da);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
}

.cu-md-body code.cu-md-inline-code {
    font-family: "JetBrains Mono", "Cascadia Code", "Cascadia Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.87em;
    padding: 0.14em 0.42em;
    margin: 0 0.1em;
    border-radius: 5px;
    background: rgba(127, 132, 142, 0.16);
    border: 1px solid rgba(127, 132, 142, 0.14);
}

.cu-md-code-block {
    margin: 0.52em 0;
    min-width: min(200px, 100%);
    max-width: 100%;
    border-radius: 9px;
    overflow: hidden;
    background: #f6f8fa;
    color: #24292f;
    border: 1px solid rgba(31, 35, 40, 0.13);
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.${HOST_CLASS}.cu-md-flush-code:not(.cu-md-showing-raw) .cu-md-code-block {
    margin: 0;
    border-radius: 12px;
}

body[q-theme="dark"] .cu-md-code-block {
    background: #181b22;
    color: #dce0e8;
    border-color: rgba(255, 255, 255, 0.11);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
}

.cu-md-code-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 5px 10px 5px 12px;
    font-size: 11.5px;
    line-height: 18px;
    background: #eef1f5;
    color: #57606a;
    border-bottom: 1px solid rgba(31, 35, 40, 0.09);
    user-select: none;
    white-space: nowrap;
}

body[q-theme="dark"] .cu-md-code-header {
    background: #21252f;
    color: #9ca3af;
    border-bottom-color: rgba(255, 255, 255, 0.08);
}

.cu-md-code-lang {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-family: "JetBrains Mono", "Cascadia Code", "Cascadia Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    font-weight: 550;
    letter-spacing: 0.01em;
    color: inherit;
    overflow: hidden;
    text-overflow: ellipsis;
}

.cu-md-code-lang::before {
    content: "";
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.45;
    flex-shrink: 0;
}

.cu-md-code-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}

.cu-md-action-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: none;
    background: transparent;
    color: inherit;
    font-family: inherit;
    font-size: 11.5px;
    line-height: 16px;
    padding: 2px 7px;
    border-radius: 5px;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    opacity: 0.84;
    transition: opacity 0.14s ease, background-color 0.14s ease, color 0.14s ease;
    user-select: none;
}

.cu-md-action-btn:hover {
    opacity: 1;
    background: rgba(127, 132, 142, 0.16);
}

.cu-md-action-btn:active {
    background: rgba(127, 132, 142, 0.24);
}

.cu-md-action-btn.is-copied {
    color: #15803d;
    opacity: 1;
}

body[q-theme="dark"] .cu-md-action-btn.is-copied {
    color: #4ade80;
}

.cu-md-action-btn svg {
    width: 12px;
    height: 12px;
    flex-shrink: 0;
}

.cu-md-code-block pre {
    margin: 0;
    padding: 10px 14px;
    overflow-x: auto;
    font-family: "JetBrains Mono", "Cascadia Code", "Cascadia Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px;
    line-height: 1.58;
    tab-size: 4;
    white-space: pre;
}

.cu-md-code-block pre::-webkit-scrollbar {
    height: 6px;
}

.cu-md-code-block pre::-webkit-scrollbar-track {
    background: transparent;
}

.cu-md-code-block pre::-webkit-scrollbar-thumb {
    border-radius: 3px;
    background: rgba(127, 132, 142, 0.28);
}

.cu-md-code-block pre::-webkit-scrollbar-thumb:hover {
    background: rgba(127, 132, 142, 0.45);
}

.cu-md-code-block pre code {
    font-family: inherit;
    background: transparent;
    padding: 0;
    margin: 0;
    border: none;
    white-space: pre;
    color: inherit;
}

.cu-md-footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    width: 100%;
    margin-top: 6px;
    padding-top: 5px;
    border-top: 1px solid rgba(127, 132, 142, 0.18);
    font-size: 11.5px;
    line-height: 16px;
    user-select: none;
    white-space: nowrap;
}

.cu-md-footer.is-raw-mode {
    justify-content: space-between;
}

.cu-md-footer-label {
    font-size: 11px;
    opacity: 0.62;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.cu-md-code-block .hljs-keyword,
.cu-md-code-block .hljs-doctag,
.cu-md-code-block .hljs-template-tag,
.cu-md-code-block .hljs-meta .hljs-keyword {
    color: #9333ea;
    font-weight: 520;
}

.cu-md-code-block .hljs-type,
.cu-md-code-block .hljs-title.class_,
.cu-md-code-block .hljs-title.class_.inherited__ {
    color: #b45309;
}

.cu-md-code-block .hljs-title,
.cu-md-code-block .hljs-title.function_,
.cu-md-code-block .hljs-section {
    color: #1d4ed8;
}

.cu-md-code-block .hljs-built_in,
.cu-md-code-block .hljs-symbol {
    color: #0e7490;
}

.cu-md-code-block .hljs-string,
.cu-md-code-block .hljs-regexp,
.cu-md-code-block .hljs-meta .hljs-string {
    color: #15803d;
}

.cu-md-code-block .hljs-char.escape_ {
    color: #0e7490;
    font-weight: 550;
}

.cu-md-code-block .hljs-number,
.cu-md-code-block .hljs-literal,
.cu-md-code-block .hljs-variable.constant_ {
    color: #c2410c;
}

.cu-md-code-block .hljs-variable.language_,
.cu-md-code-block .hljs-meta,
.cu-md-code-block .hljs-name,
.cu-md-code-block .hljs-selector-tag {
    color: #be123c;
}

.cu-md-code-block .hljs-attr,
.cu-md-code-block .hljs-attribute,
.cu-md-code-block .hljs-property,
.cu-md-code-block .hljs-variable,
.cu-md-code-block .hljs-template-variable,
.cu-md-code-block .hljs-selector-attr {
    color: #0550ae;
}

.cu-md-code-block .hljs-selector-class,
.cu-md-code-block .hljs-selector-id,
.cu-md-code-block .hljs-selector-pseudo {
    color: #b45309;
}

.cu-md-code-block .hljs-operator,
.cu-md-code-block .hljs-punctuation,
.cu-md-code-block .hljs-tag {
    color: #57606a;
}

.cu-md-code-block .hljs-comment,
.cu-md-code-block .hljs-quote,
.cu-md-code-block .hljs-code,
.cu-md-code-block .hljs-formula {
    color: #6e7781;
    font-style: italic;
}

.cu-md-code-block .hljs-addition {
    color: #166534;
    background-color: rgba(34, 197, 94, 0.15);
}

.cu-md-code-block .hljs-deletion {
    color: #991b1b;
    background-color: rgba(239, 68, 68, 0.15);
}

.cu-md-code-block .hljs-bullet {
    color: #c2410c;
}

.cu-md-code-block .hljs-emphasis {
    font-style: italic;
}

.cu-md-code-block .hljs-strong {
    font-weight: 650;
}

body[q-theme="dark"] .cu-md-code-block .hljs-keyword,
body[q-theme="dark"] .cu-md-code-block .hljs-doctag,
body[q-theme="dark"] .cu-md-code-block .hljs-template-tag,
body[q-theme="dark"] .cu-md-code-block .hljs-meta .hljs-keyword {
    color: #c678dd;
}

body[q-theme="dark"] .cu-md-code-block .hljs-type,
body[q-theme="dark"] .cu-md-code-block .hljs-title.class_,
body[q-theme="dark"] .cu-md-code-block .hljs-title.class_.inherited__ {
    color: #e5c07b;
}

body[q-theme="dark"] .cu-md-code-block .hljs-title,
body[q-theme="dark"] .cu-md-code-block .hljs-title.function_,
body[q-theme="dark"] .cu-md-code-block .hljs-section {
    color: #61afef;
}

body[q-theme="dark"] .cu-md-code-block .hljs-built_in,
body[q-theme="dark"] .cu-md-code-block .hljs-symbol {
    color: #56b6c2;
}

body[q-theme="dark"] .cu-md-code-block .hljs-string,
body[q-theme="dark"] .cu-md-code-block .hljs-regexp,
body[q-theme="dark"] .cu-md-code-block .hljs-meta .hljs-string {
    color: #98c379;
}

body[q-theme="dark"] .cu-md-code-block .hljs-char.escape_ {
    color: #56b6c2;
}

body[q-theme="dark"] .cu-md-code-block .hljs-number,
body[q-theme="dark"] .cu-md-code-block .hljs-literal,
body[q-theme="dark"] .cu-md-code-block .hljs-variable.constant_ {
    color: #d19a66;
}

body[q-theme="dark"] .cu-md-code-block .hljs-variable.language_,
body[q-theme="dark"] .cu-md-code-block .hljs-meta,
body[q-theme="dark"] .cu-md-code-block .hljs-name,
body[q-theme="dark"] .cu-md-code-block .hljs-selector-tag {
    color: #e06c75;
}

body[q-theme="dark"] .cu-md-code-block .hljs-attr,
body[q-theme="dark"] .cu-md-code-block .hljs-attribute,
body[q-theme="dark"] .cu-md-code-block .hljs-property,
body[q-theme="dark"] .cu-md-code-block .hljs-variable,
body[q-theme="dark"] .cu-md-code-block .hljs-template-variable,
body[q-theme="dark"] .cu-md-code-block .hljs-selector-attr {
    color: #79c0ff;
}

body[q-theme="dark"] .cu-md-code-block .hljs-selector-class,
body[q-theme="dark"] .cu-md-code-block .hljs-selector-id,
body[q-theme="dark"] .cu-md-code-block .hljs-selector-pseudo {
    color: #e5c07b;
}

body[q-theme="dark"] .cu-md-code-block .hljs-operator,
body[q-theme="dark"] .cu-md-code-block .hljs-punctuation,
body[q-theme="dark"] .cu-md-code-block .hljs-tag {
    color: #99a3b3;
}

body[q-theme="dark"] .cu-md-code-block .hljs-comment,
body[q-theme="dark"] .cu-md-code-block .hljs-quote,
body[q-theme="dark"] .cu-md-code-block .hljs-code,
body[q-theme="dark"] .cu-md-code-block .hljs-formula {
    color: #7f848e;
}

body[q-theme="dark"] .cu-md-code-block .hljs-addition {
    color: #86efac;
    background-color: rgba(34, 197, 94, 0.16);
}

body[q-theme="dark"] .cu-md-code-block .hljs-deletion {
    color: #fca5a5;
    background-color: rgba(239, 68, 68, 0.18);
}

body[q-theme="dark"] .cu-md-code-block .hljs-bullet {
    color: #d19a66;
}

.cu-md-table-wrap {
    margin: 0.52em 0;
    overflow-x: auto;
    max-width: 100%;
    border-radius: 7px;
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

body:not([q-theme="dark"]) .container--self .cu-md-body a.cu-md-link {
    color: #ffffff;
    text-decoration-color: rgba(255, 255, 255, 0.8);
}

body[q-theme="dark"] .container--self .cu-md-body a.cu-md-link {
    color: #7dd3fc;
    text-decoration-color: rgba(125, 211, 252, 0.72);
}

body:not([q-theme="dark"]) .container--self .cu-md-body code.cu-md-inline-code {
    background: rgba(0, 0, 0, 0.18);
    border-color: rgba(255, 255, 255, 0.2);
    color: #ffffff;
}

body:not([q-theme="dark"]) .container--self .cu-md-body blockquote {
    border-left-color: rgba(255, 255, 255, 0.78);
    background: rgba(0, 0, 0, 0.13);
}

body:not([q-theme="dark"]) .container--self .cu-md-body hr,
body:not([q-theme="dark"]) .container--self .cu-md-body h1,
body:not([q-theme="dark"]) .container--self .cu-md-body h2,
body:not([q-theme="dark"]) .container--self .cu-md-footer {
    border-color: rgba(255, 255, 255, 0.26);
}

body:not([q-theme="dark"]) .container--self .cu-md-footer .cu-md-action-btn:hover {
    background: rgba(255, 255, 255, 0.18);
}

body:not([q-theme="dark"]) .container--self .cu-md-table-wrap,
body:not([q-theme="dark"]) .container--self .cu-md-body th,
body:not([q-theme="dark"]) .container--self .cu-md-body td {
    border-color: rgba(255, 255, 255, 0.24);
}

body:not([q-theme="dark"]) .container--self .cu-md-body thead th {
    background: rgba(0, 0, 0, 0.15);
}
`;

function createIcon(kind: "copy" | "check" | "raw" | "preview"): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", kind === "check"
        ? "1.8"
        : "1.5");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const addPath = (d: string): void => {
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", d);
        svg.append(path);
    };

    if (kind === "copy") {
        const rect = document.createElementNS(SVG_NS, "rect");
        rect.setAttribute("x", "5.5");
        rect.setAttribute("y", "5.5");
        rect.setAttribute("width", "8");
        rect.setAttribute("height", "8");
        rect.setAttribute("rx", "1.5");
        svg.append(rect);
        addPath(
            "M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5",
        );
    }
    else if (kind === "check") {
        addPath("M3 8.5l3.2 3.2L13 4.8");
    }
    else if (kind === "raw") {
        addPath("M5.2 4.5L1.8 8l3.4 3.5");
        addPath("M10.8 4.5L14.2 8l-3.4 3.5");
    }
    else {
        addPath("M2 3.5h12M2 8h8.5M2 12.5h10.5");
    }

    return svg;
}

function setButtonContent(
    btn: HTMLButtonElement,
    icon: "copy" | "check" | "raw" | "preview",
    label: string,
): void {
    const textSpan = document.createElement("span");
    textSpan.textContent = label;
    btn.replaceChildren(createIcon(icon), textSpan);
}

export function hasMarkdownSyntax(
    raw: string,
    mode: MarkdownMode,
    enableTables: boolean,
): boolean {
    const text = raw.trim();
    if (text.length < 3)
        return false;

    if (/(?:^|\n)```[\s\S]*?(?:\n```|```$)/.test(text)) {
        return true;
    }

    if (/(?:^|\n)#{1,6}[ \t]+\S/.test(text)) {
        return true;
    }

    if (
        enableTables
        && /(?:^|\n).[^\n\r|\u2028\u2029]*\|.+\n\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?/.test(
            text,
        )
    ) {
        return true;
    }

    if (/\[[^\]\n]{1,120}\]\(https?:\/\/[^\s)]+\)/.test(text)) {
        return true;
    }

    if (
        /\*\*(?=\S)[^\n*]+(?<=\S)\*\*/.test(text)
        || /~~(?=\S)[^\n~]+(?<=\S)~~/.test(text)
    ) {
        return true;
    }

    if (/(?:^|\n)>[ \t]+[^\s>/_]/.test(text)) {
        return true;
    }

    if (
        text.includes("\n")
        && /(?:^|\n)[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*(?:\n|$)/.test(text)
    ) {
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
            out += el.textContent ?? "";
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

function canUseFlushCodeCard(textEl: HTMLElement): boolean {
    const container = textEl.closest<HTMLElement>(".msg-content-container");
    if (
        !container
        || !container.classList.contains("mix-message__container")
        || container.classList.contains("container--personalization")
        || container.closest(".record-all-msg")
    ) {
        return false;
    }

    const parent = textEl.parentElement;
    if (!parent)
        return false;

    for (const sibling of Array.from(parent.children)) {
        if (sibling === textEl || sibling.classList.contains(HOST_CLASS))
            continue;
        return false;
    }
    return true;
}

function detectBlockStructure(bodyEl: HTMLElement): boolean {
    if (bodyEl.children.length > 1)
        return true;
    const only = bodyEl.firstElementChild;
    if (!only)
        return false;
    if (
        BLOCK_STRUCTURE_TAGS.has(only.tagName.toUpperCase())
        || only.classList.contains("cu-md-code-block")
        || only.classList.contains("cu-md-table-wrap")
    ) {
        return true;
    }
    return Boolean(
        only.querySelector("br, .cu-md-code-block, .cu-md-table-wrap"),
    );
}

function sanitizeAndBuildDom(
    html: string,
    cfg: MarkdownConfig,
    onToggleRaw: () => void,
): { fragment: DocumentFragment; isSingleCode: boolean } {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${html}</div>`, "text/html");
    const root = doc.body.firstElementChild;
    const output = document.createDocumentFragment();
    if (!root) {
        return { fragment: output, isSingleCode: false };
    }

    const topElements = Array.from(root.children);
    const isSinglePreRoot
        = topElements.length === 1
            && topElements[0].tagName.toUpperCase() === "PRE"
            && Array.from(root.childNodes).every(
                n => n.nodeType === Node.ELEMENT_NODE || !(n.textContent ?? "").trim(),
            );

    const cleanNode = (node: Node, isTopSinglePre: boolean): Node | null => {
        if (node.nodeType === Node.TEXT_NODE) {
            return document.createTextNode(node.textContent ?? "");
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        const el = node as HTMLElement;
        const tag = el.tagName.toUpperCase();

        if (
            tag === "SCRIPT"
            || tag === "STYLE"
            || tag === "IFRAME"
            || tag === "OBJECT"
            || tag === "EMBED"
        ) {
            return null;
        }

        if (!ALLOWED_TAGS.has(tag)) {
            const frag = document.createDocumentFragment();
            for (const child of Array.from(el.childNodes)) {
                const cleaned = cleanNode(child, false);
                if (cleaned)
                    frag.append(cleaned);
            }
            return frag;
        }

        if (tag === "PRE") {
            const codeEl = el.querySelector("code");
            const rawCode = (
                (codeEl ? codeEl.textContent : el.textContent) ?? ""
            ).replace(/\n$/, "");
            const langMatch = codeEl
                ? /language-([\w+#.-]+)/.exec(codeEl.className)
                : null;
            const rawLang = langMatch ? langMatch[1] : "";

            const highlighted = highlightCode(
                rawCode,
                rawLang,
                cfg.enableSyntaxHighlight,
            );

            const wrapper = document.createElement("div");
            wrapper.className = "cu-md-code-block cu-cjk-skip";

            const header = document.createElement("div");
            header.className = "cu-md-code-header";

            const langLabel = document.createElement("span");
            langLabel.className = "cu-md-code-lang";
            langLabel.textContent = highlighted.displayLanguage;
            header.append(langLabel);

            const actions = document.createElement("div");
            actions.className = "cu-md-code-actions";

            if (isTopSinglePre && cfg.showToggleButton) {
                const rawBtn = document.createElement("button");
                rawBtn.type = "button";
                rawBtn.className = "cu-md-action-btn";
                rawBtn.title = "查看 Markdown 原文";
                setButtonContent(rawBtn, "raw", "原文");
                rawBtn.addEventListener("click", ev => {
                    ev.stopPropagation();
                    onToggleRaw();
                });
                actions.append(rawBtn);
            }

            if (cfg.showCodeCopyButton) {
                const copyBtn = document.createElement("button");
                copyBtn.type = "button";
                copyBtn.className = "cu-md-action-btn";
                copyBtn.title = "复制代码";
                setButtonContent(copyBtn, "copy", "复制");
                let resetTimer = 0;
                copyBtn.addEventListener("click", ev => {
                    ev.stopPropagation();
                    void navigator.clipboard?.writeText(rawCode).then(() => {
                        if (resetTimer)
                            window.clearTimeout(resetTimer);
                        copyBtn.classList.add("is-copied");
                        setButtonContent(copyBtn, "check", "已复制");
                        ui.toast("代码已复制", "success", 1500);
                        resetTimer = window.setTimeout(() => {
                            resetTimer = 0;
                            copyBtn.classList.remove("is-copied");
                            setButtonContent(copyBtn, "copy", "复制");
                        }, 1500);
                    });
                });
                actions.append(copyBtn);
            }

            if (actions.childElementCount > 0) {
                header.append(actions);
            }
            wrapper.append(header);

            const pre = document.createElement("pre");
            const code = document.createElement("code");
            code.append(highlighted.fragment);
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
                const cleaned = cleanNode(child, false);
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
                const cleaned = cleanNode(child, false);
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
            const cleaned = cleanNode(child, false);
            if (cleaned)
                outEl.append(cleaned);
        }
        return outEl;
    };

    for (const child of Array.from(root.childNodes)) {
        const isTargetPre = isSinglePreRoot && child === topElements[0];
        const cleaned = cleanNode(child, isTargetPre);
        if (cleaned)
            output.append(cleaned);
    }
    return {
        fragment: output,
        isSingleCode: isSinglePreRoot,
    };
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

        this.stopDomObserve = dom.observe(
            ".msg-content-container .text-element",
            textEl => {
                this.processSingleTextElement(textEl, this.getConfigSignature());
                return () => {
                    this.restoreElement(textEl);
                };
            },
        );

        this.stopChatWatch = chat.onMessage(({ el }) => {
            const sig = this.getConfigSignature();
            for (const textEl of el.querySelectorAll<HTMLElement>(
                ".msg-content-container .text-element",
            )) {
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

        if (
            existing
            && existing.rawText === rawText
            && existing.configSig === sig
        ) {
            if (!existing.hostEl.isConnected) {
                textEl.insertAdjacentElement("afterend", existing.hostEl);
            }
            existing.hostEl.classList.toggle(
                "cu-md-flush-code",
                existing.isSingleCode && canUseFlushCodeCard(textEl),
            );
            return;
        }

        if (
            !hasMarkdownSyntax(rawText, this.config.mode, this.config.enableTables)
        ) {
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

    private toggleEntryRawMode(textEl: HTMLElement): void {
        const cur = this.rendered.get(textEl);
        if (!cur)
            return;
        cur.showRaw = !cur.showRaw;
        this.applyViewMode(textEl, cur);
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

            const footerEl = document.createElement("div");
            footerEl.className = "cu-md-footer cu-cjk-skip";

            const footerLabelEl = document.createElement("span");
            footerLabelEl.className = "cu-md-footer-label";
            footerLabelEl.textContent = "Markdown 原文";

            const footerToggleBtn = document.createElement("button");
            footerToggleBtn.type = "button";
            footerToggleBtn.className = "cu-md-action-btn";
            footerToggleBtn.addEventListener("click", ev => {
                ev.stopPropagation();
                this.toggleEntryRawMode(textEl);
            });

            footerEl.append(footerLabelEl, footerToggleBtn);
            hostEl.append(bodyEl, footerEl);

            entry = {
                rawText,
                configSig,
                showRaw: preserveShowRaw,
                isSingleCode: false,
                hasBlockStructure: false,
                hostEl,
                bodyEl,
                footerEl,
                footerLabelEl,
                footerToggleBtn,
            };
            this.rendered.set(textEl, entry);
            textEl.insertAdjacentElement("afterend", hostEl);
        }

        const built = sanitizeAndBuildDom(html, this.config, () => {
            this.toggleEntryRawMode(textEl);
        });

        entry.rawText = rawText;
        entry.configSig = configSig;
        entry.showRaw = preserveShowRaw;
        entry.isSingleCode = built.isSingleCode;
        entry.bodyEl.replaceChildren(built.fragment);
        entry.hasBlockStructure = detectBlockStructure(entry.bodyEl);
        entry.hostEl.classList.toggle(
            "cu-md-flush-code",
            entry.isSingleCode && canUseFlushCodeCard(textEl),
        );

        this.applyViewMode(textEl, entry);
    }

    private applyViewMode(textEl: HTMLElement, entry: RenderedEntry): void {
        if (entry.showRaw) {
            textEl.classList.remove(SOURCE_HIDDEN_CLASS);
            entry.bodyEl.hidden = true;
            entry.hostEl.classList.add("cu-md-showing-raw");

            entry.footerEl.hidden = false;
            entry.footerEl.classList.add("is-raw-mode");
            entry.footerLabelEl.hidden = false;
            entry.footerToggleBtn.title = "返回 Markdown 渲染视图";
            setButtonContent(entry.footerToggleBtn, "preview", "渲染视图");
        }
        else {
            textEl.classList.add(SOURCE_HIDDEN_CLASS);
            entry.bodyEl.hidden = false;
            entry.hostEl.classList.remove("cu-md-showing-raw");

            const showFooterToggle
                = this.config.showToggleButton
                    && !entry.isSingleCode
                    && entry.hasBlockStructure;
            entry.footerEl.hidden = !showFooterToggle;
            entry.footerEl.classList.remove("is-raw-mode");
            entry.footerLabelEl.hidden = true;
            if (showFooterToggle) {
                entry.footerToggleBtn.title = "查看 Markdown 原文";
                setButtonContent(entry.footerToggleBtn, "raw", "原文");
            }
        }
    }
}
