#include <atomic>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

#if defined(CloverNT_SYSTEM_WINDOWS)
    #include <windows.h>
#endif

#include <CloverNT/API/Bridge.hpp>
#include <CloverNT/API/Events/BuiltInEvents.hpp>
#include <CloverNT/API/Events/EventBus.hpp>
#include <CloverNT/API/Logger.hpp>
#include <CloverNT/API/Memory/Hook.hpp>
#include <CloverNT/API/Memory/Memory.hpp>
#include <CloverNT/API/Plugin/PluginBase.hpp>
#include <CloverNT/API/Plugin/PluginManager.hpp>
#include <CloverNT/API/Plugin/RegisterHelper.hpp>

#include "FallbackResolver.hpp"
#include "NtWrapperTypes.hpp"
#include "Signatures.hpp"

namespace CloverUtils::Core {
namespace {

    using namespace CloverNT;

    struct InitialAntiRecallConfig {
        bool enabled{true};
        bool interceptGroup{true};
        bool interceptPrivate{true};
        bool retainSelfRecall{false};
    };

    struct InitialEnhancementConfig {
        bool antiScreenCapture{false};
    };

    struct InitialPluginConfig {
        InitialAntiRecallConfig  antiRecall{};
        InitialEnhancementConfig enhancement{};
    };

    struct CoreAntiRecallOptions {
        bool        enabled{true};
        bool        interceptGroup{true};
        bool        interceptPrivate{true};
        bool        retainSelfRecall{false};
        std::string selfUid;
    };

    struct CoreAntiRecallStatus {
        bool wrapperLoaded{};
        bool recallHooked{};
        bool tracelessHooked{};
    };

    struct CoreScreenCaptureStatus {
        bool         supported{};
        bool         enabled{};
        std::int32_t appliedCount{};
    };

#if defined(CloverNT_SYSTEM_WINDOWS)
    #ifndef WDA_NONE
        #define WDA_NONE 0x00000000
    #endif
    #ifndef WDA_EXCLUDEFROMCAPTURE
        #define WDA_EXCLUDEFROMCAPTURE 0x00000011
    #endif

    class WindowCaptureProtection final {
    public:
        static auto instance() noexcept -> WindowCaptureProtection& {
            static WindowCaptureProtection inst;
            return inst;
        }

        auto sync(const bool enable) -> CoreScreenCaptureStatus {
            std::scoped_lock lock(mMutex);
            const bool       wasEnabled = mEnabled.exchange(enable, std::memory_order_acq_rel);
            std::int32_t     applied    = 0;

            if (enable) {
                ensureWatcherLocked();
                applied = applyToAllProcessWindows(true);
            } else {
                stopWatcherLocked();
                if (wasEnabled) {
                    applied = applyToAllProcessWindows(false);
                }
            }

            return CoreScreenCaptureStatus{
                    .supported    = true,
                    .enabled      = enable,
                    .appliedCount = applied,
            };
        }

        void shutdown() noexcept {
            std::scoped_lock lock(mMutex);
            const bool       wasEnabled = mEnabled.exchange(false, std::memory_order_acq_rel);
            stopWatcherLocked();
            if (wasEnabled) {
                (void) applyToAllProcessWindows(false);
            }
        }

    private:
        WindowCaptureProtection() = default;

        static bool applyToWindow(HWND hwnd, const bool enable) noexcept {
            if (hwnd == nullptr || !::IsWindow(hwnd)) {
                return false;
            }
            const HWND root = ::GetAncestor(hwnd, GA_ROOT);
            if (root == nullptr || root != hwnd) {
                return false;
            }
            DWORD pid = 0;
            (void) ::GetWindowThreadProcessId(hwnd, &pid);
            if (pid != ::GetCurrentProcessId()) {
                return false;
            }

            const DWORD target  = enable ? WDA_EXCLUDEFROMCAPTURE : WDA_NONE;
            DWORD       current = 0;
            if (::GetWindowDisplayAffinity(hwnd, &current) != FALSE && current == target) {
                return true;
            }
            return ::SetWindowDisplayAffinity(hwnd, target) != FALSE;
        }

