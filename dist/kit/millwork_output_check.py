"""Framework-neutral output-check adapter for Python applications.

Copy this file into an app you already run. Pass it the acceptance check you
already trust as two functions, ``run_hard_check`` and ``score_quality``. This
file only translates Millwork's candidate POST into a ``VerifierResult`` and
decides who may call it. It needs nothing outside the standard library.

It carries the same protections as the maintained Node adapter
(``handler.mjs``) and answers every request the
same way:

* access is decided before the body is read, and an authenticated endpoint
  with no key configured fails closed instead of becoming public;
* the reserved registration probe, and a ``solverapi_probe`` key anywhere in
  the candidate, get a fixed fail-closed verdict without running your check;
* the body is bounded in size and in read time, and your check is bounded by
  a deadline that sits inside Millwork's 10-second evaluation wait;
* a check that throws, times out or returns something that is not a
  ``VerifierResult`` is answered as a technical failure, never as a verdict.

Mount it as a WSGI app (Flask, Django, gunicorn) with
``create_output_check_wsgi_app`` or as an ASGI app (FastAPI, Starlette,
uvicorn) with ``create_output_check_asgi_app``.

This is not a Millwork-hosted checker and not a named-supplier adapter.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import inspect
import json
import math
import os
import re
import threading
from dataclasses import dataclass, replace
from http import HTTPStatus
from typing import Any, Awaitable, Callable, Iterable, Mapping, Optional, Sequence, Union

ADAPTER_NAME = "millwork-output-check-adapter-python"
ADAPTER_VERSION = "1.0.0"

RESERVED_PROBE = {"solverapi_probe": "registration_preflight"}

#: The variable an authenticated deployment reads its accepted keys from.
DEFAULT_KEYS_ENVIRONMENT_VARIABLE = "MILLWORK_VERIFIER_KEYS"

# Millwork account API keys authenticate a caller TO Millwork. An endpoint key
# authenticates Millwork to this endpoint and nothing else, so configuring one
# here is a mistake worth refusing rather than serving.
MILLWORK_ACCOUNT_KEY_PREFIX = "solverapi_live_"

_ASCII_DIGITS = re.compile(r"[0-9]+")

# JavaScript's String.prototype.trim() set. Python's str.strip() differs at the
# edges (it keeps U+FEFF and removes U+001C..U+001F and U+0085), and model text
# must be classified exactly as the Node adapter classifies it.
_JS_WHITESPACE = (
    "\t\n\v\f\r          "
    "        　﻿"
)


@dataclass(frozen=True)
class Limits:
    """Bounds on one request.

    Millwork waits 10 s for an evaluation. The check deadline sits below that
    so a slow check ends as this adapter's own diagnosable 504, not as a
    Millwork timeout with no response. The reserved probe never runs the
    check, so it answers well inside Millwork's 3 s probe bound.
    """

    max_body_bytes: int = 1_048_576
    body_read_timeout_seconds: float = 5.0
    check_timeout_seconds: float = 8.0

    def __post_init__(self) -> None:
        for name in ("max_body_bytes", "body_read_timeout_seconds", "check_timeout_seconds"):
            value = getattr(self, name)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
                raise TypeError(f"limits.{name} must be a positive number")


DEFAULT_LIMITS = Limits()

HardCheck = Callable[[Any], Union[Mapping[str, Any], Awaitable[Mapping[str, Any]]]]
QualityScore = Callable[[Any], Union[float, Awaitable[float]]]


def js_trim(text: str) -> str:
    return text.strip(_JS_WHITESPACE)


def _reject_non_json_constant(name: str) -> Any:
    # json.loads accepts NaN and Infinity; JSON.parse (and Millwork) do not.
    raise ValueError(f"{name} is not JSON")


def parse_json(text: str, object_pairs_hook: Optional[Callable[[list], Any]] = None) -> Any:
    """Parses JSON with the same acceptance as JavaScript's JSON.parse."""
    return json.loads(text, parse_constant=_reject_non_json_constant, object_pairs_hook=object_pairs_hook)


def is_reserved_probe(candidate: Any) -> bool:
    return (
        isinstance(candidate, dict)
        and len(candidate) == 1
        and candidate.get("solverapi_probe") == "registration_preflight"
    )


