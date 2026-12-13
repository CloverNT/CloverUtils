import type {
    CjkSpacingScope,
    CjkSpacingStrategy,
    CloverUtilsConfig,
    DeepPartial,
    MarkdownMode,
    PluginStats,
    PluginStatus,
} from "../../shared";

import { ui } from "clover:renderer";
import { PLUGIN_NAME } from "../../shared";
import { cloverUtilsApi, rendererLog } from "../bridge-client";
import { formatCjkMixedText } from "../features/cjk-spacing";
import {
    createAlert,
    createGroup,
    createGroupAction,
    createNativeButton,
    createNumberRow,
    createRow,
    createSelectRow,
    createTag,
    createTextRow,
    createToggleRow,
    createValueRow,
} from "./components";

function formatTime(ts: number): string {
    if (!ts)
        return "无";
    return new Date(ts).toLocaleTimeString("zh-CN", { hour12: false });
}

export function registerCloverUtilsSettingsPage(): () => void {
    return ui.registerSettingsPage({
        id: `${PLUGIN_NAME}:settings`,
        plugin: PLUGIN_NAME,
        title: PLUGIN_NAME,
        description:
      "提供消息防撤回、链接直开、卡片转直链、头像挂件显示、原图预缓存、表情扩展与 Markdown 渲染",
        placement: "panel",
        order: 10,
        async render(container) {
            let disposed = false;
            let cfg: CloverUtilsConfig = await cloverUtilsApi.getConfig();
            let status: PluginStatus | null = null;
            let stats: PluginStats | null = null;
            let noticeText = "";

            const loadMeta = async (): Promise<void> => {
                try {
                    const [st, sp] = await Promise.all([
                        cloverUtilsApi.getStatus(),
                        cloverUtilsApi.getStats(),
                    ]);
                    status = st;
                    stats = sp;
                }
                catch (err) {
                    rendererLog.warn(`Failed to load status/stats: ${String(err)}`);
                }
            };

            await loadMeta();
            if (disposed)
                return;

            const applyPatch = async (
                partial: DeepPartial<CloverUtilsConfig>,
            ): Promise<void> => {
                try {
                    cfg = await cloverUtilsApi.patchConfig(partial);
                    if (!disposed) {
                        renderContent();
                    }
                }
                catch (err) {
                    rendererLog.error(`Failed to patch config: ${String(err)}`);
                }
            };

            function renderContent(): void {
                const ar = cfg.antiRecall;
                const ci = cfg.chatInteraction;
                const enh = cfg.enhancement;
                const he = cfg.hiddenEmojis;
                const re = cfg.reactionEmojis;
                const md = cfg.markdown;
                const ap = cfg.autoPoke;
                const cjk = cfg.cjkSpacing;

                const nodes: HTMLElement[] = [];

                if (noticeText) {
                    nodes.push(createAlert(noticeText));
                }

                const overviewGroup = createGroup(
                    "运行状态",
                    [
                        createRow({
                            title: [
                                "版本信息",
                                createTag(`v${status?.pluginVersion ?? "0.1.0"}`, "blue"),
                                createTag(status?.mode ?? "desktop", "grey"),
                            ],
                            tip: status
                                ? `CloverCore ${status.coreVersion} / QQ ${status.qqVersion}`
                                : "正在读取运行环境信息...",
                            tail: createTag(
                                status?.selfUin ? "已登录" : "未登录",
                                status?.selfUin ? "ok" : "warn",
                            ),
                        }),
                        createValueRow(
                            "当前账号",
                            status?.selfUin
                                ? `${status.selfNickname || "QQ"} (${status.selfUin})`
                                : "未登录",
                        ),
                        createValueRow(
                            "防撤回记录",
                            stats
                                ? `本次拦截 ${stats.interceptedRecallCount} 条，本地共记录 ${stats.persistedRecallCount} 条`
                                : "暂无记录",
                        ),
                        createValueRow(
                            "自动回戳",
                            stats && stats.autoPokeCount > 0
                                ? `累计 ${stats.autoPokeCount} 次（群聊 ${stats.autoPokeGroupCount} / 私聊 ${stats.autoPokeFriendCount}，最近 ${formatTime(stats.lastPokeBackTime)}）`
                                : "暂无记录",
                        ),
                        createValueRow(
                            "表情面板",
                            stats?.lastEmojiPatchSummary || "等待加载",
                        ),
                        createValueRow(
                            "原图预缓存",
                            stats && stats.preCachedImageCount > 0
                                ? `本次已缓存 ${stats.preCachedImageCount} 张原图`
                                : "暂无记录",
                        ),
                    ],
                    {
                        extra: createGroupAction("刷新", async () => {
                            await loadMeta();
                            if (!disposed)
                                renderContent();
                        }),
                    },
                );
                nodes.push(overviewGroup);

                const hookReady = Boolean(stats?.antiRecallHooked);
                const statusTag = hookReady
                    ? createTag(
                            stats?.antiRecallTracelessHooked
                                ? "已生效（含无痕撤回）"
                                : "已生效",
                            "ok",
                        )
                    : createTag("等待加载", "grey");

                const antiRecallGroup = createGroup(
                    "消息防撤回",
                    [
                        createRow({
                            title: "工作状态",
                            tip: hookReady
                                ? "已接管内核撤回处理，被撤回的消息会继续保留在本地聊天记录中"
                                : "正在等待客户端核心模块加载",
                            tail: statusTag,
                        }),
                        createToggleRow(
                            "启用防撤回",
                            "阻止撤回操作清除本地消息，并在消息下方标注撤回时间与操作者",
                            ar.enabled,
                            v =>
                                void applyPatch({
                                    antiRecall: { enabled: v },
                                }),
                        ),
                        createToggleRow(
                            "群聊防撤回",
                            "保留群成员与管理员在群聊中撤回的消息",
                            ar.interceptGroup,
                            v =>
                                void applyPatch({
                                    antiRecall: { interceptGroup: v },
                                }),
                            !ar.enabled,
                        ),
                        createToggleRow(
                            "私聊防撤回",
                            "保留好友私聊与临时会话中对方撤回的消息",
                            ar.interceptPrivate,
                            v =>
                                void applyPatch({
                                    antiRecall: { interceptPrivate: v },
                                }),
                            !ar.enabled,
                        ),
                        createToggleRow(
                            "保留自己撤回的消息",
                            "关闭时维持客户端默认的撤回灰条与重新编辑功能；开启后自己撤回的消息也会保留在本地",
                            ar.retainSelfRecall,
                            v =>
                                void applyPatch({
                                    antiRecall: { retainSelfRecall: v },
                                }),
                            !ar.enabled,
                        ),
                        createNumberRow(
                            "最大记录条数",
                            "本地保存撤回标记的数量上限，超出后自动清理最早的记录（50~5000）",
                            ar.maxPersistCount,
                            { min: 50, max: 5000, step: 50 },
                            v =>
                                void applyPatch({
                                    antiRecall: { maxPersistCount: v },
                                }),
                            !ar.enabled,
                        ),
                    ],
                    {
                        note: "防撤回不修改本地数据库中的原始消息内容，消息搜索与引用回复均可正常使用。请避免直接回复对方已撤回的消息。",
                    },
                );
                nodes.push(antiRecallGroup);

                const chatInteractionGroup = createGroup("聊天交互", [
                    createToggleRow(
                        "右键菜单显示 +1",
                        "在消息右键菜单中加入 +1 按钮，点击后直接发送相同消息",
                        ci.enablePlusOne,
                        v =>
                            void applyPatch({
                                chatInteraction: { enablePlusOne: v },
                            }),
                    ),
                    createToggleRow(
                        "引用消息不自动 @",
                        "群聊与频道引用他人消息时仅插入引用块，不自动在输入框内附带 @ 对方",
                        ci.suppressReplyAt,
                        v =>
                            void applyPatch({
                                chatInteraction: { suppressReplyAt: v },
                            }),
                    ),
                    createToggleRow(
                        "私聊窗口抖动二次确认",
                        "私聊点击窗口抖动按钮时先提示确认，短时间内再次点击才真正发送",
                        ci.confirmWindowShake,
                        v =>
                            void applyPatch({
                                chatInteraction: { confirmWindowShake: v },
                            }),
                    ),
                    createToggleRow(
                        "群管理撤回二次确认",
                        "身为群主或管理员在群内撤回消息时弹窗确认，避免误触撤回",
                        ci.confirmGroupAdminRecall,
                        v =>
                            void applyPatch({
                                chatInteraction: { confirmGroupAdminRecall: v },
                            }),
                    ),
                    createToggleRow(
                        "设置群精华二次确认",
                        "身为群主或管理员将群消息设为精华前弹窗确认",
                        ci.confirmGroupEssence,
                        v =>
                            void applyPatch({
                                chatInteraction: { confirmGroupEssence: v },
                            }),
                    ),
                    createToggleRow(
                        "戳一戳头像回弹动画",
                        "触发或收到戳一戳时，对应头像以底部中心为支点产生弹簧摆动效果",
                        ci.pokeAvatarSpring,
                        v =>
                            void applyPatch({
                                chatInteraction: { pokeAvatarSpring: v },
                            }),
                    ),
                    createToggleRow(
                        "贴表情显示头像",
                        "以贴表情者头像代替数量，三人以内并排或堆叠，更多显示数字，右键查看列表",
                        ci.reactionAvatars,
                        v =>
                            void applyPatch({
                                chatInteraction: { reactionAvatars: v },
                            }),
                    ),
                ]);
                nodes.push(chatInteractionGroup);

                const enhancementGroup = createGroup("客户端增强", [
                    createToggleRow(
                        "禁止链接跳转中间页",
                        "跳过链接安全检查中间页并直接打开目标网页",
                        enh.bypassUrlCheck,
                        v =>
                            void applyPatch({
                                enhancement: { bypassUrlCheck: v },
                            }),
                    ),
                    createToggleRow(
                        "卡片转直链",
                        "点击小程序与分享卡片时直接使用系统浏览器打开原始网页链接",
                        enh.arkDirectLink,
                        v =>
                            void applyPatch({
                                enhancement: { arkDirectLink: v },
                            }),
                    ),
                    createToggleRow(
                        "禁止检查更新",
                        "拦截客户端热更新配置拉取与版本更新通知推送",
                        enh.disableUpdateCheck,
                        v =>
                            void applyPatch({
                                enhancement: { disableUpdateCheck: v },
                            }),
                    ),
                    createToggleRow(
                        "提前缓存图片",
                        "收到新消息时自动拉取原图到本地缓存目录，防止图片过期",
                        enh.preCacheImages,
                        v =>
                            void applyPatch({
                                enhancement: { preCacheImages: v },
                            }),
                    ),
                    createToggleRow(
                        "显示头像挂件",
                        "恢复桌面端聊天消息中的用户头像挂件显示",
                        enh.restoreAvatarPendant,
                        v =>
                            void applyPatch({
                                enhancement: { restoreAvatarPendant: v },
                            }),
                    ),
                    createToggleRow(
                        "启用反截屏保护",
                        "对当前全部窗口及后续新创建的窗口开启系统级防截屏保护（仅 Windows）",
                        enh.antiScreenCapture,
                        v =>
                            void applyPatch({
                                enhancement: { antiScreenCapture: v },
                            }),
                    ),
                ]);
                nodes.push(enhancementGroup);

                const reloadBtn = createNativeButton(
                    "重载聊天窗口",
                    async () => {
                        const res = await cloverUtilsApi.reloadChatWindows();
                        noticeText = `已重载 ${res.reloaded} 个窗口。`;
                        ui.toast(noticeText, "success");
                        if (!disposed)
                            renderContent();
                    },
                    { variant: "primary" },
                );

                const clearCacheBtn = createNativeButton("清理表情缓存", async () => {
                    const res = await cloverUtilsApi.clearUnavailableEmojis();
                    await loadMeta();
                    noticeText = `已清理 ${res.cleared} 条缓存记录，重载聊天窗口后将重新拉取。`;
                    ui.toast(noticeText, "info");
                    if (!disposed)
                        renderContent();
                });

                const hiddenEmojisGroup = createGroup("表情面板扩展", [
                    createToggleRow(
                        "启用表情扩展",
                        "在默认表情面板中显示隐藏表情、历史活动表情与旧版经典表情",
                        he.enabled,
                        v =>
                            void applyPatch({
                                hiddenEmojis: { enabled: v },
                            }),
                    ),
                    createToggleRow(
                        "显示隐藏表情",
                        "显示客户端默认隐藏的系统表情与标准 Emoji",
                        he.unhideIsHide,
                        v =>
                            void applyPatch({
                                hiddenEmojis: { unhideIsHide: v },
                            }),
                        !he.enabled,
                    ),
                    createToggleRow(
                        "显示黄脸超级表情",
                        "在默认面板中显示完整的黄脸超级表情分组",
                        he.includeSuperPanelYellowFace,
                        v =>
                            void applyPatch({
                                hiddenEmojis: { includeSuperPanelYellowFace: v },
                            }),
                        !he.enabled,
                    ),
                    createToggleRow(
                        "显示角色超级表情",
                        "在默认面板中显示汪汪、喜花妮、企鹅、噗噗星人等超级表情分组",
                        he.includeSuperPanelIp,
                        v =>
                            void applyPatch({
                                hiddenEmojis: { includeSuperPanelIp: v },
                            }),
                        !he.enabled,
                    ),
                    createToggleRow(
                        "显示历史与活动表情",
                        "主动拉取并显示服务端保留的节日与历史活动表情，不依赖本地是否曾接收过",
                        he.includeOtherCached,
                        v =>
                            void applyPatch({
                                hiddenEmojis: { includeOtherCached: v },
                            }),
                        !he.enabled,
                    ),
                    createToggleRow(
                        "补充经典小黄脸",
                        "补充默认面板移除的旧版经典小黄脸表情",
                        he.includeClassicHidden,
                        v =>
                            void applyPatch({
                                hiddenEmojis: { includeClassicHidden: v },
                            }),
                        !he.enabled,
                    ),
                    createToggleRow(
                        "补充厘米秀表情",
                        "补充旧版厘米秀小黄脸表情",
                        he.includeClassicCmShow,
                        v =>
                            void applyPatch({
                                hiddenEmojis: { includeClassicCmShow: v },
                            }),
                        !he.enabled,
                    ),
                    createToggleRow(
                        "忽略限时表情时间限制",
                        "始终显示已过期的限时表情分组",
                        he.unlockLimitedGroups,
                        v =>
                            void applyPatch({
                                hiddenEmojis: { unlockLimitedGroups: v },
                            }),
                        !he.enabled,
                    ),
                    createRow({
                        title: "缓存与窗口刷新",
                        tip: "修改表情设置后，重载聊天窗口即可应用变更",
                        tail: [clearCacheBtn, reloadBtn],
                    }),
                ]);
                nodes.push(hiddenEmojisGroup);

                const reactionEmojisGroup = createGroup("消息回应表情", [
                    createToggleRow(
                        "解除回应表情限制",
                        "允许在消息回应（贴表情）中显示与选择全部系统表情和 Emoji",
                        re.enabled,
                        v =>
                            void applyPatch({
                                reactionEmojis: { enabled: v },
                            }),
                    ),
                    createToggleRow(
                        "显示全部回应表情",
                        "正常显示不在默认列表中的 Emoji 与小黄脸回应",
                        re.unlockDisplay,
                        v =>
                            void applyPatch({
                                reactionEmojis: { unlockDisplay: v },
                            }),
                        !re.enabled,
                    ),
                    createToggleRow(
                        "开放全部可选表情",
                        "移除贴表情选择器与快捷栏中的表情禁用过滤",
                        re.unlockPicker,
                        v =>
                            void applyPatch({
                                reactionEmojis: { unlockPicker: v },
                            }),
                        !re.enabled,
                    ),
                ]);
                nodes.push(reactionEmojisGroup);

                const markdownGroup = createGroup("Markdown 渲染", [
                    createToggleRow(
                        "启用 Markdown",
                        "将聊天消息中的标题、粗体、列表、引用、代码块、链接与表格渲染为富文本排版",
                        md.enabled,
                        v =>
                            void applyPatch({
                                markdown: { enabled: v },
                            }),
                    ),
                    createSelectRow<MarkdownMode>(
                        "识别模式",
                        "智能模式支持行内代码与普通列表；严格模式仅在包含明确块级语法或链接时渲染",
                        md.mode,
                        [
                            { value: "smart", label: "智能模式" },
                            { value: "strict", label: "严格模式" },
                        ],
                        v =>
                            void applyPatch({
                                markdown: { mode: v },
                            }),
                        !md.enabled,
                    ),
                    createToggleRow(
                        "支持图文混排消息",
                        "对同时包含图片或表情的消息中的文本段落进行渲染",
                        md.renderMixedMessages,
                        v =>
                            void applyPatch({
                                markdown: { renderMixedMessages: v },
                            }),
                        !md.enabled,
                    ),
                    createToggleRow(
                        "显示原文切换按钮",
                        "在代码块顶部栏或块级排版底部显示原文与渲染视图切换按钮",
                        md.showToggleButton,
                        v =>
                            void applyPatch({
                                markdown: { showToggleButton: v },
                            }),
                        !md.enabled,
                    ),
                    createToggleRow(
                        "显示代码复制按钮",
                        "在代码块顶部栏显示复制按钮",
                        md.showCodeCopyButton,
                        v =>
                            void applyPatch({
                                markdown: { showCodeCopyButton: v },
                            }),
                        !md.enabled,
                    ),
                    createToggleRow(
                        "代码语法高亮",
                        "基于 highlight.js 为主流编程语言代码块提供语法高亮",
                        md.enableSyntaxHighlight,
                        v =>
                            void applyPatch({
                                markdown: { enableSyntaxHighlight: v },
                            }),
                        !md.enabled,
                    ),
                    createToggleRow(
                        "表格渲染",
                        "支持渲染 Markdown 表格，超宽表格可横向滚动",
                        md.enableTables,
                        v =>
                            void applyPatch({
                                markdown: { enableTables: v },
                            }),
                        !md.enabled,
                    ),
                    createToggleRow(
                        "使用系统浏览器打开链接",
                        "点击消息中的 http、https 或 mailto 链接时调用系统默认浏览器打开",
                        md.openLinksExternally,
                        v =>
                            void applyPatch({
                                markdown: { openLinksExternally: v },
                            }),
                        !md.enabled,
                    ),
                ]);
                nodes.push(markdownGroup);

                const autoPokeGroup = createGroup("自动回戳", [
                    createToggleRow(
                        "启用自动回戳",
                        "收到他人的戳一戳时自动回戳对方",
                        ap.enabled,
                        v =>
                            void applyPatch({
                                autoPoke: { enabled: v },
                            }),
                    ),
                    createToggleRow(
                        "群聊回戳",
                        "在群聊中被群成员戳一戳时自动回戳",
                        ap.groupEnabled,
                        v =>
                            void applyPatch({
                                autoPoke: { groupEnabled: v },
                            }),
                        !ap.enabled,
                    ),
                    createToggleRow(
                        "私聊回戳",
                        "在好友私聊中被戳一戳时自动回戳",
                        ap.friendEnabled,
                        v =>
                            void applyPatch({
                                autoPoke: { friendEnabled: v },
                            }),
                        !ap.enabled,
                    ),
                    createNumberRow(
                        "回复延迟（毫秒）",
                        "收到戳一戳后的基础等待时间（0~10000）",
                        ap.delayMs,
                        { min: 0, max: 10_000, step: 100 },
                        v =>
                            void applyPatch({
                                autoPoke: { delayMs: v },
                            }),
                        !ap.enabled,
                    ),
                    createNumberRow(
                        "随机附加延迟（毫秒）",
                        "在基础延迟上随机增加的等待时间上限（0~5000）",
                        ap.jitterMs,
                        { min: 0, max: 5_000, step: 100 },
                        v =>
                            void applyPatch({
                                autoPoke: { jitterMs: v },
                            }),
                        !ap.enabled,
                    ),
                    createNumberRow(
                        "冷却时间（秒）",
                        "对同一对象的最小回戳间隔，避免循环互戳",
                        ap.cooldownSec,
                        { min: 0, max: 3600, step: 1 },
                        v =>
                            void applyPatch({
                                autoPoke: { cooldownSec: v },
                            }),
                        !ap.enabled,
                    ),
                    createNumberRow(
                        "回复概率（%）",
                        "触发自动回戳的概率（1~100）",
                        ap.probability,
                        { min: 1, max: 100, step: 5 },
                        v =>
                            void applyPatch({
                                autoPoke: { probability: v },
                            }),
                        !ap.enabled,
                    ),
                    createTextRow(
                        "忽略账号",
                        "不触发回戳的 QQ 号，多个账号用逗号或空格分隔",
                        ap.ignoreUins,
                        "例如：10001, 10002",
                        v =>
                            void applyPatch({
                                autoPoke: { ignoreUins: v },
                            }),
                        !ap.enabled,
                    ),
                    createTextRow(
                        "忽略群聊",
                        "不触发回戳的群号，多个群号用逗号或空格分隔",
                        ap.ignoreGroups,
                        "例如：123456789",
                        v =>
                            void applyPatch({
                                autoPoke: { ignoreGroups: v },
                            }),
                        !ap.enabled,
                    ),
                ]);
                nodes.push(autoPokeGroup);

                const previewSample
                    = "使用CloverUtils优化QQNT文本排版，支持TypeScript5与Markdown渲染，共包含106个表情。";
                const previewText
                    = cjk.enabled && cjk.strategy !== "css-only"
                        ? formatCjkMixedText(previewSample, cjk.strategy, cjk.spaceNumbers)
                        : previewSample;

                const cjkGroup = createGroup("中英文混排优化", [
                    createToggleRow(
                        "启用混排间距优化",
                        "自动在中文与英文字母、数字之间增加间距，自动跳过输入框、代码块、链接与 @提及",
                        cjk.enabled,
                        v =>
                            void applyPatch({
                                cjkSpacing: { enabled: v },
                            }),
                    ),
                    createSelectRow<CjkSpacingStrategy>(
                        "间距样式",
                        "细空格视觉宽度适中且支持复制时还原；标准半角空格兼容性最广",
                        cjk.strategy,
                        [
                            { value: "thin-space", label: "细空格（推荐）" },
                            { value: "hair-space", label: "极细空格" },
                            { value: "normal-space", label: "标准半角空格" },
                            { value: "css-only", label: "仅使用 CSS text-autospace" },
                        ],
                        v =>
                            void applyPatch({
                                cjkSpacing: { strategy: v },
                            }),
                        !cjk.enabled,
                    ),
                    createSelectRow<CjkSpacingScope>(
                        "生效范围",
                        "仅对聊天消息文本生效，或应用到整个客户端界面",
                        cjk.scope,
                        [
                            { value: "chat-only", label: "仅聊天消息" },
                            { value: "all-ui", label: "整个界面" },
                        ],
                        v =>
                            void applyPatch({
                                cjkSpacing: { scope: v },
                            }),
                        !cjk.enabled,
                    ),
                    createToggleRow(
                        "中文与数字间留白",
                        "在中文与阿拉伯数字之间也添加间距",
                        cjk.spaceNumbers,
                        v =>
                            void applyPatch({
                                cjkSpacing: { spaceNumbers: v },
                            }),
                        !cjk.enabled || cjk.strategy === "css-only",
                    ),
                    createToggleRow(
                        "复制时还原原文",
                        "使用细空格或极细空格时，复制聊天文本自动去除插件插入的空格字符",
                        cjk.cleanOnCopy,
                        v =>
                            void applyPatch({
                                cjkSpacing: { cleanOnCopy: v },
                            }),
                        !cjk.enabled
                        || (cjk.strategy !== "thin-space" && cjk.strategy !== "hair-space"),
                    ),
                    createToggleRow(
                        "优化行高与字距",
                        "调整聊天气泡文本的行高与字距渲染属性以改善可读性",
                        cjk.optimizeLineHeight,
                        v =>
                            void applyPatch({
                                cjkSpacing: { optimizeLineHeight: v },
                            }),
                        !cjk.enabled,
                    ),
                    createRow({
                        title: "效果预览",
                        tip: previewText,
                        wrapTip: true,
                    }),
                ]);
                nodes.push(cjkGroup);

                const resetBtn = createNativeButton("恢复默认", async () => {
                    cfg = await cloverUtilsApi.resetConfig();
                    noticeText = "已恢复默认配置。";
                    ui.toast(noticeText, "success");
                    if (!disposed)
                        renderContent();
                });

                const maintenanceGroup = createGroup("重置设置", [
                    createRow({
                        title: "恢复默认配置",
                        tip: "将所有设置项重置为初始默认值",
                        tail: resetBtn,
                    }),
                ]);
                nodes.push(maintenanceGroup);

                container.replaceChildren(...nodes);
            }

            renderContent();

            const unsubscribe = await cloverUtilsApi.subscribeConfig(nextCfg => {
                if (disposed)
                    return;
                cfg = nextCfg;
                renderContent();
            });

            const unsubscribeRecall = await cloverUtilsApi.subscribeAntiRecall(() => {
                if (disposed)
                    return;
                void loadMeta().then(() => {
                    if (!disposed)
                        renderContent();
                });
            });

            return () => {
                disposed = true;
                unsubscribe();
                unsubscribeRecall();
            };
        },
    });
}
