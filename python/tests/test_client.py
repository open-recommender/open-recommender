"""HTTP SDK contract tests."""

from __future__ import annotations

import json
import unittest
from datetime import datetime
from email.message import Message
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError, URLError
from uuid import UUID

from open_recommender import OpenRecommender, RecommendationError


def failure(status: int, body: dict[str, str]) -> HTTPError:
    return HTTPError(
        "https://example.test/v1/events",
        status,
        "test failure",
        Message(),
        BytesIO(json.dumps(body).encode()),
    )


class ClientTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = OpenRecommender(base_url="https://example.test/app/", api_key="key")

    def test_track_posts_generated_event_and_preserves_it_on_retry(self) -> None:
        with (
            patch.object(
                self.client._opener,
                "open",
                side_effect=[failure(503, {"code": "unavailable"}), BytesIO(b'{"duplicate":true}')],
            ) as send,
            patch("open_recommender.client.time.sleep") as sleep,
        ):
            result = self.client.track("user", "item")

        first, second = send.call_args_list
        self.assertEqual(first, second)
        request = first.args[0]
        body = json.loads(request.data)
        self.assertEqual(result, {"eventId": body["eventId"], "duplicate": True})
        self.assertEqual(UUID(body["eventId"]).version, 4)
        self.assertIsNotNone(
            datetime.fromisoformat(body["occurredAt"].replace("Z", "+00:00")).tzinfo
        )
        self.assertNotIn("watchedAt", body)
        self.assertEqual((body["userId"], body["itemId"]), ("user", "item"))
        self.assertEqual(request.full_url, "https://example.test/app/v1/events")
        self.assertEqual(request.method, "POST")
        self.assertEqual(request.get_header("Authorization"), "Bearer key")
        self.assertEqual(request.get_header("Content-type"), "application/json")
        self.assertEqual(first.kwargs, {"timeout": 5.0})
        sleep.assert_called_once_with(0.1)

    def test_track_rejects_old_timestamp_before_sending(self) -> None:
        with patch.object(self.client._opener, "open") as send:
            with self.assertRaises(TypeError):
                self.client.track("user", "item", watched_at="2026-12-12T00:00:00Z")
            send.assert_not_called()

    def test_recommend_preserves_request_key_on_network_error(self) -> None:
        with (
            patch.object(
                self.client._opener,
                "open",
                side_effect=[URLError("disconnected"), BytesIO(b'{"items":["a","b"]}')],
            ) as send,
            patch("open_recommender.client.time.sleep"),
        ):
            self.assertEqual(self.client.recommend("user"), ["a", "b"])
        first, second = send.call_args_list
        self.assertEqual(first, second)
        request = first.args[0]
        self.assertEqual(UUID(request.get_header("Idempotency-key")).version, 4)
        self.assertEqual(json.loads(request.data), {"userId": "user", "limit": 10})
        self.assertEqual(request.full_url, "https://example.test/app/v1/recommendations")

    def test_http_error_preserves_api_details_and_does_not_retry(self) -> None:
        with (
            patch.object(
                self.client._opener,
                "open",
                side_effect=failure(
                    429, {"code": "rate_limited", "requestId": "req-1", "resetAt": "tomorrow"}
                ),
            ) as send,
            self.assertRaises(RecommendationError) as error,
        ):
            self.client.recommend("user")
        send.assert_called_once()
        self.assertEqual(error.exception.status, 429)
        self.assertEqual(error.exception.code, "rate_limited")
        self.assertEqual(error.exception.request_id, "req-1")
        self.assertEqual(error.exception.reset_at, "tomorrow")

    def test_invalid_items_are_rejected(self) -> None:
        for body in (b'{"items":[1]}', b'{"items":["a","b"]}', b"{}"):
            with (
                self.subTest(body=body),
                patch.object(self.client._opener, "open", return_value=BytesIO(body)),
                self.assertRaises(RecommendationError) as error,
            ):
                self.client.recommend("user", 1, idempotency_key="query")
            self.assertEqual(error.exception.status, 502)
            self.assertEqual(error.exception.code, "invalid_response")

    def test_invalid_json_retries_once(self) -> None:
        with (
            patch.object(
                self.client._opener,
                "open",
                side_effect=[BytesIO(b"broken"), BytesIO(b'{"duplicate":false}')],
            ) as send,
            patch("open_recommender.client.time.sleep"),
        ):
            self.assertEqual(
                self.client.track(
                    "u", "i", event_id="interaction", occurred_at="2026-12-12T00:00:00.000Z"
                ),
                {"eventId": "interaction", "duplicate": False},
            )
        self.assertEqual(send.call_count, 2)

    def test_base_url_validation(self) -> None:
        for url in ("https://example.test", "http://localhost", "http://127.0.0.1", "http://[::1]"):
            with self.subTest(url=url):
                OpenRecommender(url, "key")
        for url in (
            "http://example.test",
            "file:///tmp/test",
            "https://",
            "https://user@example.test",
            "https://example.test?",
            "https://example.test#",
            "http://localhost.example",
        ):
            with self.subTest(url=url), self.assertRaises(ValueError):
                OpenRecommender(url, "key")


if __name__ == "__main__":
    unittest.main()
