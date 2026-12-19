"""A platform admin manages one company's profile and staff on its behalf (X-Acting-Company)."""
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services.join_flow import UserProfile

AUTH = {"Authorization": "Bearer fixture"}
COMPANY = "22222222-2222-4222-8222-222222222222"
OTHER = "33333333-3333-4333-8333-333333333333"
MERCHANT = "44444444-4444-4444-8444-444444444444"
ACT = {**AUTH, "X-Acting-Company": COMPANY}


def _profile(role, company_id=None):
    return UserProfile(id=f"{role}-1", email="a@example.test", display_name="운영자", role=role, status="active", company_id=company_id)


@pytest.fixture
def harness():
    """One fake repository behind every router, so a request runs through the real app and middleware."""
    state = {"profile": _profile("platform_admin"), "companies": {COMPANY: {"id": COMPANY, "name": "합성상사", "status": "invited"}},
             "calls": [], "patched": [], "rpc": []}

    def rest_get(table, params):
        state["calls"].append((table, dict(params)))
        if table == "companies":
            wanted = params.get("id", "")
            return [row for cid, row in state["companies"].items() if cid in wanted]
        if table == "company_invite_codes":
            return [{"code": "GE-TEST1-TEST2", "is_active": True}]
        if table == "merchant_companies":
            return [{"company_id": COMPANY, "status": "active", "subsidy_enabled": True, "unit_price": 8000, "company_subsidy_amount": 1500}]
        if table == "app_users" and params.get("role") == "eq.employee" and params.get("select") == "company_id":
            return [{"company_id": COMPANY}, {"company_id": COMPANY}]
        if table == "employee_bulk_invites" and params.get("select") == "company_id":
            return [{"company_id": COMPANY}]
        return []

    def rest_patch(table, params, values):
        state["patched"].append((table, dict(params), dict(values)))
        return [{"id": COMPANY, **values}]

    def rpc(name, args):
        state["rpc"].append((name, args))
        return 1

    with ExitStack() as stack:
        for module in ("admin", "me", "platform", "company_merchants"):
            repo = stack.enter_context(patch(f"app.routers.{module}.JoinRepository")).return_value
            repo.auth_user_from_token.return_value = SimpleNamespace(id="u1", email="a@example.test")
            repo.get_profile.side_effect = lambda *a, **k: state["profile"]
            repo.client.rest_get.side_effect = rest_get
            repo.client.rest_patch.side_effect = rest_patch
            repo.client.rpc.side_effect = rpc
        yield TestClient(app), state


NEW = {"name": "김신입", "phone": "010-3333-4444", "department": "영업팀", "employee_no": "E100"}


def test_platform_admin_registers_an_employee_for_the_chosen_company(harness):
    client, state = harness
    answer = client.post("/v1/admin/employees/invites", headers=ACT, json=NEW)
    assert answer.status_code == 200, answer.text
    assert state["rpc"] == [("confirm_employee_bulk_invites", {"p_company_id": COMPANY, "p_rows": [
        {"department": "영업팀", "display_name": "김신입", "employee_no": "E100", "phone": "01033334444"}]})]
    # The list and the upload form work the same way.
    assert client.get("/v1/admin/employees", headers=ACT).status_code == 200
    assert client.get("/v1/admin/employees/template", headers=ACT).status_code == 200
    scoped = [params for table, params in state["calls"] if table in ("app_users", "employee_bulk_invites") and "company_id" in params]
    assert scoped and all(params["company_id"] == f"eq.{COMPANY}" for params in scoped)


def test_without_the_header_a_platform_admin_is_refused_as_before(harness):
    client, state = harness
    assert client.post("/v1/admin/employees/invites", headers=AUTH, json=NEW).status_code == 403
    assert client.get("/v1/admin/employees", headers=AUTH).status_code == 403
    assert state["rpc"] == []


@pytest.mark.parametrize("method,path,body", [
    ("get", "/v1/admin/meal-policy", None),
    ("put", "/v1/admin/meal-policy", {"enabled": True}),
    ("post", "/v1/admin/employees/11111111-1111-4111-8111-111111111111/points/charge", {"amount": 1000, "reason": "x"}),
    ("post", "/v1/admin/employees/11111111-1111-4111-8111-111111111111/points/adjust", {"target_balance": 0, "reason": "x"}),
    ("patch", "/v1/admin/employees/11111111-1111-4111-8111-111111111111/limit", {"monthly_limit": 1}),
    ("get", "/v1/admin/company/merchants", None),
])
def test_the_header_opens_nothing_beyond_profile_and_staff(harness, method, path, body):
    client, state = harness
    answer = getattr(client, method)(path, headers=ACT, **({"json": body} if body is not None else {}))
    assert answer.status_code in (403, 404, 422), (path, answer.status_code, answer.text)
    if answer.status_code == 422:      # refused by input validation before any work
        assert state["rpc"] == [] and state["patched"] == []
    assert state["rpc"] == [] and state["patched"] == []