        static auto applyToAllProcessWindows(const bool enable) noexcept -> std::int32_t {
            struct EnumCtx {
                bool         enable{};
                std::int32_t count{};
            } ctx{.enable = enable, .count = 0};

            (void) ::EnumWindows(
                    +[](HWND hwnd, LPARAM lParam) -> BOOL {
                        auto* state = reinterpret_cast<EnumCtx*>(lParam);
                        if (applyToWindow(hwnd, state->enable)) {
                            ++state->count;
                        }
                        return TRUE;
                    },
                    reinterpret_cast<LPARAM>(&ctx));
            return ctx.count;
        }

        static void CALLBACK onWinEvent(HWINEVENTHOOK,
                                        const DWORD event,
                                        HWND        hwnd,
                                        const LONG  idObject,
                                        const LONG  idChild,
                                        DWORD,
                                        DWORD) noexcept {
            if ((event != EVENT_OBJECT_CREATE && event != EVENT_OBJECT_SHOW) || idObject != OBJID_WINDOW ||
                idChild != CHILDID_SELF || hwnd == nullptr) {
                return;
            }
            auto& self = instance();
            if (!self.mEnabled.load(std::memory_order_acquire)) {
                return;
            }
            const HWND root = ::GetAncestor(hwnd, GA_ROOT);
            if (root != nullptr) {
                (void) applyToWindow(root, true);
            }
        }

        void ensureWatcherLocked() {
            if (mWatcherRunning) {
                return;
            }
            std::mutex              startMutex;
            std::condition_variable startCv;
            bool                    started = false;
            DWORD                   tid     = 0;

            mWatcherThread = std::thread([&startMutex, &startCv, &started, &tid]() {
                MSG msg{};
                (void) ::PeekMessageW(&msg, nullptr, WM_USER, WM_USER, PM_NOREMOVE);
                const HWINEVENTHOOK hook = ::SetWinEventHook(EVENT_OBJECT_CREATE,
                                                             EVENT_OBJECT_SHOW,
                                                             nullptr,
                                                             &WindowCaptureProtection::onWinEvent,
                                                             ::GetCurrentProcessId(),
                                                             0,
                                                             WINEVENT_OUTOFCONTEXT);
                {
                    std::scoped_lock lk(startMutex);
                    tid     = ::GetCurrentThreadId();
                    started = true;
                }
                startCv.notify_one();

                while (::GetMessageW(&msg, nullptr, 0, 0) > 0) {
                    ::TranslateMessage(&msg);
                    ::DispatchMessageW(&msg);
                }

                if (hook != nullptr) {
                    (void) ::UnhookWinEvent(hook);
                }
            });

            std::unique_lock lk(startMutex);
            startCv.wait(lk, [&started]() { return started; });
            mWatcherThreadId = tid;
            mWatcherRunning  = true;
        }

        void stopWatcherLocked() noexcept {
            if (!mWatcherRunning) {
                return;
            }
            if (mWatcherThreadId != 0) {
                (void) ::PostThreadMessageW(mWatcherThreadId, WM_QUIT, 0, 0);
            }
            if (mWatcherThread.joinable()) {
                mWatcherThread.join();
            }
            mWatcherThreadId = 0;
            mWatcherRunning  = false;
        }

        std::mutex        mMutex;
        std::atomic<bool> mEnabled{false};
        std::thread       mWatcherThread;
        DWORD             mWatcherThreadId{0};
        bool              mWatcherRunning{false};
    };
#endif

    struct CoreRecallEvent {
        std::string  msgId;
        std::string  msgSeq;
        std::int32_t chatType{};
        std::string  peerUid;
        std::int64_t recalledAt{};
        std::string  operatorUid;
        std::string  origSenderUid;
        bool         isSelfRecall{};
        bool         isAdminRecall{};
        bool         isTraceless{};
        std::string  wording;
    };

