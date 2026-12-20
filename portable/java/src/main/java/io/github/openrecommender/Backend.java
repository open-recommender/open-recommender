package io.github.openrecommender;

import java.io.IOException;

interface Backend {
    Backend empty() throws IOException;
    byte[] call(int operation, byte[] input) throws IOException;
    default void close() {}

    static Backend open() {
        String mode = System.getProperty("openrecommender.backend", "auto");
        if (mode.equals("wasm")) return new WasmBackend();
        if (!mode.equals("auto") && !mode.equals("native")) {
            throw new IllegalArgumentException("Expected auto, native or wasm");
        }
        try {
            if (Runtime.version().feature() < 22) throw new UnsupportedOperationException("Requires JDK 22");
            return Class.forName("io.github.openrecommender.NativeBackend")
                    .asSubclass(Backend.class).getDeclaredConstructor().newInstance();
        } catch (ReflectiveOperationException | LinkageError | UnsupportedOperationException failure) {
            if (mode.equals("native")) throw new IllegalStateException("Native backend unavailable", failure);
            return new WasmBackend();
        }
    }
}
