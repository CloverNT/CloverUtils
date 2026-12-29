import type { Cleanup } from "@clovernt/sdk";
import type { MainFeature, MainFeatureEnv } from "./types";

import { normalizeNumericId } from "../../shared";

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
    "108616",
]);

function isUpdateGroup(group: unknown): boolean {
    const id = normalizeNumericId(group);
    return Boolean(id && HOTUPDATE_UNITED_GROUPS.has(id));
}

function extractGroupFromArg(arg: unknown): string {
    if (!arg || typeof arg !== "object") {
        return normalizeNumericId(arg);
    }
    const obj = arg as Record<string, unknown>;
    return normalizeNumericId(obj.group);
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
        const direct = normalizeNumericId(obj.group);
        if (direct) {
            return direct;
        }
        if (obj.configData && typeof obj.configData === "object") {
            return normalizeNumericId((obj.configData as Record<string, unknown>).group);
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

function filterGroupsArray(rawArg: unknown): {
    hadGroups: boolean;
    remainingCount: number;
} {
    const target: unknown[] | null = Array.isArray(rawArg)
        ? (rawArg as unknown[])
        : rawArg && typeof rawArg === "object" && Array.isArray((rawArg as { groups?: unknown }).groups)
            ? (rawArg as { groups: unknown[] }).groups
            : null;
    if (!target) {
        return { hadGroups: false, remainingCount: 0 };
    }
    const filtered = target.filter(item => !isUpdateGroup(item));
    target.splice(0, target.length, ...filtered);
    return {
        hadGroups: true,
        remainingCount: filtered.length,
    };
}

export class UpdateBlockerFeature implements MainFeature {
    readonly id = "update-blocker";

    private cleanups: Cleanup[] = [];

    init(env: MainFeatureEnv): void {
        const { ctx, config } = env;
        const isEnabled = (): boolean => config.get().enhancement.disableUpdateCheck;

        try {
            const handles = ctx.jsHook.inlineBatch([
                {
                    target: {
                        label: "updateBlocker.loadUnitedCommendConfig",
                        isAsync: true,
                        hasStrings: ["[UnitedConfigService]", "loadUnitedCommendConfig start req is:"],
                        policy: "unique",
                    },
                    detour(orig, req: unknown): unknown {
                        if (isEnabled() && isUpdateGroup(extractGroupFromArg(req))) {
                            return Promise.resolve("");
                        }
                        return orig.call(this, req) as unknown;
                    },
                },
                {
                    target: {
                        label: "updateBlocker.loadUnitedSwitchConfig",
                        isAsync: true,
                        hasStrings: ["[UnitedConfigService]", "loadUnitedSwitchConfig start req is:"],
                        policy: "unique",
                    },
                    detour(orig, req: unknown): unknown {
                        if (isEnabled() && isUpdateGroup(extractGroupFromArg(req))) {
                            return Promise.resolve(false);
                        }
                        return orig.call(this, req) as unknown;
                    },
                },
                {
                    target: {
                        label: "updateBlocker.fetchUnitedConfigAsync",
                        isAsync: true,
                        hasStrings: ["[UnitedConfigService]", "fetchUnitedSwitchConfig start req is:"],
                        policy: "unique",
                    },
                    detour(orig, req: unknown): unknown {
                        const group = extractGroupFromArg(req);
                        if (isEnabled() && isUpdateGroup(group)) {
                            return Promise.resolve(buildEmptyUnitedConfigData(group));
                        }
                        return orig.call(this, req) as unknown;
                    },
                },
                {
                    target: {
                        label: "updateBlocker.handleUnitedConfigUpdate",
                        isAsync: true,
                        hasStrings: ["[UnitedConfigService]", "onUnitedConfigUpdate push united config group is:"],
                        policy: "unique",
                    },
                    detour(orig, payload: unknown): unknown {
                        if (isEnabled() && isUpdateGroup(extractPushGroup(payload))) {
                            return Promise.resolve(undefined);
                        }
                        return orig.call(this, payload) as unknown;
                    },
                },
                {
                    target: {
                        label: "updateBlocker.hotUpdateStart",
                        hasStrings: ["hotUpdateApi start initStatus"],
                        policy: "unique",
                    },
                    detour(orig, info: unknown): unknown {
                        if (isEnabled()) {
                            return undefined;
                        }
                        return orig.call(this, info) as unknown;
                    },
                },
            ]);
            for (const handle of handles) {
                this.cleanups.push(() => {
                    handle.remove();
                });
            }
        }
        catch (err) {
            ctx.logger.warn(
                `[UpdateBlocker] Failed to install main jsHook batch: ${String(err)}`,
            );
        }

        try {
            const registerPatch = ctx.jsHook.patch(
                {
                    label: "updateBlocker.registerUnitedConfigList",
                    hasStrings: ["[UnitedConfigService]", "registerUnitedConfigPushGroupList start, groups is:"],
                    callsMethods: ["registerUnitedConfigPushGroupList"],
                    policy: "unique",
                },
                [
                    {
                        kind: "detourCall",
                        callee: "registerUnitedConfigPushGroupList",
                        detour(orig, req: unknown): unknown {
                            if (isEnabled()) {
                                const res = filterGroupsArray(req);
                                if (res.hadGroups && res.remainingCount === 0) {
                                    return Promise.resolve({ result: 0, errMsg: "" });
                                }
                            }
                            return orig.call(this, req) as unknown;
                        },
                    },
                ],
                { watchFutureScripts: true },
            );
            this.cleanups.push(() => {
                registerPatch.remove();
            });
        }
        catch (err) {
            ctx.logger.warn(
                `[UpdateBlocker] Failed to patch registerUnitedConfigList: ${String(err)}`,
            );
        }

        this.cleanups.push(
            ctx.ipc.onPush(/(?:^|\/)onUnitedConfigUpdate$/, (payload, pushCtx) => {
                if (isEnabled() && isUpdateGroup(extractPushGroup(payload))) {
                    pushCtx.cancel();
                }
            }),
            ctx.ipc.intercept(
                /(?:^|\/)nodeIKernelUnitedConfigService\/(?:loadUnitedConfig|isUnitedConfigSwitchOn|fetchUnitedCommendConfig|fetchUnitedSwitchConfig|registerUnitedConfigPushGroupList)$/,
                {
                    onRequest: (args, callCtx) => {
                        if (!isEnabled()) {
                            return;
                        }
                        if (callCtx.command.endsWith("loadUnitedConfig")) {
                            const group = extractGroupFromArg(args[0]);
                            if (isUpdateGroup(group)) {
                                callCtx.respond({
                                    result: 0,
                                    errMsg: "",
                                    configData: buildEmptyUnitedConfigData(group),
                                });
                            }
                            return;
                        }
                        if (callCtx.command.endsWith("isUnitedConfigSwitchOn")) {
                            if (isUpdateGroup(extractGroupFromArg(args[0]))) {
                                callCtx.respond({
                                    result: 0,
                                    errMsg: "",
                                    isSwitchOn: false,
                                });
                            }
                            return;
                        }
                        const res = filterGroupsArray(args[0]);
                        if (res.hadGroups && res.remainingCount === 0) {
                            callCtx.respond({ result: 0, errMsg: "" });
                        }
                    },
                },
            ),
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