    using ReplaceToRecallMsgSig = void(void*                     self,
                                       NtAbi::RawNtSharedPtr*    msgByVal,
                                       const NtAbi::RawNtString* operatorUid,
                                       std::uint32_t             recallMeta,
                                       const NtAbi::RawNtString* wording,
                                       std::uint8_t              byNotify);

    using ReplaceToTracelessRecallSig = void(void* self, NtAbi::RawNtSharedPtr* msgByVal, const std::uint8_t* notify);

    [[nodiscard]] bool asciiEqualsIgnoreCase(const std::string_view lhs, const std::string_view rhs) noexcept {
        if (lhs.size() != rhs.size()) {
            return false;
        }
        for (std::size_t i = 0; i < lhs.size(); ++i) {
            const auto a = static_cast<unsigned char>(lhs[i]);
            const auto b = static_cast<unsigned char>(rhs[i]);
            if (std::tolower(a) != std::tolower(b)) {
                return false;
            }
        }
        return true;
    }

    [[nodiscard]] auto nowUnixMillis() noexcept -> std::int64_t {
        using namespace std::chrono;
        return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
    }

    class CloverUtilsCorePlugin final : public Plugin::PluginBase {
    public:
        bool load() {
            mOwnerPlugin = Plugin::PluginManager::currentPlugin();

            bool initialAntiCapture = false;
            try {
                const auto  persisted = config<InitialPluginConfig>({});
                const auto& ar        = persisted->antiRecall;
                mEnabled.store(ar.enabled, std::memory_order_relaxed);
                mInterceptGroup.store(ar.interceptGroup, std::memory_order_relaxed);
                mInterceptPrivate.store(ar.interceptPrivate, std::memory_order_relaxed);
                mRetainSelfRecall.store(ar.retainSelfRecall, std::memory_order_relaxed);
                initialAntiCapture = persisted->enhancement.antiScreenCapture;
            } catch (...) {}

#if defined(CloverNT_SYSTEM_WINDOWS)
            if (initialAntiCapture) {
                (void) WindowCaptureProtection::instance().sync(true);
            }
#else
            (void) initialAntiCapture;
#endif

            {
                const Reflect::ScopedOwnerPlugin ownerGuard(self().ownerKey());
                auto                             stream = Bridge::Bridge::createStream<CoreRecallEvent>(
                        "core-recall-stream",
                        Bridge::StreamOptions{
                                .visibility   = Bridge::Visibility::Private,
                                .exposure     = Bridge::Exposure::MainOnly,
                                .capacity     = 512,
                                .maxBatchSize = 32,
                                .overflow     = Bridge::OverflowPolicy::DropOldest,
                        });
                if (!stream) {
                    logger().error("Failed to create core-recall-stream: {}", stream.error().message);
                    return false;
                }
                mRecallStream = std::move(*stream);
            }

            if (auto h = bridge().handle(
                        "coreSyncAntiRecallConfig",
                        [this](const CoreAntiRecallOptions& opts) -> CoreAntiRecallStatus {
                            applyOptions(opts);
                            return snapshotStatus();
                        },
                        Bridge::HandleOptions{
                                .visibility = Bridge::Visibility::Private,
                                .exposure   = Bridge::Exposure::MainOnly,
                                .execution  = Bridge::ExecutionPolicy::Inline,
                        });
                h) {
                mSyncRpc = std::move(*h);
            } else {
                logger().error("Failed to register coreSyncAntiRecallConfig: {}", h.error().message);
                return false;
            }

            if (auto h = bridge().handle(
                        "coreDrainBufferedRecalls",
                        [this]() -> std::vector<CoreRecallEvent> { return drainEarlyBuffer(); },
                        Bridge::HandleOptions{
                                .visibility = Bridge::Visibility::Private,
                                .exposure   = Bridge::Exposure::MainOnly,
                                .execution  = Bridge::ExecutionPolicy::Inline,
                        });
                h) {
                mDrainRpc = std::move(*h);
            } else {
                logger().error("Failed to register coreDrainBufferedRecalls: {}", h.error().message);
                return false;
            }

            if (auto h = bridge().handle(
                        "coreSyncScreenCapture",
                        [](const bool enable) -> CoreScreenCaptureStatus {
#if defined(CloverNT_SYSTEM_WINDOWS)
                            return WindowCaptureProtection::instance().sync(enable);
#else
                            return CoreScreenCaptureStatus{
                                    .supported    = false,
                                    .enabled      = enable,
                                    .appliedCount = 0,
                            };
#endif
                        },
                        Bridge::HandleOptions{
                                .visibility = Bridge::Visibility::Private,
                                .exposure   = Bridge::Exposure::MainOnly,
                                .execution  = Bridge::ExecutionPolicy::Inline,
                        });
                h) {
                mScreenCaptureRpc = std::move(*h);
            } else {
                logger().error("Failed to register coreSyncScreenCapture: {}", h.error().message);
                return false;
            }

            if (auto sub = events().on<Event::Events::Ready>([this](const Event::ReadyEvent& ev) {
                    if (!ev.uid.empty()) {
                        std::scoped_lock lock(mStateMutex);
                        mSelfUid = ev.uid;
                    }
                });
                sub) {
                mReadySub = std::move(*sub);
            }

            if (auto sub = events().on<Event::Events::DllLoad>([this](const Event::DllLoadInfo& info) {
                    if (asciiEqualsIgnoreCase(info.baseName, Sig::kWrapperModuleName)) {
                        tryInstallHooks();
                    }
                });
                sub) {
                mDllLoadSub = std::move(*sub);
            }

            tryInstallHooks();

            logger().info("CloverUtilsCore loaded (recallHooked={}, tracelessHooked={})",
                          mRecallHooked.load(std::memory_order_relaxed),
                          mTracelessHooked.load(std::memory_order_relaxed));
            return true;
        }

