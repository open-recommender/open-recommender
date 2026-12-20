package io.github.openrecommender;

import com.dylibso.chicory.compiler.MachineFactoryCompiler;
import com.dylibso.chicory.runtime.ByteArrayMemory;
import com.dylibso.chicory.runtime.Instance;
import com.dylibso.chicory.runtime.Machine;
import com.dylibso.chicory.wasm.Parser;
import com.dylibso.chicory.wasm.WasmModule;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.function.Function;

/** One in-process model. Calls that access WASM memory are serialized per instance. */
public final class Engine {
    private static final int MAX_BYTES = 64 * 1024 * 1024;
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final TypeReference<List<Item>> ITEMS = new TypeReference<>() {};

    private final Instance instance = Instance.builder(Module.WASM)
            .withMachineFactory(Module.MACHINE)
            .withMemoryFactory(ByteArrayMemory::new)
            .build();

    public Engine() {
        if (export("abi_version") != 1) {
            throw new IllegalStateException("Unsupported PCTM WASM ABI");
        }
    }

    public record Item(String id, float score) {}
    private record Fit(String profile, List<List<String>> histories) {}
    private record Query(List<String> history, List<String> excluded, int limit) {}

    /** Train on one oldest-first history per user using the MovieLens 1M profile. */
    public void fit(List<List<String>> histories) throws IOException {
        fit(histories, "ml1m");
    }

    public void fit(List<List<String>> histories, String profile) throws IOException {
        call(1, JSON.writeValueAsBytes(new Fit(profile, histories)));
    }

    public void load(byte[] snapshot) throws IOException {
        call(2, snapshot);
    }

    public byte[] save() throws IOException {
        return call(3, new byte[0]);
    }

    /** Return up to ten unseen items in ranking order. */
    public List<Item> recommend(List<String> history) throws IOException {
        return recommend(history, 10);
    }

    public List<Item> recommend(List<String> history, int limit) throws IOException {
        return recommend(history, limit, List.of());
    }

    public List<Item> recommend(List<String> history, int limit, List<String> excluded)
            throws IOException {
        return JSON.readValue(call(4, JSON.writeValueAsBytes(new Query(history, excluded, limit))), ITEMS);
    }

    private int export(String name, long... parameters) {
        return (int) instance.export(name).apply(parameters)[0];
    }

    private synchronized byte[] call(int operation, byte[] input) throws IOException {
        if (input.length > MAX_BYTES) {
            throw new IOException("PCTM input exceeds 64 MiB");
        }
        int offset = export("input_buffer", input.length);
        if (input.length != 0) {
            instance.memory().write(offset, input);
        }
        int status = export("execute", operation);
        int length = export("output_size");
        if (length < 0 || length > MAX_BYTES) {
            throw new IOException("Invalid PCTM output size");
        }
        byte[] output = instance.memory().readBytes(export("output_buffer"), length);
        if (status != 0) {
            throw new IOException("PCTM: " + new String(output, StandardCharsets.UTF_8));
        }
        return output;
    }

    private static final class Module {
        private static final WasmModule WASM = read();
        private static final Function<Instance, Machine> MACHINE = MachineFactoryCompiler.builder(WASM).compile();

        private static WasmModule read() {
            try (var resource = Engine.class.getResourceAsStream("/pctm.wasm")) {
                if (resource == null) {
                    throw new IllegalStateException("Missing PCTM WASM resource");
                }
                return Parser.parse(resource);
            } catch (IOException error) {
                throw new UncheckedIOException(error);
            }
        }
    }
}
