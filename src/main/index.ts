import type { CloverContext } from "@clovernt/sdk";

import type { PluginStats, PluginStatus } from "../shared";
import type { MainFeature, MainFeatureEnv, SelfAccountState } from "./features/types";
import {
    BRIDGE_RPC,
    normalizeNumericId,
    PLUGIN_VERSION,
} from "../shared";
import { ConfigStore } from "./config-store";
import { AntiRecallFeature } from "./features/anti-recall";
import { AutoPokeFeature } from "./features/auto-poke";
import { AvatarPendantFeature } from "./features/avatar-pendant";
import { HiddenEmojisFeature } from "./features/hidden-emojis";
import { ImagePreCacheFeature } from "./features/image-precache";
import { MarkdownLinksFeature } from "./features/markdown-links";
import { ReactionUsersFeature } from "./features/reaction-users";
import { ScreenCaptureFeature } from "./features/screen-capture";
import { UpdateBlockerFeature } from "./features/update-blocker";
import { UrlSafetyBypassFeature } from "./features/url-safety-bypass";

function createMainFeatures(): MainFeature[] {
    return [
        new AntiRecallFeature(),
        new HiddenEmojisFeature(),
        new AutoPokeFeature(),
        new MarkdownLinksFeature(),
        new UrlSafetyBypassFeature(),
        new UpdateBlockerFeature(),
        new ImagePreCacheFeature(),
        new AvatarPendantFeature(),
        new ReactionUsersFeature(),
        new ScreenCaptureFeature(),
    ];
}

export function initMain(ctx: CloverContext): void {
    const log = ctx.logger;
    const config = new ConfigStore(ctx);

    const selfState: SelfAccountState = {
        uin: "",
        uid: "",
        nickname: "",
    };

    const stats: PluginStats = {
        interceptedRecallCount: 0,
        persistedRecallCount: 0,
        antiRecallHooked: false,
        antiRecallTracelessHooked: false,
        autoPokeCount: 0,
        autoPokeGroupCount: 0,
        autoPokeFriendCount: 0,
        lastPokeBackTime: 0,
        lastEmojiPatchSummary: "等待加载",
        unavailableEmojiCount: 0,
        preCachedImageCount: 0,
    };

    const refreshSelf = async (): Promise<SelfAccountState> => {
        if (selfState.uin && selfState.uid) {
            return selfState;
        }
        try {
            const info = await ctx.nt.auth.getSelfInfo();
            if (info) {
                const uin = normalizeNumericId(info.uin);
                if (uin)
                    selfState.uin = uin;
                if (info.uid)
                    selfState.uid = info.uid;
                if (info.nickname)
                    selfState.nickname = info.nickname;
            }
        }
        catch (err) {
            log.debug(`Failed to query self account info: ${String(err)}`);
        }
        return selfState;
    };

    const env: MainFeatureEnv = {
        ctx,
        config,
        stats,
        getSelf: () => selfState,
        refreshSelf,
    };

    ctx.bridge.handle(
        BRIDGE_RPC.GET_STATUS,
        async (): Promise<PluginStatus> => {
            if (!selfState.uin) {
                await refreshSelf();
            }
            return {
                name: ctx.name,
                pluginVersion: PLUGIN_VERSION,
                coreVersion: ctx.version,
                qqVersion: ctx.qqVersion,
                mode: ctx.env.mode,
                selfUin: selfState.uin,
                selfNickname: selfState.nickname,
            };
        },
        { exposure: "renderer" },
    );

    ctx.bridge.handle(
        BRIDGE_RPC.GET_STATS,
        (): PluginStats => ({ ...stats }),
        { exposure: "renderer" },
    );

    ctx.onReady(async ev => {
        if (ev) {
            const uin = normalizeNumericId(ev.uin);
            if (uin)
                selfState.uin = uin;
            if (ev.uid)
                selfState.uid = ev.uid;
            if (ev.nickname)
                selfState.nickname = ev.nickname;
        }
        if (!selfState.uin || !selfState.uid) {
            await refreshSelf();
        }
        if (selfState.uin) {
            log.info(
                `Session ready: ${selfState.nickname || "QQ"} (${selfState.uin}, uid=${selfState.uid || "unknown"})`,
            );
        }
    });

    const features = createMainFeatures();
    for (const feature of features) {
        try {
            feature.init(env);
            log.info(`Feature loaded: ${feature.id}`);
        }
        catch (err) {
            log.error(`Failed to initialize feature "${feature.id}": ${String(err)}`);
        }
    }

    const unsubConfig = config.onChange((next, prev) => {
        for (const feature of features) {
            if (!feature.onConfigChange)
                continue;
            try {
                feature.onConfigChange(next, prev);
            }
            catch (err) {
                log.error(`Feature "${feature.id}" onConfigChange error: ${String(err)}`);
            }
        }
    });

    ctx.onUnload(() => {
        unsubConfig();
        for (const feature of features.toReversed()) {
            try {
                feature.dispose?.();
            }
            catch (err) {
                log.error(`Feature "${feature.id}" dispose error: ${String(err)}`);
            }
        }
        log.info(`${ctx.name} unloaded`);
    });

    log.info(
        `${ctx.name} v${PLUGIN_VERSION} loaded (CloverCore ${ctx.version}, QQ ${ctx.qqVersion}, mode=${ctx.env.mode})`,
    );
}
