"""업체 상세에서 담당자 연락처 변경 (PATCH /admin/merchant/companies/{id}/contact-phone)."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app.routers.merchant_admin import update_company_contact_phone
from app.schemas import MerchantCompanyContactPhoneUpdateRequest

COMPANY = {"id": "c1", "name": "(주)예시", "contact_email": "a@example.invalid", "contact_phone": "01011112222"}


def _run(repo_class, *, pending, company, phone):
    repo = repo_class.return_value
    repo.client.rest_get.side_effect = lambda table, params: pending if table == "invites" else []
    repo.client.rest_patch.return_value = [{}]
    actor = SimpleNamespace(id="actor-1", email="owner@example.test")
    with patch("app.routers.merchant_admin._merchant_admin", return_value=(actor, "m1")), \
            patch("app.routers.merchant_admin._require_company_link") as link, \
            patch("app.routers.merchant_admin._company_rows", return_value=[company] if company else []), \
            patch("app.routers.merchant_admin._deliver_company_invite") as deliver:
        out = update_company_contact_phone("c1", MerchantCompanyContactPhoneUpdateRequest(contact_phone=phone), "bearer")
        link.assert_called_once()
        deliver.assert_not_called()  # saving a number never sends a text
        return repo, out


@patch("app.routers.merchant_admin.JoinRepository")
def test_the_number_is_saved_as_digits_and_a_waiting_invitation_follows_it(repo_class):
    pending = [{"id": "inv-1", "status": "pending", "phone": "01011112222"}]
    repo, out = _run(repo_class, pending=pending, company=COMPANY, phone="010-3333-4444")
    patches = [c.args for c in repo.client.rest_patch.call_args_list]
    assert patches == [("companies", {"id": "eq.c1"}, {"contact_phone": "01033334444"}),
                       ("invites", {"id": "eq.inv-1"}, {"phone": "01033334444"})]
    repo.client.rest_post.assert_not_called()
    assert out["data"]["company"]["contact_phone"] == "01033334444"
    assert out["data"]["invite_pending"] is True


@patch("app.routers.merchant_admin.JoinRepository")
def test_without_a_waiting_invitation_only_the_company_changes(repo_class):
    repo, out = _run(repo_class, pending=[], company=COMPANY, phone="01033334444")
    assert [c.args for c in repo.client.rest_patch.call_args_list] == [("companies", {"id": "eq.c1"}, {"contact_phone": "01033334444"})]
    assert out["data"]["invite_pending"] is False
    assert repo.client.rest_get.call_args.args[1]["status"] == "eq.pending"


@patch("app.routers.merchant_admin.JoinRepository")
@pytest.mark.parametrize("phone,status,code", [
    ("02-1234-5678", 422, "INVALID_PHONE"),
    ("010-12-34", 422, "INVALID_PHONE"),
    ("010 1111 2222", 409, "CONTACT_PHONE_UNCHANGED"),
])
def test_a_number_that_is_not_a_mobile_or_is_the_same_changes_nothing(repo_class, phone, status, code):
    with pytest.raises(HTTPException) as caught:
        _run(repo_class, pending=[], company=COMPANY, phone=phone)
    assert (caught.value.status_code, caught.value.detail["code"]) == (status, code)
    repo_class.return_value.client.rest_patch.assert_not_called()


@patch("app.routers.merchant_admin.JoinRepository")
def test_unknown_company_is_404(repo_class):
    with pytest.raises(HTTPException) as caught:
        _run(repo_class, pending=[], company=None, phone="01033334444")
    assert caught.value.status_code == 404
    repo_class.return_value.client.rest_patch.assert_not_called()
