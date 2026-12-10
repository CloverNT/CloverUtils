import type { Cleanup } from "@clovernt/sdk";
import type { MainFeature, MainFeatureEnv } from "./types";

import { onWrapperExports, patchMethod } from "../wrapper-hook";

const HOTUPDATE_UNITED_GROUPS = new Set<string>([
    "100083",
    "100084",
    "100085",
    "100242",
    "100243",
    "100244",
    "100272",
    "101200",
    "101201",
    "101202",
    "101203",
    "101204",
    "101205",
    "101206",
    "107791",
]);

function normalizeGroupId(group: unknown): string {
    if (typeof group === "string") {
        return group.trim();
    }
    if (typeof group === "number" && Number.isFinite(group)) {
        return String(Math.trunc(group));
    }
    return "";
}

function isUpdateGroup(group: unknown): boolean {
    const id = normalizeGroupId(group);
    return Boolean(id && HOTUPDATE_UNITED_GROUPS.has(id));
}

function extractPushGroup(payload: unknown): string {
    if (!payload) {
        return "";
    }
    if (Array.isArray(payload)) {
        for (const item of payload) {
            const g = extractPushGroup(item);
            if (g) {
                return g;
            }
        }
        return "";
    }
    if (typeof payload === "object") {
        const obj = payload as Record<string, unknown>;
        const direct = normalizeGroupId(obj.group);
        if (direct) {
            return direct;
        }
        if (obj.configData && typeof obj.configData === "object") {
            return normalizeGroupId((obj.configData as Record<string, unknown>).group);
        }
    }
    return "";
}

function buildEmptyUnitedConfigData(group: string): Record<string, unknown> {
    return {
        group,
        content: "",
        isSwitchOn: false,
        code: 1,
        isCdn: false,
        resourcePath: "",
    };
}

function filterGroupsInPlace(rawArg: unknown): {
    hadGroups: boolean;
    remainingCount: number;
    removedGroups: string[];
} {
    if (!Array.isArray(rawArg)) {
        return { hadGroups: false, remainingCount: 0, removedGroups: [] };
    }
    const arr = rawArg as unknown[];
    const removed: string[] = [];
    const filtered = arr.filter(item => {
        const id = normalizeGroupId(item);
        if (id && HOTUPDATE_UNITED_GROUPS.has(id)) {
            removed.push(id);
            return false;
        }
        return true;
    });
    arr.splice(0, arr.length, ...filtered);
    return {
        hadGroups: true,
        remainingCount: filtered.length,
        removedGroups: removed,
    };
}

export class UpdateBlockerFeature implements MainFeature {
    readonly id = "update-blocker";

    private cleanups: Cleanup[] = [];
    private patchedServices = new WeakSet<object>();

