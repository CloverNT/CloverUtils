import type { Options } from "tsup";

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { defineConfig } from "tsup";

const { name } = JSON.parse(readFileSync("clover.json", "utf8")) as { name: string };
const outDir = `dist/${name}`;

const runtimeExternals: (string | RegExp)[] = [
    "electron",
    "@clovernt/sdk",
    /^@clovernt\/sdk\//,
    /^clover:/,
];

mkdirSync(outDir, { recursive: true });
for (const stale of [
    "main.js",
    "preload.js",
    "renderer.js",
    "clover.json",
    "assets",
]) {
    rmSync(`${outDir}/${stale}`, { recursive: true, force: true });
}

function copyStaticAssets(): void {
    mkdirSync(outDir, { recursive: true });
    cpSync("clover.json", `${outDir}/clover.json`);
    if (existsSync("assets")) {
        cpSync("assets", `${outDir}/assets`, { recursive: true });
    }
}

const targets: Options[] = [];

if (existsSync("src/main.ts")) {
    targets.push({
        entry: { main: "src/main.ts" },
        format: ["esm"],
        platform: "node",
        target: "node22",
        external: runtimeExternals,
        outDir,
        outExtension: () => ({ js: ".js" }),
        onSuccess: () => {
            copyStaticAssets();
            return Promise.resolve();
        },
    });
}

if (existsSync("src/preload.ts")) {
    targets.push({
        entry: { preload: "src/preload.ts" },
        format: ["esm"],
        platform: "node",
        target: "node22",
        external: runtimeExternals,
        outDir,
        outExtension: () => ({ js: ".js" }),
    });
}

if (existsSync("src/renderer.ts")) {
    targets.push({
        entry: { renderer: "src/renderer.ts" },
        format: ["esm"],
        platform: "browser",
        target: "es2022",
        external: runtimeExternals,
        outDir,
        outExtension: () => ({ js: ".js" }),
        onSuccess: existsSync("src/main.ts")
            ? undefined
            : () => {
                    copyStaticAssets();
                    return Promise.resolve();
                },
    });
}

export default defineConfig(targets);
