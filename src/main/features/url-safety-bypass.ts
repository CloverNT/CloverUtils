import type { Cleanup } from "@clovernt/sdk";
import type { MainFeature, MainFeatureEnv } from "./types";

interface SafeUrlItem {
    url: string;
    result: number;
    jumpResult: number;
    jumpUrl: string;
}

interface SafeUrlCheckResponse {
    result: number;
    errMsg: string;
    checkUrlsResult: SafeUrlItem[];
}

function extractRequestedUrls(rawArg: unknown): string[] {
    if (!rawArg || typeof rawArg !== "object") {
        return [];
    }
    const obj = rawArg as { urls?: unknown; checkUrlInfo?: { urls?: unknown } };
    const urls = Array.isArray(obj.urls)
        ? obj.urls
        : obj.checkUrlInfo?.urls;
    return Array.isArray(urls)
        ? urls.filter((u): u is string => typeof u === "string")
        : [];
}

function buildSafeUrlResponse(urls: string[]): SafeUrlCheckResponse {
    return {
        result: 0,
        errMsg: "",
        checkUrlsResult: urls.map(url => ({
            url,
            result: 0,
            jumpResult: 0,
            jumpUrl: "",
        })),
    };
}

export class UrlSafetyBypassFeature implements MainFeature {
    readonly id = "url-safety-bypass";

    private cleanups: Cleanup[] = [];

    init(env: MainFeatureEnv): void {
        const { ctx, config } = env;
        const isEnabled = (): boolean => config.get().enhancement.bypassUrlCheck;

        this.cleanups.push(
            ctx.ipc.intercept(/(?:^|\/)checkMsgWithUrl$/, {
                onRequest: (args, callCtx) => {
                    if (!isEnabled()) {
                        return;
                    }
                    callCtx.respond(
                        buildSafeUrlResponse(extractRequestedUrls(args[0])),
                    );
                },
            }),
        );

        try {
            const handle = ctx.jsHook.patch(
                {
                    label: "urlSafety.handleHrefSafeOpen",
                    isAsync: true,
                    hasStrings: ["[HrefService]", "qq_builtin"],
                    callsMethods: ["checkMsgWithUrl"],
                    policy: "unique",
                },
                [
                    {
                        kind: "detourCall",
                        callee: "checkMsgWithUrl",
                        detour(orig, req: unknown): unknown {
                            if (!isEnabled()) {
                                return orig.call(this, req) as unknown;
                            }
                            return Promise.resolve(
                                buildSafeUrlResponse(extractRequestedUrls(req)),
                            );
                        },
                    },
                ],
                { watchFutureScripts: true },
            );
            this.cleanups.push(() => {
                handle.remove();
            });
        }
        catch (err) {
            ctx.logger.warn(
                `[UrlSafetyBypass] Failed to patch handleHrefSafeOpen: ${String(err)}`,
            );
        }
    }

    dispose(): void {
        for (const fn of this.cleanups.splice(0).toReversed()) {
            fn();
        }
    }
}
