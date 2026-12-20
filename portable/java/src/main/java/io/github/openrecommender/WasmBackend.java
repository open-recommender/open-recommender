package io.github.openrecommender;

import com.dylibso.chicory.compiler.MachineFactoryCompiler;
import com.dylibso.chicory.runtime.ByteArrayMemory;
import com.dylibso.chicory.runtime.Instance;
import com.dylibso.chicory.runtime.Machine;
import com.dylibso.chicory.wasm.Parser;
import com.dylibso.chicory.wasm.WasmModule;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.function.Function;

final class WasmBackend implements Backend {
    private final Instance instance = Instance.builder(Module.WASM)
            .withMachineFactory(Module.MACHINE)
            .withMemoryFactory(ByteArrayMemory::new)
            .build();

    WasmBackend() {
        if (export("abi_version") != 1) {
            throw new IllegalStateException("Unsupported PCTM WASM ABI");
        }
    }

    public Backend empty() { return new WasmBackend(); }

    private int export(String name, long... parameters) {
        return (int) instance.export(name).apply(parameters)[0];
    }

    public synchronized byte[] call(int operation, byte[] input) throws IOException {
        if (input.length > Backend.inputLimit(operation)) {
            throw new IOException("PCTM input exceeds operation limit");
        }
        int offset = export(operation == 2 ? "snapshot_buffer" : "input_buffer", input.length);
        if (input.length != 0) {
            if (offset == 0) throw new IOException("Invalid input buffer");
            instance.memory().write(offset, input);
        }
        int status = export("execute", operation);
        int length = export("output_size");
        if (length < 0 || length > Backend.outputLimit(operation)) {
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
            try (var resource = WasmBackend.class.getResourceAsStream("/pctm.wasm")) {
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
