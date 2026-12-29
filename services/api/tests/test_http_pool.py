import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest

from app.repositories import http_pool
from app.repositories.supabase_http import SupabaseHttpClient, SupabaseHttpError


@pytest.fixture
def server():
    state = SimpleNamespace(connections=0, requests=[], drop_next=False)

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def setup(self):
            super().setup()
            state.connections += 1

        def _answer(self):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            state.requests.append((self.command, self.path, body))
            if state.drop_next:          # received, then no answer
                state.drop_next = False
                self.close_connection = True
                return
            status = 409 if "conflict" in self.path else 200
            answer = b'[{"id": 1}]' if status == 200 else b'{"code": "NO_VOUCHER"}'
            self.send_response(status)
            self.send_header("Content-Length", str(len(answer)))
            self.end_headers()
            self.wfile.write(answer)

        do_GET = do_POST = _answer

        def log_message(self, *_args):
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    http_pool._idle.clear()
    state.client = SupabaseHttpClient(SimpleNamespace(
        supabase_url=f"http://127.0.0.1:{httpd.server_port}", supabase_service_role_key="k", supabase_anon_key="a"))
    yield state
    http_pool._idle.clear()
    httpd.shutdown()


def test_queries_share_one_connection_and_errors_keep_it(server):
    assert server.client.rest_get("t", {"select": "id"}) == [{"id": 1}]
    with pytest.raises(SupabaseHttpError) as caught:
        server.client.rpc("conflict", {"a": 1})
    assert caught.value.status == 409 and "NO_VOUCHER" in caught.value.body
    assert server.client.rpc("ok", {"a": 1}) == [{"id": 1}]
    assert server.connections == 1 and len(server.requests) == 3


def test_a_charge_whose_answer_was_lost_is_never_sent_twice(server):
    server.client.rest_get("t", {})
    server.drop_next = True
    with pytest.raises(OSError):
        server.client.rpc("consume_voucher", {"p": 1})
    assert [r[0] for r in server.requests].count("POST") == 1


def test_a_read_on_a_dead_connection_is_tried_once_more(server):
    server.client.rest_get("t", {})
    server.drop_next = True
    assert server.client.rest_get("t", {}) == [{"id": 1}]
    assert server.connections == 2


def test_an_idle_connection_is_not_reused(server, monkeypatch):
    server.client.rest_get("t", {})
    now = time.time()
    monkeypatch.setattr(http_pool.time, "time", lambda: now + http_pool.IDLE_WRITE_SECONDS + 1)
    server.client.rpc("consume_voucher", {})
    assert server.connections == 2


def test_parallel_reads_do_not_mix_answers(server):
    from app.services.parallel import start
    reads = [start(server.client.rest_get, "t", {"n": str(i)}) for i in range(40)]
    assert all(read.result() == [{"id": 1}] for read in reads)
    assert len(server.requests) == 40 and server.connections <= 16
