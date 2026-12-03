/*
 * 回归夹具：单链表（C-03 def-use 断言用）
 *
 * 只用于 examples/demo/regression-dataflow/ 下的断言夹具，
 * 不影响 examples/demo 现有文件。
 */

#include <stddef.h>

struct node {
    int value;
    struct node *next;
};

static int list_sum(const struct node *head) {
    int total = 0;               /* def total */
    const struct node *p = head; /* def p；use head */
    while (p != 0) {             /* use p */
        total += p->value;       /* def total；read-field p->value */
        p = p->next;             /* def p；read-field p->next */
    }
    return total;                /* return total */
}

int list_first_value(struct node *head) {
    int first = head->value;     /* def first；read-field head->value */
    int *ptr = &first;           /* def ptr；use first */
    for (int k = 0; k < 3; k++) {
        first += *ptr;           /* def first；deref ptr；use ptr；use k */
    }
    return first;                /* return first */
}
