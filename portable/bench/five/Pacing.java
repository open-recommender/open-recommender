import io.github.openrecommender.Engine;
import java.lang.management.ManagementFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.locks.LockSupport;

/** Paired CPU and elapsed time samples without reloads, one reader. */
class Pacing {
    public static void main(String[] args) throws Exception {
        var cpu = ManagementFactory.getThreadMXBean();
        if (!cpu.isCurrentThreadCpuTimeSupported()) throw new UnsupportedOperationException();
        cpu.setThreadCpuTimeEnabled(true);
        var inputs = Files.readAllLines(Path.of("queries")).stream().limit(300)
                .map(line -> List.of(line.split(" "))).toList();
        var excluded = List.of("1", "2");
        try (var engine = new Engine()) {
            engine.load(Files.readAllBytes(Path.of("model.pctm")));
            var expected = inputs.stream().map(history -> {
                try {
                    return engine.recommend(history, 10, excluded);
                } catch (java.io.IOException ex) {
                    throw new java.io.UncheckedIOException(ex);
                }
            }).toList();
            System.out.println("round,periodUs,wallP50ns,wallP99ns,cpuP50ns,cpuP99ns");
            for (int round = 0; round <= 16; round++) {
                int period = round % 4 == 1 || round % 4 == 0 ? 0 : 2000;
                long[] wall = new long[3000];
                long[] work = new long[wall.length];
                long start = System.nanoTime();
                for (int i = 0; i < wall.length; i++) {
                    int index = i % inputs.size();
                    if (period > 0) LockSupport.parkNanos(start + i * 1000L * period - System.nanoTime());
                    long before = cpu.getCurrentThreadCpuTime();
                    long begin = System.nanoTime();
                    var result = engine.recommend(inputs.get(index), 10, excluded);
                    wall[i] = System.nanoTime() - begin;
                    work[i] = cpu.getCurrentThreadCpuTime() - before;
                    if (!expected.get(index).equals(result)) throw new AssertionError(index);
                }
                Arrays.sort(wall);
                Arrays.sort(work);
                if (round > 0) System.out.printf("%d,%d,%d,%d,%d,%d%n", round, period,
                        wall[1499], wall[2969], work[1499], work[2969]);
            }
        }
    }
}
