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
        if (args.length > 1 && engine.isNative() != args[1].equals("native")) {
            throw new AssertionError("Wrong backend");
        }
        expectError(() -> engine.recommend(List.of()));
        engine.fit(List.of(List.of("A", "B"), List.of("A", "C")));
        var defaults = engine.recommend(List.of("A"));
        if (!defaults.stream().map(Engine.Item::id).toList().equals(List.of("C", "B"))
                || !engine.recommend(List.of("A"), 1).equals(defaults.subList(0, 1))) {
            throw new AssertionError("Unexpected default or limited ranking");
        }
        var snapshot = engine.save();
        var path = Path.of(args[0]);
        engine.saveFile(path);
        expectError(() -> { engine.saveFile(path); return null; });
        if (!java.util.Arrays.equals(Files.readAllBytes(path), snapshot)) throw new AssertionError();
        engine.loadFile(path);
        if (!engine.recommend(List.of("A")).equals(defaults)) throw new AssertionError();
        expectError(() -> { engine.loadFile(path.resolve("missing")); return null; });
        engine.load(snapshot);
        var corrupt = snapshot.clone();
        corrupt[corrupt.length - 1] ^= 1;
        expectError(() -> { engine.load(corrupt); return null; });
        expectError(() -> engine.recommend(List.of(), 0));
        expectError(() -> { engine.fit(List.of(List.of("A")), "invalid"); return null; });
        if (!engine.recommend(List.of("A")).equals(defaults)) throw new AssertionError("Failed update lost model");
        try (var unicode = new Engine()) {
            unicode.fit(List.of(List.of("영화", "🎧"), List.of("영화", "A")));
            var result = unicode.recommend(List.of("영화"), 10, List.of("A"));
            if (result.size() != 1 || !result.get(0).id().equals("🎧")) throw new AssertionError(result);
            if (!unicode.recommend(List.of("영화"), 10, List.of("A", "🎧")).isEmpty()) throw new AssertionError();
            if (unicode.isNative()) expectError(() -> unicode.recommend(List.of("\uD800")));
        }
        expectError(() -> Binary.items(new byte[7]));
        expectError(() -> Binary.items(new byte[]{-1, -1, -1, -1, 0, 0, 0, 0}));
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
            try (var other = new Engine()) {
                other.fit(List.of(List.of("A", "D")));

                var different = other.recommend(List.of("A"));
                if (different.equals(defaults) || !engine.recommend(List.of("A")).equals(defaults)) {
                    throw new AssertionError("Models are not isolated");
                }
                var swaps = IntStream.range(0, 256).mapToObj(i -> (Callable<Void>) () -> {
                    if (i % 8 == 0) engine.fit(List.of(List.of("A", "D")));
                    if (i % 8 == 4) engine.load(snapshot);
                    var result = engine.recommend(List.of("A"));
                    if (!result.equals(defaults) && !result.equals(different)) {
                        throw new AssertionError("Partial model");
                    }
                    return null;
                }).toList();
                for (var result : pool.invokeAll(swaps)) result.get();
                if (!other.recommend(List.of("A")).equals(different)) throw new AssertionError();
            }
            var readers = IntStream.range(0, 64).mapToObj(i -> pool.submit(() -> {
                try {
                    engine.save();
                } catch (IOException failure) {
                    if (!"Engine closed".equals(failure.getMessage())) throw failure;
                }
                return null;
            })).toList();
            engine.close();
            for (var reader : readers) reader.get();
            expectError(engine::save);
            expectError(() -> { engine.load(snapshot); return null; });
            engine.close();
        } finally {
            engine.close();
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