        bool unload() {
            mDllLoadSub.unsubscribe();
            mReadySub.unsubscribe();

            {
                std::scoped_lock lock(mInstallMutex);
                if (mTracelessHook) {
                    (void) mTracelessHook.remove();
                    mTracelessHook = {};
                }
                if (mRecallHook) {
                    (void) mRecallHook.remove();
                    mRecallHook = {};
                }
                mRecallHooked.store(false, std::memory_order_release);
                mTracelessHooked.store(false, std::memory_order_release);
                mWrapperLoaded.store(false, std::memory_order_release);
                mStringRelease = {};
            }

            mScreenCaptureRpc.reset();
            mDrainRpc.reset();
            mSyncRpc.reset();
            mRecallStream.close();

#if defined(CloverNT_SYSTEM_WINDOWS)
            WindowCaptureProtection::instance().shutdown();
#endif

            {
                std::scoped_lock lock(mStateMutex);
                mEarlyBuffer.clear();
            }
            mJsConsumerReady.store(false, std::memory_order_release);
            mOwnerPlugin.reset();

            logger().info("CloverUtilsCore unloaded");
            return true;
        }

    private:
        static constexpr std::size_t kMaxEarlyBuffer = 512;

        void applyOptions(const CoreAntiRecallOptions& opts) noexcept {
            mEnabled.store(opts.enabled, std::memory_order_relaxed);
            mInterceptGroup.store(opts.interceptGroup, std::memory_order_relaxed);
            mInterceptPrivate.store(opts.interceptPrivate, std::memory_order_relaxed);
            mRetainSelfRecall.store(opts.retainSelfRecall, std::memory_order_relaxed);
            if (!opts.selfUid.empty()) {
                std::scoped_lock lock(mStateMutex);
                mSelfUid = opts.selfUid;
            }
        }

