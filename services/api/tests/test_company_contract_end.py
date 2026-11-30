"""Restaurant ends a company contract, restores it, or deletes a company it never traded with."""
from types import SimpleNamespace
from uuid import UUID
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app.repositories.supabase_http import SupabaseHttpError
from app.routers.company_merchants import link_merchant
from app.routers.merchant_admin import (
    _company_links, _require_company_link, delete_unused_company, restore_company_contract,
    terminate_company_contract, update_company_contract,
)
from app.routers.transactions import COMPANY_REFUSAL_CODES, consume_meal
from app.schemas import MerchantCompanyContractUpdateRequest
from app.services.join_flow import JoinFlowError

ACTOR = SimpleNamespace(id="actor-1", email="owner@example.test")
NO_COLUMN = SupabaseHttpError(400, '{"code":"42703","message":"column merchant_companies.ended_at does not exist"}')


def _repo(repo_class, link, records=()):
    repo = repo_class.return_value
    patched = []

    def rest_get(table, params):
        if table == "merchant_companies":
            return [dict(link)] if link else []
        return [{"company_id": "c1"}] if table in records else []

    def rest_patch(table, params, values):
        patched.append((table, dict(values)))
        return [{**(link or {}), **values}]

    repo.client.rest_get.side_effect = rest_get
    repo.client.rest_patch.side_effect = rest_patch
    return repo, patched


def _admin():
    return patch("app.routers.merchant_admin._merchant_admin", return_value=(ACTOR, "m1"))


LINK = {"id": "link-1", "merchant_id": "m1", "company_id": "c1", "status": "active", "ended_at": None, "unit_price": 8000}


@patch("app.routers.merchant_admin.JoinRepository")
def test_ending_a_contract_pauses_the_link_and_marks_who_ended_it(repo_class):
    repo, patched = _repo(repo_class, LINK)
    with _admin():
        out = terminate_company_contract("c1", "bearer")
    table, values = patched[0]
    assert table == "merchant_companies" and values["status"] == "paused" and values["ended_by"] == "actor-1" and values["ended_at"]
    assert patched[1] == ("company_merchants", {"is_active": False})
    assert out["data"]["link"]["status"] == "paused"


@patch("app.routers.merchant_admin.JoinRepository")
def test_restoring_clears_the_end_marker_and_keeps_the_terms(repo_class):
    repo, patched = _repo(repo_class, {**LINK, "status": "paused", "ended_at": "2026-11-30T00:00:00Z"})
    with _admin():
        out = restore_company_contract("c1", "bearer")
    assert patched[0] == ("merchant_companies", {"status": "active", "ended_at": None, "ended_by": None})
    assert patched[1] == ("company_merchants", {"is_active": True})
    assert out["data"]["link"]["unit_price"] == 8000


@patch("app.routers.merchant_admin.JoinRepository")
def test_before_the_migration_ending_says_so_and_nothing_else_breaks(repo_class):
    repo, _ = _repo(repo_class, LINK)
    repo.client.rest_patch.side_effect = NO_COLUMN
    with _admin(), pytest.raises(HTTPException) as caught:
        terminate_company_contract("c1", "bearer")
    assert caught.value.detail["code"] == "MIGRATION_REQUIRED"
    # Lists keep loading without the column.
    seen = []

    def rest_get(table, params):
        seen.append(params["select"])
        if "ended_at" in params["select"]:
            raise NO_COLUMN
        return [{"id": "link-1", "status": "active"}]

    bare = SimpleNamespace(client=SimpleNamespace(rest_get=rest_get))
    assert _company_links(bare, {"merchant_id": "eq.m1"}) == [{"id": "link-1", "status": "active", "ended_at": None}]
    assert len(seen) == 2


def test_an_ended_contract_can_be_read_but_not_changed():
    ended = {**LINK, "status": "paused", "ended_at": "2026-11-30T00:00:00Z"}
    repo = SimpleNamespace(client=SimpleNamespace(rest_get=lambda table, params: [ended]))
    assert _require_company_link(repo, "m1", "c1", allow_ended=True)["status"] == "paused"
    with pytest.raises(JoinFlowError) as caught:
        _require_company_link(repo, "m1", "c1")
    assert "해지" in caught.value.message
    with patch("app.routers.merchant_admin.JoinRepository") as repo_class, _admin():
        _repo(repo_class, ended)
        with pytest.raises(HTTPException) as refused:
            update_company_contract("c1", MerchantCompanyContractUpdateRequest(settlement_cycle="month_end", unit_price=9000), "bearer")
        assert refused.value.status_code == 403
        repo_class.return_value.client.rest_patch.assert_not_called()


@patch("app.routers.merchant_admin.JoinRepository")
def test_delete_is_refused_with_the_reason_when_records_exist(repo_class):
    repo, _ = _repo(repo_class, LINK, records=("app_users", "meal_transactions"))
    with _admin(), pytest.raises(HTTPException) as caught:
        delete_unused_company("c1", "bearer")
    assert (caught.value.status_code, caught.value.detail["code"], caught.value.detail["records"]) == (409, "COMPANY_HAS_RECORDS", ["직원 계정", "식사 기록"])
    assert "계약 해지" in caught.value.detail["message"]
    repo.client.rpc.assert_not_called()


