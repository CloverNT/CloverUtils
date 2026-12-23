#include "FallbackResolver.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>

namespace CloverUtils::Core::Fallback {
namespace {

    using CloverNT::Memory::Address;
    using CloverNT::Memory::Module;

    [[nodiscard]] auto findExactCString(const Address          secBase,
                                        const std::size_t      secSize,
                                        const std::string_view needle) noexcept -> Address {
        if (secBase == 0 || secSize <= needle.size()) {
            return 0;
        }
        const auto* const bytes = reinterpret_cast<const unsigned char*>(secBase);
        const std::size_t limit = secSize - needle.size();
        for (std::size_t i = 0; i < limit; ++i) {
            if (bytes[i + needle.size()] != 0) {
                continue;
            }
            if (i > 0 && bytes[i - 1] != 0) {
                continue;
            }
            if (std::memcmp(bytes + i, needle.data(), needle.size()) == 0) {
                return secBase + i;
            }
        }
        return 0;
    }

#if defined(CloverNT_ARCH_X64)
    [[nodiscard]] auto findCodeXrefs(const Address textBase, const std::size_t textSize, const Address targetAddr)
            -> std::vector<Address> {
        std::vector<Address> hits;
        if (textBase == 0 || textSize < 7) {
            return hits;
        }
        const auto* const code  = reinterpret_cast<const std::uint8_t*>(textBase);
        const std::size_t limit = textSize - 7;
        for (std::size_t i = 0; i <= limit; ++i) {
            if ((code[i] == 0x48U || code[i] == 0x4CU) && code[i + 1] == 0x8DU && (code[i + 2] & 0xC7U) == 0x05U) {
                std::int32_t disp = 0;
                std::memcpy(&disp, code + i + 3, sizeof(disp));
                const Address insnAddr = textBase + i;
                const Address resolved = static_cast<Address>(static_cast<std::intptr_t>(insnAddr + 7) + disp);
                if (resolved == targetAddr) {
                    hits.push_back(insnAddr);
                }
            }
        }
        return hits;
    }
#elif defined(CloverNT_ARCH_ARM64)
    [[nodiscard]] auto findCodeXrefs(const Address textBase, const std::size_t textSize, const Address targetAddr)
            -> std::vector<Address> {
        std::vector<Address> hits;
        if (textBase == 0 || textSize < 8) {
            return hits;
        }
        const Address       targetPage = targetAddr & ~static_cast<Address>(0xFFFU);
        const std::uint32_t targetLo   = static_cast<std::uint32_t>(targetAddr & 0xFFFU);

        const auto* const words = reinterpret_cast<const std::uint32_t*>(textBase);
        const std::size_t count = textSize / sizeof(std::uint32_t);
        for (std::size_t i = 0; i + 1 < count; ++i) {
            const std::uint32_t w = words[i];
            if ((w & 0x9F000000U) != 0x90000000U) {
                continue;
            }
            std::int32_t imm = static_cast<std::int32_t>((((w >> 5U) & 0x7FFFFU) << 2U) | ((w >> 29U) & 3U));
            if ((imm & (1 << 20)) != 0) {
                imm -= (1 << 21);
            }
            const Address pc   = textBase + i * sizeof(std::uint32_t);
            const Address page = static_cast<Address>(static_cast<std::intptr_t>(pc & ~static_cast<Address>(0xFFFU)) +
                                                      (static_cast<std::intptr_t>(imm) << 12));
            if (page != targetPage) {
                continue;
            }
            const std::uint32_t rd   = w & 0x1FU;
            const std::size_t   stop = std::min<std::size_t>(i + 6, count);
            for (std::size_t j = i + 1; j < stop; ++j) {
                const std::uint32_t w2 = words[j];
                if ((w2 & 0xFFC00000U) == 0x91000000U && ((w2 >> 5U) & 0x1FU) == rd) {
                    if (((w2 >> 10U) & 0xFFFU) == targetLo) {
                        hits.push_back(pc);
                        break;
                    }
                }
            }
        }
        return hits;
    }
#endif

