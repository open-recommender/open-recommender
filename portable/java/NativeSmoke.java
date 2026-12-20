package io.github.openrecommender;

import java.nio.charset.StandardCharsets;
import java.util.List;

/** Load the platform resource from the assembled JAR without Maven or Rust. */
class NativeSmoke {
    public static void main(String[] args) throws Exception {
        var model = new NativeBackend();
        try {
            var fit = """
                    {"histories":[["A","B"],["A","C"]],"profile":"ml1m"}
                    """;
            model.call(1, fit.getBytes(StandardCharsets.UTF_8));
            var query = Binary.query(List.of("A"), List.of(), 10);
            var items = Binary.items(model.call(5, query));
            if (!items.stream().map(Engine.Item::id).toList().equals(List.of("C", "B"))) {
                throw new AssertionError(items);
            }
        } finally {
            model.close();
        }
        model.close();
        try {
            model.call(3, new byte[0]);
            throw new AssertionError("Retired native handle was still accessible");
        } catch (IllegalStateException closed) {
            // The FFM scope rejects the retired pointer before Rust can see it.
        }
    }
}
