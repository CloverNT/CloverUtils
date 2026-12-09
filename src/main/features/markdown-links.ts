import type { MainFeature, MainFeatureEnv } from "./types";

import { BRIDGE_RPC } from "../../shared";

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export class MarkdownLinksFeature implements MainFeature {
    readonly id = "markdown-links";

    init(env: MainFeatureEnv): void {
        const { ctx } = env;

        ctx.bridge.handle(
            BRIDGE_RPC.OPEN_EXTERNAL_URL,
            async (rawUrl: unknown): Promise<{ ok: boolean; error?: string }> => {
                if (typeof rawUrl !== "string" || !rawUrl.trim()) {
                    return { ok: false, error: "URL 为空" };
                }

                let parsed: URL;
                try {
                    parsed = new URL(rawUrl.trim());
                }
                catch {
                    return { ok: false, error: "URL 格式不正确" };
                }

                if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
                    return { ok: false, error: `不支持的协议: ${parsed.protocol}` };
                }

                if (!ctx.env.hasUI) {
                    return { ok: false, error: "无界面模式下无法调用系统浏览器" };
                }

                try {
                    await ctx.electron.shell.openExternal(parsed.toString());
                    return { ok: true };
                }
                catch (err) {
                    return {
                        ok: false,
                        error: String(err),
                    };
                }
            },
            { exposure: "renderer" },
        );

        ctx.bridge.handle(
            BRIDGE_RPC.RELOAD_CHAT_WINDOWS,
            (): { reloaded: number } => {
                const reloaded = ctx.windows.reload({
                    kind: ["main", "chat", "guild", "record"],
                });
                ctx.logger.info(`Reloaded ${reloaded} window(s)`);
                return { reloaded };
            },
            { exposure: "renderer" },
        );
    }
}