def contains_probe_marker(value: Any) -> bool:
    # Iterative, so deeply nested solver output cannot exhaust the stack.
    pending = [value]
    while pending:
        current = pending.pop()
        if isinstance(current, dict):
            if "solverapi_probe" in current:
                return True
            pending.extend(current.values())
        elif isinstance(current, list):
            pending.extend(current)
    return False


class _Unparseable:
    pass


_UNPARSEABLE = _Unparseable()


def _unique_fields(pairs: list) -> dict:
    """Refuse an object that repeats a field; json.loads would keep only the last value."""
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("a field is repeated")
    return fields


def normalize_output_check_candidate(candidate: Any) -> Any:
    """Model arms deliver a text candidate; agent arms may deliver JSON.

    Parses a JSON object/array string, treats other text as ``{"summary"}``,
    and returns a sentinel for a ``{`` or ``[`` payload that is unparseable or
    repeats a field, so the caller can fail closed.
    """
    if not isinstance(candidate, str):
        return candidate
    trimmed = js_trim(candidate)
    if trimmed.startswith("{") or trimmed.startswith("["):
        try:
            return parse_json(trimmed, _unique_fields)
        except (ValueError, RecursionError):
            return _UNPARSEABLE
    return {"summary": candidate}


class OutputCheckResultError(Exception):
    """The check returned something that is not a VerifierResult.

    Answered as a technical failure: inventing a verdict from a broken result
    would hide it.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(f"check result is not a valid VerifierResult: {reason}")


class OutputCheckTimeoutError(Exception):
    """The check did not settle within the adapter's deadline."""

    def __init__(self) -> None:
        super().__init__("check did not finish within the adapter deadline")


def _fail_closed_result() -> dict:
    return {"is_correct": False, "quality_score": 0}


def _classify(candidate: Any) -> tuple[str, Any]:
    """Decides, before any customer code runs, whether a candidate gets a
    fixed fail-closed verdict or goes to the check."""
    normalized = normalize_output_check_candidate(candidate)
    if normalized is _UNPARSEABLE:
        return "fixed", _fail_closed_result()
    if is_reserved_probe(normalized) or contains_probe_marker(normalized):
        return "fixed", _fail_closed_result()
    return "check", normalized


def _is_number(value: Any) -> bool:
    # bool is an int subclass in Python; JSON true is not a number.
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def assemble_verifier_result(hard: Any, quality: Any) -> dict:
    if not isinstance(hard, Mapping):
        raise OutputCheckResultError("the hard check must return an object")
    if not isinstance(hard.get("is_correct"), bool):
        raise OutputCheckResultError("is_correct must be a boolean")
    if not _is_number(quality) or not math.isfinite(quality) or quality < 0 or quality > 1:
        raise OutputCheckResultError("quality_score must be a number from 0 to 1")
    result = {"is_correct": hard["is_correct"], "quality_score": quality}
    if "anchor_results" in hard and hard["anchor_results"] is not None:
        anchors = hard["anchor_results"]
        if not isinstance(anchors, Mapping) or not all(isinstance(value, bool) for value in anchors.values()):
            raise OutputCheckResultError("anchor_results must be an object of booleans")
        if not all(isinstance(name, str) for name in anchors):
            raise OutputCheckResultError("anchor_results must be an object of booleans")
        result["anchor_results"] = dict(anchors)
    elif "anchor_results" in hard:
        raise OutputCheckResultError("anchor_results must be an object of booleans")
    return result


def _settle(value: Any) -> Any:
    """Lets a WSGI deployment use an ``async def`` check as well."""
    if inspect.isawaitable(value):
        async def wait() -> Any:
            return await value

        return asyncio.run(wait())
    return value


def evaluate_output_check(candidate: Any, run_hard_check: HardCheck, score_quality: QualityScore) -> dict:
    """Synchronous mapping for synchronous checks, with no deadline.

    Raises OutputCheckResultError when the check returns something that is not
    a VerifierResult.
    """
    kind, value = _classify(candidate)
    if kind == "fixed":
        return value
    return assemble_verifier_result(_settle(run_hard_check(value)), _settle(score_quality(value)))


