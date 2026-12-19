package io.github.openrecommender;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.Executors;

/** An existing app can call Engine from a Spring controller in the same way. */
public final class ExampleApp {
    private static final ObjectMapper JSON = new ObjectMapper();
    private record Query(List<String> history, List<String> excluded, Integer limit) {}

    public static void main(String[] arguments) throws IOException {
        var engine = new Engine();
        var model = System.getenv("PCTM_MODEL");
        if (model == null) {
            engine.fit(List.of(List.of("A", "B"), List.of("A", "C")));
        } else {
            engine.load(Files.readAllBytes(Path.of(model)));
        }
        int port = Integer.parseInt(System.getenv().getOrDefault("PORT", "8080"));
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 128);
        server.setExecutor(Executors.newFixedThreadPool(32));
        server.createContext("/", exchange -> {
            try (exchange) {
                respond(exchange, 200, "Example app".getBytes(StandardCharsets.UTF_8));
            }
        });
        server.createContext("/recommend", exchange -> recommend(exchange, engine));
        server.start();
        System.out.println("LISTEN " + server.getAddress().getPort());
    }

    private static void recommend(HttpExchange exchange, Engine engine) throws IOException {
        try (exchange) {
            if (!exchange.getRequestMethod().equals("POST")) {
                respond(exchange, 405, new byte[0]);
                return;
            }
            var data = exchange.getRequestBody().readNBytes(65537);
            if (data.length > 65536) {
                respond(exchange, 413, new byte[0]);
                return;
            }
            byte[] response;
            try {
                var query = JSON.readValue(data, Query.class);
                response = JSON.writeValueAsBytes(engine.recommend(query.history(),
                        query.limit() == null ? 10 : query.limit(), query.excluded() == null ? List.of() : query.excluded()));
            } catch (IOException | IllegalArgumentException error) {
                respond(exchange, 400, new byte[0]);
                return;
            }
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            respond(exchange, 200, response);
        }
    }

    private static void respond(HttpExchange exchange, int status, byte[] data) throws IOException {
        exchange.sendResponseHeaders(status, data.length);
        exchange.getResponseBody().write(data);
    }
}
