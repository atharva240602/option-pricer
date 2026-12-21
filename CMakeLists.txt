cmake_minimum_required(VERSION 3.20)
project(option_pricer VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

option(PRICER_BUILD_TESTS "Build the GoogleTest suite" ON)
option(PRICER_NATIVE_ARCH "Optimise for the build machine's CPU (-march=native)" OFF)

# ---- core library -----------------------------------------------------------
add_library(pricer
  src/black_scholes.cpp
  src/monte_carlo.cpp
  src/binomial.cpp
  src/market.cpp)
target_include_directories(pricer PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
if(MSVC)
  target_compile_options(pricer PRIVATE /W4)
else()
  target_compile_options(pricer PRIVATE -Wall -Wextra -Wpedantic)
  if(PRICER_NATIVE_ARCH)
    target_compile_options(pricer PRIVATE -march=native)
  endif()
endif()

# ---- WebAssembly module (configure with emcmake) -----------------------------
if(EMSCRIPTEN)
  add_executable(pricer_wasm wasm/bindings.cpp)
  target_link_libraries(pricer_wasm PRIVATE pricer)
  target_compile_options(pricer PRIVATE -fwasm-exceptions)
  target_compile_options(pricer_wasm PRIVATE -fwasm-exceptions)
  target_link_options(pricer_wasm PRIVATE
    -lembind
    -fwasm-exceptions
    -sMODULARIZE=1
    -sEXPORT_ES6=1
    -sEXPORT_NAME=createPricer
    -sENVIRONMENT=web,worker
    -sALLOW_MEMORY_GROWTH=1
    -sFILESYSTEM=0)
  set_target_properties(pricer_wasm PROPERTIES
    OUTPUT_NAME pricer
    RUNTIME_OUTPUT_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/web/wasm)
  return()
endif()

find_package(Threads REQUIRED)
target_link_libraries(pricer PUBLIC Threads::Threads)

# ---- command-line tools -------------------------------------------------------
add_executable(pricer_cli apps/pricer_cli.cpp)
target_link_libraries(pricer_cli PRIVATE pricer)

add_executable(pricer_chain apps/chain_check.cpp)
target_link_libraries(pricer_chain PRIVATE pricer)

add_executable(pricer_bench bench/bench.cpp)
target_link_libraries(pricer_bench PRIVATE pricer)

# ---- tests --------------------------------------------------------------------
if(PRICER_BUILD_TESTS)
  include(FetchContent)
  FetchContent_Declare(googletest
    URL https://github.com/google/googletest/archive/refs/tags/v1.15.2.zip
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
  set(gtest_force_shared_crt ON CACHE BOOL "" FORCE)
  set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)
  FetchContent_MakeAvailable(googletest)

  enable_testing()
  add_executable(pricer_tests
    tests/test_black_scholes.cpp
    tests/test_monte_carlo.cpp
    tests/test_binomial.cpp
    tests/test_market.cpp)
  target_link_libraries(pricer_tests PRIVATE pricer GTest::gtest_main)
  include(GoogleTest)
  gtest_discover_tests(pricer_tests)
endif()
