"""The company-admin invitation is a text message (Solapi): link to sign up, PC address written out. No mail."""
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.routers import invites, merchant_admin
from app.schemas import CompanyInviteSendRequest, InviteAcceptRequest, MerchantCompanyCreateAndLinkRequest
from app.services import company_invites
from app.services.company_invites import invitation_message, send_company_invitation
from app.services.sms import SmsDelivery, SmsDeliveryError, normalize_mobile

SETTINGS = SimpleNamespace(admin_app_url="https://admin.example.com")


def test_contact_email_is_required_by_the_form_schema():
    with pytest.raises(ValidationError):
        MerchantCompanyCreateAndLinkRequest.model_validate({"name": "Acme"})


def test_mobile_numbers_are_reduced_to_digits_and_everything_else_is_refused():
    assert normalize_mobile("010-1234-5678") == "01012345678" and normalize_mobile(" 011 234 5678 ") == "0112345678"
    for bad in ("02-123-4567", "0101234", "", None, 1012345678, "+82 10 1234 5678"):
        assert normalize_mobile(bad) is None


@patch("app.services.company_invites.get_settings", return_value=SETTINGS)
def test_the_text_names_both_sides_and_carries_the_link_and_the_pc_address(_settings):
    text = invitation_message(company_name="Acme\n상사", sender_name="돈토식당", token="secret-token")
    assert text.startswith("[밥대리] 돈토식당에서 Acme 상사 관리자로 초대했어요.")
    assert "https://admin.example.com/?invite=secret-token" in text
    assert text.endswith("PC 주소: admin.example.com")


@patch("app.services.company_invites.get_settings", return_value=SETTINGS)
@patch("app.services.company_invites.send_text_sms", return_value=SmsDelivery(message_id="M1"))
def test_the_invitation_is_texted_to_the_contact_mobile(sms, _settings):
    result = send_company_invitation(phone="010-1234-5678", company_name="Acme", token="secret-token", sender_name="돈토식당")
    assert (result.status, result.message_id) == ("sent", "M1")
    to, text = sms.call_args.args
    assert to == "01012345678" and "/?invite=secret-token" in text


@patch("app.services.company_invites.get_settings", return_value=SETTINGS)
def test_no_mobile_or_a_provider_failure_is_a_failed_delivery_not_an_exception(_settings):
    with patch("app.services.company_invites.send_text_sms") as sms:
        for missing in (None, "", "02-123-4567"):
            assert send_company_invitation(phone=missing, company_name="Acme", token="t").status == "failed"
        sms.assert_not_called()
    with patch("app.services.company_invites.send_text_sms", side_effect=SmsDeliveryError()):
        result = send_company_invitation(phone="01012345678", company_name="Acme", token="t")
    assert result.status == "failed" and "문자" in result.error


def test_no_mail_is_sent_from_the_invitation_module():
    source = open(company_invites.__file__, encoding="utf-8").read()
    assert "sendgrid" not in source.lower() and "urlopen" not in source


# ---- restaurant side: (re)send with the mobile on file or a corrected one
ACTOR = SimpleNamespace(id="m-admin", email="owner@restaurant.test")
PENDING = {"id": "inv-1", "token": "tok", "role": "company_admin", "company_id": "c-1", "email": None, "phone": "01011112222",
           "status": "pending", "expires_at": "2099-01-01T00:00:00+00:00"}


def _resend(invite_rows, company, payload=None):
    repo = MagicMock()
    repo.client.rest_get.return_value = [dict(row) for row in invite_rows]
    repo.client.rest_post.side_effect = lambda table, values: [{"id": "inv-new", **values}]
    repo.client.rest_patch.side_effect = lambda table, params, values: [{**PENDING, **values}] if table == "invites" else [values]
    sent = []

    def deliver(*, phone, company_name, token, sender_name=None):
        sent.append((phone, company_name, sender_name))
        return company_invites.InviteDelivery("sent", message_id="M1")

    with patch.object(merchant_admin, "JoinRepository", return_value=repo), \
         patch.object(merchant_admin, "_merchant_admin", return_value=(ACTOR, "m-1")), \
         patch.object(merchant_admin, "_require_company_link"), \
         patch.object(merchant_admin, "_company_rows", return_value=[company] if company else []), \
         patch.object(merchant_admin, "_company_name", return_value=(company or {}).get("name", "Acme")), \
         patch.object(merchant_admin, "_merchant_name", return_value="돈토식당"), \
         patch.object(merchant_admin, "send_company_invitation", side_effect=deliver):
        out = merchant_admin.resend_company_invite("c-1", payload, token="t")
    return out, sent, repo


