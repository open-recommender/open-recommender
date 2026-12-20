import io.github.openrecommender.Engine;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

class Bench {
    public static void main(String[] args) throws Exception {
        try (var model = new Engine()) {
            model.load(Files.readAllBytes(Path.of("model.pctm")));
            var excluded = List.of("1", "2");
            for (var line : Files.readAllLines(Path.of("queries"))) {
                var history = List.of(line.split(" "));
                long start = System.nanoTime();
                var items = model.recommend(history, 10, excluded);
                long ns = System.nanoTime() - start;
                var row = new StringBuilder().append(ns);
                for (var item : items) {
                    row.append(' ').append(item.id()).append(' ')
                        .append(Integer.toUnsignedLong(Float.floatToIntBits(item.score())));
                }
                System.out.println(row);
            }
        }
    }
}
