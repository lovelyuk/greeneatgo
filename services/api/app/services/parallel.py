"""Run an independent read next to the main work of a request."""
from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor
from contextvars import copy_context

_pool = ThreadPoolExecutor(max_workers=16, thread_name_prefix="read")


def start(fn, *args, **kwargs) -> Future:
    """Start `fn` now; `.result()` waits for it and raises what it raised.

    For reads only. The request's context (acting company) goes along."""
    return _pool.submit(copy_context().run, fn, *args, **kwargs)
