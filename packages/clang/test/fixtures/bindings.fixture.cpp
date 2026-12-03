// C-01/C-02 抽取产物夹具：直接调用、可变参数、默认参数、函数指针字段、
// 函数指针数组、函数指针形参、构造调用、虚函数调用、局部变量作用域。
#define DECLARE_FN(n) void n(int v) { (void)v; }
DECLARE_FN(macro_declared)

namespace demo {

typedef void (*callback_t)(int);

void plain(int a, int b);
int add(int x, int y) { return x + y; }
void variadic(int first, ...);
void defaulted(int a = 1, int b = 2);

void call_plain() {
  plain(add(1, 2), 3);
}

void call_variadic() {
  variadic(10, 20, 30);
}

void call_default() {
  defaulted(9);
}

void call_through_typedef(callback_t cb) {
  cb(5);
}

struct Engine {
  void (*on_event)(int);
};

void call_member(Engine* e) {
  e->on_event(7);
}

void call_array() {
  callback_t cbs[2] = {nullptr, nullptr};
  cbs[0](5);
}

static void handler(int v) { (void)v; }
static callback_t table[] = {handler};

void local_scope() {
  int local = 3;
  (void)local;
}

struct Point {
  Point(int x, int y);
  int x;
  int y;
};

Point make_point() {
  return Point(1, 2);
}

class Base {
 public:
  virtual void run();
};

class Derived : public Base {
 public:
  void run() override;
};

void call_virtual(Base* b) {
  b->run();
}

}  // namespace demo
