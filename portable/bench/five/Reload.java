import io.github.openrecommender.Engine;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/** Count completed reads during load, including time spent preparing the replacement. */
class Reload {
    public static void main(String[] args) throws Exception {
        var snapshot = Files.readAllBytes(Path.of("model.pctm"));
        var history = List.of(Files.readAllLines(Path.of("queries")).get(0).split(" "));
        try (var model = new Engine(); var pool = Executors.newSingleThreadExecutor()) {
            model.load(snapshot);
            var reference = model.recommend(history);
            var completed = new AtomicLong();
            var running = new AtomicBoolean(true);
            var reader = pool.submit(() -> {
                while (running.get()) {
                    if (!model.recommend(history).equals(reference)) throw new AssertionError();
                    completed.incrementAndGet();
                }
                return null;
            });
            System.out.println("round,loadUs,completedReads");
            try {
                for (int i = 0; i <= 20; i++) {
                    Thread.sleep(100);
                    if (reader.isDone()) reader.get();
                    long count = completed.get();
                    long start = System.nanoTime();
                    model.load(snapshot);
                    long us = (System.nanoTime() - start) / 1000;
                    long progress = completed.get() - count;
                    if (i > 0) System.out.printf("%d,%d,%d%n", i, us, progress);
                }
            } finally {
                running.set(false);
                reader.get();
            }
        }
    }
}
