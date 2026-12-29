"""Keep-alive connections to Supabase.

A new TLS connection per query made one counter scan pay for 5 to 10 handshakes.
Rules that keep money safe:
- a write (anything but GET) is sent once and never repeated here, because a lost
  answer does not mean the database did nothing;
- only a GET that failed on a reused connection is tried again, once, on a new one;
- a connection that sat idle, or that the server already closed, is not reused.
"""
from __future__ import annotations

import select
import threading
import time
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from urllib.error import URLError
from urllib.parse import urlsplit

TIMEOUT = 30
MAX_IDLE_CONNECTIONS = 16
# Wall-clock seconds: a serverless instance may be frozen between two requests.
IDLE_GET_SECONDS = 15.0
IDLE_WRITE_SECONDS = 5.0

_lock = threading.Lock()
_idle: dict[tuple[str, str], list[tuple[HTTPConnection, float]]] = {}


def _usable(conn: HTTPConnection, since: float, max_idle: float) -> bool:
    if conn.sock is None or not 0 <= time.time() - since <= max_idle:
        return False
    try:
        # Readable while nothing was asked: the server closed it.
        return not select.select([conn.sock], [], [], 0)[0]
    except (OSError, ValueError):
        return False


def _take(origin: tuple[str, str], max_idle: float) -> HTTPConnection | None:
    while True:
        with _lock:
            waiting = _idle.get(origin)
            if not waiting:
                return None
            conn, since = waiting.pop()
        if _usable(conn, since, max_idle):
            return conn
        conn.close()


def _give_back(origin: tuple[str, str], conn: HTTPConnection) -> None:
    with _lock:
        waiting = _idle.setdefault(origin, [])
        if len(waiting) < MAX_IDLE_CONNECTIONS:
            waiting.append((conn, time.time()))
            return
    conn.close()


def _exchange(origin, conn: HTTPConnection, method: str, target: str, headers: dict, data: bytes | None):
    try:
        try:
            conn.request(method, target, body=data, headers=headers)
        except OSError as exc:
            raise URLError(exc) from exc   # what urlopen raised here
        response = conn.getresponse()
        body = response.read()
    except BaseException:
        conn.close()
        raise
    if response.will_close:
        conn.close()
    else:
        _give_back(origin, conn)
    return response.status, body


def _timed_out(exc: Exception) -> bool:
    return isinstance(exc, TimeoutError) or isinstance(getattr(exc, "reason", None), TimeoutError)


def send(method: str, url: str, headers: dict[str, str], data: bytes | None = None) -> tuple[int, bytes]:
    """One HTTP exchange; returns (status, body) for every status."""
    parts = urlsplit(url)
    origin = (parts.scheme, parts.netloc)
    target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
    reused = _take(origin, IDLE_GET_SECONDS if method == "GET" else IDLE_WRITE_SECONDS)
    if reused is not None:
        try:
            return _exchange(origin, reused, method, target, headers, data)
        except (OSError, HTTPException) as exc:
            if method != "GET" or _timed_out(exc):
                raise
    factory = HTTPSConnection if parts.scheme == "https" else HTTPConnection
    return _exchange(origin, factory(parts.netloc, timeout=TIMEOUT), method, target, headers, data)
