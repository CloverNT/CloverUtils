#pragma once

#include <CloverNT/API/Memory/Memory.hpp>

namespace CloverUtils::Core::Sig {

using CloverNT::Memory::SignatureView;
using namespace CloverNT::Memory::literals;

inline constexpr SignatureView kSigReplaceToRecallMsg = "55 48 89 E5 41 57 41 56 41 55 41 54 53 "
                                                        "48 81 EC ?? ?? 00 00 "
                                                        "89 8D ?? ?? FF FF "
                                                        "48 89 95 ?? ?? FF FF "
                                                        "48 89 BD ?? ?? FF FF "
                                                        "48 89 75 ?? "
                                                        "48 8B 36 48 85 F6 "
                                                        "0F 84 ?? ?? 00 00 "
                                                        "45 89 CD 4C 89 C3"_sigv;

inline constexpr SignatureView kSigReplaceToTracelessRecall = "55 48 89 E5 41 57 41 56 41 55 41 54 53 "
                                                              "48 81 EC ?? ?? 00 00 "
                                                              "49 89 FE 48 8B 3E 48 85 FF "
                                                              "0F 84 ?? ?? 00 00 "
                                                              "49 89 D7 80 BA C1 00 00 00 00 "
                                                              "0F 84 ?? ?? 00 00 "
                                                              "48 89 F3 48 8B 07 FF 50 28 3C 01"_sigv;

inline constexpr SignatureView kSigNtStringDtor = {};

}
