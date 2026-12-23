import type { Cleanup } from "@clovernt/sdk";
import type { BrowserWindow } from "electron";
import type { CloverUtilsConfig } from "../../shared";
import type { MainFeature, MainFeatureEnv } from "./types";

import process from "node:process";

const SUPPORTED_PLATFORM = process.platform === "win32" || process.platform === "darwin";

export class ScreenCaptureFeature implements MainFeature {
    readonly id = "screen-capture";

    private env!: MainFeatureEnv;
    private enabled = false;
    private unsubCreated: Cleanup | null = null;
    private readonly trackedWindows = new Map<BrowserWindow, () => void>();
    private readonly protectedWindows = new Set<BrowserWindow>();

    init(env: MainFeatureEnv): void {
        this.env = env;
        const { ctx, config } = env;
        if (!SUPPORTED_PLATFORM || !ctx.env.hasUI || !ctx.electron?.BrowserWindow) {
            return;
        }

        this.enabled = config.get().enhancement.antiScreenCapture;

        this.unsubCreated = ctx.app.on(
            "browser-window-created",
            (_event: unknown, win: BrowserWindow) => {
                if (win) {
                    this.trackWindow(win);
                }
            },
        );

        this.syncProtection(this.enabled);
    }

    onConfigChange(next: CloverUtilsConfig, prev: CloverUtilsConfig): void {
        if (next.enhancement.antiScreenCapture !== prev.enhancement.antiScreenCapture) {
            this.syncProtection(next.enhancement.antiScreenCapture);
        }
    }

    dispose(): void {
        this.unsubCreated?.();
        this.unsubCreated = null;
        this.syncProtection(false);
        for (const cleanup of this.trackedWindows.values()) {
            cleanup();
        }
        this.trackedWindows.clear();
        this.protectedWindows.clear();
    }

    private trackWindow(win: BrowserWindow): void {
        if (this.trackedWindows.has(win) || win.isDestroyed()) {
            return;
        }

        const onShow = (): void => {
            if (this.enabled) {
                this.applyToWindow(win, true);
            }
        };

        const onFocus = (): void => {
            if (this.enabled && !this.protectedWindows.has(win)) {
                this.applyToWindow(win, true);
            }
        };

        const onClosed = (): void => {
            this.untrackWindow(win);
        };

        win.on("show", onShow);
        win.on("focus", onFocus);
        win.once("closed", onClosed);

        this.trackedWindows.set(win, () => {
            if (!win.isDestroyed()) {
                win.off("show", onShow);
                win.off("focus", onFocus);
                win.off("closed", onClosed);
            }
        });

        if (this.enabled && win.isVisible()) {
            this.applyToWindow(win, true);
        }
    }

    private untrackWindow(win: BrowserWindow): void {
        const cleanup = this.trackedWindows.get(win);
        if (cleanup) {
            this.trackedWindows.delete(win);
            cleanup();
        }
        this.protectedWindows.delete(win);
    }

    private applyToWindow(win: BrowserWindow, enable: boolean): boolean {
        if (win.isDestroyed()) {
            this.untrackWindow(win);
            return false;
        }
        if (enable) {
            if (!win.isVisible()) {
                return false;
            }
            try {
                win.setContentProtection(true);
                this.protectedWindows.add(win);
                return true;
            }
            catch {
                return false;
            }
        }
        if (!this.protectedWindows.has(win)) {
            return false;
        }
        this.protectedWindows.delete(win);
        try {
            win.setContentProtection(false);
            return true;
        }
        catch {
            return false;
        }
    }

    private syncProtection(enable: boolean): void {
        this.enabled = enable;
        const BrowserWindowCtor = this.env.ctx.electron?.BrowserWindow;
        if (!SUPPORTED_PLATFORM || !this.env.ctx.env.hasUI || !BrowserWindowCtor) {
            return;
        }

        let appliedCount = 0;
        if (enable) {
            for (const win of BrowserWindowCtor.getAllWindows()) {
                this.trackWindow(win);
                if (this.applyToWindow(win, true)) {
                    appliedCount += 1;
                }
            }
        }
        else {
            for (const win of [...this.protectedWindows]) {
                if (this.applyToWindow(win, false)) {
                    appliedCount += 1;
                }
            }
        }

        this.env.ctx.logger.debug(
            `Screen capture protection synced (enabled=${enable}, windows=${appliedCount})`,
        );
    }
}
