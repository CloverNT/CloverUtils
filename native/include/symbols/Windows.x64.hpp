#pragma once

#include <CloverNT/API/Memory/Memory.hpp>

namespace CloverUtils::Core::Sig {

using CloverNT::Memory::SignatureView;
using namespace CloverNT::Memory::literals;

inline constexpr SignatureView kSigReplaceToRecallMsg = "55 41 57 41 56 41 55 41 54 56 57 53 "
                                                        "48 81 EC ?? ?? 00 00 "
                                                        "48 8D AC 24 80 00 00 00 "
                                                        "48 C7 85 ?? ?? 00 00 FE FF FF FF "
                                                        "48 89 CF 48 8B 0A 48 85 C9 "
                                                        "0F 84 ?? ?? 00 00 "
                                                        "44 89 CB 4D 89 C4"_sigv;

inline constexpr SignatureView kSigReplaceToTracelessRecall = "55 41 57 41 56 41 55 41 54 56 57 53 "
                                                              "48 81 EC ?? ?? 00 00 "
                                                              "48 8D AC 24 80 00 00 00 "
                                                              "48 C7 85 ?? ?? 00 00 FE FF FF FF "
                                                              "48 89 CE 48 89 95 ?? ?? 00 00 "
                                                              "48 8B 0A 48 85 C9 "
                                                              "0F 84 ?? ?? 00 00 "
                                                              "4C 89 C3 41 80 B8 C1 00 00 00 00"_sigv;

inline constexpr SignatureView kSigNtStringDtor = "F6 01 01 75 01 C3 48 8B 49 10 E9"_sigv;

} // namespace CloverUtils::Core::Sig
