---
title: Operations
description: Run one self-hosted server, protect its keys, and rehearse a SQLite restore.
---

The self-hosted server runs one project in a SQLite database. Start with one server and a persistent local volume. The [quickstart](../) binds the Docker port to localhost.

## Server settings

| Variable    | Default                                                                | Purpose                                                      |
| ----------- | ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| `API_KEY`   | Required                                                               | Record watches and request recommendations from your backend |
| `ADMIN_KEY` | Unset                                                                  | Enable management requests with a separate key               |
| `DB_PATH`   | `/data/recommender.sqlite` in Docker, `recommender.sqlite` on the host | Live database file                                           |
| `HOST`      | `0.0.0.0` in Docker, `127.0.0.1` on the host                           | Server bind address                                          |
| `PORT`      | `8787`                                                                 | Server port inside the container or on the host              |

Generate independent random keys. Store them in a secret manager. Keep them out of client code, Git and logs. To rotate a key in Docker, recreate the container with the new environment and the same volume. A database restore leaves the environment keys unchanged.

Before accepting remote traffic, terminate HTTPS at a reverse proxy, restrict access to `/admin/` and set request limits. The default server tracks usage without a monthly quota. Monitor disk space and request latency during training. The server runs maintenance at startup and hourly.

## Check the running project

Use the same shell and keys as the quickstart.

```sh
curl -fsS -w '\n' http://127.0.0.1:8787/admin/status \
  -H "Authorization: Bearer $ADMIN_KEY"
```

Check the model version, training time and usage against [the API reference](../api/#admin-operations). After a restart, confirm that the same volume is mounted if the project looks empty.

## Back up and rehearse a restore

These commands assume the quickstart container and volume. Each destination must be new. Choose fresh filenames on subsequent runs.

```sh
docker exec open-recommender node scripts/snapshot.ts backup /data/backup.sqlite
docker run --rm -v recommender:/data -e DB_PATH=/data/restored.sqlite \
  open-recommender:local node scripts/snapshot.ts restore /data/backup.sqlite
```

The tool checks SQLite integrity, foreign keys and the presence of a project before copying.

:::caution[Protect your backups]
A copy in the same volume is useful for a rehearsal. Keep an encrypted backup in a separate location for recovery from a lost volume. Snapshots contain private records and project secrets.
:::

Start a second container on a different loopback port to inspect the restored database.

```sh
docker run --rm -d --name recommender-check \
  -p 127.0.0.1:8788:8787 -v recommender:/data \
  -e API_KEY -e ADMIN_KEY -e DB_PATH=/data/restored.sqlite open-recommender:local
```

Once it starts, compare the restored status with your snapshot records.

```sh
curl -fsS -w '\n' http://127.0.0.1:8788/admin/status \
  -H "Authorization: Bearer $ADMIN_KEY"
docker stop recommender-check
```

Before switching traffic, pause writes and account for changes since the snapshot. Reapply viewer deletions and item blocks, verify results privately, then stop the old server and start the replacement with the verified `DB_PATH`. Keep the original database protected until recovery is confirmed. Apply your retention policy to all copies.

## Upgrade and roll back

This is a development preview. Record the working Git commit, image tag and database path before upgrading. Use a different image tag for the new build. Do not assume a newer database is compatible with the older server.

1. Back up the running database. Restore it to a separate file and start the new image on the test port with that file.
2. Compare status and run a test recommendation. If either fails, keep the old instance in service.
3. Pause writes, take a fresh snapshot and repeat the checks on a new copy. Switch traffic only after verifying the new instance. Keep the old database offline.
4. To roll back, pause writes again. Account for new events, blocks and deletion requests since the switch before reopening the old image with its compatible database.
