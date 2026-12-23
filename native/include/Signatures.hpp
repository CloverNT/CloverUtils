#pragma once

#include <string_view>

#if defined(CloverNT_SYSTEM_WINDOWS) && defined(CloverNT_ARCH_X64)
    #include "symbols/Windows.x64.hpp"
#elif defined(CloverNT_SYSTEM_WINDOWS) && defined(CloverNT_ARCH_ARM64)
    #include "symbols/Windows.arm64.hpp"
#elif defined(CloverNT_SYSTEM_LINUX) && defined(CloverNT_ARCH_X64)
    #include "symbols/Linux.x64.hpp"
#elif defined(CloverNT_SYSTEM_LINUX) && defined(CloverNT_ARCH_ARM64)
    #include "symbols/Linux.arm64.hpp"
#elif defined(CloverNT_SYSTEM_MACOS) && defined(CloverNT_ARCH_X64)
    #include "symbols/MacOS.x64.hpp"
#elif defined(CloverNT_SYSTEM_MACOS) && defined(CloverNT_ARCH_ARM64)
    #include "symbols/MacOS.arm64.hpp"
#else
    #error "CloverUtilsCore: unsupported target platform/architecture"
#endif

namespace CloverUtils::Core::Sig {

inline constexpr std::string_view kWrapperModuleName = "wrapper.node";
inline constexpr std::string_view kSymOperatorDelete = "_ZdlPv";
inline constexpr std::string_view kSymStdStringDtor  = "_ZNSt3__112basic_stringIcNS_11char_traitsIcEENS_9allocatorIcEEED2Ev";

inline constexpr std::string_view kAnchorReplaceToRecallMsg       = "ReplaceToRecallMsg";
inline constexpr std::string_view kAnchorReplaceToTracelessRecall = "ReplaceToTracelessRecallMsgByNotify";

inline constexpr std::size_t kVtGetMsgId      = 0x00;
inline constexpr std::size_t kVtGetChatType   = 0x08;
inline constexpr std::size_t kVtGetMsgSeq     = 0x18;
inline constexpr std::size_t kVtGetMsgType    = 0x28;
inline constexpr std::size_t kVtGetMsgTime    = 0x30;
inline constexpr std::size_t kVtGetSenderUid  = 0x40;
inline constexpr std::size_t kVtGetPeerUid    = 0xA0;
inline constexpr std::size_t kVtGetSubMsgType = 0x178;

inline constexpr std::size_t kNotifyMsgTimeOff     = 0x30;
inline constexpr std::size_t kNotifyOperatorUidOff = 0x80;
inline constexpr std::size_t kNotifyIsTracelessOff = 0xC1;

}
