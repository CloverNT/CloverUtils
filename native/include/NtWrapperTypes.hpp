#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>

#include <CloverNT/API/Memory/Memory.hpp>

#include "Signatures.hpp"

namespace CloverUtils::Core::NtAbi {

struct RawNtSharedPtr {
    void* ptr{};
    void* cntrl{};
};
static_assert(sizeof(RawNtSharedPtr) == 16, "Unexpected 64-bit shared_ptr size");

struct alignas(8) RawNtString {
    unsigned char bytes[24]{};
};
static_assert(sizeof(RawNtString) == 24, "Unexpected 64-bit SSO basic_string size");

using NtStringDtorFn   = void (*)(RawNtString*) noexcept;
using OperatorDeleteFn = void (*)(void*) noexcept;

struct StringReleaseHooks {
    NtStringDtorFn   stringDtor{};
    OperatorDeleteFn operatorDelete{};

    [[nodiscard]] constexpr bool ready() const noexcept {
#if defined(CloverNT_SYSTEM_WINDOWS)
        return stringDtor != nullptr;
#else
        return operatorDelete != nullptr || stringDtor != nullptr;
#endif
    }
};

[[nodiscard]] inline auto decodeNtString(const RawNtString* raw, const std::size_t maxLen = 2048) -> std::string {
    if (raw == nullptr ||
        !CloverNT::Memory::IsReadable(reinterpret_cast<CloverNT::Memory::Address>(raw), sizeof(RawNtString))) {
        return {};
    }

#if defined(CloverNT_SYSTEM_MACOS) && defined(CloverNT_ARCH_ARM64)
    const unsigned char tag = raw->bytes[23];
    if ((tag & 0x80U) == 0U) {
        const std::size_t len = std::min<std::size_t>(tag, 22U);
        return std::string(reinterpret_cast<const char*>(raw->bytes), len);
    }

    std::uintptr_t dataPtr = 0;
    std::uint64_t  size    = 0;
    std::memcpy(&dataPtr, raw->bytes, sizeof(dataPtr));
    std::memcpy(&size, raw->bytes + 8, sizeof(size));
#else
    const unsigned char tag = raw->bytes[0];
    if ((tag & 1U) == 0U) {
        const std::size_t len = std::min<std::size_t>(tag >> 1U, 22U);
        return std::string(reinterpret_cast<const char*>(raw->bytes + 1), len);
    }

    std::uint64_t  size    = 0;
    std::uintptr_t dataPtr = 0;
    std::memcpy(&size, raw->bytes + 8, sizeof(size));
    std::memcpy(&dataPtr, raw->bytes + 16, sizeof(dataPtr));
#endif

    if (size == 0 || dataPtr == 0) {
        return {};
    }
    const std::size_t clamped = static_cast<std::size_t>(std::min<std::uint64_t>(size, maxLen));
    if (!CloverNT::Memory::IsReadable(dataPtr, clamped)) {
        return {};
    }
    return std::string(reinterpret_cast<const char*>(dataPtr), clamped);
}

inline void releaseNtString(RawNtString& raw, const StringReleaseHooks& hooks) noexcept {
    if (hooks.stringDtor != nullptr) {
        hooks.stringDtor(&raw);
        raw = {};
        return;
    }
#if defined(CloverNT_SYSTEM_MACOS) && defined(CloverNT_ARCH_ARM64)
    if ((raw.bytes[23] & 0x80U) != 0U && hooks.operatorDelete != nullptr) {
        void* heapPtr = nullptr;
        std::memcpy(&heapPtr, raw.bytes, sizeof(heapPtr));
        if (heapPtr != nullptr) {
            hooks.operatorDelete(heapPtr);
        }
    }
#else
    if ((raw.bytes[0] & 1U) != 0U && hooks.operatorDelete != nullptr) {
        void* heapPtr = nullptr;
        std::memcpy(&heapPtr, raw.bytes + 16, sizeof(heapPtr));
        if (heapPtr != nullptr) {
            hooks.operatorDelete(heapPtr);
        }
    }
#endif
    raw = {};
}

[[nodiscard]] inline auto vtableSlot(void* obj, const std::size_t byteOffset) noexcept -> void* {
    if (obj == nullptr) {
        return nullptr;
    }
    auto* const vtable = *reinterpret_cast<void* const* const*>(obj);
    if (vtable == nullptr) {
        return nullptr;
    }
    return vtable[byteOffset / sizeof(void*)];
}

[[nodiscard]] inline auto getMsgId(void* msg) noexcept -> std::int64_t {
    using Fn       = std::int64_t (*)(void*);
    auto* const fn = reinterpret_cast<Fn>(vtableSlot(msg, Sig::kVtGetMsgId));
    return fn != nullptr ? fn(msg) : 0;
}

[[nodiscard]] inline auto getChatType(void* msg) noexcept -> std::uint8_t {
    using Fn       = std::uint8_t (*)(void*);
    auto* const fn = reinterpret_cast<Fn>(vtableSlot(msg, Sig::kVtGetChatType));
    return fn != nullptr ? fn(msg) : 0;
}

[[nodiscard]] inline auto getMsgSeq(void* msg) noexcept -> std::int64_t {
    using Fn       = std::int64_t (*)(void*);
    auto* const fn = reinterpret_cast<Fn>(vtableSlot(msg, Sig::kVtGetMsgSeq));
    return fn != nullptr ? fn(msg) : 0;
}

[[nodiscard]] inline auto getMsgType(void* msg) noexcept -> std::uint8_t {
    using Fn       = std::uint8_t (*)(void*);
    auto* const fn = reinterpret_cast<Fn>(vtableSlot(msg, Sig::kVtGetMsgType));
    return fn != nullptr ? fn(msg) : 0;
}

[[nodiscard]] inline auto getMsgTime(void* msg) noexcept -> std::int64_t {
    using Fn       = std::int64_t (*)(void*);
    auto* const fn = reinterpret_cast<Fn>(vtableSlot(msg, Sig::kVtGetMsgTime));
    return fn != nullptr ? fn(msg) : 0;
}

[[nodiscard]] inline auto getSubMsgType(void* msg) noexcept -> std::int64_t {
    using Fn       = std::int64_t (*)(void*);
    auto* const fn = reinterpret_cast<Fn>(vtableSlot(msg, Sig::kVtGetSubMsgType));
    return fn != nullptr ? fn(msg) : 0;
}

[[nodiscard]] inline auto
callRecordStringGetter(void* msg, const std::size_t vtByteOffset, const StringReleaseHooks& hooks) -> std::string {
    if (!hooks.ready()) {
        return {};
    }
    void* const slot = vtableSlot(msg, vtByteOffset);
    if (slot == nullptr) {
        return {};
    }

#if defined(CloverNT_SYSTEM_WINDOWS)
    using Fn = RawNtString* (*)(void* self, RawNtString* out);
    RawNtString tmp{};
    reinterpret_cast<Fn>(slot)(msg, &tmp);
#else
    using Fn        = RawNtString (*)(void* self);
    RawNtString tmp = reinterpret_cast<Fn>(slot)(msg);
#endif

    std::string result = decodeNtString(&tmp);
    releaseNtString(tmp, hooks);
    return result;
}

[[nodiscard]] inline auto getSenderUid(void* msg, const StringReleaseHooks& hooks) -> std::string {
    return callRecordStringGetter(msg, Sig::kVtGetSenderUid, hooks);
}

[[nodiscard]] inline auto getPeerUid(void* msg, const StringReleaseHooks& hooks) -> std::string {
    return callRecordStringGetter(msg, Sig::kVtGetPeerUid, hooks);
}

}
