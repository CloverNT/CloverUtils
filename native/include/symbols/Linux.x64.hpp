#pragma once

#include <CloverNT/API/Memory/Memory.hpp>

namespace CloverUtils::Core::Sig {

using CloverNT::Memory::SignatureView;
using namespace CloverNT::Memory::literals;

inline constexpr SignatureView kSigReplaceToRecallMsg = "55 41 57 41 56 41 55 41 54 53 "
                                                        "48 81 EC A8 01 00 00 "
                                                        "?? ?? ?? ?? ?? ?? 00 "
                                                        "?? 89 ?? 24 ?? 00 00 00 "
                                                        "48 89 ?? 24 ?? ?? ?? ?? ?? ?? ?? ?? ?? 48"_sigv;

inline constexpr SignatureView kSigReplaceToTracelessRecall = "55 41 57 41 56 41 55 41 54 53 "
                                                              "48 81 EC ?? ?? 00 00 "
                                                              "48 89 FB 48 8B 3E 48 85 FF "
                                                              "0F 84 ?? ?? 00 00 "
                                                              "49 89 D6 80 BA C1 00 00 00 00 "
                                                              "0F 84 ?? ?? 00 00 "
                                                              "49 89 F5 48 8B 07 FF 50 28 3C 01"_sigv;

inline constexpr SignatureView kSigNtStringDtor = {};

} // namespace CloverUtils::Core::Sig
