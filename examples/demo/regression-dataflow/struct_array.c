/*
 * 回归夹具：结构体数组（C-03 def-use 断言用）
 */

#include <stddef.h>

struct item {
    int weight;
    int count;
};

static int weight_total(struct item *items, int n) {
    int sum = 0;                        /* def sum */
    for (int i = 0; i < n; i++) {       /* def i；use n；use i */
        sum += items[i].weight;         /* def sum；array-index items[i]；read-field items[i].weight；use i */
        items[i].count = 0;             /* write-field items[i].count */
    }
    return sum;                         /* return sum */
}

int weight_average(struct item *items, int n) {
    int total = weight_total(items, n); /* def total；use items；use n */
    int average = total / (n > 0 ? n : 1); /* def average；use total；use n */
    return average;                     /* return average */
}