    struct FuncBounds {
        Address begin{};
        Address end{};
    };

#if defined(CloverNT_SYSTEM_WINDOWS)
    [[nodiscard]] auto parseUnwindFunctions(const Module& module) -> std::vector<FuncBounds> {
        std::vector<FuncBounds> funcs;
        const auto              pdataSec = module.findSection(".pdata");
        if (!pdataSec) {
            return funcs;
        }
        const auto [pdataBase, pdataSize] = *pdataSec;
        const Address modBase             = module.base();
        const Address modEnd              = modBase + module.size();

    #if defined(CloverNT_ARCH_X64)
        struct RuntimeFunctionX64 {
            std::uint32_t beginRva;
            std::uint32_t endRva;
            std::uint32_t unwindRva;
        };
        const std::size_t count = pdataSize / sizeof(RuntimeFunctionX64);
        funcs.reserve(count);
        const auto* const entries = reinterpret_cast<const RuntimeFunctionX64*>(pdataBase);
        for (std::size_t i = 0; i < count; ++i) {
            if (entries[i].beginRva == 0 && entries[i].endRva == 0) {
                break;
            }
            if (entries[i].endRva > entries[i].beginRva) {
                funcs.push_back({.begin = modBase + entries[i].beginRva, .end = modBase + entries[i].endRva});
            }
        }
    #elif defined(CloverNT_ARCH_ARM64)
        struct RuntimeFunctionArm64 {
            std::uint32_t beginRva;
            std::uint32_t unwindData;
        };
        const std::size_t count = pdataSize / sizeof(RuntimeFunctionArm64);
        funcs.reserve(count);
        const auto* const entries = reinterpret_cast<const RuntimeFunctionArm64*>(pdataBase);
        for (std::size_t i = 0; i < count; ++i) {
            const auto [bRva, uData] = entries[i];
            if (bRva == 0 && uData == 0) {
                break;
            }
            std::uint32_t lenBytes = 0;
            if ((uData & 3U) != 0U) {
                lenBytes = ((uData >> 2U) & 0x7FFU) * 4U;
            } else {
                const Address xdataAddr = modBase + uData;
                if (xdataAddr + sizeof(std::uint32_t) <= modEnd) {
                    std::uint32_t xhdr = 0;
                    std::memcpy(&xhdr, reinterpret_cast<const void*>(xdataAddr), sizeof(xhdr));
                    lenBytes = (xhdr & 0x3FFFFU) * 4U;
                }
            }
            if (lenBytes > 0) {
                funcs.push_back({.begin = modBase + bRva, .end = modBase + bRva + lenBytes});
            }
        }
        std::ranges::sort(funcs, {}, &FuncBounds::begin);
    #endif
        (void) modEnd;
        return funcs;
    }
#elif defined(CloverNT_SYSTEM_LINUX)
    [[nodiscard]] auto parseUnwindFunctions(const Module& module) -> std::vector<FuncBounds> {
        std::vector<FuncBounds> funcs;
        const auto              ehSec = module.findSection(".eh_frame_hdr");
        if (!ehSec) {
            return funcs;
        }
        const auto [ehBase, ehSize] = *ehSec;
        if (ehSize < 12) {
            return funcs;
        }
        const auto* const hdr = reinterpret_cast<const std::uint8_t*>(ehBase);
        if (hdr[2] != 0x03U || hdr[3] != 0x3BU) {
            return funcs;
        }
        std::uint32_t fdeCount = 0;
        std::memcpy(&fdeCount, hdr + 8, sizeof(fdeCount));
        const std::size_t maxEntries = (ehSize - 12) / 8;
        const std::size_t count      = std::min<std::size_t>(fdeCount, maxEntries);

        std::vector<Address> starts;
        starts.reserve(count);
        for (std::size_t i = 0; i < count; ++i) {
            std::int32_t initRel = 0;
            std::memcpy(&initRel, hdr + 12 + i * 8, sizeof(initRel));
            starts.push_back(static_cast<Address>(static_cast<std::intptr_t>(ehBase) + initRel));
        }
        std::ranges::sort(starts);
        funcs.reserve(starts.size());
        for (std::size_t i = 0; i < starts.size(); ++i) {
            const Address next = (i + 1 < starts.size()) ? starts[i + 1] : (starts[i] + 0x4000U);
            if (next > starts[i]) {
                funcs.push_back({.begin = starts[i], .end = next});
            }
        }
        return funcs;
    }
#elif defined(CloverNT_SYSTEM_MACOS)
    [[nodiscard]] auto parseUnwindFunctions(const Module& module) -> std::vector<FuncBounds> {
        std::vector<FuncBounds> funcs;
        const auto              unwindSec = module.findSection("__TEXT,__unwind_info");
        if (!unwindSec) {
            return funcs;
        }
        const auto [uBase, uSize] = *unwindSec;
        if (uSize < 28) {
            return funcs;
        }
        const auto* const raw = reinterpret_cast<const std::uint8_t*>(uBase);

        std::uint32_t version = 0;
        std::uint32_t idxOff  = 0;
        std::uint32_t idxCnt  = 0;
        std::memcpy(&version, raw, sizeof(version));
        std::memcpy(&idxOff, raw + 20, sizeof(idxOff));
        std::memcpy(&idxCnt, raw + 24, sizeof(idxCnt));
        if (version != 1U || idxCnt < 2U) {
            return funcs;
        }
        const std::size_t idxBytes = static_cast<std::size_t>(idxCnt) * 12U;
        if (idxOff > uSize || idxBytes > uSize - idxOff) {
            return funcs;
        }

        const Address        modBase = module.base();
        std::vector<Address> starts;
        starts.reserve(static_cast<std::size_t>(idxCnt) * 64U);

        for (std::uint32_t i = 0; i + 1 < idxCnt; ++i) {
            const std::size_t entryOff = static_cast<std::size_t>(idxOff) + static_cast<std::size_t>(i) * 12U;
            std::uint32_t     fnOff    = 0;
            std::uint32_t     pageOff  = 0;
            std::memcpy(&fnOff, raw + entryOff, sizeof(fnOff));
            std::memcpy(&pageOff, raw + entryOff + 4, sizeof(pageOff));
            if (pageOff == 0U || pageOff > uSize || uSize - pageOff < 8U) {
                continue;
            }
            const std::uint8_t* const page = raw + pageOff;
            std::uint32_t             kind = 0;
            std::memcpy(&kind, page, sizeof(kind));

            std::uint16_t eOff = 0;
            std::uint16_t eCnt = 0;
            std::memcpy(&eOff, page + 4, sizeof(eOff));
            std::memcpy(&eCnt, page + 6, sizeof(eCnt));

            if (kind == 2U) {
                const std::size_t need = static_cast<std::size_t>(eOff) + static_cast<std::size_t>(eCnt) * 8U;
                if (need > uSize - pageOff) {
                    continue;
                }
                for (std::uint16_t j = 0; j < eCnt; ++j) {
                    std::uint32_t fOff = 0;
                    std::memcpy(&fOff, page + eOff + static_cast<std::size_t>(j) * 8U, sizeof(fOff));
                    starts.push_back(modBase + fOff);
                }
            } else if (kind == 3U) {
                const std::size_t need = static_cast<std::size_t>(eOff) + static_cast<std::size_t>(eCnt) * 4U;
                if (need > uSize - pageOff) {
                    continue;
                }
                for (std::uint16_t j = 0; j < eCnt; ++j) {
                    std::uint32_t packed = 0;
                    std::memcpy(&packed, page + eOff + static_cast<std::size_t>(j) * 4U, sizeof(packed));
                    starts.push_back(modBase + fnOff + (packed & 0x00FFFFFFU));
                }
            }
        }

        if (starts.empty()) {
            return funcs;
        }

        std::uint32_t sentinelOff = 0;
        std::memcpy(&sentinelOff, raw + idxOff + static_cast<std::size_t>(idxCnt - 1U) * 12U, sizeof(sentinelOff));
        const Address sentinelEnd = modBase + sentinelOff;

        std::ranges::sort(starts);
        const auto dup = std::ranges::unique(starts);
        starts.erase(dup.begin(), dup.end());

        funcs.reserve(starts.size());
        for (std::size_t i = 0; i < starts.size(); ++i) {
            const Address next = (i + 1 < starts.size())
                                         ? starts[i + 1]
                                         : (sentinelEnd > starts[i] ? sentinelEnd : starts[i] + 0x4000U);
            if (next > starts[i]) {
                funcs.push_back({.begin = starts[i], .end = next});
            }
        }
        return funcs;
    }
#endif

}

auto resolveByStringXref(const Module& module, const std::string_view functionNameAnchor) noexcept -> Address {
    try {
#if defined(CloverNT_SYSTEM_WINDOWS)
        const auto roSec = module.findSection(".rdata");
#elif defined(CloverNT_SYSTEM_MACOS)
        const auto roSec = module.findSection("__TEXT,__cstring");
#else
        const auto roSec = module.findSection(".rodata");
#endif
        const auto textSec = module.findSection(".text");
        if (!roSec || !textSec) {
            return 0;
        }

        const Address strAddr = findExactCString(roSec->first, roSec->second, functionNameAnchor);
        if (strAddr == 0) {
            return 0;
        }

        const auto xrefs = findCodeXrefs(textSec->first, textSec->second, strAddr);
        if (xrefs.empty()) {
            return 0;
        }

        const auto funcs = parseUnwindFunctions(module);
        if (funcs.empty()) {
            return 0;
        }

        Address matchedBegin = 0;
        for (const Address xr: xrefs) {
            auto it = std::ranges::upper_bound(funcs, xr, {}, &FuncBounds::begin);
            if (it == funcs.begin()) {
                return 0;
            }
            --it;
            if (xr < it->begin || xr >= it->end) {
                return 0;
            }
            if (matchedBegin == 0) {
                matchedBegin = it->begin;
            } else if (matchedBegin != it->begin) {
                return 0;
            }
        }
        return matchedBegin;
    } catch (...) {
        return 0;
    }
}

}
