import hljs from "highlight.js/lib/common";
import armasm from "highlight.js/lib/languages/armasm";
import cmake from "highlight.js/lib/languages/cmake";
import dart from "highlight.js/lib/languages/dart";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import glsl from "highlight.js/lib/languages/glsl";
import nix from "highlight.js/lib/languages/nix";
import powershell from "highlight.js/lib/languages/powershell";
import protobuf from "highlight.js/lib/languages/protobuf";
import x86asm from "highlight.js/lib/languages/x86asm";

hljs.registerLanguage("armasm", armasm);
hljs.registerLanguage("cmake", cmake);
hljs.registerLanguage("dart", dart);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("glsl", glsl);
hljs.registerLanguage("nix", nix);
hljs.registerLanguage("powershell", powershell);
hljs.registerLanguage("protobuf", protobuf);
hljs.registerLanguage("x86asm", x86asm);

const LANGUAGE_ALIASES: Record<string, string> = {
    aarch64: "armasm",
    arm: "armasm",
    arm64: "armasm",
    asm: "x86asm",
    bat: "dos",
    "c#": "csharp",
    "c++": "cpp",
    cc: "cpp",
    cjs: "javascript",
    cmd: "dos",
    console: "bash",
    cs: "csharp",
    cts: "typescript",
    cxx: "cpp",
    docker: "dockerfile",
    fish: "bash",
    golang: "go",
    h: "cpp",
    "h++": "cpp",
    hlsl: "glsl",
    hpp: "cpp",
    htm: "xml",
    html: "xml",
    hxx: "cpp",
    js: "javascript",
    json5: "json",
    jsonc: "json",
    jsx: "javascript",
    kt: "kotlin",
    kts: "kotlin",
    masm: "x86asm",
    md: "markdown",
    mjs: "javascript",
    mm: "objectivec",
    mts: "typescript",
    nasm: "x86asm",
    objc: "objectivec",
    "objective-c": "objectivec",
    plain: "plaintext",
    proto: "protobuf",
    ps: "powershell",
    ps1: "powershell",
    pwsh: "powershell",
    py: "python",
    py3: "python",
    rb: "ruby",
    rs: "rust",
    sh: "bash",
    svg: "xml",
    svelte: "xml",
    text: "plaintext",
    toml: "ini",
    ts: "typescript",
    tsx: "typescript",
    txt: "plaintext",
    vue: "xml",
    x64: "x86asm",
    x86: "x86asm",
    yml: "yaml",
    zsh: "bash",
};

const LANGUAGE_LABELS: Record<string, string> = {
    armasm: "ARM ASM",
    bash: "Shell",
    c: "C",
    cmake: "CMake",
    cpp: "C++",
    csharp: "C#",
    css: "CSS",
    dart: "Dart",
    diff: "Diff",
    dockerfile: "Dockerfile",
    glsl: "GLSL",
    go: "Go",
    graphql: "GraphQL",
    ini: "INI / TOML",
    java: "Java",
    javascript: "JavaScript",
    json: "JSON",
    kotlin: "Kotlin",
    less: "Less",
    lua: "Lua",
    makefile: "Makefile",
    markdown: "Markdown",
    nix: "Nix",
    objectivec: "Objective-C",
    perl: "Perl",
    php: "PHP",
    plaintext: "Text",
    powershell: "PowerShell",
    protobuf: "Protobuf",
    python: "Python",
    r: "R",
    ruby: "Ruby",
    rust: "Rust",
    scss: "SCSS",
    shell: "Shell",
    sql: "SQL",
    swift: "Swift",
    typescript: "TypeScript",
    vbnet: "VB.NET",
    wasm: "WebAssembly",
    x86asm: "x86 ASM",
    xml: "HTML / XML",
    yaml: "YAML",
};

const RAW_LABEL_OVERRIDES: Record<string, string> = {
    htm: "HTML",
    html: "HTML",
    jsx: "JSX",
    pwsh: "PowerShell",
    ps1: "PowerShell",
    sh: "Bash",
    svg: "SVG",
    svelte: "Svelte",
    toml: "TOML",
    tsx: "TSX",
    vue: "Vue",
    zsh: "Zsh",
};

const AUTO_DETECT_LANGUAGES = [
    "cpp",
    "typescript",
    "javascript",
    "python",
    "rust",
    "json",
    "yaml",
    "bash",
];

