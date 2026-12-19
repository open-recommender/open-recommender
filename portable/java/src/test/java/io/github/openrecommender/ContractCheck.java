package io.github.openrecommender;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.stream.IntStream;

public final class ContractCheck {
    public static void main(String[] args) throws Exception {
        var engine = new Engine();
        expectError(() -> engine.recommend(List.of()));
        engine.fit(List.of(List.of("A", "B"), List.of("A", "C")));
        var defaults = engine.recommend(List.of("A"));
        if (!defaults.stream().map(Engine.Item::id).toList().equals(List.of("C", "B"))
                || !engine.recommend(List.of("A"), 1).equals(defaults.subList(0, 1))) {
            throw new AssertionError("Unexpected default or limited ranking");
        }
        var snapshot = engine.save();
        Files.write(Path.of(args[0]), snapshot);
        engine.load(snapshot);
        var corrupt = snapshot.clone();
        corrupt[corrupt.length - 1] ^= 1;
        expectError(() -> { engine.load(corrupt); return null; });
        expectError(() -> engine.recommend(List.of(), 0));
        var pool = Executors.newFixedThreadPool(8);
        try {
            var queries = IntStream.range(0, 32).mapToObj(i -> (Callable<Void>) () -> {
                var excluded = i % 2 == 0 ? List.of("C") : List.<String>of();
                var expected = i % 2 == 0 ? List.of("B") : List.of("C", "B");
                var actual = engine.recommend(List.of("A"), 2, excluded).stream()
                        .map(Engine.Item::id).toList();
                if (!expected.equals(actual)) {
                    throw new AssertionError("Expected " + expected + " but got " + actual);
                }
                return null;
            }).toList();
            for (var result : pool.invokeAll(queries)) {
                result.get();
            }
        } finally {
            pool.shutdownNow();
        }
    }

    private static void expectError(Callable<?> operation) throws Exception {
        try {
            operation.call();
        } catch (IOException expected) {
            return;
        }
        throw new AssertionError("Expected validation to fail");
    }
}
