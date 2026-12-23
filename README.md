# CloverUtils

基于 [CloverNT](https://github.com/CloverNT/CloverCore) 的 QQNT 实用工具集插件（C++23 Native + TypeScript）。

## 功能

- **消息防撤回**：在 `wrapper.node` 内核层拦截普通撤回与无痕撤回，不改动本地 `nt_msg.db` 原始消息结构，保留全文搜索与引用回复，并在消息下方标注撤回状态。
- **聊天交互**：支持消息右键快捷 `+1` 复读、引用消息不自动附带 `@`、私聊窗口抖动二次点击确认、群管理员撤回与设置群精华弹窗确认，以及戳一戳头像底部支点弹簧回弹动画。
- **贴表情头像**：消息的表情回应以贴表情者头像代替数量，一人单头像、两人并排、三人堆叠，更多显示数字；右键表情可查看贴表情者列表。
- **客户端增强**：支持跳过链接安全检查中间页直开网页、小程序与分享卡片点击转浏览器直链、拦截热更新检查与推送通知、收到新图片消息自动预缓存原图、恢复桌面端聊天消息头像挂件显示，以及对当前与后续新建窗口应用系统级防截屏保护（Windows `WDA_EXCLUDEFROMCAPTURE` / macOS `NSWindowSharingNone`）。
- **表情面板扩展**：显示客户端默认隐藏的系统表情与标准 Emoji，在默认面板中展示黄脸与角色超级表情、主动拉取服务端历史活动表情，并通过官方 CDN 补齐旧版经典小黄脸与厘米秀表情。
- **消息回应表情**：解除前端消息回应（贴表情）的显示列表限制与面板禁用过滤。
- **Markdown 渲染**：支持聊天消息中的标题、粗体、列表、引用、代码块（基于 `highlight.js` 的多语言语法高亮与复制按钮）、链接与 GFM 表格渲染，支持切换原文视图。
- **自动回戳**：收到群聊或好友戳一戳时自动回戳，支持配置回复延迟、随机附加延迟、冷却时间、触发概率与忽略名单。
- **中英文混排优化**：在中文与英文字母、数字之间自动插入细空格（支持复制时还原原文）或启用 `text-autospace`，并优化聊天气泡行高与字距。

## 支持平台

| 操作系统    | x64 (`x86_64`) | ARM64 (`aarch64`) | 原生模块                    |
| ----------- | :------------: | :---------------: | --------------------------- |
| **Windows** |       ✅       |        ✅         | `bin/CloverUtilsCore.dll`   |
| **Linux**   |       ✅       |        ✅         | `bin/CloverUtilsCore.so`    |
| **macOS**   |       ✅       |        ✅         | `bin/CloverUtilsCore.dylib` |

桌面模式（`desktop`）加载完整功能；无界面模式（`headless`）自动运行消息防撤回与自动回戳等后端模块。

## 安装

1. 从 [Releases](../../releases) 或 GitHub Actions 下载对应系统与架构的 `CloverUtils-<platform>-<arch>.zip`。
2. 解压后将 `CloverUtils` 目录放入 CloverNT 的 `plugins/` 目录：

```text
plugins/
└── CloverUtils/
    ├── bin/
    │   └── CloverUtilsCore.dll   # Linux 为 .so，macOS 为 .dylib
    ├── clover.json
    ├── main.js
    └── renderer.js
```

1. 启动客户端后，可在 **QQ 设置 -> CloverNT -> CloverUtils** 中按需调整各项配置。

## 构建

环境要求：Node.js 22+、pnpm 10+、CMake 4.0+、Ninja、LLVM/Clang 22+（Windows 需配合 MSVC 工具集使用 `clang-cl`，macOS 使用 Xcode Command Line Tools 自带 Apple Clang）。

```bash
# 1. 构建 JS 模块
pnpm install
pnpm run build

# 2. 构建 Native 模块（CMake 将自动拉取 CloverCore 与 libc++ __Cr 依赖）
# Windows (在 MSVC Developer PowerShell 中执行):
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER=clang-cl -DCMAKE_CXX_COMPILER=clang-cl
cmake --build build

# Linux:
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER=clang-22 -DCMAKE_CXX_COMPILER=clang++-22
cmake --build build

# macOS (arm64 或 x86_64):
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ -DCMAKE_OSX_ARCHITECTURES=arm64
cmake --build build
```

构建完成后，完整插件包输出于 `dist/CloverUtils/`。
