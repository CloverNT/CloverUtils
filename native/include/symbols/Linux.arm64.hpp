#pragma once

#include <CloverNT/API/Memory/Memory.hpp>

namespace CloverUtils::Core::Sig {

using CloverNT::Memory::SignatureView;
using namespace CloverNT::Memory::literals;

inline constexpr SignatureView kSigReplaceToRecallMsg =
        "FF ?? ?? D1 FD 7B ?? A9 FC 6F ?? A9 FA 67 ?? A9 F8 5F ?? A9 F6 57 ?? A9 F4 4F ?? A9 "
        "FD ?? ?? 91 29 00 40 F9 ?? ?? 00 B4 "
        "F3 03 00 AA A8 83 00 D1 E0 03 09 AA F5 03 05 2A F6 03 04 AA F4 03 01 AA"_sigv;

inline constexpr SignatureView kSigReplaceToTracelessRecall =
        "FF ?? ?? D1 FD 7B ?? A9 FC ?? 00 F9 FA 67 ?? A9 F8 5F ?? A9 F6 57 ?? A9 F4 4F ?? A9 "
        "FD ?? ?? 91 28 00 40 F9 ?? ?? 00 B4 "
        "F3 03 02 AA 49 04 43 39 ?? ?? 00 34 09 01 40 F9 F5 03 00 AA E0 03 08 AA"_sigv;

inline constexpr SignatureView kSigNtStringDtor = {};

} // namespace CloverUtils::Core::Sig
