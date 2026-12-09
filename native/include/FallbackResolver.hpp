#pragma once

#include <string_view>

#include <CloverNT/API/Memory/Memory.hpp>

namespace CloverUtils::Core::Fallback {

[[nodiscard]] auto resolveByStringXref(const CloverNT::Memory::Module& module,
                                       std::string_view functionNameAnchor) noexcept -> CloverNT::Memory::Address;

} // namespace CloverUtils::Core::Fallback