@pytest.mark.parametrize("role,company", [("company_admin", OTHER), ("merchant_admin", None), ("employee", OTHER), ("customer", None)])
def test_only_a_platform_admin_may_send_the_header(harness, role, company):
    client, state = harness
    state["profile"] = _profile(role, company)
    for answer in (client.post("/v1/admin/employees/invites", headers=ACT, json=NEW), client.get("/v1/admin/employees", headers=ACT),
                   client.get("/v1/me", headers=ACT),
                   client.patch("/v1/me/company", headers=ACT, json={"name": "가로채기"})):
        assert answer.status_code in (403, 422), answer.text
    assert state["rpc"] == [] and state["patched"] == []


@pytest.mark.parametrize("value", ["not-a-uuid", OTHER, "' or 1=1 --", COMPANY + ",x"])
def test_a_malformed_or_unknown_company_is_refused(harness, value):
    client, state = harness
    answer = client.post("/v1/admin/employees/invites", headers={**AUTH, "X-Acting-Company": value}, json=NEW)
    assert answer.status_code == 403, answer.text
    assert state["rpc"] == []
    assert client.get("/v1/me", headers={**AUTH, "X-Acting-Company": value}).status_code == 403


def test_a_suspended_platform_admin_cannot_act(harness):
    client, state = harness
    state["profile"] = UserProfile(id="p", email="a@example.test", display_name="x", role="platform_admin", status="rejected")
    assert client.post("/v1/admin/employees/invites", headers=ACT, json=NEW).status_code == 403


def test_me_shows_the_company_and_who_is_really_logged_in(harness):
    client, state = harness
    data = client.get("/v1/me", headers=ACT).json()["data"]
    assert data["role"] == "platform_admin" and data["company_id"] == COMPANY
    assert data["acting"] == {"company_id": COMPANY, "company_name": "합성상사", "sections": ["company-info", "employees"]}
    assert data["company"]["name"] == "합성상사"
    plain = client.get("/v1/me", headers=AUTH).json()["data"]
    assert plain["acting"] is None and plain["company"] is None and plain["company_id"] is None


def test_company_profile_is_saved_for_the_chosen_company_only(harness):
    client, state = harness
    body = {"name": "합성상사", "biz_reg_no": "214-86-50345", "representative_name": "홍길동", "contact_phone": "02-000-0000"}
    answer = client.patch("/v1/me/company", headers=ACT, json=body)
    assert answer.status_code == 200, answer.text
    table, params, values = state["patched"][0]
    assert (table, params) == ("companies", {"id": f"eq.{COMPANY}"}) and values["representative_name"] == "홍길동"
    state["patched"].clear()
    assert client.patch("/v1/me/company", headers=AUTH, json=body).status_code == 403      # no header: still refused
    assert state["patched"] == []


def test_the_header_does_not_leak_into_the_next_request(harness):
    client, state = harness
    assert client.get("/v1/admin/employees", headers=ACT).status_code == 200
    assert client.get("/v1/admin/employees", headers=AUTH).status_code == 403


def test_platform_admin_activates_an_invited_company_and_nothing_else(harness):
    client, state = harness
    path = f"/v1/admin/platform/merchants/{MERCHANT}/companies/{COMPANY}/activate"
    answer = client.post(path, headers=AUTH)
    assert answer.status_code == 200 and answer.json()["data"] == {"company_id": COMPANY, "company_status": "active", "changed": True}
    # Only the status, and only while it is still 'invited'.
    assert state["patched"] == [("companies", {"id": f"eq.{COMPANY}", "status": "eq.invited"}, {"status": "active"})]

    state["patched"].clear()
    state["companies"][COMPANY]["status"] = "active"            # pressed again: fine, nothing written
    assert client.post(path, headers=AUTH).json()["data"]["changed"] is False
    state["companies"][COMPANY]["status"] = "suspended"         # any other state is not ours to open
    assert client.post(path, headers=AUTH).status_code == 409
    other = "99999999-9999-4999-8999-999999999999"              # not a company of this restaurant
    assert client.post(f"/v1/admin/platform/merchants/{MERCHANT}/companies/{other}/activate", headers=AUTH).status_code == 404
    assert client.post(f"/v1/admin/platform/merchants/{MERCHANT}/companies/nope/activate", headers=AUTH).status_code == 422
    for role in ("merchant_admin", "company_admin"):
        state["profile"] = _profile(role, COMPANY if role == "company_admin" else None)
        state["companies"][COMPANY]["status"] = "invited"
        assert client.post(path, headers=AUTH).status_code == 403
    assert state["patched"] == []


def test_platform_lists_a_restaurants_companies_with_staff_counts(harness):
    client, state = harness
    items = client.get(f"/v1/admin/platform/merchants/{MERCHANT}/companies", headers=AUTH).json()["data"]["items"]
    assert items == [{"company_id": COMPANY, "name": "합성상사", "biz_reg_no": None, "sub_biz_no": None, "company_status": "invited",
                      "contact_email": None, "link_status": "active", "subsidy_enabled": True, "prepurchase_enabled": False,
                      "employee_count": 2, "staged_count": 1, "admin_count": 0}]
    state["profile"] = _profile("merchant_admin")
    assert client.get(f"/v1/admin/platform/merchants/{MERCHANT}/companies", headers=AUTH).status_code == 403
    assert client.get("/v1/admin/platform/merchants/nope/companies", headers=AUTH).status_code == 422
