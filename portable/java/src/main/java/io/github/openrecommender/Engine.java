package io.github.openrecommender;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.lang.ref.Reference;
import java.util.List;
import java.util.concurrent.locks.ReentrantReadWriteLock;

/** One replaceable model. Close it to release native memory promptly. */
public final class Engine implements AutoCloseable {
    static final int MAX_BYTES = 64 * 1024 * 1024;
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final TypeReference<List<Item>> ITEMS = new TypeReference<>() {};

    private final ReentrantReadWriteLock lock = new ReentrantReadWriteLock();
    private Backend backend = Backend.open();

    public boolean isNative() {
        lock.readLock().lock();
        try {
            return backend != null && !(backend instanceof WasmBackend);
        } finally {
            lock.readLock().unlock();
        }
    }

    @Override
    public void close() {
        lock.writeLock().lock();
        try {
            if (backend != null) backend.close();
            backend = null;
        } finally {
            lock.writeLock().unlock();
        }
    }

    private byte[] call(int operation, byte[] input) throws IOException {
        if (input.length > MAX_BYTES) throw new IOException("PCTM input exceeds 64 MiB");
        var guard = operation <= 2 ? lock.writeLock() : lock.readLock();
        guard.lock();
        try {
            if (backend == null) throw new IOException("Engine closed");
            return backend.call(operation, input);
        } finally {
            Reference.reachabilityFence(backend);
            guard.unlock();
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
}
