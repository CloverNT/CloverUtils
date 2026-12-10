import type { CloverContext } from "@clovernt/sdk";
import type { CloverUtilsConfig, PluginStats } from "../../shared";
import type { ConfigStore } from "../config-store";

export { normalizeNumericId as normalizeUin } from "../../shared";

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
