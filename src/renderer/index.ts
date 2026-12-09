import type { CloverUtilsConfig } from "../shared";

import type { RendererFeature } from "./features/types";
import { page } from "clover:renderer";
import { DEFAULT_CONFIG, PLUGIN_NAME } from "../shared";
import { cloverUtilsApi, rendererLog } from "./bridge-client";
import { AntiRecallRendererFeature } from "./features/anti-recall";
import { CjkSpacingFeature } from "./features/cjk-spacing";
import { MarkdownRenderFeature } from "./features/markdown-render";
import { ReactionEmojisFeature } from "./features/reaction-emojis";
import { registerCloverUtilsSettingsPage } from "./ui/settings-page";

/**
 * 注册所有渲染进程功能模块。后续扩展新 UI 功能只需在此数组中新增实例即可。
 */
function createRendererFeatures(reactionEmojis: ReactionEmojisFeature): RendererFeature[] {
    return [
        reactionEmojis,
        new AntiRecallRendererFeature(),
        new MarkdownRenderFeature(),
        new CjkSpacingFeature(),
    ];
}

export function initRenderer(): () => void {
    const unregisterSettings = registerCloverUtilsSettingsPage();
    const initialPage = page.info();

    if (initialPage.kind === "setting" || initialPage.url.toLowerCase().includes("login.html")) {
        rendererLog.debug(`${PLUGIN_NAME} skipped chat features in ${initialPage.kind} window`);
        return unregisterSettings;
    }

    const reactionEmojis = new ReactionEmojisFeature();
    reactionEmojis.installHooks();

    const features = createRendererFeatures(reactionEmojis);
    let currentConfig: CloverUtilsConfig = structuredClone(DEFAULT_CONFIG);
    let initialized = false;
    let disposed = false;
    let unsubscribeStream: (() => void) | null = null;

    const cleanupAll = (): void => {
        if (disposed)
            return;
        disposed = true;
        unregisterSettings();
        unsubscribeStream?.();
        unsubscribeStream = null;
        if (!initialized) {
            reactionEmojis.dispose();
            return;
        }
        for (const feature of features.toReversed()) {
            try {
                feature.dispose();
            }
            catch {
                // ignore teardown errors during unload
            }
        }
    };

    const bootstrap = async (): Promise<void> => {
        const readyInfo = await page.whenReady();
        if (disposed)
            return;
        if (readyInfo.kind === "setting") {
            reactionEmojis.dispose();
            return;
        }

        try {
            currentConfig = await cloverUtilsApi.getConfig();
        }
        catch (err) {
            rendererLog.warn(`Using default config in renderer: ${String(err)}`);
        }
        if (disposed)
            return;

        for (const feature of features) {
            try {
                feature.init(currentConfig);
                rendererLog.debug(`Renderer feature started: ${feature.id}`);
            }
            catch (err) {
                rendererLog.error(`Renderer feature "${feature.id}" init failed: ${String(err)}`);
            }
        }
        initialized = true;

        try {
            unsubscribeStream = await cloverUtilsApi.subscribeConfig(next => {
                if (disposed)
                    return;
                const prev = currentConfig;
                currentConfig = next;
                for (const feature of features) {
                    try {
                        feature.onConfigChange(next, prev);
                    }
                    catch (err) {
                        rendererLog.error(
                            `Renderer feature "${feature.id}" onConfigChange failed: ${String(err)}`,
                        );
                    }
                }
            });
        }
        catch (err) {
            rendererLog.warn(`Failed to subscribe config stream: ${String(err)}`);
        }
    };

    window.addEventListener("beforeunload", cleanupAll, { once: true });
    void bootstrap();

    return cleanupAll;
}
