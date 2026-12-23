#pragma once

#include <CloverNT/API/Memory/Memory.hpp>

namespace CloverUtils::Core::Sig {

using CloverNT::Memory::SignatureView;
using namespace CloverNT::Memory::literals;

inline constexpr SignatureView kSigReplaceToRecallMsg =
        "FF ?? ?? D1 FC 6F ?? A9 FA 67 ?? A9 F8 5F ?? A9 F6 57 ?? A9 F4 4F ?? A9 FD 7B ?? A9 "
        "FD ?? ?? 91 E0 ?? 00 F9 20 00 40 F9 ?? ?? 00 B4 "
        "F5 03 05 AA F6 03 04 AA F7 03 03 AA F8 03 02 AA F4 03 01 AA"_sigv;

inline constexpr SignatureView kSigReplaceToTracelessRecall =
        "FF ?? ?? D1 FC 6F ?? A9 FA 67 ?? A9 F8 5F ?? A9 F6 57 ?? A9 F4 4F ?? A9 FD 7B ?? A9 "
        "FD ?? ?? 91 F4 03 00 AA 20 00 40 F9 ?? ?? 00 B4 "
        "F5 03 02 AA 48 04 43 39 ?? ?? 00 34 F3 03 01 AA "
        "?? ?? ?? ?? 1F 04 00 71"_sigv;

inline constexpr SignatureView kSigNtStringDtor = {};

}
