"""사원 삭제 (DELETE /admin/employees/{user_id}) — 회사에서만 빼고 앱 계정은 개인 회원으로."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app.routers.admin import remove_employee

UID = "11111111-2222-4333-8444-555555555555"


def _run(repo_class, *, rows, patched=True, user_id=UID):
    repo = repo_class.return_value
    repo.client.rest_get.return_value = rows
    repo.client.rest_patch.return_value = [{"id": user_id}] if patched else []
    repo.client.rest_delete.return_value = [{}]
    actor = SimpleNamespace(id="admin-1", company_id="c1", role="company_admin", status="active")
    with patch("app.routers.admin._company_admin", return_value=actor) as who:
        out = remove_employee(user_id, "bearer")
        assert who.call_args.kwargs.get("acting") == "employees.remove"
        return repo, out


@patch("app.routers.admin.JoinRepository")
def test_the_member_becomes_a_personal_member_again(repo_class):
    repo, out = _run(repo_class, rows=[{"id": UID, "point_balance": 0, "point_reserved": 0}])
    assert out["data"]["removed"] is True
    table, where, values = repo.client.rest_patch.call_args.args
    assert table == "app_users"
    # Only this company's employee row is touched.
    assert where == {"id": f"eq.{UID}", "company_id": "eq.c1", "role": "eq.employee"}
    assert (values["role"], values["company_id"], values["group_id"], values["status"]) == ("customer", None, None, "active")
    assert values["employee_no"] is None and values["department"] is None
    # Never null: the column is NOT NULL, and a null here made the database refuse every removal.
    assert values["monthly_limit"] == 200000 and all(values[k] is not None for k in ("role", "status", "monthly_limit"))
    # Phone stays so another company's list can link the same person.
    assert "phone" not in values and "phone_verified_at" not in values
    # This company's registration row for the person is removed.
    assert repo.client.rest_delete.call_args.args == ("employee_bulk_invites", {"company_id": "eq.c1", "claimed_by": f"eq.{UID}"})


@patch("app.routers.admin.JoinRepository")
def test_company_points_must_be_settled_first(repo_class):
    for balance, reserved in ((3000, 0), (0, 500)):
        repo_class.reset_mock()
        with pytest.raises(HTTPException) as caught:
            _run(repo_class, rows=[{"id": UID, "point_balance": balance, "point_reserved": reserved}])
        assert (caught.value.status_code, caught.value.detail["code"]) == (409, "EMPLOYEE_HAS_POINTS")
        repo_class.return_value.client.rest_patch.assert_not_called()
        repo_class.return_value.client.rest_delete.assert_not_called()


@patch("app.routers.admin.JoinRepository")
def test_someone_else_or_already_removed_is_404(repo_class):
    with pytest.raises(HTTPException) as caught:
        _run(repo_class, rows=[])
    assert caught.value.status_code == 404
    repo_class.return_value.client.rest_patch.assert_not_called()
    # Moved away between the read and the write: nothing else is deleted.
    repo_class.reset_mock()
    with pytest.raises(HTTPException) as caught:
        _run(repo_class, rows=[{"id": UID, "point_balance": 0}], patched=False)
    assert caught.value.status_code == 404
    repo_class.return_value.client.rest_delete.assert_not_called()


@patch("app.routers.admin.JoinRepository")
def test_a_malformed_id_is_404_without_queries(repo_class):
    with pytest.raises(HTTPException) as caught:
        _run(repo_class, rows=[], user_id="bulk:abc")
    assert caught.value.status_code == 404
    repo_class.return_value.client.rest_get.assert_not_called()
