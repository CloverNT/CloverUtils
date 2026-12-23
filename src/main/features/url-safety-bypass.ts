import type { Cleanup } from "@clovernt/sdk";
import type { MainFeature, MainFeatureEnv } from "./types";

import { onWrapperExports, patchMethod } from "../wrapper-hook";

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
    private patchedServices = new WeakSet<object>();

    init(env: MainFeatureEnv): void {
        const { ctx, config } = env;
        const isEnabled = (): boolean => config.get().enhancement.bypassUrlCheck;

        const patchMsgServiceObject = (svc: unknown): void => {
            if (!svc || typeof svc !== "object" || this.patchedServices.has(svc)) {
                return;
            }
            this.patchedServices.add(svc);
            this.cleanups.push(
                patchMethod(svc, "checkMsgWithUrl", orig => {
                    return function (this: unknown, ...args: unknown[]): unknown {
                        if (!isEnabled()) {
                            return orig.apply(this, args);
                        }
                        return Promise.resolve(
                            buildSafeUrlResponse(extractRequestedUrls(args[0])),
                        );
                    };
                }),
            );
        };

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
            onWrapperExports(exportsObj => {
                const msgSvcCtor = exportsObj.NodeIKernelMsgService as
                    | { prototype?: object }
                    | undefined;
                if (msgSvcCtor?.prototype) {
                    patchMsgServiceObject(msgSvcCtor.prototype);
                }

                const sessionCtor = exportsObj.NodeIQQNTWrapperSession as
                    | { prototype?: object }
                    | undefined;
                if (sessionCtor?.prototype) {
                    this.cleanups.push(
                        patchMethod(
                            sessionCtor.prototype,
                            "getMsgService",
                            orig => {
                                return function (this: unknown, ...args: unknown[]): unknown {
                                    const svc = orig.apply(this, args);
                                    patchMsgServiceObject(svc);
                                    return svc;
                                };
                            },
                        ),
                    );
                }
            }),
        );
    }

    dispose(): void {
        for (const fn of this.cleanups.splice(0).toReversed()) {
            fn();
        }
    }
}
