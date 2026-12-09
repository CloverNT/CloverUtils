#pragma once

#include <CloverNT/API/Memory/Memory.hpp>

namespace CloverUtils::Core::Sig {

using CloverNT::Memory::SignatureView;
using namespace CloverNT::Memory::literals;

inline constexpr SignatureView kSigReplaceToRecallMsg =
        "F3 53 B9 A9 F5 5B 01 A9 F7 63 02 A9 F9 6B 03 A9 FB 73 04 A9 FD 7B 05 A9 "
        "FD 43 01 91 FF ?? ?? D1 26 00 80 92 F3 03 00 91 A6 03 01 F8 "
        "28 00 40 F9 ?? ?? 00 B4 F4 03 00 AA 61 ?? 00 F9 A1 C3 01 D1"_sigv;

inline constexpr SignatureView kSigReplaceToTracelessRecall =
        "F3 53 B9 A9 F5 5B 01 A9 F7 63 02 A9 F9 6B 03 A9 FB 73 04 A9 FD 7B 05 A9 "
        "FD 43 01 91 FF ?? ?? D1 23 00 80 92 F3 03 00 91 A3 03 01 F8 "
        "28 00 40 F9 61 ?? 00 F9 ?? ?? 00 B4 49 04 43 39 F5 03 02 AA"_sigv;

inline constexpr SignatureView kSigNtStringDtor = "08 00 40 39 48 00 00 37 C0 03 5F D6 00 08 40 F9"_sigv;

} // namespace CloverUtils::Core::Sig
