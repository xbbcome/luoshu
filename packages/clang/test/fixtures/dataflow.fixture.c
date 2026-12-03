/* C-03 def-use 夹具：指针遍历、解引用、结构体数组、调用实参、返回。 */
typedef struct node {
  int value;
  struct node *next;
} node;

struct item {
  int weight;
  int count;
};

int list_sum(const node *head) {
  int total = 0;
  const node *p = head;
  while (p != 0) {
    total += p->value;
    p = p->next;
  }
  return total;
}

int first_value(const node *head) {
  const node *ptr = head;
  int first = ptr->value;
  const int *pp = &first;
  if (*pp > 0) {
    first += *pp;
  }
  return first;
}

int total_weight(const struct item *items, int n) {
  int sum = 0;
  int i;
  for (i = 0; i < n; i++) {
    sum += items[i].weight;
  }
  return sum;
}

static int add(int a, int b) {
  return a + b;
}

int call_add(void) {
  int one = 1;
  return add(one, 2);
}
