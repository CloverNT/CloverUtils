import type { CloverRendererContext } from "clover:renderer";
import type { CloverUtilsConfig } from "../shared";

import type { RendererFeature } from "./features/types";
import { DEFAULT_CONFIG, PLUGIN_NAME } from "../shared";
import { cloverUtilsApi } from "./bridge-client";
import { AntiRecallRendererFeature } from "./features/anti-recall";
import { ArkDirectLinkFeature } from "./features/ark-direct-link";
import { AvatarPendantRendererFeature } from "./features/avatar-pendant";
import { ChatInteractionFeature } from "./features/chat-interaction";
import { CjkSpacingFeature } from "./features/cjk-spacing";
import { MarkdownRenderFeature } from "./features/markdown-render";
import { ReactionAvatarsFeature } from "./features/reaction-avatars";
import { ReactionEmojisFeature } from "./features/reaction-emojis";
import { UpdateUiBlockerFeature } from "./features/update-ui-blocker";
import { UrlDirectOpenFeature } from "./features/url-direct-open";
import { withJsHookBatch } from "./js-hook-helper";
import { registerCloverUtilsSettingsPage } from "./ui/settings-page";

function createRendererFeatures(): RendererFeature[] {
    return [
        new ReactionEmojisFeature(),
        new ChatInteractionFeature(),
        new UrlDirectOpenFeature(),
        new ArkDirectLinkFeature(),
        new UpdateUiBlockerFeature(),
        new AntiRecallRendererFeature(),
        new AvatarPendantRendererFeature(),
        new ReactionAvatarsFeature(),
        new MarkdownRenderFeature(),
        new CjkSpacingFeature(),
    ];
}

function shouldSkipChatFeatures(kind: string, url: string): boolean {
    if (kind === "setting" || kind === "login" || kind === "profile") {
        return true;
    }
    const lowerUrl = url.toLowerCase();
    if (
        lowerUrl.includes("login.html")
        || lowerUrl.includes("hiddenwindow.html")
        || lowerUrl.includes("#/setting")
        || lowerUrl.includes("qqbrowser")
        || lowerUrl.includes("av-plugin")
        || lowerUrl.includes("hiddenpoolbasewin=1")
        || lowerUrl.startsWith("http://")
        || lowerUrl.startsWith("https://")
    ) {
        return true;
    }
    return false;
}

function isBlankPlaceholder(kind: string, url: string): boolean {
    return kind === "blank" || url.toLowerCase().includes("#/blank");
}

export function initRenderer(ctx: CloverRendererContext): void {
    const log = ctx.logger;
    const unregisterSettings = registerCloverUtilsSettingsPage();
    const initialPage = ctx.page.info();

    if (shouldSkipChatFeatures(initialPage.kind, initialPage.url)) {
        log.debug(
            `${PLUGIN_NAME} skipped chat features in ${initialPage.kind} window`,
        );
        ctx.onUnload(unregisterSettings);
        return;
    }

    const features = createRendererFeatures();
    let hooksInstalled = false;
    const ensureHooksInstalled = (): void => {
        if (hooksInstalled)
            return;
        hooksInstalled = true;
        withJsHookBatch(() => {
            for (const feature of features) {
                feature.installHooks?.();
            }
        });
    };

    if (!isBlankPlaceholder(initialPage.kind, initialPage.url)) {
        ensureHooksInstalled();
    }

    let currentConfig: CloverUtilsConfig = structuredClone(DEFAULT_CONFIG);
    let initialized = false;
    let disposed = false;
    let unsubscribeStream: (() => void) | null = null;

    const disposeFeatures = (onlyHooked: boolean): void => {
        if (!hooksInstalled && !initialized)
            return;
        for (const feature of features.toReversed()) {
            if (onlyHooked && !feature.installHooks) {
                continue;
            }
            try {
                feature.dispose();
            }
            catch {}
        }
    };

    const cleanupAll = (): void => {
        if (disposed)
            return;
        disposed = true;
        unregisterSettings();
        unsubscribeStream?.();
        unsubscribeStream = null;
        disposeFeatures(!initialized);
    };

    const bootstrap = async (): Promise<void> => {
        const readyInfo = await ctx.page.whenReady();
        if (disposed)
            return;
        if (
            shouldSkipChatFeatures(readyInfo.kind, readyInfo.url)
            || (readyInfo.kind !== "main"
                && readyInfo.kind !== "chat"
                && readyInfo.kind !== "guild"
                && readyInfo.kind !== "record")
        ) {
            disposeFeatures(true);
            return;
        }

        ensureHooksInstalled();

        try {
            currentConfig = await cloverUtilsApi.getConfig();
        }
        catch (err) {
            log.warn(`Using default config in renderer: ${String(err)}`);
        }
        if (disposed)
            return;

        for (const feature of features) {
            try {
                feature.init(currentConfig);
                log.debug(`Renderer feature started: ${feature.id}`);
            }
            catch (err) {
                log.error(
                    `Renderer feature "${feature.id}" init failed: ${String(err)}`,
                );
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
                        log.error(
                            `Renderer feature "${feature.id}" onConfigChange failed: ${String(err)}`,
                        );
                    }
                }
            });
        }
        catch (err) {
            log.warn(`Failed to subscribe config stream: ${String(err)}`);
        }
    };

    ctx.onUnload(cleanupAll);
    void bootstrap();
}
