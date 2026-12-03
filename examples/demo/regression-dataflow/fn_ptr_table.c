/*
 * 回归夹具：函数指针表（C-03 def-use 与 C-06 入口点断言用）
 */

struct ops {
    int (*send)(int);
    int (*recv)(int);
};

static int op_send(int x) {  /* def x（param） */
    return x + 1;            /* return x */
}

static int op_recv(int x) {  /* def x（param） */
    return x - 1;            /* return x */
}

/*
 * 全局操作表：函数地址出现在初始化器里，
 * C-06 的入口规则应据此识别 op_send / op_recv 为操作表注册的函数。
 */
static const struct ops g_ops = {
    .send = op_send,
    .recv = op_recv,
};

int dispatch(int x) {        /* def x（param） */
    return g_ops.send(x);    /* read-field g_ops.send；call-arg x */
}
