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
    static int inputLimit(int operation) { return operation == 2 ? 512 << 20 : MAX_BYTES; }
    static int outputLimit(int operation) { return operation == 3 ? 512 << 20 : MAX_BYTES; }
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final TypeReference<List<Item>> ITEMS = new TypeReference<>() {};

    private final ReentrantReadWriteLock lock = new ReentrantReadWriteLock();
    private Backend backend = Backend.open();

    private final boolean nativeMode = !(backend instanceof WasmBackend);

    public boolean isNative() {
        return nativeMode;
    }

    @Override
    public synchronized void close() {
        publish(null);
    }

    private void publish(Backend next) {
        Backend previous;
        lock.writeLock().lock();
        try {
            previous = backend;
            backend = next;
        } finally {
            lock.writeLock().unlock();
        }
        if (previous != null) previous.close();
    }

    // Only writers synchronize on the engine. Readers use the current model
    // throughout preparation, and the write lock drains them before retirement.
    private synchronized void replace(int operation, byte[] input) throws IOException {
        if (backend == null) throw new IOException("Engine closed");
        if (input.length > inputLimit(operation)) throw new IOException("PCTM input exceeds operation limit");
        Backend next = backend.empty();
        try {
            next.call(operation, input);
        } catch (Throwable failure) {
            next.close();
            throw failure;
        }
        publish(next);
    }

    private byte[] read(int operation, byte[] input) throws IOException {
        if (input.length > inputLimit(operation)) throw new IOException("PCTM input exceeds operation limit");
        lock.readLock().lock();
        try {
            if (backend == null) throw new IOException("Engine closed");
            return backend.call(operation, input);
        } finally {
            Reference.reachabilityFence(backend);
            lock.readLock().unlock();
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
        replace(1, JSON.writeValueAsBytes(new Fit(profile, histories)));
    }

    public void load(byte[] snapshot) throws IOException {
        replace(2, snapshot);
    }

    public byte[] save() throws IOException {
        return read(3, new byte[0]);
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
        if (nativeMode) return Binary.items(read(5, Binary.query(history, excluded, limit)));
        return JSON.readValue(read(4, JSON.writeValueAsBytes(new Query(history, excluded, limit))), ITEMS);
    }
}