        [[nodiscard]] auto snapshotStatus() const noexcept -> CoreAntiRecallStatus {
            return CoreAntiRecallStatus{
                    .wrapperLoaded   = mWrapperLoaded.load(std::memory_order_acquire),
                    .recallHooked    = mRecallHooked.load(std::memory_order_acquire),
                    .tracelessHooked = mTracelessHooked.load(std::memory_order_acquire),
            };
        }

        [[nodiscard]] auto drainEarlyBuffer() -> std::vector<CoreRecallEvent> {
            std::vector<CoreRecallEvent> out;
            {
                std::scoped_lock lock(mStateMutex);
                mJsConsumerReady.store(true, std::memory_order_release);
                out.reserve(mEarlyBuffer.size());
                for (auto& ev: mEarlyBuffer) {
                    out.push_back(std::move(ev));
                }
                mEarlyBuffer.clear();
            }
            return out;
        }

        [[nodiscard]] auto currentSelfUid() const -> std::string {
            std::scoped_lock lock(mStateMutex);
            return mSelfUid;
        }

        [[nodiscard]] bool isChatTypeAllowed(const std::int32_t chatType) const noexcept {
            if (!mEnabled.load(std::memory_order_relaxed)) {
                return false;
            }
            if (chatType == 2) {
                return mInterceptGroup.load(std::memory_order_relaxed);
            }
            if (chatType == 1 || chatType == 100 || chatType == 101) {
                return mInterceptPrivate.load(std::memory_order_relaxed);
            }
            return true;
        }

        void dispatchRecallEvent(CoreRecallEvent ev) {
            if (!mJsConsumerReady.load(std::memory_order_acquire)) {
                std::scoped_lock lock(mStateMutex);
                if (!mJsConsumerReady.load(std::memory_order_relaxed)) {
                    if (mEarlyBuffer.size() >= kMaxEarlyBuffer) {
                        mEarlyBuffer.pop_front();
                    }
                    mEarlyBuffer.push_back(std::move(ev));
                    return;
                }
            }
            (void) mRecallStream.push(std::move(ev));
        }

        [[nodiscard]] auto resolveTargetFunction(const Memory::Module&       wrapperMod,
                                                 const Memory::SignatureView sig,
                                                 const std::string_view      anchorName,
                                                 std::string_view&           outMethod) -> Memory::Address {
            if (!sig.empty()) {
                const auto matches = Memory::findAllInSection(Sig::kWrapperModuleName, ".text", sig);
                if (matches.size() == 1) {
                    outMethod = "signature";
                    return matches.front().get();
                }
                if (matches.size() > 1) {
                    logger().warn("{} signature matched {} locations; falling back to string xref",
                                  anchorName,
                                  matches.size());
                }
            }

            if (const auto fallbackAddr = Fallback::resolveByStringXref(wrapperMod, anchorName); fallbackAddr != 0) {
                outMethod = "string-xref";
                return fallbackAddr;
            }
            return 0;
        }

        [[nodiscard]] bool resolveStringReleaseHooks([[maybe_unused]] const Memory::Module& wrapperMod) {
            if (mStringRelease.ready()) {
                return true;
            }
#if defined(CloverNT_SYSTEM_WINDOWS)
            const auto dtorScan = Memory::findFirstInSection(Sig::kWrapperModuleName, ".text", Sig::kSigNtStringDtor);
            if (!dtorScan) {
                logger().error("Failed to resolve std::__qq::string destructor in wrapper.node");
                return false;
            }
            mStringRelease.stringDtor = reinterpret_cast<NtAbi::NtStringDtorFn>(dtorScan.get());
            return true;
#else
            const auto delExp = wrapperMod.findExport(Sig::kSymOperatorDelete);
            if (!delExp || *delExp == 0) {
                logger().error("Failed to resolve _ZdlPv export in wrapper.node");
                return false;
            }
            mStringRelease.operatorDelete = reinterpret_cast<NtAbi::OperatorDeleteFn>(*delExp);
            return true;
#endif
        }

