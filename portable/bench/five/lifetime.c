// Exercise the same FFI allocation pairs without a JVM or Go runtime.
#include <assert.h>
#include "../../go/native.h"
#include <string.h>

static void call(void *model, uint32_t op, const char *data, int success) {
    uint8_t *out = NULL;
    int64_t status = pctm_call_v1(model, op, (const uint8_t *)data, strlen(data), &out);
    assert(out != NULL && (status >= 0) == success);
    pctm_free_v1(out, (size_t)(success ? status : ~status));
}

int main(void) {
    for (int i = 0; i < 10000; i++) {
        void *model = pctm_new_v1();
        call(model, 1, "{\"histories\":[[\"A\",\"B\"]],\"profile\":\"ml1m\"}", 1);
        call(model, 3, "", 1);
        call(model, 4, "{\"history\":[\"A\"],\"excluded\":[],\"limit\":10}", 1);
        const uint8_t query[] = {0,0,0,10, 0,0,0,1, 0,0,0,1,'A', 0,0,0,0};
        uint8_t *out = NULL;
        int64_t len = pctm_call_v1(model, 5, query, sizeof(query), &out);
        assert(len == 9 && out[4] == 'B');
        pctm_free_v1(out, (size_t)len);
        call(model, 5, "invalid", 0);
        pctm_drop_v1(model);
    }
}
