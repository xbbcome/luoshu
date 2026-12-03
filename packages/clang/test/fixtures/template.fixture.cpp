// C-06 配套：模板函数实例化的实参类型（template_args 生产者）。
template <typename T>
T maximum(T a, T b) {
  return a > b ? a : b;
}

int use_int() {
  return maximum(1, 2);
}

double use_double() {
  return maximum(1.5, 2.5);
}
