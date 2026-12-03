/* R-04a 夹具：正常 TU（status 必须为 ok，不受坏 TU 影响） */
int good_fn(int x) { return x + 1; }

int main(void) { return good_fn(1); }