def run_output_check(
    candidate: Any,
    run_hard_check: HardCheck,
    score_quality: QualityScore,
    check_timeout_seconds: float = DEFAULT_LIMITS.check_timeout_seconds,
) -> dict:
    """The same mapping under a deadline, for a thread-per-request server.

    The hard check runs first and the quality score second, in one worker
    thread, so a check that shares one evaluation between the two (as the
    semantic examples do) makes one evaluator call. The deadline bounds
    waiting, not work: a check that overruns keeps running in its thread
    after the 504, so keep blocking calls in it bounded by their own timeout.
    """
    kind, value = _classify(candidate)
    if kind == "fixed":
        return value
    outcome: dict = {}

    def work() -> None:
        try:
            hard = _settle(run_hard_check(value))
            quality = _settle(score_quality(value))
            outcome["result"] = (hard, quality)
        except BaseException as error:  # reported as a technical failure
            outcome["error"] = error

    worker = threading.Thread(target=work, name="millwork-output-check", daemon=True)
    worker.start()
    worker.join(check_timeout_seconds)
    if worker.is_alive():
        raise OutputCheckTimeoutError()
    if "error" in outcome:
        error = outcome["error"]
        # SystemExit and friends from a check are still a failed check here;
        # they must not stop the server's request thread.
        raise error if isinstance(error, Exception) else RuntimeError("check stopped")
    hard, quality = outcome["result"]
    return assemble_verifier_result(hard, quality)


_QUALITY_NOT_STARTED = object()


async def run_output_check_async(
    candidate: Any,
    run_hard_check: HardCheck,
    score_quality: QualityScore,
    check_timeout_seconds: float = DEFAULT_LIMITS.check_timeout_seconds,
) -> dict:
    """The same mapping for an event-loop server.

    An ``async def`` check is awaited on the loop; a plain function runs in a
    worker thread so a blocking evaluator call cannot stall other requests.
    As above, the deadline bounds waiting, not work.
    """
    kind, value = _classify(candidate)
    if kind == "fixed":
        return value

    async def call(function: Callable[[Any], Any]) -> Any:
        if inspect.iscoroutinefunction(function):
            result = await function(value)
        else:
            result = await asyncio.to_thread(function, value)
        if inspect.isawaitable(result):
            result = await result
        return result

    async def work() -> tuple[Any, Any]:
        if not inspect.iscoroutinefunction(run_hard_check) and not inspect.iscoroutinefunction(score_quality):
            # One worker thread for both, as under WSGI, so a check that
            # shares one evaluation between them makes one evaluator call.
            # An awaitable either returns may belong to this loop, so it is
            # awaited here rather than in the thread, and the quality score
            # still waits for the hard check.
            def both() -> tuple[Any, Any]:
                hard = run_hard_check(value)
                if inspect.isawaitable(hard):
                    return hard, _QUALITY_NOT_STARTED
                return hard, score_quality(value)

            hard, quality = await asyncio.to_thread(both)
            if inspect.isawaitable(hard):
                hard = await hard
                quality = await call(score_quality)
            elif inspect.isawaitable(quality):
                quality = await quality
            return hard, quality
        hard = await call(run_hard_check)
        quality = await call(score_quality)
        return hard, quality

    try:
        hard, quality = await asyncio.wait_for(work(), check_timeout_seconds)
    except asyncio.TimeoutError:
        raise OutputCheckTimeoutError() from None
    return assemble_verifier_result(hard, quality)


# ---------------------------------------------------------------------------
# Endpoint access
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Access:
    mode: str
    accepted_keys: Callable[[], Sequence[str]] | None = None


def public_access() -> Access:
    """No credential: anyone who can reach the URL can call it. Chosen explicitly."""
    return Access(mode="public")


def authenticated_access(accepted_keys: Callable[[], Sequence[str]] | Sequence[str]) -> Access:
    """Only callers presenting one of the accepted keys as a Bearer token get
    through. ``accepted_keys`` is read on every request, so adding a
    replacement key and later removing the old one is a configuration change,
    never a source edit."""
    if callable(accepted_keys):
        source = accepted_keys
    elif isinstance(accepted_keys, (list, tuple)):
        fixed = list(accepted_keys)

        def source() -> Sequence[str]:
            return fixed

    else:
        raise TypeError("authenticated_access needs accepted_keys: a list of keys or a function returning one")
    return Access(mode="authenticated", accepted_keys=source)


