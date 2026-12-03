/* C-04 / C-05 抽取层夹具：函数指针初始化、typedef 链、宏常量、宏展开 */
typedef unsigned int my_int;
typedef my_int my_int2;

typedef int (*fn_t)(int);
typedef fn_t fn_t2;

#define MAX_HANDLERS 8
#define CALLBACK_NAME "cb"
#define CALL(f) f(1)
#define DECLARE_HANDLER(n) static int n(int v) { return v; }

DECLARE_HANDLER(handle_c)

static int handle_a(int v) { return v + 1; }
static int handle_b(int v) { return v + 2; }

struct handler {
    int (*fn)(int);
};

static int (*handlers[])(int) = { handle_a, handle_b };
static struct handler h = { handle_a };

int use(void) {
    return handlers[0](1);
}
