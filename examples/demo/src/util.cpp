#include "util.h"
#include <cstdio>

int global_counter = 0; // 全局变量
static int internal_secret = 99; // internal linkage 变量

static int helper(int x) { return x * 2; } // internal linkage 函数

int add(int a, int b) { return a + b; }
int add(double a, double b) { return (int)(a + b); }
double scale(double v, double f) { return v * f; }

void log_enter(const char *name) { std::printf("[%s]\n", name); }