        void tryInstallHooks() {
            bool newlyHooked = false;
            {
                std::scoped_lock lock(mInstallMutex);
                if (mRecallHooked.load(std::memory_order_relaxed)) {
                    return;
                }

                const auto wrapperMod = Memory::findModule(Sig::kWrapperModuleName);
                if (!wrapperMod) {
                    return;
                }
                mWrapperLoaded.store(true, std::memory_order_release);

                if (!resolveStringReleaseHooks(*wrapperMod)) {
                    return;
                }

                std::string_view recallMethod;
                const auto       recallAddr = resolveTargetFunction(
                        *wrapperMod, Sig::kSigReplaceToRecallMsg, Sig::kAnchorReplaceToRecallMsg, recallMethod);
                if (recallAddr == 0) {
                    logger().error("Failed to locate MsgRecallMgr::ReplaceToRecallMsg in wrapper.node");
                    return;
                }

                const Memory::Hook::Options hookOpts{.owner = mOwnerPlugin};

                auto recallHook = Memory::Hook::Inline::create<ReplaceToRecallMsgSig>(
                        recallAddr,
                        [this](Memory::Hook::OriginalFunction<ReplaceToRecallMsgSig>& original,
                               void*                                                  mgr,
                               NtAbi::RawNtSharedPtr*                                 msgByVal,
                               const NtAbi::RawNtString*                              operatorUid,
                               const std::uint32_t                                    recallMeta,
                               const NtAbi::RawNtString*                              wording,
                               const std::uint8_t                                     byNotify) {
                            handleReplaceToRecallMsg(
                                    original, mgr, msgByVal, operatorUid, recallMeta, wording, byNotify);
                        },
                        hookOpts);
                if (!recallHook) {
                    logger().error("Failed to install inline hook on ReplaceToRecallMsg: {}",
                                   recallHook.error().message);
                    return;
                }
                mRecallHook = std::move(*recallHook);
                mRecallHooked.store(true, std::memory_order_release);
                newlyHooked = true;

                std::string_view tracelessMethod;
                const auto       tracelessAddr = resolveTargetFunction(*wrapperMod,
                                                                       Sig::kSigReplaceToTracelessRecall,
                                                                       Sig::kAnchorReplaceToTracelessRecall,
                                                                       tracelessMethod);
                if (tracelessAddr != 0) {
                    auto tracelessHook = Memory::Hook::Inline::create<ReplaceToTracelessRecallSig>(
                            tracelessAddr,
                            [this](Memory::Hook::OriginalFunction<ReplaceToTracelessRecallSig>& original,
                                   void*                                                        mgr,
                                   NtAbi::RawNtSharedPtr*                                       msgByVal,
                                   const std::uint8_t*                                          notify) {
                                handleReplaceToTracelessRecall(original, mgr, msgByVal, notify);
                            },
                            hookOpts);
                    if (tracelessHook) {
                        mTracelessHook = std::move(*tracelessHook);
                        mTracelessHooked.store(true, std::memory_order_release);
                    } else {
                        logger().warn("Failed to install inline hook on ReplaceToTracelessRecallMsgByNotify: {}",
                                      tracelessHook.error().message);
                    }
                } else {
                    logger().warn(
                            "ReplaceToTracelessRecallMsgByNotify not matched; standard recall hook remains active");
                }

                logger().info("Installed wrapper.node anti-recall hooks (method={}, ReplaceToRecallMsg=0x{:X}, "
                              "Traceless=0x{:X})",
                              recallMethod,
                              recallAddr - wrapperMod->base(),
                              tracelessAddr != 0 ? (tracelessAddr - wrapperMod->base()) : 0);
            }

            if (newlyHooked) {
                (void) events().emit("core-hook-ready", snapshotStatus());
            }
        }

