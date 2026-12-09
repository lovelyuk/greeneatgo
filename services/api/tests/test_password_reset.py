"""Forgotten password for operator accounts: request a link by mail, set a new password with it."""
import hashlib
import io
import json
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import HTTPError

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.repositories.supabase_http import SupabaseHttpError
from app.routers import password_reset as pr
from app.routers.password_reset import (
    PasswordResetConfirm, PasswordResetRequest, confirm_password_reset, request_password_reset, send_reset_mail,
)

TOKEN = "A" * 43
SETTINGS = SimpleNamespace(admin_app_url="https://admin.example.test", sendgrid_api_key="sg-key",
                           invite_email_from="밥대리 <no-reply@example.test>")


def _repo(repo_class, results):
    repo = repo_class.return_value
    calls = []

    def rpc(name, args):
        calls.append((name, args))
        out = results[name]
        if isinstance(out, Exception):
            raise out
        return out

    repo.client.rpc.side_effect = rpc
    return repo, calls


@patch("app.routers.password_reset.send_reset_mail", return_value=True)
@patch("app.routers.password_reset.JoinRepository")
def test_request_mails_a_link_and_stores_only_its_hash(repo_class, mail):
    repo, calls = _repo(repo_class, {"password_reset_begin": {"status": "sent", "user_id": "u1", "email": "Owner@Example.test"}})
    out = request_password_reset(PasswordResetRequest(email="  owner@example.test "[2:-1]))
    assert out == pr.REQUESTED
    args = calls[0][1]
    mailed_to, token = mail.call_args.args
    assert mailed_to == "Owner@Example.test"           # the address on the account, not what was typed
    assert args["p_token_hash"] == hashlib.sha256(token.encode()).hexdigest() and token not in json.dumps(args)
    assert len(token) >= 40 and args["p_ttl_minutes"] == 30 and args["p_email"] == "owner@example.test"


@pytest.mark.parametrize("status", ["ignored", "throttled"])
@patch("app.routers.password_reset.send_reset_mail")
@patch("app.routers.password_reset.JoinRepository")
def test_unknown_address_and_throttle_answer_like_success_and_send_nothing(repo_class, mail, status):
    _repo(repo_class, {"password_reset_begin": {"status": status}})
    assert request_password_reset(PasswordResetRequest(email="nobody@example.test")) == pr.REQUESTED
    mail.assert_not_called()


@patch("app.routers.password_reset.send_reset_mail", return_value=False)
@patch("app.routers.password_reset.JoinRepository")
def test_mail_failure_is_reported_and_the_unsendable_link_is_removed(repo_class, _mail):
    repo, calls = _repo(repo_class, {"password_reset_begin": {"status": "sent", "user_id": "u1", "email": "o@example.test"}})
    with pytest.raises(HTTPException) as caught:
        request_password_reset(PasswordResetRequest(email="o@example.test"))
    assert (caught.value.status_code, caught.value.detail["code"]) == (503, "MAIL_UNAVAILABLE")
    table, params = repo.client.rest_delete.call_args.args
    assert table == "password_reset_requests" and params == {"token_hash": f"eq.{calls[0][1]['p_token_hash']}"}


@patch("app.routers.password_reset.JoinRepository")
def test_before_the_migration_both_steps_say_not_ready(repo_class):
    missing = SupabaseHttpError(404, '{"code":"PGRST202","message":"Could not find the function public.password_reset_begin"}')
    _repo(repo_class, {"password_reset_begin": missing,
                       "password_reset_claim": SupabaseHttpError(404, '{"code":"PGRST202","message":"public.password_reset_claim"}')})
    for call in (lambda: request_password_reset(PasswordResetRequest(email="o@example.test")),
                 lambda: confirm_password_reset(PasswordResetConfirm(token=TOKEN, password="new-password-1"))):
        with pytest.raises(HTTPException) as caught:
            call()
        assert caught.value.detail["code"] == "MIGRATION_REQUIRED"


@patch("app.routers.password_reset.JoinRepository")
def test_confirm_sets_the_password_once_and_spends_the_link(repo_class):
    repo, calls = _repo(repo_class, {"password_reset_claim": {"status": "claimed", "user_id": "u1"}, "password_reset_finish": {"updated": 1}})
    out = confirm_password_reset(PasswordResetConfirm(token=TOKEN, password="new-password-1"))
    assert out["data"] == {"changed": True}
    repo.client.auth_admin_set_password.assert_called_once_with("u1", "new-password-1")
    h = hashlib.sha256(TOKEN.encode()).hexdigest()
    assert calls == [("password_reset_claim", {"p_token_hash": h}), ("password_reset_finish", {"p_token_hash": h, "p_done": True})]


