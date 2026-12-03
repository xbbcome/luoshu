// C-05 宏常量夹具：6 个 #define（2 个常量宏 + 4 个函数式宏）。
// 常量宏应建 kind=Macro 节点；函数式宏不建节点（计入"函数式宏数"用于核对）。

#define C05_A 11
#define C05_B 22

#define C05_FN1(x) ((x) + 1)
#define C05_FN2(x, y) ((x) * (y))
#define C05_FN3() 42
#define C05_FN4(x) do { (void)(x); } while (0)

int c05_use_macros(int v) { return v + C05_FN1(v) + C05_FN3(); }