        void handleReplaceToRecallMsg(Memory::Hook::OriginalFunction<ReplaceToRecallMsgSig>& original,
                                      void*                                                  mgr,
                                      NtAbi::RawNtSharedPtr*                                 msgByVal,
                                      const NtAbi::RawNtString*                              operatorUid,
                                      const std::uint32_t                                    recallMeta,
                                      const NtAbi::RawNtString*                              wording,
                                      const std::uint8_t                                     byNotify) {
            if (msgByVal == nullptr || msgByVal->ptr == nullptr) {
                original(mgr, msgByVal, operatorUid, recallMeta, wording, byNotify);
                return;
            }

            void* const msg = msgByVal->ptr;

            try {
                if (NtAbi::getMsgType(msg) == 5U && NtAbi::getSubMsgType(msg) == 4) {
                    original(mgr, msgByVal, operatorUid, recallMeta, wording, byNotify);
                    return;
                }

                const auto chatType = static_cast<std::int32_t>(NtAbi::getChatType(msg));
                if (!isChatTypeAllowed(chatType)) {
                    original(mgr, msgByVal, operatorUid, recallMeta, wording, byNotify);
                    return;
                }

                const std::int64_t msgId = NtAbi::getMsgId(msg);
                if (msgId == 0) {
                    original(mgr, msgByVal, operatorUid, recallMeta, wording, byNotify);
                    return;
                }

                const bool        isByNotify = (byNotify & 1U) != 0U;
                const std::string senderUid  = NtAbi::getSenderUid(msg, mStringRelease);
                const std::string opUid      = NtAbi::decodeNtString(operatorUid);
                const std::string selfUid    = currentSelfUid();

                const bool isSelfRecall = !isByNotify || (!selfUid.empty() && senderUid == selfUid &&
                                                          (opUid.empty() || opUid == selfUid));

                if (isSelfRecall && !mRetainSelfRecall.load(std::memory_order_relaxed)) {
                    original(mgr, msgByVal, operatorUid, recallMeta, wording, byNotify);
                    return;
                }

                const std::int64_t msgSeq     = NtAbi::getMsgSeq(msg);
                const std::string  peerUid    = NtAbi::getPeerUid(msg, mStringRelease);
                const std::string  wordingStr = NtAbi::decodeNtString(wording);
                const bool         isAdminRecall =
                        (chatType == 2 && !opUid.empty() && !senderUid.empty() && opUid != senderUid);

                msgByVal->ptr = nullptr;
                original(mgr, msgByVal, operatorUid, recallMeta, wording, byNotify);

                dispatchRecallEvent(CoreRecallEvent{
                        .msgId         = std::to_string(msgId),
                        .msgSeq        = std::to_string(msgSeq),
                        .chatType      = chatType,
                        .peerUid       = peerUid,
                        .recalledAt    = nowUnixMillis(),
                        .operatorUid   = opUid,
                        .origSenderUid = senderUid,
                        .isSelfRecall  = isSelfRecall,
                        .isAdminRecall = isAdminRecall,
                        .isTraceless   = false,
                        .wording       = wordingStr,
                });
            } catch (...) {
                original(mgr, msgByVal, operatorUid, recallMeta, wording, byNotify);
            }
        }

