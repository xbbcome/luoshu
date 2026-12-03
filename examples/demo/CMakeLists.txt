cmake_minimum_required(VERSION 3.16)
project(luoshu_demo C CXX)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

include_directories(${CMAKE_CURRENT_SOURCE_DIR}/include)

add_library(engine STATIC src/engine.c)
add_library(shapes STATIC src/shapes.cpp)
add_library(util STATIC src/util.cpp)
add_executable(demo src/main.cpp)
target_link_libraries(demo engine shapes util)