@patch("app.routers.password_reset.JoinRepository")
def test_a_used_expired_or_wrong_link_changes_nothing(repo_class):
    repo, calls = _repo(repo_class, {"password_reset_claim": {"status": "invalid"}})
    with pytest.raises(HTTPException) as caught:
        confirm_password_reset(PasswordResetConfirm(token=TOKEN, password="new-password-1"))
    assert (caught.value.status_code, caught.value.detail["code"]) == (400, "RESET_LINK_INVALID")
    repo.client.auth_admin_set_password.assert_not_called()
    assert len(calls) == 1


@pytest.mark.parametrize("status,code", [(422, "PASSWORD_REJECTED"), (500, "SUPABASE_ERROR")])
@patch("app.routers.password_reset.JoinRepository")
def test_a_failed_change_releases_the_link_for_another_try(repo_class, status, code):
    repo, calls = _repo(repo_class, {"password_reset_claim": {"status": "claimed", "user_id": "u1"}, "password_reset_finish": {"updated": 1}})
    repo.client.auth_admin_set_password.side_effect = SupabaseHttpError(status, '{"msg":"weak_password"}')
    with pytest.raises(HTTPException) as caught:
        confirm_password_reset(PasswordResetConfirm(token=TOKEN, password="new-password-1"))
    assert caught.value.detail["code"] == code
    assert calls[-1] == ("password_reset_finish", {"p_token_hash": hashlib.sha256(TOKEN.encode()).hexdigest(), "p_done": False})


def test_input_rules():
    for bad in ({"token": TOKEN, "password": "short"}, {"token": "x", "password": "long-enough-1"},
                {"token": TOKEN + "/../x", "password": "long-enough-1"}):
        with pytest.raises(ValidationError):
            PasswordResetConfirm(**bad)
    for bad in ("not-an-address", "a b@example.test", ""):
        with pytest.raises(ValidationError):
            PasswordResetRequest(email=bad)


def test_mail_carries_the_admin_link_without_click_tracking_and_fails_closed():
    sent = []

    class Ok:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self): return b""

    def opener(request, timeout):
        sent.append(request)
        return Ok()

    with patch("app.routers.password_reset.get_settings", return_value=SETTINGS):
        assert send_reset_mail("Owner@Example.test", TOKEN, opener=opener) is True
        body = json.loads(sent[0].data)
        assert body["personalizations"][0]["to"] == [{"email": "owner@example.test"}]
        assert f"https://admin.example.test/?reset={TOKEN}" in body["content"][0]["value"]
        assert body["tracking_settings"]["click_tracking"] == {"enable": False, "enable_text": False}
        assert body["from"]["email"] == "no-reply@example.test"
        assert sent[0].full_url == "https://api.sendgrid.com/v3/mail/send"

        def rejected(request, timeout):
            raise HTTPError(request.full_url, 403, "Forbidden", {}, io.BytesIO(b"{}"))
        assert send_reset_mail("o@example.test", TOKEN, opener=rejected) is False
    with patch("app.routers.password_reset.get_settings", return_value=SimpleNamespace(**{**SETTINGS.__dict__, "sendgrid_api_key": ""})):
        assert send_reset_mail("o@example.test", TOKEN, opener=opener) is False
    assert len(sent) == 1


@patch("app.routers.password_reset.send_reset_mail", return_value=True)
@patch("app.routers.password_reset.JoinRepository")
def test_both_steps_work_over_http_without_a_login(repo_class, _mail):
    from fastapi.testclient import TestClient
    from app.main import app
    _repo(repo_class, {"password_reset_begin": {"status": "ignored"}, "password_reset_claim": {"status": "invalid"}})
    client = TestClient(app)
    answer = client.post("/v1/auth/password-reset/request", json={"email": "nobody@example.test"})
    assert (answer.status_code, answer.json()["data"]) == (200, {"requested": True, "valid_minutes": 30})
    assert client.post("/v1/auth/password-reset/request", json={"email": "nope"}).status_code == 422
    refused = client.post("/v1/auth/password-reset/confirm", json={"token": TOKEN, "password": "new-password-1"})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (400, "RESET_LINK_INVALID")
