"""An operator registers the mobile number that receives the password-reset code (PUT /me/admin-phone)."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app.repositories.supabase_http import SupabaseHttpError
from app.routers import me as me_router
from app.schemas import AdminPhoneUpdateRequest


def _repo(repo_class, role="merchant_admin", status="active"):
    repo = repo_class.return_value
    repo.auth_user_from_token.return_value = SimpleNamespace(id="u-1", email="owner@example.test")
    repo.get_profile.return_value = SimpleNamespace(id="u-1", role=role, status=status)
    repo.client.rest_patch.side_effect = lambda table, params, values: [values]
    return repo


@pytest.mark.parametrize("role", ["merchant_admin", "company_admin", "platform_admin"])
@patch.object(me_router, "JoinRepository")
def test_an_operator_saves_their_own_number_as_digits(repo_class, role):
    repo = _repo(repo_class, role)
    out = me_router.update_admin_phone(AdminPhoneUpdateRequest(phone="010-1234-5678"), token="t")
    assert out["data"] == {"admin_phone": "01012345678"}
    assert repo.client.rest_patch.call_args.args == ("app_users", {"id": "eq.u-1"}, {"admin_phone": "01012345678"})


@patch.object(me_router, "JoinRepository")
def test_app_members_bad_numbers_and_an_old_database_are_refused(repo_class):
    for role, status in (("employee", "active"), ("customer", "active"), ("merchant_admin", "pending")):
        repo = _repo(repo_class, role, status)
        with pytest.raises(HTTPException) as caught:
            me_router.update_admin_phone(AdminPhoneUpdateRequest(phone="01012345678"), token="t")
        assert caught.value.status_code == 403
        repo.client.rest_patch.assert_not_called()
    repo = _repo(repo_class)
    with pytest.raises(HTTPException) as caught:
        me_router.update_admin_phone(AdminPhoneUpdateRequest(phone="02-1234-5678"), token="t")
    assert caught.value.detail["code"] == "INVALID_PHONE"
    repo.client.rest_patch.side_effect = SupabaseHttpError(400, '{"code":"PGRST204","message":"Could not find the admin_phone column"}')
    with pytest.raises(HTTPException) as caught:
        me_router.update_admin_phone(AdminPhoneUpdateRequest(phone="01012345678"), token="t")
    assert (caught.value.status_code, caught.value.detail["code"]) == (409, "MIGRATION_REQUIRED")
