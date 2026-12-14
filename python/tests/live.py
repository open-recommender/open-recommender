"""Exercise the installed SDK against the self-hosted Node server."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
from uuid import uuid4

from open_recommender import OpenRecommender, RecommendationError

ROOT = Path(__file__).resolve().parents[2]
HOST = "127.0.0.1"


def exercise(port: int, api_key: str, admin_key: str) -> None:
    base_url = f"http://{HOST}:{port}"
    seed = Request(  # noqa: S310 - the URL always points to the loopback test server.
        f"{base_url}/admin/seed",
        data=json.dumps({"items": ["item-a", "item-b"]}).encode(),
        headers={"Authorization": f"Bearer {admin_key}", "Content-Type": "application/json"},
        method="PUT",
    )
    with urlopen(seed, timeout=5):  # noqa: S310 - fixed loopback URL.
        pass

    client = OpenRecommender(base_url=base_url, api_key=api_key)
    event_id = str(uuid4())
    occurred_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
    occurred_at = occurred_at.removesuffix("+00:00") + "Z"
    assert client.track("user", "item-a", event_id=event_id, occurred_at=occurred_at) == {  # noqa: S101
        "eventId": event_id,
        "duplicate": False,
    }
    assert client.track("user", "item-a", event_id=event_id, occurred_at=occurred_at) == {  # noqa: S101
        "eventId": event_id,
        "duplicate": True,
    }
    assert client.recommend("user", 1, idempotency_key="query") == ["item-b"]  # noqa: S101
    assert client.recommend("user", 1, idempotency_key="query") == ["item-b"]  # noqa: S101
    try:
        OpenRecommender(base_url=base_url, api_key=uuid4().hex).recommend("user")
    except RecommendationError as error:
        assert (error.status, error.code) == (401, "unauthorized")  # noqa: S101
        assert error.request_id  # noqa: S101
    else:
        raise AssertionError("The server accepted an incorrect API key")


def wait_for_server(server: subprocess.Popen[bytes], port: int, log_path: Path) -> None:
    deadline = time.monotonic() + 15
    while server.poll() is None and time.monotonic() < deadline:
        with socket.socket() as connection:
            connection.settimeout(0.1)
            if connection.connect_ex((HOST, port)) == 0:
                return
        time.sleep(0.05)
    raise RuntimeError(f"OpenRecommender did not start:\n{log_path.read_text()}")


def main() -> None:
    node = which("node")
    if node is None:
        raise RuntimeError("Node must be installed and on PATH")
    with socket.socket() as listener:
        listener.bind((HOST, 0))
        port = listener.getsockname()[1]

    with TemporaryDirectory() as directory:
        work = Path(directory)
        log_path = work / "server.log"
        api_key, admin_key = uuid4().hex, uuid4().hex
        env = os.environ.copy()
        env.pop("DATABASE_URL", None)
        env.update(API_KEY=api_key, ADMIN_KEY=admin_key, DB_PATH=str(work / "test.sqlite"))
        env.update(HOST=HOST, PORT=str(port))
        with (
            log_path.open("wb") as log,
            subprocess.Popen(  # noqa: S603 - executable resolved from PATH, fixed entry point.
                [node, str(ROOT / "server.ts")], cwd=ROOT, env=env, stdout=log, stderr=log
            ) as server,
        ):
            try:
                wait_for_server(server, port, log_path)
                exercise(port, api_key, admin_key)
            finally:
                if server.poll() is None:
                    server.terminate()
                    try:
                        server.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        server.kill()


if __name__ == "__main__":
    main()
