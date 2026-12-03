#ifndef ENGINE_H
#define ENGINE_H
#ifdef __cplusplus
extern "C" {
#endif

typedef void (*callback_t)(int);

void init_engine(void);
void register_callback(callback_t cb);
void run_engine(void);

#ifdef __cplusplus
}
#endif
#endif