def parse_accepted_keys(raw: Any) -> list[str]:
    """Splits a configured key list on commas or newlines, dropping blanks."""
    if not isinstance(raw, str):
        return []
    keys = []
    for line in raw.split("\n"):
        for part in line.split(","):
            key = js_trim(part)
            if key:
                keys.append(key)
    return keys


def keys_from_environment(
    variable_name: str = DEFAULT_KEYS_ENVIRONMENT_VARIABLE,
    environment: Mapping[str, str] | None = None,
) -> Callable[[], list[str]]:
    """Accepted keys from one environment variable, e.g.
    ``MILLWORK_VERIFIER_KEYS=<current>`` or, while rotating,
    ``<current>,<replacement>``. Re-read per request; whether a changed value
    reaches a running process is up to the host."""
    source = os.environ if environment is None else environment
    return lambda: parse_accepted_keys(source.get(variable_name))


def _digest(value: str) -> bytes:
    return hashlib.sha256(value.encode("utf-8", "surrogatepass")).digest()


def _presented_key_is_accepted(presented: str, accepted_keys: Iterable[str]) -> bool:
    # Compares against every accepted key so timing does not reveal which one
    # (or how many) matched.
    presented_digest = _digest(presented)
    accepted = False
    for key in accepted_keys:
        if hmac.compare_digest(presented_digest, _digest(key)):
            accepted = True
    return accepted


def bearer_token(authorization_header: Any) -> str | None:
    if not isinstance(authorization_header, str):
        return None
    separator = authorization_header.find(" ")
    if separator == -1:
        return None
    if authorization_header[:separator].lower() != "bearer":
        return None
    token = js_trim(authorization_header[separator + 1 :])
    return token or None


def check_access(access: Access, authorization_header: Any) -> tuple[int, str] | None:
    """Returns None when the caller may proceed, else (status, error code)."""
    if access.mode == "public":
        return None
    try:
        accepted_keys = access.accepted_keys()
    except Exception:
        return 503, "endpoint_keys_unavailable"
    if not isinstance(accepted_keys, (list, tuple)) or len(accepted_keys) == 0:
        # Fail closed: an authenticated endpoint with no keys configured must
        # not quietly become a public one.
        return 503, "endpoint_keys_not_configured"
    if any(not isinstance(key, str) or key == "" or key.startswith(MILLWORK_ACCOUNT_KEY_PREFIX) for key in accepted_keys):
        return 503, "endpoint_keys_misconfigured"
    presented = bearer_token(authorization_header)
    if presented is None or not _presented_key_is_accepted(presented, accepted_keys):
        return 401, "unauthorized"
    return None


# ---------------------------------------------------------------------------
# Shared request handling
# ---------------------------------------------------------------------------


class RequestBodyError(Exception):
    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status = status
        self.code = code


