cmake_minimum_required(VERSION 3.24)
project(bo_native_hpc VERSION 1.0.0 LANGUAGES CXX)

option(BO_BUILD_PYTHON "构建 BO CNC Studio Python 扩展" OFF)
option(BO_ENABLE_CUDA "构建 CUDA 常驻材料后端" OFF)
option(BO_CUDA_RESOURCE_REPORT "输出 CUDA ptxas 静态资源数据" OFF)
include(CTest)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_compile_options($<$<COMPILE_LANG_AND_ID:CXX,MSVC>:/utf-8>)
add_library(bo_stock STATIC src/stock.cpp src/fixed_axis_sweep.cpp src/dmu75_sweep.cpp)
target_include_directories(bo_stock PUBLIC include)
set_target_properties(bo_stock PROPERTIES POSITION_INDEPENDENT_CODE ON)

# CPU 参照应保留 JS 和现有 CUDA 覆盖内核的独立乘加舍入。
if(MSVC)
    target_compile_options(bo_stock PRIVATE $<$<COMPILE_LANGUAGE:CXX>:/fp:strict>)
elseif(CMAKE_CXX_COMPILER_ID MATCHES "^(GNU|Clang|AppleClang)$")
    target_compile_options(bo_stock PRIVATE $<$<COMPILE_LANGUAGE:CXX>:-ffp-contract=off>)
endif()

if(BO_ENABLE_CUDA)
    enable_language(CUDA)
    find_package(CUDAToolkit 12.6 REQUIRED)
    target_sources(bo_stock PRIVATE cuda/resident_stock.cu)
    target_include_directories(bo_stock PRIVATE src)
    target_compile_definitions(bo_stock PRIVATE BO_ENABLE_CUDA)
    set_target_properties(bo_stock PROPERTIES
        CUDA_STANDARD 20
        CUDA_STANDARD_REQUIRED ON
        CUDA_EXTENSIONS OFF
        CUDA_RUNTIME_LIBRARY Static
    )
    target_compile_options(bo_stock PRIVATE $<$<COMPILE_LANGUAGE:CUDA>:--fmad=false;--expt-relaxed-constexpr>)
    if(BO_CUDA_RESOURCE_REPORT)
        target_compile_options(bo_stock PRIVATE $<$<COMPILE_LANGUAGE:CUDA>:--ptxas-options=-v>)
    endif()
    if(MSVC)
        target_compile_options(bo_stock PRIVATE $<$<COMPILE_LANGUAGE:CUDA>:-Xcompiler=/utf-8>)
    endif()
    target_link_libraries(bo_stock PRIVATE CUDA::cudart_static)
endif()

add_executable(bo_replay cli/replay.cpp)
target_link_libraries(bo_replay PRIVATE bo_stock)

if(BUILD_TESTING)
    add_executable(bo_fixed_axis_test tests/fixed_axis_sweep_test.cpp)
    target_link_libraries(bo_fixed_axis_test PRIVATE bo_stock)
    add_test(NAME fixed_axis_points_cpu COMMAND bo_fixed_axis_test)
    add_executable(bo_stock_test tests/stock_test.cpp)
    target_link_libraries(bo_stock_test PRIVATE bo_stock)
    add_test(NAME stock_transactions COMMAND bo_stock_test)
    if(BO_ENABLE_CUDA)
        add_executable(bo_fixed_axis_cuda_test tests/fixed_axis_sweep_test.cpp cuda/fixed_axis_queries.cu)
        target_compile_definitions(bo_fixed_axis_cuda_test PRIVATE BO_FIXED_AXIS_TEST_CUDA)
        set_target_properties(bo_fixed_axis_cuda_test PROPERTIES
            CUDA_STANDARD 20
            CUDA_STANDARD_REQUIRED ON
            CUDA_EXTENSIONS OFF
            CUDA_RUNTIME_LIBRARY Static
        )
        target_compile_options(bo_fixed_axis_cuda_test PRIVATE
            $<$<COMPILE_LANGUAGE:CUDA>:--fmad=false;--expt-relaxed-constexpr>
            $<$<AND:$<COMPILE_LANGUAGE:CUDA>,$<CXX_COMPILER_ID:MSVC>>:-Xcompiler=/utf-8>
        )
        target_link_libraries(bo_fixed_axis_cuda_test PRIVATE bo_stock CUDA::cudart_static)
        add_test(NAME fixed_axis_points_cuda COMMAND bo_fixed_axis_cuda_test)
        add_test(NAME stock_transactions_cuda COMMAND bo_stock_test --cuda)
        add_test(NAME stock_transactions_cuda_block COMMAND bo_stock_test --cuda-block)
    endif()
endif()

if(BO_BUILD_PYTHON)
    find_package(Python 3.10 REQUIRED COMPONENTS Interpreter Development.Module)
    set(PYBIND11_FINDPYTHON ON)
    find_package(pybind11 2.13.6 EXACT CONFIG REQUIRED)
    pybind11_add_module(bo_native_hpc bindings/pybind.cpp)
    target_link_libraries(bo_native_hpc PRIVATE bo_stock)
endif()
