#ifndef UTIL_H
#define UTIL_H

#include <string>

int add(int a, int b);
int add(double a, double b); // 重载

double scale(double v, double factor);

template <typename T> T maximum(T a, T b) { return a > b ? a : b; }

extern int global_counter;

#define LOG_AND_CALL(fn)                                                       \
  do {                                                                         \
    log_enter(#fn);                                                            \
    (fn)();                                                                    \
  } while (0)

void log_enter(const char *name);

#endif
