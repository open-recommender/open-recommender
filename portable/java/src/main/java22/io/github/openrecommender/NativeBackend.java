package io.github.openrecommender;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.lang.foreign.*;
import java.lang.invoke.MethodHandle;
import java.lang.ref.Cleaner;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Locale;
import static java.lang.foreign.ValueLayout.*;

final class NativeBackend implements Backend {
    private static final Cleaner CLEANER = Cleaner.create();
    private static final SymbolLookup LIB = load();
    private static final MethodHandle NEW = bind("pctm_new_v1", FunctionDescriptor.of(ADDRESS));
    private static final MethodHandle DROP = bind("pctm_drop_v1", FunctionDescriptor.ofVoid(ADDRESS));
    private static final MethodHandle CALL = bind("pctm_call_v1",
            FunctionDescriptor.of(JAVA_LONG, ADDRESS, JAVA_INT, ADDRESS, JAVA_LONG, ADDRESS));
    private static final MethodHandle FREE = bind("pctm_free_v1", FunctionDescriptor.ofVoid(ADDRESS, JAVA_LONG));

    private static SymbolLookup load() {
        String os = System.getProperty("os.name").toLowerCase(Locale.ROOT);
        String platform = os.startsWith("mac") ? "macos" : os.startsWith("linux") ? "linux" : os.startsWith("windows") ? "windows" : "unsupported";
        String arch = switch (System.getProperty("os.arch")) {
            case "amd64", "x86_64" -> "x86_64";
            case "aarch64", "arm64" -> "aarch64";
            default -> "unsupported";
        };
        String name = System.mapLibraryName("open_recommender_portable");
        String resource = "/native/" + platform + "-" + arch + "/" + name;
        try (var stream = NativeBackend.class.getResourceAsStream(resource)) {
            if (stream == null) throw new UnsatisfiedLinkError(resource);
            var dir = Files.createTempDirectory("open-recommender-");
            dir.toFile().deleteOnExit();
            var path = dir.resolve(name);
            Files.copy(stream, path);
            path.toFile().deleteOnExit();
            return SymbolLookup.libraryLookup(path, Arena.global());
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static MethodHandle bind(String name, FunctionDescriptor descriptor) {
        return Linker.nativeLinker().downcallHandle(LIB.find(name).orElseThrow(), descriptor);
    }

    private final MemorySegment model;
    private final Cleaner.Cleanable cleanup;

    public Backend empty() throws IOException { return new NativeBackend(); }

    NativeBackend() throws IOException {
        MemorySegment pointer;
        try {
            pointer = (MemorySegment) NEW.invokeExact();
        } catch (RuntimeException | Error failure) {
            throw failure;
        } catch (Throwable failure) {
            throw new IOException(failure);
        }
        // Closing the shared arena invalidates the handle for every Java thread.
        var lifetime = Arena.ofShared();
        model = pointer.reinterpret(0, lifetime, ignored -> {
            try {
                DROP.invokeExact(pointer);
            } catch (Throwable failure) {
                throw new IllegalStateException(failure);
            }
        });
        cleanup = CLEANER.register(this, lifetime::close);
    }

    @Override
    public void close() {
        cleanup.clean();
    }

    @Override
    public byte[] call(int operation, byte[] input) throws IOException {
        try (var arena = Arena.ofConfined()) {
            var data = arena.allocate(Math.max(1, input.length));
            data.copyFrom(MemorySegment.ofArray(input));
            var slot = arena.allocate(ADDRESS);
            long status = (long) CALL.invokeExact(model, operation, data, (long) input.length, slot);
            long size = status < 0 ? ~status : status;
            var output = slot.get(ADDRESS, 0);
            try {
                if (size > (operation == 3 ? Integer.MAX_VALUE - 8 : Engine.MAX_BYTES)) throw new IOException("Invalid PCTM output size");
                byte[] bytes = size == 0 ? new byte[0] : output.reinterpret(size).toArray(JAVA_BYTE);
                if (status < 0) throw new IOException("PCTM: " + new String(bytes, StandardCharsets.UTF_8));
                return bytes;
            } finally {
                FREE.invokeExact(output, size);
            }
        } catch (IOException | RuntimeException | Error failure) {
            throw failure;
        } catch (Throwable failure) {
            throw new IOException(failure);
        }
    }
}
