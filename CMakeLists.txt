cmake_minimum_required(VERSION 3.28)

if (NOT DEFINED CMAKE_CONFIGURATION_TYPES AND NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif ()

project(CloverUtilsCore LANGUAGES C CXX)

if (NOT CMAKE_CXX_COMPILER_ID MATCHES "Clang")
    message(FATAL_ERROR "CloverUtilsCore must be compiled with Clang (clang-cl on Windows, clang++ on Linux) to match CloverNT's libc++ (__Cr) ABI. Current compiler: ${CMAKE_CXX_COMPILER_ID}")
endif ()

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_CXX_SCAN_FOR_MODULES OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

set(CLOVERCORE_SOURCE_DIR "" CACHE PATH "Optional local CloverCore source directory")
set(CLOVERCORE_BUILD_DIR "" CACHE PATH "Optional prebuilt CloverCore build directory (required on Windows when using CLOVERCORE_SOURCE_DIR)")
set(CLOVERLOADER_SDK_DIR "" CACHE PATH "Optional CloverLoader SDK / include prefix when using CLOVERCORE_SOURCE_DIR")
set(CLOVERUTILS_DIST_DIR "${CMAKE_CURRENT_SOURCE_DIR}/dist/CloverUtils" CACHE PATH "Output MixedPlugin package directory")

if (CLOVERCORE_SOURCE_DIR)
    if (NOT EXISTS "${CLOVERCORE_SOURCE_DIR}/include/CloverNT/API/Logger.hpp")
        message(FATAL_ERROR "CloverCore headers not found at ${CLOVERCORE_SOURCE_DIR}/include")
    endif ()
    set(clovercore_SOURCE_DIR "${CLOVERCORE_SOURCE_DIR}")

    if (CLOVERLOADER_SDK_DIR AND EXISTS "${CLOVERLOADER_SDK_DIR}/include/CloverNT/Runtime/Nt.h")
        set(_cu_loader_inc "${CLOVERLOADER_SDK_DIR}/include")
    elseif (EXISTS "${CLOVERCORE_SOURCE_DIR}/../CloverLoader/include/CloverNT/Runtime/Nt.h")
        set(_cu_loader_inc "${CLOVERCORE_SOURCE_DIR}/../CloverLoader/include")
    else ()
        message(FATAL_ERROR "CLOVERLOADER_SDK_DIR must point to a prefix containing include/CloverNT/Runtime/Nt.h when using CLOVERCORE_SOURCE_DIR")
    endif ()

    if (WIN32)
        if (NOT CLOVERCORE_BUILD_DIR)
            message(FATAL_ERROR "CLOVERCORE_BUILD_DIR must be specified on Windows when CLOVERCORE_SOURCE_DIR is set")
        endif ()
        find_library(CU_CLOVERCORE_LIB
                NAMES CloverCore
                PATHS
                "${CLOVERCORE_BUILD_DIR}"
                "${CLOVERCORE_BUILD_DIR}/Release"
                "${CLOVERCORE_BUILD_DIR}/Debug"
                NO_DEFAULT_PATH)
        if (NOT CU_CLOVERCORE_LIB)
            message(FATAL_ERROR "CloverCore.lib not found under ${CLOVERCORE_BUILD_DIR}")
        endif ()
        add_library(CloverCore SHARED IMPORTED)
        set_target_properties(CloverCore PROPERTIES
                IMPORTED_IMPLIB "${CU_CLOVERCORE_LIB}"
                INTERFACE_INCLUDE_DIRECTORIES "${CLOVERCORE_SOURCE_DIR}/include;${_cu_loader_inc}")
    endif ()
else ()
    include(FetchContent)
    set(CLOVERNT_GENERATE_DTS OFF CACHE BOOL "" FORCE)
    set(CLOVERNT_BUILD_TESTS OFF CACHE BOOL "" FORCE)
    FetchContent_Declare(CloverCore
            GIT_REPOSITORY https://github.com/CloverNT/CloverCore.git
            GIT_TAG main
            GIT_SHALLOW TRUE
            EXCLUDE_FROM_ALL)
    FetchContent_MakeAvailable(CloverCore)
endif ()

add_library(${PROJECT_NAME} SHARED
        native/src/Plugin.cpp
        native/src/FallbackResolver.cpp)

set_target_properties(${PROJECT_NAME} PROPERTIES
        PREFIX ""
        C_VISIBILITY_PRESET hidden
        CXX_VISIBILITY_PRESET hidden
        VISIBILITY_INLINES_HIDDEN ON
        BUILD_WITH_INSTALL_RPATH ON)

target_include_directories(${PROJECT_NAME} PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/native/include"
        "${clovercore_SOURCE_DIR}/include")
if (_cu_loader_inc)
    target_include_directories(${PROJECT_NAME} SYSTEM PRIVATE "${_cu_loader_inc}")
elseif (TARGET CloverNT::Runtime)
    target_include_directories(${PROJECT_NAME} SYSTEM PRIVATE
            $<TARGET_PROPERTY:CloverNT::Runtime,INTERFACE_INCLUDE_DIRECTORIES>)
endif ()

if (WIN32)
    set(CU_SYSTEM_MACRO CloverNT_SYSTEM_WINDOWS)
else ()
    set(CU_SYSTEM_MACRO CloverNT_SYSTEM_LINUX)
endif ()

if (MSVC AND CMAKE_GENERATOR_PLATFORM)
    set(_cu_arch_raw "${CMAKE_GENERATOR_PLATFORM}")
elseif (CMAKE_SYSTEM_PROCESSOR)
    set(_cu_arch_raw "${CMAKE_SYSTEM_PROCESSOR}")
else ()
    set(_cu_arch_raw "${CMAKE_HOST_SYSTEM_PROCESSOR}")
endif ()
string(TOLOWER "${_cu_arch_raw}" _cu_arch_lower)
if (_cu_arch_lower MATCHES "arm64|aarch64")
    set(CU_ARCH_MACRO CloverNT_ARCH_ARM64)
else ()
    set(CU_ARCH_MACRO CloverNT_ARCH_X64)
endif ()

target_compile_definitions(${PROJECT_NAME} PRIVATE ${CU_SYSTEM_MACRO} ${CU_ARCH_MACRO})

if (WIN32)
    target_compile_definitions(${PROJECT_NAME} PRIVATE
            WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE _CRT_SECURE_NO_WARNINGS)
    if (CMAKE_CXX_COMPILER_FRONTEND_VARIANT STREQUAL "MSVC")
        target_compile_options(${PROJECT_NAME} PRIVATE
                /EHsc /utf-8 /Zc:__cplusplus -Wno-deprecated-declarations)
    else ()
        target_compile_options(${PROJECT_NAME} PRIVATE -Wno-deprecated-declarations)
    endif ()
    target_link_libraries(${PROJECT_NAME} PRIVATE CloverCore)
else ()
    target_compile_options(${PROJECT_NAME} PRIVATE -Wno-deprecated-declarations)
    target_link_options(${PROJECT_NAME} PRIVATE "LINKER:--exclude-libs,ALL")
endif ()

set(LIBCXX_GITHUB_REPO "CloverNT/libcxx-build")
set(LIBCXX_ABI_NAMESPACE "__Cr")
include("${clovercore_SOURCE_DIR}/cmake/Libc++.cmake")

if (WIN32 AND CMAKE_CXX_COMPILER_FRONTEND_VARIANT STREQUAL "MSVC"
        AND NOT EXISTS "${LIBCXX_ROOT}/include/c++/v1/generator")
    file(WRITE "${CMAKE_BINARY_DIR}/_libcxx_guard/generator" "// stub\n")
    target_include_directories(${PROJECT_NAME} SYSTEM PRIVATE "${CMAKE_BINARY_DIR}/_libcxx_guard")
endif ()

target_use_libcxx(${PROJECT_NAME})

add_custom_command(TARGET ${PROJECT_NAME} POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory "${CLOVERUTILS_DIST_DIR}/bin"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different "$<TARGET_FILE:${PROJECT_NAME}>" "${CLOVERUTILS_DIST_DIR}/bin/"
        COMMENT "Staging $<TARGET_FILE_NAME:${PROJECT_NAME}> -> ${CLOVERUTILS_DIST_DIR}/bin/"
        VERBATIM)
