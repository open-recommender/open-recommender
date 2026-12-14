"""Synchronous HTTP client for the OpenRecommender API."""

from __future__ import annotations

import json
import math
import time
from datetime import datetime, timezone
from http.client import HTTPException
from typing import TypedDict, cast
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4


class TrackResult(TypedDict):
    eventId: str
    duplicate: bool


class RecommendationError(Exception):
    """An API error or an invalid response from the server."""

    def __init__(self, status: int, body: object = None) -> None:
        detail = body if isinstance(body, dict) else {}
        code = detail.get("code")
        request_id = detail.get("requestId")
        reset_at = detail.get("resetAt")
        self.status = status
        self.code = code if isinstance(code, str) else "invalid_response"
        self.request_id = request_id if isinstance(request_id, str) else None
        self.reset_at = reset_at if isinstance(reset_at, str) else None
        super().__init__(f"OpenRecommender request failed ({status}, {self.code})")


class _RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _endpoint(base_url: str) -> str:
    if any(ord(character) <= 32 or ord(character) == 127 for character in base_url):
        raise ValueError("Use HTTPS or loopback HTTP for the server URL")
    url = urlsplit(base_url)
    local = url.hostname in {"localhost", "127.0.0.1", "::1"}
    if (
        not url.hostname
        or "@" in url.netloc
        or "\\" in url.netloc
        or "?" in base_url
        or "#" in base_url
        or not (url.scheme == "https" or (url.scheme == "http" and local))
    ):
        raise ValueError("Use HTTPS or loopback HTTP for the server URL")
    return base_url.rstrip("/")


def _decode_response(raw: bytes) -> object:
    try:
        return json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None


class OpenRecommender:
    """Server-side client. One retry reuses the original event or request key."""

    def __init__(self, base_url: str, api_key: str, *, timeout: float = 5.0) -> None:
        if not api_key.strip():
            raise ValueError("Missing API key")
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("Timeout must be positive and finite")
        self._base_url = _endpoint(base_url)
        self._api_key = api_key
        self._timeout = timeout
        self._opener = build_opener(_RejectRedirects())

    def track(
        self,
        user_id: str,
        item_id: str,
        *,
        event_id: str | None = None,
        occurred_at: str | None = None,
        watched_at: str | None = None,
    ) -> TrackResult:
        """Record an interaction. The deprecated watched_at aliases occurred_at."""
        if occurred_at is not None and watched_at is not None:
            raise ValueError("Pass only one of occurred_at or watched_at")
        if event_id is None:
            event_id = str(uuid4())
        if occurred_at is None:
            occurred_at = watched_at
        if occurred_at is None:
            occurred_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
            occurred_at = occurred_at.removesuffix("+00:00") + "Z"
        result = self._send(
            "events",
            {"eventId": event_id, "occurredAt": occurred_at, "userId": user_id, "itemId": item_id},
        )
        duplicate = result.get("duplicate")
        if not isinstance(duplicate, bool):
            raise RecommendationError(502)
        return {"eventId": event_id, "duplicate": duplicate}

    def recommend(
        self, user_id: str, limit: int = 10, *, idempotency_key: str | None = None
    ) -> list[str]:
        if idempotency_key is None:
            idempotency_key = str(uuid4())
        result = self._send("recommendations", {"userId": user_id, "limit": limit}, idempotency_key)
        items = result.get("items")
        if (
            not isinstance(items, list)
            or len(items) > limit
            or not all(isinstance(item_id, str) for item_id in items)
        ):
            raise RecommendationError(502)
        return cast("list[str]", items)

    def _send(
        self, path: str, payload: dict[str, str | int], key: str | None = None
    ) -> dict[str, object]:
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }
        if key is not None:
            headers["Idempotency-Key"] = key
        request = Request(  # noqa: S310 - _endpoint restricts the URL scheme.
            f"{self._base_url}/v1/{path}",
            data=json.dumps(payload).encode(),
            headers=headers,
            method="POST",
        )
        try:
            return self._request(request)
        except RecommendationError as error:
            if error.status not in {502, 503, 504}:
                raise
        except (URLError, OSError, HTTPException):
            pass
        time.sleep(0.1)
        return self._request(request)

    def _request(self, request: Request) -> dict[str, object]:
        try:
            with self._opener.open(request, timeout=self._timeout) as response:
                data = _decode_response(response.read())
        except HTTPError as error:
            with error:
                detail = _decode_response(error.read())
            raise RecommendationError(error.code, detail) from None
        if not isinstance(data, dict):
            raise RecommendationError(502)
        return data
