import type { CloverUtilsConfig } from "../shared";

import type { RendererFeature } from "./features/types";
import { page } from "clover:renderer";
import { DEFAULT_CONFIG, PLUGIN_NAME } from "../shared";
import { cloverUtilsApi, rendererLog } from "./bridge-client";
import { AntiRecallRendererFeature } from "./features/anti-recall";
import { ArkDirectLinkFeature } from "./features/ark-direct-link";
import { AvatarPendantRendererFeature } from "./features/avatar-pendant";
import { ChatInteractionFeature } from "./features/chat-interaction";
import { CjkSpacingFeature } from "./features/cjk-spacing";
import { MarkdownRenderFeature } from "./features/markdown-render";
import { ReactionEmojisFeature } from "./features/reaction-emojis";
import { UpdateUiBlockerFeature } from "./features/update-ui-blocker";
import { registerCloverUtilsSettingsPage } from "./ui/settings-page";

function createRendererFeatures(
    reactionEmojis: ReactionEmojisFeature,
    chatInteraction: ChatInteractionFeature,
    arkDirectLink: ArkDirectLinkFeature,
    updateUiBlocker: UpdateUiBlockerFeature,
): RendererFeature[] {
    return [
        reactionEmojis,
        chatInteraction,
        arkDirectLink,
        updateUiBlocker,
        new AntiRecallRendererFeature(),
        new AvatarPendantRendererFeature(),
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

export function initRenderer(): () => void {
    const unregisterSettings = registerCloverUtilsSettingsPage();
    const initialPage = page.info();

    if (shouldSkipChatFeatures(initialPage.kind, initialPage.url)) {
        rendererLog.debug(
            `${PLUGIN_NAME} skipped chat features in ${initialPage.kind} window`,
        );
        return unregisterSettings;
    }

    const reactionEmojis = new ReactionEmojisFeature();
    reactionEmojis.installHooks();

    const chatInteraction = new ChatInteractionFeature();
    chatInteraction.installHooks();

    const arkDirectLink = new ArkDirectLinkFeature();
    arkDirectLink.installHooks();

    const updateUiBlocker = new UpdateUiBlockerFeature();
    updateUiBlocker.installHooks();

    const features = createRendererFeatures(
        reactionEmojis,
        chatInteraction,
        arkDirectLink,
        updateUiBlocker,
    );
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
            chatInteraction.dispose();
            arkDirectLink.dispose();
            updateUiBlocker.dispose();
            return;
        }
        for (const feature of features.toReversed()) {
            try {
                feature.dispose();
            }
            catch {}
        }
    };

    const bootstrap = async (): Promise<void> => {
        const readyInfo = await page.whenReady();
        if (disposed)
            return;
        if (
            shouldSkipChatFeatures(readyInfo.kind, readyInfo.url)
            || (readyInfo.kind !== "main"
                && readyInfo.kind !== "chat"
                && readyInfo.kind !== "guild"
                && readyInfo.kind !== "record")
        ) {
            reactionEmojis.dispose();
            chatInteraction.dispose();
            arkDirectLink.dispose();
            updateUiBlocker.dispose();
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
                rendererLog.error(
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
