"""One company-admin login for several companies: the list, the switch, and joining by invitation."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.repositories.supabase_http import SupabaseHttpError
from app.routers import company_memberships, invites

AUTH = {"Authorization": "Bearer fixture"}
USER = "11111111-1111-4111-8111-111111111111"
A, B, C = ("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc")
COMPANIES = [{"id": A, "name": "합성게임", "biz_reg_no": "123-45-67890", "sub_biz_no": None},
             {"id": B, "name": "합성게임", "biz_reg_no": "123-45-67890", "sub_biz_no": "0001"},
             {"id": C, "name": "남의회사", "biz_reg_no": "999-99-99999", "sub_biz_no": None}]


@pytest.fixture
def harness():
    app = FastAPI()
    app.include_router(company_memberships.router, prefix="/v1")
    app.include_router(invites.router, prefix="/v1")
    state = {"profile": SimpleNamespace(id=USER, role="company_admin", status="active", company_id=A), "members": [{"company_id": A}, {"company_id": B}],
             "rpc": [], "rpc_error": None, "table": True, "posts": [], "email": "admin@co.test",
             "invite": {"id": "inv-1", "token": "tok", "role": "company_admin", "company_id": B, "email": "admin@co.test", "status": "pending",
                        "expires_at": (datetime.now(timezone.utc) + timedelta(days=3)).isoformat()}}

    def rest_get(table, params):
        if table == "company_admin_memberships":
            if not state["table"]:
                raise SupabaseHttpError(404, '{"code":"PGRST205","message":"Could not find the table public.company_admin_memberships"}')
            assert params["user_id"] == f"eq.{USER}"
            return state["members"]
        if table == "companies":
            wanted = params["id"][4:-1].split(",")
            return [row for row in COMPANIES if row["id"] in wanted]
        if table == "invites":
            return [state["invite"]] if state["invite"] else []
        raise AssertionError(table)

    def rpc(name, args):
        state["rpc"].append((name, args))
        if state["rpc_error"]:
            raise SupabaseHttpError(400, state["rpc_error"])
        return {"company_id": args.get("p_company_id") or B, "changed": True}

    with patch("app.routers.company_memberships.JoinRepository") as one, patch("app.routers.invites.JoinRepository") as two:
        for repo_class in (one, two):
            repo = repo_class.return_value
            repo.auth_user_from_token.side_effect = lambda token: SimpleNamespace(id=USER, email=state["email"])
            repo.get_profile.side_effect = lambda *a, **k: state["profile"]
            repo.client.rest_get.side_effect = rest_get
            repo.client.rpc.side_effect = rpc
            repo.client.rest_post.side_effect = lambda *a, **k: state["posts"].append(a) or [{}]
        yield TestClient(app), state


def test_list_shows_only_this_logins_companies_current_first(harness):
    client, state = harness
    state["profile"].company_id = B
    data = client.get("/v1/admin/company/memberships", headers=AUTH).json()["data"]
    assert data["available"] is True
    assert [(item["company_id"], item["sub_biz_no"], item["current"]) for item in data["items"]] == [(B, "0001", True), (A, None, False)]
    # A database without 0094: just the company the login already works in.
    state["table"] = False
    old = client.get("/v1/admin/company/memberships", headers=AUTH).json()["data"]
    assert old["available"] is False and [item["company_id"] for item in old["items"]] == [B]


def test_switch_goes_through_the_database_check(harness):
    client, state = harness
    done = client.post("/v1/admin/company/switch", json={"company_id": B}, headers=AUTH)
    assert done.status_code == 200 and done.json()["data"] == {"company_id": B, "changed": True}
    assert state["rpc"] == [("company_admin_switch_company", {"p_user_id": USER, "p_company_id": B})]
    state["rpc_error"] = "NOT_A_MEMBER"
    refused = client.post("/v1/admin/company/switch", json={"company_id": C}, headers=AUTH)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (403, "NOT_A_MEMBER")
    state["rpc_error"] = '{"code":"PGRST202","message":"Could not find the function public.company_admin_switch_company"}'
    assert client.post("/v1/admin/company/switch", json={"company_id": B}, headers=AUTH).json()["detail"]["code"] == "MIGRATION_REQUIRED"
    sent = len(state["rpc"])
    assert client.post("/v1/admin/company/switch", json={"company_id": "nope"}, headers=AUTH).status_code == 422
    assert client.post("/v1/admin/company/switch", json={"company_id": B, "user_id": "x"}, headers=AUTH).status_code == 422
    assert len(state["rpc"]) == sent


@pytest.mark.parametrize("role,status,company", [("employee", "active", A), ("merchant_admin", "active", None), ("company_admin", "paused", A), ("company_admin", "active", None)])
def test_only_an_active_company_admin(harness, role, status, company):
    client, state = harness
    state["profile"] = SimpleNamespace(id=USER, role=role, status=status, company_id=company)
    assert client.get("/v1/admin/company/memberships", headers=AUTH).status_code == 403
    assert client.post("/v1/admin/company/switch", json={"company_id": B}, headers=AUTH).status_code == 403
    assert state["rpc"] == []


def test_an_existing_company_admin_adds_the_invited_company(harness):
    client, state = harness
    done = client.post("/v1/invites/tok/claim", json={"display_name": None}, headers=AUTH)
    assert done.status_code == 200 and done.json()["data"]["added_company_id"] == B
    assert state["rpc"] == [("company_admin_join_company", {"p_user_id": USER, "p_invite_id": "inv-1"})]
    assert state["posts"] == []                                   # no second profile is created


def test_the_invitation_must_be_for_this_logins_email_and_role(harness):
    client, state = harness
    state["email"] = "someone-else@co.test"
    assert client.post("/v1/invites/tok/claim", json={}, headers=AUTH).json()["detail"]["code"] == "INVITE_EMAIL_MISMATCH"
    state["email"] = "admin@co.test"
    state["invite"] = {**state["invite"], "email": "admin@co.test", "role": "merchant_admin", "company_id": None, "merchant_id": "m"}
    assert client.post("/v1/invites/tok/claim", json={}, headers=AUTH).json()["detail"]["code"] == "USER_PROFILE_EXISTS"
    state["invite"] = {**state["invite"], "role": "company_admin", "company_id": B}
    state["profile"] = SimpleNamespace(id=USER, role="employee", status="active", company_id=A)
    assert client.post("/v1/invites/tok/claim", json={}, headers=AUTH).json()["detail"]["code"] == "USER_PROFILE_EXISTS"
    assert state["rpc"] == []


def test_a_texted_invitation_without_an_address_joins_the_login_that_holds_the_link(harness):
    client, state = harness
    state["invite"] = {**state["invite"], "email": None}
    answer = client.post("/v1/invites/tok/claim", json={}, headers=AUTH)
    assert answer.status_code == 200 and answer.json()["data"]["invite_status"] == "accepted"
    assert [name for name, _ in state["rpc"]] == ["company_admin_join_company"]
