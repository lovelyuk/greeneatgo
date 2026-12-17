"""Forgotten password for operator accounts: a 6-digit code by SMS to the number on file, then a new password."""
import hashlib
import hmac
import json
import re
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.repositories.supabase_http import SupabaseHttpError
from app.routers import password_reset as pr
from app.routers.password_reset import (
    PasswordResetCodeConfirm, PasswordResetConfirm, PasswordResetRequest, confirm_password_reset,
    confirm_password_reset_code, request_password_reset,
)
from app.services.sms import SmsDeliveryError

TOKEN = "A" * 43
RID = "11111111-2222-4333-8444-555555555555"
SETTINGS = SimpleNamespace(otp_pepper="unit-test-pepper")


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


def _keyed(request_id, code):
    return hmac.new(b"unit-test-pepper", f"operator-reset:{request_id}:{code}".encode(), hashlib.sha256).hexdigest()


@patch("app.routers.password_reset.get_settings", return_value=SETTINGS)
@patch("app.routers.password_reset.send_text_sms")
@patch("app.routers.password_reset.JoinRepository")
def test_request_texts_a_code_to_the_number_on_file_and_stores_only_a_keyed_hash(repo_class, sms, _settings):
    repo, calls = _repo(repo_class, {"password_reset_sms_begin": {"status": "sent", "user_id": "u1", "phone": "01077776666"}})
    out = request_password_reset(PasswordResetRequest(email="Owner@Example.test", phone="010-1234-5678"))
    args = calls[0][1]
    texted_to, text = sms.call_args.args
    code = re.search(r"인증번호 ([0-9]{6})", text).group(1)
    assert texted_to == "01077776666"                    # the number on the account, not what was typed
    assert text == pr.reset_message(code) and "http" not in text
    assert args["p_email"] == "owner@example.test" and args["p_phone"] == "01012345678" and args["p_ttl_minutes"] == 10
    assert args["p_code_hash"] == _keyed(args["p_request_id"], code) and code not in json.dumps(args)
    assert out["data"] == {"requested": True, "request_id": args["p_request_id"], "valid_minutes": 10}


@pytest.mark.parametrize("status", ["ignored", "throttled"])
@patch("app.routers.password_reset.get_settings", return_value=SETTINGS)
@patch("app.routers.password_reset.send_text_sms")
@patch("app.routers.password_reset.JoinRepository")
def test_unknown_account_wrong_number_and_throttle_answer_like_success_and_send_nothing(repo_class, sms, _settings, status):
    _repo(repo_class, {"password_reset_sms_begin": {"status": status}})
    out = request_password_reset(PasswordResetRequest(email="nobody@example.test", phone="01012345678"))
    assert out["ok"] and set(out["data"]) == {"requested", "request_id", "valid_minutes"} and out["data"]["requested"] is True
    sms.assert_not_called()


@patch("app.routers.password_reset.get_settings", return_value=SETTINGS)
@patch("app.routers.password_reset.send_text_sms", side_effect=SmsDeliveryError())
@patch("app.routers.password_reset.JoinRepository")
def test_sms_failure_is_reported_and_the_unsendable_code_is_removed(repo_class, _sms, _settings):
    repo, calls = _repo(repo_class, {"password_reset_sms_begin": {"status": "sent", "user_id": "u1", "phone": "01012345678"}})
    with pytest.raises(HTTPException) as caught:
        request_password_reset(PasswordResetRequest(email="o@example.test", phone="01012345678"))
    assert (caught.value.status_code, caught.value.detail["code"]) == (503, "SMS_UNAVAILABLE")
    table, params = repo.client.rest_delete.call_args.args
    assert table == "password_reset_requests" and params == {"id": f"eq.{calls[0][1]['p_request_id']}"}


@patch("app.routers.password_reset.get_settings", return_value=SETTINGS)
@patch("app.routers.password_reset.JoinRepository")
def test_before_the_migration_every_step_says_not_ready(repo_class, _settings):
    def missing(name):
        return SupabaseHttpError(404, '{"code":"PGRST202","message":"Could not find the function public.%s"}' % name)
    _repo(repo_class, {name: missing(name) for name in ("password_reset_sms_begin", "password_reset_sms_claim", "password_reset_claim")})
    for call in (lambda: request_password_reset(PasswordResetRequest(email="o@example.test", phone="01012345678")),
                 lambda: confirm_password_reset_code(PasswordResetCodeConfirm(request_id=RID, code="123456", password="new-password-1")),
                 lambda: confirm_password_reset(PasswordResetConfirm(token=TOKEN, password="new-password-1"))):
        with pytest.raises(HTTPException) as caught:
            call()
        assert caught.value.detail["code"] == "MIGRATION_REQUIRED"


@patch("app.routers.password_reset.get_settings", return_value=SETTINGS)
@patch("app.routers.password_reset.JoinRepository")
def test_the_code_sets_the_password_once_and_is_spent(repo_class, _settings):
    repo, calls = _repo(repo_class, {"password_reset_sms_claim": {"status": "claimed", "user_id": "u1"}, "password_reset_finish": {"updated": 1}})
    out = confirm_password_reset_code(PasswordResetCodeConfirm(request_id=RID, code="123456", password="new-password-1"))
    assert out["data"] == {"changed": True}
    repo.client.auth_admin_set_password.assert_called_once_with("u1", "new-password-1")
    h = _keyed(RID, "123456")
    assert calls == [("password_reset_sms_claim", {"p_request_id": RID, "p_code_hash": h}),
                     ("password_reset_finish", {"p_token_hash": h, "p_done": True})]


