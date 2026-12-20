import java.io.IOException;
import io.github.openrecommender.Engine;
import java.lang.management.ManagementFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.locks.LockSupport;

/** Run from the MovieLens fixture directory. Four readers at 500 calls/s each. */
class Soak {
    static volatile long sink;

    // Independent CPU control, without model calls or allocation.
    static long probe() {
        long value = System.nanoTime();
        long start = value;
        for (int i = 0; i < 1_000_000; i++) {
            value ^= value << 13;
            value ^= value >>> 7;
            value ^= value << 17;
        }
        sink = value;
        return (System.nanoTime() - start) / 1000;
    }

    static final int BATCH = 5000;
    static final List<String> OMIT = List.of("1", "2");

    public static void main(String[] args) throws Exception {
        var snapshot = Files.readAllBytes(Path.of("model.pctm"));
        var inputs = Files.readAllLines(Path.of("queries")).stream().limit(300)
                .map(line -> List.of(line.split(" "))).toList();
        try (var engine = new Engine(); var workers = Executors.newFixedThreadPool(4)) {
            engine.load(snapshot);
            var expected = new ArrayList<List<Engine.Item>>();
            for (var input : inputs) expected.add(engine.recommend(input, 10, OMIT));
            System.out.println("round,calls,p50us,p99us,maxUs,late10ms,reloadMs,rssKiB,heapMiB,gcCount,gcMs,probeUs");
            for (int round = 1; round <= Integer.parseInt(args[0]); round++) {
                long[] samples = new long[4 * BATCH];
                long start = System.nanoTime();
                var tasks = new ArrayList<Future<Integer>>();
                for (int id = 0; id < 4; id++) {
                    int offset = id * BATCH;
                    tasks.add(workers.submit(() -> {
                        int late = 0;
                        for (int i = 0; i < BATCH; i++) {
                            int index = (i + offset) % inputs.size();
                            long due = start + i * 2_000_000L;
                            LockSupport.parkNanos(due - System.nanoTime());
                            long begin = System.nanoTime();
                            var result = engine.recommend(inputs.get(index), 10, OMIT);
                            long end = System.nanoTime();
                            samples[offset + i] = end - begin;
                            if (end - due > 10_000_000) late++;
                            if (!result.equals(expected.get(index))) throw new AssertionError(index);
                        }
                        return late;
                    }));
                }
                Thread.sleep(4500);
                long reload = 0;
                if (args.length == 1 || ((round - 1) / 5) % 2 == 1) {
                    long before = System.nanoTime();
                    engine.load(snapshot);
                    reload = System.nanoTime() - before;
                }
                int late = 0;
                for (var task : tasks) late += task.get();
                Arrays.sort(samples);
                long count = 0, ms = 0;
                for (var gc : ManagementFactory.getGarbageCollectorMXBeans()) {
                    count += gc.getCollectionCount();
                    ms += gc.getCollectionTime();
                }
                var ps = new ProcessBuilder("/bin/ps", "-o", "rss=", "-p", Long.toString(ProcessHandle.current().pid())).start();
                String rss = new String(ps.getInputStream().readAllBytes()).trim();
                if (ps.waitFor() != 0) throw new IOException("RSS unavailable");
                System.out.printf("%d,%d,%d,%d,%d,%d,%d,%s,%d,%d,%d,%d%n", round, samples.length,
                        samples[9999]/1000, samples[19799]/1000, samples[19999]/1000, late,
                        reload/1_000_000, rss,
                        ManagementFactory.getMemoryMXBean().getHeapMemoryUsage().getUsed() >> 20, count, ms, probe());
            }
        }
    }
}
