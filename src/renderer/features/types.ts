import type { CloverUtilsConfig } from "../../shared";

export interface RendererFeature {
    readonly id: string;
    installHooks?: () => void;
    init: (initialConfig: CloverUtilsConfig) => void;
    onConfigChange: (next: CloverUtilsConfig, prev: CloverUtilsConfig) => void;
    dispose: () => void;
}
