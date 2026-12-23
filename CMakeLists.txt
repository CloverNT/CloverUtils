cmake_minimum_required(VERSION 4.0)

if (NOT DEFINED CMAKE_CONFIGURATION_TYPES AND NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif ()

project(CloverUtilsCore LANGUAGES C CXX)

if (NOT CMAKE_CXX_COMPILER_ID MATCHES "Clang")
    message(FATAL_ERROR "CloverUtilsCore must be compiled with Clang (clang-cl on Windows, clang++ on Linux/macOS) to match CloverNT's C++ ABI. Current compiler: ${CMAKE_CXX_COMPILER_ID}")
endif ()

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_CXX_SCAN_FOR_MODULES OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

set(CLOVERUTILS_DIST_DIR "${CMAKE_CURRENT_SOURCE_DIR}/dist/CloverUtils" CACHE PATH "Output MixedPlugin package directory")

include(FetchContent)
set(CLOVER_RUNTIME_MODE "desktop" CACHE STRING "" FORCE)
set(CLOVERNT_GENERATE_DTS OFF CACHE BOOL "" FORCE)
set(CLOVERNT_BUILD_TESTS OFF CACHE BOOL "" FORCE)
FetchContent_Declare(CloverCore
        GIT_REPOSITORY https://github.com/CloverNT/CloverCore.git
        GIT_TAG main
        GIT_SHALLOW TRUE
        EXCLUDE_FROM_ALL)
FetchContent_MakeAvailable(CloverCore)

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
target_include_directories(${PROJECT_NAME} SYSTEM PRIVATE
        $<TARGET_PROPERTY:CloverNT::Runtime,INTERFACE_INCLUDE_DIRECTORIES>)

target_link_libraries(${PROJECT_NAME} PRIVATE
        CloverNT::CompileOptions
        CloverNT::Libcxx)
target_compile_options(${PROJECT_NAME} PRIVATE -Wno-deprecated-declarations)

if (WIN32)
    target_compile_definitions(${PROJECT_NAME} PRIVATE UNICODE _UNICODE _CRT_SECURE_NO_WARNINGS)
    target_link_libraries(${PROJECT_NAME} PRIVATE CloverNT::Core)
elseif (APPLE)
    set_target_properties(${PROJECT_NAME} PROPERTIES
            BUILD_RPATH "@loader_path"
            INSTALL_RPATH "@loader_path")
    target_link_options(${PROJECT_NAME} PRIVATE
            "LINKER:-undefined,dynamic_lookup"
            $<$<NOT:$<CONFIG:Debug>>:LINKER:-dead_strip>)
else ()
    target_link_options(${PROJECT_NAME} PRIVATE "LINKER:--exclude-libs,ALL")
endif ()

add_custom_command(TARGET ${PROJECT_NAME} POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory "${CLOVERUTILS_DIST_DIR}/bin"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different "$<TARGET_FILE:${PROJECT_NAME}>" "${CLOVERUTILS_DIST_DIR}/bin/"
        COMMENT "Staging $<TARGET_FILE_NAME:${PROJECT_NAME}> -> ${CLOVERUTILS_DIST_DIR}/bin/"
        VERBATIM)
