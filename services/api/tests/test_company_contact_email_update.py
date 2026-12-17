"""업체 추가 뒤 담당자 이메일 변경 (PATCH /admin/merchant/companies/{id}/contact-email)."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.routers.merchant_admin import update_company_contact_email
from app.schemas import MerchantCompanyContactEmailUpdateRequest


def _run(repo_class, *, invites, company, email):
    repo = repo_class.return_value
    repo.client.rest_get.side_effect = lambda table, params: invites if table == "invites" else []
    repo.client.rest_post.side_effect = lambda table, values: [{**values, "id": "inv-new"}]
    repo.client.rest_patch.return_value = [{}]
    actor = SimpleNamespace(id="actor-1", email="owner@example.test")
    with patch("app.routers.merchant_admin._merchant_admin", return_value=(actor, "m1")), \
            patch("app.routers.merchant_admin._require_company_link") as link, \
            patch("app.routers.merchant_admin._company_rows", return_value=[company] if company else []), \
            patch("app.routers.merchant_admin._merchant_name", return_value="그린잇"), \
            patch("app.routers.merchant_admin._deliver_company_invite",
                  side_effect=lambda repo, invite, name, **kw: {**invite, "email_send_status": "sent"}) as deliver:
        out = update_company_contact_email("c1", MerchantCompanyContactEmailUpdateRequest(contact_email=email), "bearer")
        link.assert_called_once()
        return repo, deliver, out


COMPANY = {"id": "c1", "name": "(주)엠게임", "contact_email": "wrong@mgame.com", "contact_phone": None}


@patch("app.routers.merchant_admin.JoinRepository")
def test_before_joining_the_invitation_moves_to_the_new_address(repo_class):
    invites = [{"id": "inv-old", "status": "pending", "email": "wrong@mgame.com"}]
    repo, deliver, out = _run(repo_class, invites=invites, company=COMPANY, email="Right@MGame.com")
    patches = [c.args for c in repo.client.rest_patch.call_args_list]
    assert ("companies", {"id": "eq.c1"}, {"contact_email": "right@mgame.com"}) in patches
    assert ("invites", {"id": "eq.inv-old"}, {"status": "expired"}) in patches
    table, values = repo.client.rest_post.call_args.args
    assert table == "invites"
    assert (values["role"], values["company_id"], values["email"], values["invited_by"]) == ("company_admin", "c1", "right@mgame.com", "actor-1")
    assert len(values["token"]) >= 32
    assert deliver.call_count == 1
    assert out["data"]["invite_reissued"] is True
    assert out["data"]["company"]["contact_email"] == "right@mgame.com"
    assert out["data"]["invite"]["email_send_status"] == "sent"


@patch("app.routers.merchant_admin.JoinRepository")
def test_a_company_never_invited_gets_its_first_invitation_at_the_new_address(repo_class):
    repo, deliver, out = _run(repo_class, invites=[], company=COMPANY, email="right@mgame.com")
    assert repo.client.rest_post.call_args.args[1]["email"] == "right@mgame.com"
    assert deliver.call_count == 1 and out["data"]["invite_reissued"] is True


@patch("app.routers.merchant_admin.JoinRepository")
def test_after_joining_only_the_contact_email_changes(repo_class):
    invites = [{"id": "inv-1", "status": "accepted", "email": "wrong@mgame.com"}]
    repo, deliver, out = _run(repo_class, invites=invites, company=COMPANY, email="right@mgame.com")
    patches = [c.args for c in repo.client.rest_patch.call_args_list]
    assert patches == [("companies", {"id": "eq.c1"}, {"contact_email": "right@mgame.com"})]
    repo.client.rest_post.assert_not_called()
    deliver.assert_not_called()
    assert out["data"]["invite_reissued"] is False and out["data"]["invite"] is None


@patch("app.routers.merchant_admin.JoinRepository")
def test_same_address_changes_nothing(repo_class):
    with pytest.raises(HTTPException) as caught:
        _run(repo_class, invites=[], company=COMPANY, email="WRONG@mgame.com")
    assert (caught.value.status_code, caught.value.detail["code"]) == (409, "CONTACT_EMAIL_UNCHANGED")
    repo_class.return_value.client.rest_patch.assert_not_called()
    repo_class.return_value.client.rest_post.assert_not_called()


@patch("app.routers.merchant_admin.JoinRepository")
def test_unknown_company_is_404(repo_class):
    with pytest.raises(HTTPException) as caught:
        _run(repo_class, invites=[], company=None, email="right@mgame.com")
    assert caught.value.status_code == 404
    repo_class.return_value.client.rest_patch.assert_not_called()


def test_the_address_must_look_like_an_email():
    with pytest.raises(ValidationError):
        MerchantCompanyContactEmailUpdateRequest(contact_email="not-an-email")