const SAFE_SPAN_TOKEN_RE = /^(?:hljs-[\w-]+|language-[\w-]+|[a-z]+__?)$/;
const MAX_HIGHLIGHT_CHARS = 40_000;
const MAX_AUTO_DETECT_CHARS = 1_600;

export interface HighlightedCode {
    fragment: DocumentFragment;
    displayLanguage: string;
}

function resolveCanonicalLanguage(rawLang: string): string | null {
    const cleaned = rawLang.trim().toLowerCase();
    if (!cleaned)
        return null;
    const mapped = LANGUAGE_ALIASES[cleaned] ?? cleaned;
    return hljs.getLanguage(mapped)
        ? mapped
        : null;
}

export function formatLanguageLabel(
    rawLang: string,
    resolvedLang?: string | null,
): string {
    const cleaned = rawLang.trim().toLowerCase();
    if (cleaned && RAW_LABEL_OVERRIDES[cleaned]) {
        return RAW_LABEL_OVERRIDES[cleaned];
    }
    if (resolvedLang && LANGUAGE_LABELS[resolvedLang]) {
        return LANGUAGE_LABELS[resolvedLang];
    }
    if (cleaned && LANGUAGE_LABELS[cleaned]) {
        return LANGUAGE_LABELS[cleaned];
    }
    return cleaned || "Text";
}

function sanitizeHljsHtmlToFragment(highlightedHtml: string): DocumentFragment {
    const parser = new DOMParser();
    const doc = parser.parseFromString(
        `<pre>${highlightedHtml}</pre>`,
        "text/html",
    );
    const root = doc.body.firstElementChild;
    const out = document.createDocumentFragment();
    if (!root)
        return out;

    const walk = (node: Node): Node | null => {
        if (node.nodeType === Node.TEXT_NODE) {
            return document.createTextNode(node.textContent ?? "");
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        const el = node as HTMLElement;
        if (el.tagName.toUpperCase() !== "SPAN") {
            const passthrough = document.createDocumentFragment();
            for (const child of Array.from(el.childNodes)) {
                const cleaned = walk(child);
                if (cleaned)
                    passthrough.append(cleaned);
            }
            return passthrough;
        }

        const safeClasses: string[] = [];
        for (const token of el.className.split(/\s+/)) {
            if (token && SAFE_SPAN_TOKEN_RE.test(token)) {
                safeClasses.push(token);
            }
        }

        const span = document.createElement("span");
        if (safeClasses.length > 0) {
            span.className = safeClasses.join(" ");
        }
        for (const child of Array.from(el.childNodes)) {
            const cleaned = walk(child);
            if (cleaned)
                span.append(cleaned);
        }
        return span;
    };

    for (const child of Array.from(root.childNodes)) {
        const cleaned = walk(child);
        if (cleaned)
            out.append(cleaned);
    }
    return out;
}

export function highlightCode(
    code: string,
    rawLang: string,
    enableHighlight: boolean,
): HighlightedCode {
    const resolved = resolveCanonicalLanguage(rawLang);

    if (
        !enableHighlight
        || code.length > MAX_HIGHLIGHT_CHARS
        || resolved === "plaintext"
    ) {
        const frag = document.createDocumentFragment();
        frag.append(document.createTextNode(code));
        return {
            fragment: frag,
            displayLanguage: formatLanguageLabel(rawLang, resolved),
        };
    }

    try {
        if (resolved) {
            const result = hljs.highlight(code, {
                language: resolved,
                ignoreIllegals: true,
            });
            return {
                fragment: sanitizeHljsHtmlToFragment(result.value),
                displayLanguage: formatLanguageLabel(rawLang, resolved),
            };
        }

        if (
            !rawLang.trim()
            && code.trim().length > 0
            && code.length <= MAX_AUTO_DETECT_CHARS
        ) {
            const auto = hljs.highlightAuto(code, AUTO_DETECT_LANGUAGES);
            if (auto.language && auto.relevance >= 5) {
                return {
                    fragment: sanitizeHljsHtmlToFragment(auto.value),
                    displayLanguage: formatLanguageLabel("", auto.language),
                };
            }
        }
    }
    catch {}

    const fallback = document.createDocumentFragment();
    fallback.append(document.createTextNode(code));
    return {
        fragment: fallback,
        displayLanguage: formatLanguageLabel(rawLang, resolved),
    };
}
