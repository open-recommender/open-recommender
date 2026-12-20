#include <stdint.h>
#include <stddef.h>
void *pctm_new_v1(void);
void pctm_drop_v1(void *);
int64_t pctm_call_v1(void *, uint32_t, const uint8_t *, size_t, uint8_t **);
void pctm_free_v1(uint8_t *, size_t);
