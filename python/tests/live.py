"""Exercise the installed SDK against the self-hosted Node server."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from shutil import which
from struct import pack
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
from uuid import uuid4

from open_recommender import OpenRecommender, RecommendationError, Recommender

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

    parity(client, base_url, admin_key)


def parity(client: OpenRecommender, base_url: str, admin_key: str) -> None:
    # The first event was already recorded by exercise(), including its retry.
    histories = [["item-a"], ["a", "b", "c", "a"], ["a", "b", "d"], ["c", "d", "b"], ["b", "a"]]
    start = datetime.now(timezone.utc) - timedelta(minutes=1)
    for user, history in enumerate(histories[1:], 1):
        for offset, item in enumerate(history):
            when = (start + timedelta(seconds=offset)).isoformat(timespec="milliseconds")
            client.track(
                str(user), item, event_id=str(uuid4()), occurred_at=when.replace("+00:00", "Z")
            )
    request = Request(  # noqa: S310 - loopback test server.
        f"{base_url}/admin/train", method="POST", headers={"Authorization": f"Bearer {admin_key}"}
    )
    with urlopen(request, timeout=10) as response:  # noqa: S310 - loopback test server.
        if not json.load(response)["modelVersion"]:
            raise AssertionError("Missing trained model")

    queries = [
        {"history": history, "limit": limit, "withScores": True}
        for history in histories
        for limit in (1, 3, 50)
    ]
    queries.append({"history": ["unknown", "a"], "limit": 2, "excluded": ["b"], "withScores": True})
    wasm = """
        import {Recommender} from '@open-recommender/core'
        import {readFileSync} from 'node:fs'
        const [fit, ...queries] = readFileSync(0, 'utf8').trim().split('\\n').map(s => JSON.parse(s))
        const model = await Recommender.fit(fit.histories, fit.profile)
        for (const {history, limit, excluded} of queries)
          console.log(JSON.stringify(model.recommendWithScores(history, {limit, excluded})))
        model.dispose()
    """
    cargo, node = which("cargo"), which("node")
    if not cargo or not node:
        raise RuntimeError("Missing Cargo or Node")
    for profile in ("ml1m", "ml20m", "beauty", "sports", "toys"):
        model = Recommender.fit(histories, profile=profile)
        inputs = [{"histories": histories, "profile": profile}, *queries]
        lines = "".join(json.dumps(row) + "\n" for row in inputs)
        expected = []
        for i, query in enumerate(queries):
            items = model.recommend_with_scores(
                query["history"], limit=query["limit"], excluded=query.get("excluded", [])
            )
            expected.append([(item, pack("<f", score)) for item, score in items])
            if profile == "ml1m" and "excluded" not in query:
                user_id = "user" if i < 3 else str(i // 3)
                if client.recommend(user_id, query["limit"]) != [item for item, _ in items]:
                    raise AssertionError(f"HTTP mismatch for {query}")
        for cmd in (
            [cargo, "run", "--locked", "--quiet", "--bin", "recommender-engine", "--", "pctm"],
            [node, "--input-type=module", "-e", wasm],
        ):
            output = subprocess.check_output(  # noqa: S603 - fixed test commands.
                cmd, cwd=ROOT, input=lines, text=True, timeout=120
            )
            actual = [
                [(item, pack("<f", score)) for item, score in json.loads(row)]
                for row in output.splitlines()
            ]
            if actual != expected:
                raise AssertionError(f"{profile} mismatch in {cmd[0]}")
    print("Matched 80 scored queries across Rust, Wasm and Python and 15 HTTP rankings")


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