@patch("app.routers.merchant_admin.JoinRepository")
def test_delete_of_an_unused_company_goes_through_the_atomic_function(repo_class):
    repo, _ = _repo(repo_class, LINK)
    repo.client.rpc.return_value = {"deleted": True, "company_id": "c1", "name": "잘못 등록"}
    with _admin():
        out = delete_unused_company("c1", "bearer")
    assert repo.client.rpc.call_args.args == ("merchant_delete_unused_company", {"p_actor_id": "actor-1", "p_merchant_id": "m1", "p_company_id": "c1"})
    assert out["data"]["deleted"] is True
    # The database has the last word: a row the pre-check did not see still stops it.
    for body, status, code in (('{"message":"COMPANY_HAS_RECORDS"}', 409, "COMPANY_HAS_RECORDS"),
                               ('{"code":"PGRST202","message":"Could not find the function public.merchant_delete_unused_company"}', 400, "MIGRATION_REQUIRED"),
                               ('{"message":"FORBIDDEN"}', 403, "FORBIDDEN")):
        repo.client.rpc.side_effect = SupabaseHttpError(400, body)
        with _admin(), pytest.raises(HTTPException) as caught:
            delete_unused_company("c1", "bearer")
        assert (caught.value.status_code, caught.value.detail["code"]) == (status, code)


@patch("app.routers.merchant_admin.JoinRepository")
def test_a_company_of_another_restaurant_cannot_be_touched(repo_class):
    repo, patched = _repo(repo_class, None)
    for call in (terminate_company_contract, restore_company_contract, delete_unused_company):
        with _admin(), pytest.raises(HTTPException) as caught:
            call("c1", "bearer")
        assert caught.value.status_code == 403
    assert patched == [] and not repo.client.rpc.called


# ------------------------------------------------------------------ the company cannot switch it back on
@patch("app.routers.company_merchants._active_merchant", return_value={"id": "m1", "name": "그린잇"})
@patch("app.routers.company_merchants._actor", return_value=SimpleNamespace(id="ca", company_id="c1"))
@patch("app.routers.company_merchants.JoinRepository")
def test_company_cannot_restart_a_contract_the_restaurant_ended(repo_class, _actor, _merchant):
    repo = repo_class.return_value
    repo.client.rest_get.return_value = [{"id": "link-1", "status": "paused", "ended_at": "2026-11-30T00:00:00Z"}]
    with pytest.raises(HTTPException) as caught:
        link_merchant(UUID("11111111-1111-4111-8111-111111111111"), "bearer")
    assert (caught.value.status_code, caught.value.detail["code"]) == (403, "CONTRACT_ENDED")
    repo.client.rest_patch.assert_not_called()
    # A pause the company made itself can still be undone by the company.
    repo.client.rest_get.return_value = [{"id": "link-1", "status": "paused", "ended_at": None}]
    with patch("app.routers.company_merchants._set_legacy"):
        assert link_merchant(UUID("11111111-1111-4111-8111-111111111111"), "bearer")["data"]["link_status"] == "active"
    assert repo.client.rest_patch.call_args.args[2] == {"status": "active"}


# ------------------------------------------------------------------ paying after the end
def _meal_repo(link):
    calls = []
    repo = SimpleNamespace(client=SimpleNamespace(
        rest_get=lambda table, params: [link] if table == "merchant_companies" else [{"name": "합성테크"}],
        rpc=lambda name, args: calls.append((name, args)) or {"remaining": 1, "duplicate": False}))
    return repo, calls


EMPLOYEE = SimpleNamespace(id="u1", role="employee", status="active", company_id="c1")
MERCHANT = {"id": "m1", "name": "그린잇"}


def test_company_ledger_is_refused_after_the_contract_ended_and_offers_the_personal_voucher():
    repo, calls = _meal_repo({"unit_price": 8000, "status": "paused", "subsidy_enabled": False})
    with pytest.raises(HTTPException) as caught:
        consume_meal(repo, EMPLOYEE, MERCHANT, "key-12345678")
    assert (caught.value.status_code, caught.value.detail["code"]) == (400, "CONTRACT_ENDED")
    assert calls == [] and "CONTRACT_ENDED" in COMPANY_REFUSAL_CODES


def test_a_subsidized_voucher_already_bought_is_still_used_after_the_contract_ended():
    repo, calls = _meal_repo({"unit_price": 8000, "status": "paused", "subsidy_enabled": True})
    out = consume_meal(repo, EMPLOYEE, MERCHANT, "key-12345678")
    assert calls[0][0] == "consume_subsidized_voucher" and out["pay_type"] == "subsidized"
    # An active contract is unchanged.
    repo, calls = _meal_repo({"unit_price": 8000, "status": "active", "subsidy_enabled": False})
    assert consume_meal(repo, EMPLOYEE, MERCHANT, "key-12345678") == {"ledger_amount": 8000}
