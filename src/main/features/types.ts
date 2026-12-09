import type { CloverContext } from "@clovernt/sdk";

import type { CloverUtilsConfig, PluginStats } from "../../shared";
import type { ConfigStore } from "../config-store";

export interface SelfAccountState {
    uin: string;
    uid: string;
    nickname: string;
}

export interface MainFeatureEnv {
    readonly ctx: CloverContext;
    readonly config: ConfigStore;
    readonly stats: PluginStats;
    readonly getSelf: () => SelfAccountState;
    readonly refreshSelf: () => Promise<SelfAccountState>;
}

export interface MainFeature {
    readonly id: string;
    init: (env: MainFeatureEnv) => void;
    onConfigChange?: (next: CloverUtilsConfig, prev: CloverUtilsConfig) => void;
    dispose?: () => void;
}

export function normalizeUin(value: unknown): string {
    if (typeof value === "bigint") {
        return value > 0n
            ? value.toString()
            : "";
    }
    if (typeof value === "number") {
        return Number.isFinite(value) && value > 0
            ? Math.trunc(value).toString()
            : "";
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        return /^[1-9]\d*$/.test(trimmed)
            ? trimmed
            : "";
    }
    return "";
}