    init(env: MainFeatureEnv): void {
        const { ctx, config } = env;
        const isEnabled = (): boolean => config.get().enhancement.disableUpdateCheck;

        const registeredListeners = new Set<{
            onUnitedConfigUpdate?: (data: unknown) => void;
        }>();

        const notifyEmptyConfigNextTick = (groups: string[]): void => {
            if (groups.length === 0 || registeredListeners.size === 0) {
                return;
            }
            queueMicrotask(() => {
                for (const group of groups) {
                    const emptyData = buildEmptyUnitedConfigData(group);
                    for (const listener of registeredListeners) {
                        try {
                            listener.onUnitedConfigUpdate?.(emptyData);
                        }
                        catch {}
                    }
                }
            });
        };

        const patchUnitedConfigServiceObject = (svc: unknown): void => {
            if (!svc || typeof svc !== "object" || this.patchedServices.has(svc)) {
                return;
            }
            this.patchedServices.add(svc);

            this.cleanups.push(
                patchMethod(svc, "addKernelUnitedConfigListener", orig => {
                    return function (this: unknown, ...args: unknown[]): unknown {
                        const rawListener = args[0];
                        if (!rawListener || typeof rawListener !== "object") {
                            return orig.apply(this, args);
                        }
                        const listenerObj = rawListener as Record<string, unknown>;
                        const origOnUpdate = listenerObj.onUnitedConfigUpdate;
                        if (typeof origOnUpdate !== "function") {
                            return orig.apply(this, args);
                        }
                        const wrappedListener = new Proxy(listenerObj, {
                            get(target, prop, receiver) {
                                if (prop === "onUnitedConfigUpdate") {
                                    return (...cbArgs: unknown[]): unknown => {
                                        if (isEnabled() && isUpdateGroup(extractPushGroup(cbArgs[0]))) {
                                            return undefined;
                                        }
                                        return (origOnUpdate as (...a: unknown[]) => unknown).apply(
                                            target,
                                            cbArgs,
                                        );
                                    };
                                }
                                return Reflect.get(target, prop, receiver) as unknown;
                            },
                        });
                        registeredListeners.add(listenerObj);
                        return orig.call(this, wrappedListener, ...args.slice(1));
                    };
                }),
                patchMethod(svc, "loadUnitedConfig", orig => {
                    return function (this: unknown, ...args: unknown[]): unknown {
                        const group = normalizeGroupId(args[0]);
                        if (isEnabled() && group && HOTUPDATE_UNITED_GROUPS.has(group)) {
                            notifyEmptyConfigNextTick([group]);
                            return Promise.resolve({
                                result: 0,
                                errMsg: "",
                                configData: buildEmptyUnitedConfigData(group),
                            });
                        }
                        return orig.apply(this, args);
                    };
                }),
                patchMethod(svc, "isUnitedConfigSwitchOn", orig => {
                    return function (this: unknown, ...args: unknown[]): unknown {
                        const group = normalizeGroupId(args[0]);
                        if (isEnabled() && group && HOTUPDATE_UNITED_GROUPS.has(group)) {
                            return Promise.resolve({
                                result: 0,
                                errMsg: "",
                                isSwitchOn: false,
                            });
                        }
                        return orig.apply(this, args);
                    };
                }),
            );

            for (const method of [
                "registerUnitedConfigPushGroupList",
                "fetchUnitedCommendConfig",
                "fetchUnitedSwitchConfig",
            ] as const) {
                this.cleanups.push(
                    patchMethod(svc, method, orig => {
                        return function (this: unknown, ...args: unknown[]): unknown {
                            if (!isEnabled()) {
                                return orig.apply(this, args);
                            }
                            const res = filterGroupsInPlace(args[0]);
                            if (method !== "registerUnitedConfigPushGroupList" && res.removedGroups.length > 0) {
                                notifyEmptyConfigNextTick(res.removedGroups);
                            }
                            if (res.hadGroups && res.remainingCount === 0) {
                                return Promise.resolve({ result: 0, errMsg: "" });
                            }
                            return orig.apply(this, args);
                        };
                    }),
                );
            }
        };

        this.cleanups.push(
            onWrapperExports(exportsObj => {
                const unitedCtor = exportsObj.NodeIKernelUnitedConfigService as
                    | { prototype?: object }
                    | undefined;
                if (unitedCtor?.prototype) {
                    patchUnitedConfigServiceObject(unitedCtor.prototype);
                }

                const sessionCtor = exportsObj.NodeIQQNTWrapperSession as
                    | { prototype?: object }
                    | undefined;
                if (sessionCtor?.prototype) {
                    this.cleanups.push(
                        patchMethod(
                            sessionCtor.prototype,
                            "getUnitedConfigService",
                            orig => {
                                return function (this: unknown, ...args: unknown[]): unknown {
                                    const svc = orig.apply(this, args);
                                    patchUnitedConfigServiceObject(svc);
                                    return svc;
                                };
                            },
                        ),
                    );
                }
            }),
            ctx.ipc.intercept(
                /(?:^|\/)HotUpdateApi\/(?:start|appRelaunch|appInstallNextTime|getReadyVersionConfig|checkIsReadyVersion|getUpdateStatus)$/,
                {
                    onRequest: (_args, callCtx) => {
                        if (!isEnabled()) {
                            return;
                        }
                        if (callCtx.command.endsWith("getReadyVersionConfig")) {
                            callCtx.respond("");
                            return;
                        }
                        if (
                            callCtx.command.endsWith("checkIsReadyVersion")
                            || callCtx.command.endsWith("getUpdateStatus")
                        ) {
                            callCtx.respond(false);
                            return;
                        }
                        callCtx.respond(undefined);
                    },
                },
            ),
            ctx.ipc.intercept(
                /(?:^|\/)UpdateResultStoreApi\/(?:getUpdateInfo|setUpdateInfo|updateUpdateInfo)$/,
                {
                    onRequest: (_args, callCtx) => {
                        if (!isEnabled()) {
                            return;
                        }
                        callCtx.respond(null);
                    },
                },
            ),
        );
    }

    dispose(): void {
        for (const fn of this.cleanups.splice(0).toReversed()) {
            fn();
        }
    }
}