        void handleReplaceToTracelessRecall(Memory::Hook::OriginalFunction<ReplaceToTracelessRecallSig>& original,
                                            void*                                                        mgr,
                                            NtAbi::RawNtSharedPtr*                                       msgByVal,
                                            const std::uint8_t*                                          notify) {
            if (msgByVal == nullptr || msgByVal->ptr == nullptr || notify == nullptr) {
                original(mgr, msgByVal, notify);
                return;
            }

            void* const msg = msgByVal->ptr;

            try {
                if (notify[Sig::kNotifyIsTracelessOff] == 0U || NtAbi::getMsgType(msg) == 1U) {
                    original(mgr, msgByVal, notify);
                    return;
                }

                std::int64_t notifyMsgTime = 0;
                std::memcpy(&notifyMsgTime, notify + Sig::kNotifyMsgTimeOff, sizeof(notifyMsgTime));
                if (NtAbi::getMsgTime(msg) != notifyMsgTime) {
                    original(mgr, msgByVal, notify);
                    return;
                }

                const auto chatType = static_cast<std::int32_t>(NtAbi::getChatType(msg));
                if (!isChatTypeAllowed(chatType)) {
                    original(mgr, msgByVal, notify);
                    return;
                }

                const std::int64_t msgId = NtAbi::getMsgId(msg);
                if (msgId == 0) {
                    original(mgr, msgByVal, notify);
                    return;
                }

                const std::string senderUid = NtAbi::getSenderUid(msg, mStringRelease);
                const std::string opUid     = NtAbi::decodeNtString(
                        reinterpret_cast<const NtAbi::RawNtString*>(notify + Sig::kNotifyOperatorUidOff));
                const std::string selfUid = currentSelfUid();

                const bool isSelfRecall =
                        (!selfUid.empty() && senderUid == selfUid && (opUid.empty() || opUid == selfUid));
                if (isSelfRecall && !mRetainSelfRecall.load(std::memory_order_relaxed)) {
                    original(mgr, msgByVal, notify);
                    return;
                }

                const std::int64_t msgSeq  = NtAbi::getMsgSeq(msg);
                const std::string  peerUid = NtAbi::getPeerUid(msg, mStringRelease);
                const bool         isAdminRecall =
                        (chatType == 2 && !opUid.empty() && !senderUid.empty() && opUid != senderUid);

                msgByVal->ptr = nullptr;
                original(mgr, msgByVal, notify);

                dispatchRecallEvent(CoreRecallEvent{
                        .msgId         = std::to_string(msgId),
                        .msgSeq        = std::to_string(msgSeq),
                        .chatType      = chatType,
                        .peerUid       = peerUid,
                        .recalledAt    = nowUnixMillis(),
                        .operatorUid   = opUid,
                        .origSenderUid = senderUid,
                        .isSelfRecall  = isSelfRecall,
                        .isAdminRecall = isAdminRecall,
                        .isTraceless   = true,
                        .wording       = {},
                });
            } catch (...) {
                original(mgr, msgByVal, notify);
            }
        }

        std::weak_ptr<Plugin::Plugin>                           mOwnerPlugin;
        std::mutex                                              mInstallMutex;
        mutable std::mutex                                      mStateMutex;
        NtAbi::StringReleaseHooks                               mStringRelease{};
        Memory::Hook::InlineHandle<ReplaceToRecallMsgSig>       mRecallHook;
        Memory::Hook::InlineHandle<ReplaceToTracelessRecallSig> mTracelessHook;

        Event::ScopedSubscription       mReadySub;
        Event::ScopedSubscription       mDllLoadSub;
        Bridge::Stream<CoreRecallEvent> mRecallStream;
        Bridge::ScopedHandle            mSyncRpc;
        Bridge::ScopedHandle            mDrainRpc;
        Bridge::ScopedHandle            mScreenCaptureRpc;

        std::atomic<bool> mEnabled{true};
        std::atomic<bool> mInterceptGroup{true};
        std::atomic<bool> mInterceptPrivate{true};
        std::atomic<bool> mRetainSelfRecall{false};
        std::atomic<bool> mWrapperLoaded{false};
        std::atomic<bool> mRecallHooked{false};
        std::atomic<bool> mTracelessHooked{false};
        std::atomic<bool> mJsConsumerReady{false};

        std::string                 mSelfUid;
        std::deque<CoreRecallEvent> mEarlyBuffer;
    };

}
}

CloverNT_REGISTER_PLUGIN(CloverUtils::Core::CloverUtilsCorePlugin)
