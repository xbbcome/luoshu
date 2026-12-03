#include "engine.h"
#include <stdio.h>

static callback_t g_cb = 0; // internal linkage variable

void init_engine(void) { g_cb = 0; }

void register_callback(callback_t cb) { g_cb = cb; }

void run_engine(void) {
  if (g_cb) {
    g_cb(42); // 间接调用：SVF 需解析 g_cb 指向 handler_a / handler_b
  }
}
