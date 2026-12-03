/* R-07：函数指针初始化候选（函数指针字段 / 全局函数指针 / 函数指针数组） */
typedef void (*cb_t)(int);

struct ops {
  cb_t on_event;
  cb_t on_stop;
};

static void a(int x) { (void)x; }
static void b(int x) { (void)x; }

static const struct ops my_ops = { .on_event = a, .on_stop = b };
static cb_t g_cb = a;
static cb_t arr[] = { a, b };

void run(void) {
  my_ops.on_event(1); /* 字段初始化候选 → a */
  g_cb(2);            /* 全局函数指针初始化候选 → a */
  arr[0](3);          /* 函数指针数组元素 → a,b */
}