def _json_bytes(body: Mapping[str, Any]) -> bytes:
    return json.dumps(body, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


@dataclass(frozen=True)
class _Answer:
    status: int
    body: Mapping[str, Any]
    headers: tuple[tuple[str, str], ...] = ()
    # True when the answer is given before the body was read in full, so the
    # connection must not be reused for another request.
    close_connection: bool = False


def _refusal(status: int, error: str, *, close_connection: bool = False, headers: tuple = ()) -> _Answer:
    return _Answer(status=status, body={"error": error}, headers=headers, close_connection=close_connection)


def _preflight(method: str, access: Access, authorization_header: Any) -> _Answer | None:
    """Method and access, decided before any byte of the body is read, so the
    reserved probe cannot be used to confirm the endpoint without a valid key."""
    if method != "POST":
        return _refusal(405, "method_not_allowed", headers=(("allow", "POST"),))
    refused = check_access(access, authorization_header)
    if refused is not None:
        status, error = refused
        headers = (("www-authenticate", "Bearer"),) if status == 401 else ()
        return _refusal(status, error, close_connection=True, headers=headers)
    return None


def _candidate_from_body(raw: bytes) -> tuple[_Answer | None, Any]:
    # Decoded the way Node's Buffer#toString("utf8") decodes, so an invalid
    # byte sequence is judged by the JSON parser, not by the decoder.
    text = raw.decode("utf-8", errors="replace")
    try:
        payload = parse_json(text)
    except RecursionError:
        # Valid JSON nested deeper than Python's parser allows. The body is
        # solver output inside Millwork's envelope; it must not be able to
        # request a technical failure, so it gets the fail-closed verdict.
        return _Answer(status=200, body=_fail_closed_result()), None
    except ValueError:
        return _refusal(400, "malformed_request"), None
    if not isinstance(payload, dict) or "candidate" not in payload:
        return _refusal(400, "missing_candidate"), None
    return None, payload["candidate"]


def _answer_for_check_error(error: BaseException) -> _Answer:
    # The message is deliberately not echoed: a check's own error text can
    # quote the candidate, and the response should carry no content.
    if isinstance(error, OutputCheckTimeoutError):
        return _refusal(504, "check_timeout")
    if isinstance(error, OutputCheckResultError):
        return _refusal(500, "check_result_invalid")
    return _refusal(500, "check_failed")


def _declared_length(value: Any) -> int | None:
    """The Content-Length value, or None when absent. Raises on a malformed one."""
    if value is None or value == "":
        return None
    text = str(value).strip()
    # ASCII digits only: str.isdigit() also accepts characters such as "²",
    # which a server decoding headers as Latin-1 can pass through and which
    # int() then refuses outside this adapter's error answers.
    if not _ASCII_DIGITS.fullmatch(text):
        raise RequestBodyError(400, "malformed_request")
    return int(text)


class _BodyReader:
    """Reads a request body from a blocking stream within a size bound.

    Handles a fixed length, a stream the server has already de-chunked
    (``wsgi.input_terminated``), and raw chunked framing from a server that
    passes it through (``wsgiref``)."""

    def __init__(self, stream: Any, limits: Limits, declared_length: int | None, chunked: bool, terminated: bool) -> None:
        self.stream = stream
        self.limits = limits
        self.declared_length = declared_length
        self.chunked = chunked
        self.terminated = terminated

    def read(self) -> bytes:
        maximum = self.limits.max_body_bytes
        if self.terminated:
            return self._read_until_end(maximum)
        if self.chunked:
            return self._read_chunked(maximum)
        length = self.declared_length or 0
        data = self._read_exactly(length)
        return data

    def _read_exactly(self, length: int) -> bytes:
        parts = []
        remaining = length
        while remaining > 0:
            part = self.stream.read(min(remaining, 65_536))
            if not part:
                raise RequestBodyError(400, "malformed_request")
            parts.append(part)
            remaining -= len(part)
        return b"".join(parts)

    def _read_until_end(self, maximum: int) -> bytes:
        parts = []
        received = 0
        while True:
            part = self.stream.read(65_536)
            if not part:
                return b"".join(parts)
            received += len(part)
            if received > maximum:
                raise RequestBodyError(413, "request_too_large")
            parts.append(part)

    def _read_chunked(self, maximum: int) -> bytes:
        parts = []
        received = 0
        while True:
            header = self.stream.readline(128)
            if not header.endswith(b"\r\n"):
                raise RequestBodyError(400, "malformed_request")
            size_text = header.split(b";", 1)[0].strip()
            try:
                size = int(size_text, 16)
            except ValueError:
                raise RequestBodyError(400, "malformed_request") from None
            if size < 0:
                raise RequestBodyError(400, "malformed_request")
            if size == 0:
                # Trailer section: header lines until the blank line.
                while True:
                    trailer = self.stream.readline(8_192)
                    if trailer == b"\r\n":
                        return b"".join(parts)
                    if not trailer.endswith(b"\r\n"):
                        raise RequestBodyError(400, "malformed_request")
            received += size
            if received > maximum:
                raise RequestBodyError(413, "request_too_large")
            parts.append(self._read_exactly(size))
            if self.stream.read(2) != b"\r\n":
                raise RequestBodyError(400, "malformed_request")


def _read_with_deadline(reader: _BodyReader, timeout_seconds: float) -> bytes:
    """Bounds the wait for a slow or stalled sender. A blocking stream cannot
    be interrupted, so the reading thread is left to end with the server's
    own socket timeout; the answer does not wait for it."""
    outcome: dict = {}

    def work() -> None:
        try:
            outcome["body"] = reader.read()
        except RequestBodyError as error:
            outcome["error"] = error
        except Exception:
            outcome["error"] = RequestBodyError(400, "malformed_request")

    worker = threading.Thread(target=work, name="millwork-output-check-body", daemon=True)
    worker.start()
    worker.join(timeout_seconds)
    if worker.is_alive():
        raise RequestBodyError(408, "request_timeout")
    if "error" in outcome:
        raise outcome["error"]
    return outcome["body"]


def _resolve_options(
    access: Access,
    run_hard_check: HardCheck | None,
    score_quality: QualityScore | None,
    limits: Limits | Mapping[str, Any] | None,
) -> Limits:
    if not isinstance(access, Access) or access.mode not in ("public", "authenticated"):
        raise TypeError(
            "the output-check app needs access: public_access() or authenticated_access(accepted_keys). "
            "There is no default, so an endpoint is never public by omission."
        )
    if access.mode == "authenticated" and not callable(access.accepted_keys):
        raise TypeError("authenticated access needs accepted_keys; build it with authenticated_access()")
    if not callable(run_hard_check) or not callable(score_quality):
        raise TypeError("the output-check app needs run_hard_check and score_quality: the check you already run")
    if limits is None:
        return DEFAULT_LIMITS
    if isinstance(limits, Limits):
        return limits
    return replace(DEFAULT_LIMITS, **dict(limits))


def _status_line(status: int) -> str:
    return f"{status} {HTTPStatus(status).phrase}"


# ---------------------------------------------------------------------------
# WSGI
# ---------------------------------------------------------------------------


def create_output_check_wsgi_app(
    *,
    access: Access,
    run_hard_check: HardCheck,
    score_quality: QualityScore,
    limits: Limits | Mapping[str, Any] | None = None,
) -> Callable[[dict, Callable], list[bytes]]:
    """A WSGI application that answers Millwork's output-check POST.

    Mount it at your check's path, for example with Werkzeug's
    ``DispatcherMiddleware`` in Flask. Some servers drop the Authorization
    header unless told to pass it (mod_wsgi: ``WSGIPassAuthorization On``).
    """
    resolved = _resolve_options(access, run_hard_check, score_quality, limits)

    def app(environ: dict, start_response: Callable) -> list[bytes]:
        method = environ.get("REQUEST_METHOD", "GET").upper()
        answer = _preflight(method, access, environ.get("HTTP_AUTHORIZATION"))
        if answer is None:
            answer = _handle_wsgi_body(environ, resolved, run_hard_check, score_quality)
        return _respond_wsgi(answer, method, start_response)

    return app


def read_wsgi_body(environ: dict, limits: Limits = DEFAULT_LIMITS) -> bytes:
    """Reads a WSGI request body within ``limits``, whether the server passes a
    fixed length, an already de-chunked stream, or raw chunked framing.

    Millwork's own dispatcher sends chunked bodies, so a route beside this
    adapter (an agent endpoint, for example) can reuse the same bounded read.
    Raises RequestBodyError with the status and error code to answer.
    """
    declared = _declared_length(environ.get("CONTENT_LENGTH"))
    chunked = "chunked" in str(environ.get("HTTP_TRANSFER_ENCODING", "")).lower()
    if declared is not None and declared > limits.max_body_bytes and not chunked:
        raise RequestBodyError(413, "request_too_large")
    reader = _BodyReader(
        environ["wsgi.input"],
        limits,
        None if chunked else declared,
        chunked,
        bool(environ.get("wsgi.input_terminated")),
    )
    return _read_with_deadline(reader, limits.body_read_timeout_seconds)


def _handle_wsgi_body(environ: dict, limits: Limits, run_hard_check: HardCheck, score_quality: QualityScore) -> _Answer:
    try:
        raw = read_wsgi_body(environ, limits)
    except RequestBodyError as error:
        return _refusal(error.status, error.code, close_connection=True)
    answer, candidate = _candidate_from_body(raw)
    if answer is not None:
        return answer
    try:
        result = run_output_check(candidate, run_hard_check, score_quality, limits.check_timeout_seconds)
    except Exception as error:  # noqa: BLE001 - every failure is a non-verdict answer
        return _answer_for_check_error(error)
    return _Answer(status=200, body=result)


def _respond_wsgi(answer: _Answer, method: str, start_response: Callable) -> list[bytes]:
    body = _json_bytes(answer.body)
    # WSGI forbids hop-by-hop headers such as Connection; the server decides
    # whether to reuse a connection whose body was not read.
    headers = [
        ("content-type", "application/json"),
        ("cache-control", "no-store"),
        ("content-length", str(len(body))),
        *answer.headers,
    ]
    start_response(_status_line(answer.status), headers)
    return [] if method == "HEAD" else [body]


# ---------------------------------------------------------------------------
# ASGI
# ---------------------------------------------------------------------------


def create_output_check_asgi_app(
    *,
    access: Access,
    run_hard_check: HardCheck,
    score_quality: QualityScore,
    limits: Limits | Mapping[str, Any] | None = None,
) -> Callable[[dict, Callable, Callable], Awaitable[None]]:
    """An ASGI application that answers Millwork's output-check POST.

    Mount it at your check's path, for example ``app.mount("/millwork-check",
    output_check_app)`` in FastAPI or Starlette.
    """
    resolved = _resolve_options(access, run_hard_check, score_quality, limits)

    async def app(scope: dict, receive: Callable, send: Callable) -> None:
        if scope.get("type") != "http":
            raise RuntimeError("the output-check app only serves HTTP requests")
        method = str(scope.get("method", "GET")).upper()
        headers = _asgi_headers(scope)
        answer = _preflight(method, access, headers.get("authorization"))
        if answer is None:
            answer = await _handle_asgi_body(headers, receive, resolved, run_hard_check, score_quality)
        await _respond_asgi(answer, method, send)

    return app


def _asgi_headers(scope: dict) -> dict[str, str]:
    headers: dict[str, str] = {}
    for name, value in scope.get("headers", []):
        key = name.decode("latin-1").lower()
        # The first Authorization header wins, as in Node's parser.
        headers.setdefault(key, value.decode("latin-1"))
    return headers


async def _read_asgi_body(receive: Callable, limits: Limits) -> bytes:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + limits.body_read_timeout_seconds
    parts = []
    received = 0
    while True:
        remaining = deadline - loop.time()
        if remaining <= 0:
            raise RequestBodyError(408, "request_timeout")
        try:
            message = await asyncio.wait_for(receive(), remaining)
        except asyncio.TimeoutError:
            raise RequestBodyError(408, "request_timeout") from None
        if message.get("type") == "http.disconnect":
            raise RequestBodyError(400, "malformed_request")
        chunk = message.get("body", b"")
        received += len(chunk)
        if received > limits.max_body_bytes:
            raise RequestBodyError(413, "request_too_large")
        parts.append(chunk)
        if not message.get("more_body", False):
            return b"".join(parts)


async def _handle_asgi_body(
    headers: Mapping[str, str],
    receive: Callable,
    limits: Limits,
    run_hard_check: HardCheck,
    score_quality: QualityScore,
) -> _Answer:
    try:
        declared = _declared_length(headers.get("content-length"))
        if declared is not None and declared > limits.max_body_bytes:
            raise RequestBodyError(413, "request_too_large")
        raw = await _read_asgi_body(receive, limits)
    except RequestBodyError as error:
        return _refusal(error.status, error.code, close_connection=True)
    answer, candidate = _candidate_from_body(raw)
    if answer is not None:
        return answer
    try:
        result = await run_output_check_async(candidate, run_hard_check, score_quality, limits.check_timeout_seconds)
    except Exception as error:  # noqa: BLE001 - every failure is a non-verdict answer
        return _answer_for_check_error(error)
    return _Answer(status=200, body=result)


async def _respond_asgi(answer: _Answer, method: str, send: Callable) -> None:
    body = _json_bytes(answer.body)
    headers = [
        (b"content-type", b"application/json"),
        (b"cache-control", b"no-store"),
        (b"content-length", str(len(body)).encode("latin-1")),
        *((name.encode("latin-1"), value.encode("latin-1")) for name, value in answer.headers),
    ]
    if answer.close_connection:
        headers.append((b"connection", b"close"))
    await send({"type": "http.response.start", "status": answer.status, "headers": headers})
    await send({"type": "http.response.body", "body": b"" if method == "HEAD" else body})