def test_resend_texts_the_number_on_file():
    out, sent, repo = _resend([PENDING], {"id": "c-1", "name": "Acme", "contact_phone": "010-1111-2222", "contact_email": None})
    assert sent == [("01011112222", "Acme", "돈토식당")] and out["data"]["invite"]["email_send_status"] == "sent"
    assert not any(call.args[0] == "companies" for call in repo.client.rest_patch.call_args_list)


def test_a_typed_number_replaces_the_contact_number_and_the_invite_follows_it():
    out, sent, repo = _resend([PENDING], {"id": "c-1", "name": "Acme", "contact_phone": "010-1111-2222"},
                              CompanyInviteSendRequest(phone="010-9999-8888"))
    assert sent == [("01099998888", "Acme", "돈토식당")]
    patched = [(call.args[0], call.args[2]) for call in repo.client.rest_patch.call_args_list]
    assert ("companies", {"contact_phone": "01099998888"}) in patched and ("invites", {"phone": "01099998888"}) in patched


def test_first_invitation_needs_a_mobile_but_no_email():
    out, sent, repo = _resend([], {"id": "c-1", "name": "Acme", "contact_phone": "01011112222", "contact_email": None})
    assert out["data"]["created"] is True and sent == [("01011112222", "Acme", "돈토식당")]
    created = repo.client.rest_post.call_args.args[1]
    assert created["phone"] == "01011112222" and created["email"] is None
    for company, payload, code in (({"id": "c-1", "name": "Acme", "contact_phone": None}, None, "INVITE_PHONE_MISSING"),
                                   ({"id": "c-1", "name": "Acme", "contact_phone": "02-123-4567"}, None, "INVITE_PHONE_MISSING"),
                                   ({"id": "c-1", "name": "Acme", "contact_phone": None}, CompanyInviteSendRequest(phone="1234"), "INVALID_PHONE")):
        with pytest.raises(HTTPException) as caught:
            _resend([], company, payload)
        assert caught.value.detail["code"] == code


# ---- invited side: the sign-up page shows who invites, and keeps the recovery number
def _accept_repo(invite):
    repo = MagicMock()
    repo.client.rest_get.side_effect = lambda table, params: {
        "invites": [dict(invite)], "companies": [{"name": "Acme"}], "app_users": [{"merchant_id": "m-1"}], "merchants": [{"name": "돈토식당"}]}[table]
    repo.client.rest_patch.side_effect = lambda table, params, values: [{"id": "x"}]
    repo.client.auth_admin_create_user.return_value = SimpleNamespace(id="u-1", email="boss@example.com")
    repo.client.rest_post.return_value = [{"id": "u-1"}]
    return repo


INVITE = {**PENDING, "invited_by": "m-admin", "merchant_id": None}


def test_the_invite_page_is_told_the_company_and_the_restaurant():
    with patch.object(invites, "JoinRepository", return_value=_accept_repo(INVITE)):
        data = invites.get_invite("tok")["data"]
    assert (data["company_name"], data["merchant_name"], data["phone"]) == ("Acme", "돈토식당", "01011112222")


def test_accept_stores_the_recovery_number_and_survives_a_database_without_the_column():
    from app.repositories.supabase_http import SupabaseHttpError
    repo = _accept_repo(INVITE)
    with patch.object(invites, "JoinRepository", return_value=repo):
        out = invites.accept_invite("tok", InviteAcceptRequest(password="long-enough-pass", email="boss@example.com", phone="010-1234-5678"))
    assert out["data"]["invite_status"] == "accepted"
    assert ("app_users", {"id": "eq.u-1"}, {"admin_phone": "01012345678"}) in [call.args for call in repo.client.rest_patch.call_args_list]

    repo = _accept_repo(INVITE)

    def patch_(table, params, values):
        if "admin_phone" in values:
            raise SupabaseHttpError(400, '{"code":"PGRST204","message":"admin_phone"}')
        return [{"id": "x"}]

    repo.client.rest_patch.side_effect = patch_
    with patch.object(invites, "JoinRepository", return_value=repo):
        assert invites.accept_invite("tok", InviteAcceptRequest(password="long-enough-pass", email="boss@example.com", phone="01012345678"))["data"]["invite_status"] == "accepted"

    repo = _accept_repo(INVITE)
    with patch.object(invites, "JoinRepository", return_value=repo), pytest.raises(HTTPException) as caught:
        invites.accept_invite("tok", InviteAcceptRequest(password="long-enough-pass", email="boss@example.com", phone="02-123-4567"))
    assert caught.value.detail["code"] == "INVALID_PHONE"
    repo.client.auth_admin_create_user.assert_not_called()
