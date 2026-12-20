package io.github.openrecommender;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** Big-endian query and scored results for the private native ABI. */
final class Binary {
    private Binary() {}

    static byte[] query(List<String> history, List<String> excluded, int limit) throws IOException {
        if (history == null || excluded == null) throw new IOException("Missing ID list");
        if ((long) history.size() + excluded.size() > (Engine.MAX_BYTES - 12) / 4) {
            throw new IOException("Too many items");
        }
        var ids = new ArrayList<byte[]>(Math.min(history.size() + excluded.size(), 256));
        int bytes = 12;
        for (var list : List.of(history, excluded)) {
            for (var id : list) {
                if (id == null || id.length() > Engine.MAX_BYTES) throw new IOException("Invalid ID");
                for (int pos = 0; pos < id.length(); pos++) {
                    if (!Character.isSurrogate(id.charAt(pos))) continue;
                    if (pos + 1 == id.length() || !Character.isSurrogatePair(id.charAt(pos), id.charAt(pos + 1))) {
                        throw new IOException("Invalid Unicode ID");
                    }
                    pos++;
                }
                byte[] value = id.getBytes(StandardCharsets.UTF_8);
                if (value.length + 4 > Engine.MAX_BYTES - bytes) throw new IOException("Query too large");
                bytes += 4 + value.length;
                ids.add(value);
            }
        }
        var data = ByteBuffer.allocate(bytes).putInt(limit).putInt(history.size());
        int split = history.size();
        for (byte[] id : ids.subList(0, split)) data.putInt(id.length).put(id);
        data.putInt(ids.size() - split);
        for (byte[] id : ids.subList(split, ids.size())) data.putInt(id.length).put(id);
        return data.array();
    }

    static List<Engine.Item> items(byte[] data) throws IOException {
        var buffer = ByteBuffer.wrap(data);
        var items = new ArrayList<Engine.Item>();
        while (buffer.hasRemaining()) {
            if (buffer.remaining() < 8) throw new IOException("Truncated result");
            int length = buffer.getInt();
            if (length < 0 || length > buffer.remaining() - 4) throw new IOException("Invalid result");
            String id = new String(data, buffer.position(), length, StandardCharsets.UTF_8);
            buffer.position(buffer.position() + length);
            items.add(new Engine.Item(id, buffer.getFloat()));
        }
        return items;
    }
}