@patch("app.routers.password_reset.get_settings", return_value=SETTINGS)
@patch("app.routers.password_reset.JoinRepository")
def test_a_wrong_expired_or_used_code_changes_nothing(repo_class, _settings):
    repo, calls = _repo(repo_class, {"password_reset_sms_claim": {"status": "invalid"}})
    with pytest.raises(HTTPException) as caught:
        confirm_password_reset_code(PasswordResetCodeConfirm(request_id=RID, code="000000", password="new-password-1"))
    assert (caught.value.status_code, caught.value.detail["code"]) == (400, "RESET_CODE_INVALID")
    repo.client.auth_admin_set_password.assert_not_called()
    assert len(calls) == 1


@pytest.mark.parametrize("status,code", [(422, "PASSWORD_REJECTED"), (500, "SUPABASE_ERROR")])
@patch("app.routers.password_reset.get_settings", return_value=SETTINGS)
@patch("app.routers.password_reset.JoinRepository")
def test_a_failed_change_releases_the_code_for_another_try(repo_class, _settings, status, code):
    repo, calls = _repo(repo_class, {"password_reset_sms_claim": {"status": "claimed", "user_id": "u1"}, "password_reset_finish": {"updated": 1}})
    repo.client.auth_admin_set_password.side_effect = SupabaseHttpError(status, '{"msg":"weak_password"}')
    with pytest.raises(HTTPException) as caught:
        confirm_password_reset_code(PasswordResetCodeConfirm(request_id=RID, code="123456", password="new-password-1"))
    assert caught.value.detail["code"] == code
    assert calls[-1] == ("password_reset_finish", {"p_token_hash": _keyed(RID, "123456"), "p_done": False})


@patch("app.routers.password_reset.JoinRepository")
def test_a_link_mailed_before_the_switch_still_works_once(repo_class):
    repo, calls = _repo(repo_class, {"password_reset_claim": {"status": "claimed", "user_id": "u1"}, "password_reset_finish": {"updated": 1}})
    assert confirm_password_reset(PasswordResetConfirm(token=TOKEN, password="new-password-1"))["data"] == {"changed": True}
    h = hashlib.sha256(TOKEN.encode()).hexdigest()
    assert calls == [("password_reset_claim", {"p_token_hash": h}), ("password_reset_finish", {"p_token_hash": h, "p_done": True})]
    _repo(repo_class, {"password_reset_claim": {"status": "invalid"}})
    with pytest.raises(HTTPException) as caught:
        confirm_password_reset(PasswordResetConfirm(token=TOKEN, password="new-password-1"))
    assert caught.value.detail["code"] == "RESET_LINK_INVALID"


def test_input_rules():
    for bad in ({"token": TOKEN, "password": "short"}, {"token": "x", "password": "long-enough-1"},
                {"token": TOKEN + "/../x", "password": "long-enough-1"}):
        with pytest.raises(ValidationError):
            PasswordResetConfirm(**bad)
    for bad in ({"email": "not-an-address", "phone": "01012345678"}, {"email": "a@example.test", "phone": "02-123-4567"},
                {"email": "a@example.test", "phone": ""}, {"email": "a@example.test"}):
        with pytest.raises(ValidationError):
            PasswordResetRequest(**bad)
    assert PasswordResetRequest(email="a@example.test", phone="010 1234-5678").phone == "01012345678"
    for bad in ({"request_id": RID, "code": "12345", "password": "long-enough-1"}, {"request_id": RID, "code": "12345a", "password": "long-enough-1"},
                {"request_id": "x", "code": "123456", "password": "long-enough-1"}, {"request_id": RID, "code": "123456", "password": "short"}):
        with pytest.raises(ValidationError):
            PasswordResetCodeConfirm(**bad)
    # The code hash can never be presented to the link endpoint: its input has characters a link token cannot carry.
    with pytest.raises(ValidationError):
        PasswordResetConfirm(token=f"operator-reset:{RID}:123456", password="long-enough-1")


def test_no_mail_is_sent_from_this_module():
    source = open(pr.__file__, encoding="utf-8").read()
    assert "sendgrid" not in source.lower() and "urlopen" not in source


@patch("app.routers.password_reset.get_settings", return_value=SETTINGS)
@patch("app.routers.password_reset.send_text_sms")
@patch("app.routers.password_reset.JoinRepository")
def test_the_steps_work_over_http_without_a_login(repo_class, sms, _settings):
    from fastapi.testclient import TestClient
    from app.main import app
    _repo(repo_class, {"password_reset_sms_begin": {"status": "ignored"}, "password_reset_sms_claim": {"status": "invalid"},
                       "password_reset_claim": {"status": "invalid"}})
    client = TestClient(app)
    answer = client.post("/v1/auth/password-reset/request", json={"email": "nobody@example.test", "phone": "010-1234-5678"})
    assert answer.status_code == 200 and answer.json()["data"]["requested"] is True and answer.json()["data"]["valid_minutes"] == 10
    assert client.post("/v1/auth/password-reset/request", json={"email": "nobody@example.test"}).status_code == 422
    refused = client.post("/v1/auth/password-reset/confirm-code", json={"request_id": answer.json()["data"]["request_id"], "code": "123456", "password": "new-password-1"})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (400, "RESET_CODE_INVALID")
    refused = client.post("/v1/auth/password-reset/confirm", json={"token": TOKEN, "password": "new-password-1"})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (400, "RESET_LINK_INVALID")
    sms.assert_not_called()
