import type { Cleanup } from "@clovernt/sdk";
import type { CloverUtilsConfig, CoreScreenCaptureStatus } from "../../shared";
import type { MainFeature, MainFeatureEnv } from "./types";

import { CORE_BRIDGE_RPC } from "../../shared";

export class ScreenCaptureFeature implements MainFeature {
    readonly id = "screen-capture";

    private env!: MainFeatureEnv;
    private unsubWindows: Cleanup | null = null;

    init(env: MainFeatureEnv): void {
        this.env = env;
        const { ctx, config } = env;

        void this.syncProtection(config.get().enhancement.antiScreenCapture);

        this.unsubWindows = ctx.windows.onCreated(
            () => {
                if (config.get().enhancement.antiScreenCapture) {
                    void this.syncProtection(true);
                }
            },
            { immediate: true },
        );
    }

    onConfigChange(next: CloverUtilsConfig, prev: CloverUtilsConfig): void {
        if (next.enhancement.antiScreenCapture !== prev.enhancement.antiScreenCapture) {
            void this.syncProtection(next.enhancement.antiScreenCapture);
        }
    }

    dispose(): void {
        this.unsubWindows?.();
        this.unsubWindows = null;
        void this.syncProtection(false);
    }

    private async syncProtection(enable: boolean): Promise<void> {
        try {
            const status = (await this.env.ctx.bridge.call(
                CORE_BRIDGE_RPC.SYNC_SCREEN_CAPTURE,
                enable,
            )) as CoreScreenCaptureStatus | undefined;
            if (status) {
                this.env.ctx.logger.debug(
                    `Screen capture protection synced (enabled=${status.enabled}, supported=${status.supported}, windows=${status.appliedCount})`,
                );
            }
        }
        catch (err) {
            this.env.ctx.logger.debug(
                `Failed to sync screen capture protection: ${String(err)}`,
            );
        }
    }
}
