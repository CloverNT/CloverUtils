import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { defineConfig } from "tsup";

const { name } = JSON.parse(readFileSync("clover.json", "utf8")) as {
    name: string;
};
const outDir = `dist/${name}`;

const runtimeExternals: (string | RegExp)[] = [
    "electron",
    "@clovernt/sdk",
    /^@clovernt\/sdk\//,
    /^clover:/,
];

mkdirSync(outDir, { recursive: true });
for (const stale of ["main.js", "renderer.js", "clover.json"]) {
    rmSync(`${outDir}/${stale}`, { recursive: true, force: true });
}

export default defineConfig([
    {
        entry: { main: "src/main.ts" },
        format: ["esm"],
        platform: "node",
        target: "node22",
        external: runtimeExternals,
        outDir,
        outExtension: () => ({ js: ".js" }),
        onSuccess: () => {
            mkdirSync(outDir, { recursive: true });
            cpSync("clover.json", `${outDir}/clover.json`);
            return Promise.resolve();
        },
    },
    {
        entry: { renderer: "src/renderer.ts" },
        format: ["esm"],
        platform: "browser",
        target: "es2022",
        external: runtimeExternals,
        outDir,
        outExtension: () => ({ js: ".js" }),
    },
]);
