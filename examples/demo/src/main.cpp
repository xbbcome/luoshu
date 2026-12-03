#include "engine.h"
#include "shapes.h"
#include "util.h"
#include <cstdio>

static void handler_a(int code) { std::printf("A:%d\n", code); }
static void handler_b(int code) { std::printf("B:%d\n", code); }
static void report(void) { std::printf("report\n"); }

int main() {
  // 直接调用
  init_engine();

  // 间接调用（函数指针回调）
  register_callback(handler_a);
  run_engine();
  register_callback(handler_b);
  run_engine();

  // 模板实例化 + 重载
  int mi = maximum(3, 4);
  double md = maximum(2.5, 1.5);
  int r1 = add(1, 2);
  int r2 = add(1.5, 2.5);

  // 变量
  global_counter = mi + r1 + r2 + (int)md;
  static int local_static = 7;
  (void)local_static;

  // 虚函数分派
  Shape *c = new Circle(2.0);
  Shape *s = new Square(3.0);
  double a1 = total_area(c); // -> Circle::area (virtual)
  double a2 = total_area(s); // -> Square::area (virtual)
  c->describe();

  // 宏展开调用函数
  LOG_AND_CALL(report);

  (void)a1;
  (void)a2;
  return 0;
}
