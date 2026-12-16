"""Restaurant side of a prepaid purchase refund: list, reject, and the one provider cancellation."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.repositories.supabase_http import SupabaseHttpError
from app.routers.prepurchase_refunds import router
from app.services.kiwoom_payment import KiwoomCancellationOutcomeUnknown, KiwoomPaymentError

AUTH = {"Authorization": "Bearer fixture"}
MERCHANT, ADMIN, COMPANY = "22222222-2222-4222-8222-222222222222", "11111111-1111-4111-8111-111111111111", "33333333-3333-4333-8333-333333333333"
ORDER = "GE-P-" + "a" * 32
URL = "/v1/admin/merchant/prepurchase-refunds"
CLAIM = {"refund_request_id": "r1", "order_id": ORDER, "provider_payment_key": "TRX-1", "payment_method": "CARD", "refund_amount": 75000,
         "provider_succeeded": False, "acquired": True, "processing_token": "tok-1", "duplicate": False}


@pytest.fixture
def harness():
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    state = {"rpc": [], "claim": dict(CLAIM), "rpc_error": {}, "rows": [], "cancel": [], "cancel_error": None, "missing": False}
    with patch("app.routers.prepurchase_refunds.JoinRepository") as repo_class, patch(
        "app.routers.prepurchase_refunds._merchant_admin", return_value=(SimpleNamespace(id=ADMIN), MERCHANT)), patch(
        "app.routers.prepurchase_refunds.get_settings", return_value=SimpleNamespace(kiwoompay_base_url="https://pg.test", kiwoompay_authorization_key="key", kiwoompay_cpid="CPID0001")), patch(
        "app.routers.prepurchase_refunds.cancel_payment") as cancel:
        def rpc(name, args):
            state["rpc"].append((name, args))
            if name in state["rpc_error"]:
                raise SupabaseHttpError(400, state["rpc_error"][name])
            if name == "claim_company_prepurchase_refund":
                return state["claim"]
            if name == "mark_purchase_order_refund_provider_attempt_started":
                return {"status": "provider_in_flight"}
            if name == "finalize_purchase_order_refund":
                return {"status": "completed", "refund_amount": 75000}
            return {}

        def rest_get(table, params):
            if table == "company_prepurchase_orders":
                if state["missing"]:
                    raise SupabaseHttpError(400, '{"code":"42703","message":"column company_prepurchase_orders.refund_requested_at does not exist"}')
                state["params"] = dict(params)
                return state["rows"]
            return [{"id": COMPANY, "name": "선구매상사"}]

        def do_cancel(*args, **kwargs):
            state["cancel"].append((args, kwargs))
            if state["cancel_error"]:
                raise state["cancel_error"]
            return {"RESULTCODE": "0000"}

        repo_class.return_value.client.rpc.side_effect = rpc
        repo_class.return_value.client.rest_get.side_effect = rest_get
        cancel.side_effect = do_cancel
        yield TestClient(app), state


def names(state):
    return [name for name, _ in state["rpc"]]


def test_approve_cancels_once_and_finalizes(harness):
    client, state = harness
    response = client.post(f"{URL}/{ORDER}/approve", headers=AUTH)
    assert response.status_code == 200 and response.json()["data"] == {"order_id": ORDER, "status": "refunded", "refund_amount": 75000}
    assert names(state) == ["claim_company_prepurchase_refund", "mark_purchase_order_refund_provider_attempt_started",
                            "record_purchase_order_refund_provider_success", "finalize_purchase_order_refund"]
    assert state["rpc"][0][1] == {"p_actor_id": ADMIN, "p_merchant_id": MERCHANT, "p_order_id": ORDER}
    args, kwargs = state["cancel"][0]
    assert args == ("https://pg.test", "key", "CPID0001", "TRX-1", 75000) and kwargs == {"pay_method": "CARD", "cancel_reason": "선구매식권환불"}
    assert len(state["cancel"]) == 1


def test_a_refund_the_provider_already_did_is_only_finalized(harness):
    client, state = harness
    state["claim"] = {**CLAIM, "provider_succeeded": True, "acquired": False, "processing_token": None, "duplicate": True}
    assert client.post(f"{URL}/{ORDER}/approve", headers=AUTH).status_code == 200
    assert names(state) == ["claim_company_prepurchase_refund", "finalize_purchase_order_refund"] and state["cancel"] == []


@pytest.mark.parametrize("code", ["REFUND_IN_PROGRESS", "REFUND_PROVIDER_ATTEMPT_IN_FLIGHT", "REFUND_RECONCILIATION_REQUIRED"])
def test_a_refund_under_way_is_never_started_again(harness, code):
    client, state = harness
    state["claim"] = {**CLAIM, "acquired": False, "processing_token": None, "error_code": code, "duplicate": True}
    response = client.post(f"{URL}/{ORDER}/approve", headers=AUTH)
    assert (response.status_code, response.json()["detail"]["code"]) == (409, code)
    assert names(state) == ["claim_company_prepurchase_refund"] and state["cancel"] == []


def test_provider_refusal_releases_the_tickets_and_an_unknown_outcome_does_not(harness):
    client, state = harness
    state["cancel_error"] = KiwoomPaymentError(409, "9029", "상점의 취소가능 금액이 부족 합니다")
    refused = client.post(f"{URL}/{ORDER}/approve", headers=AUTH)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "9029")
    assert names(state)[-1] == "fail_purchase_order_refund" and state["rpc"][-1][1]["p_processing_token"] == "tok-1"
    state["rpc"].clear()
    state["cancel_error"] = KiwoomCancellationOutcomeUnknown(502, "KIWOOM_CANCEL_UNKNOWN", "결과 미확인", details={"sent": True})
    unknown = client.post(f"{URL}/{ORDER}/approve", headers=AUTH)
    assert unknown.status_code == 502
    assert names(state)[-1] == "mark_purchase_order_refund_reconciliation_required" and "fail_purchase_order_refund" not in names(state)


def test_nothing_is_sent_when_the_attempt_cannot_be_recorded_or_the_claim_is_refused(harness):
    client, state = harness
    state["rpc_error"] = {"mark_purchase_order_refund_provider_attempt_started": "REFUND_LEASE_NOT_OWNED"}
    assert client.post(f"{URL}/{ORDER}/approve", headers=AUTH).status_code == 502
    assert state["cancel"] == []
    for raised, status in (("PREPURCHASE_ALREADY_USED", 409), ("REFUND_NOT_REQUESTED", 409), ("TAX_INVOICE_EXISTS", 409), ("ORDER_NOT_FOUND", 404), ("FORBIDDEN", 403)):
        state["rpc"].clear()
        state["rpc_error"] = {"claim_company_prepurchase_refund": raised}
        response = client.post(f"{URL}/{ORDER}/approve", headers=AUTH)
        assert (response.status_code, response.json()["detail"]["code"]) == (status, raised)
        assert names(state) == ["claim_company_prepurchase_refund"] and state["cancel"] == []
    state["rpc"].clear()
    assert client.post(f"{URL}/GE-V-other/approve", headers=AUTH).status_code == 404 and state["rpc"] == []


def test_reject_needs_a_reason(harness):
    client, state = harness
    assert client.post(f"{URL}/{ORDER}/reject", json={"reason": "이미 식사 준비"}, headers=AUTH).json()["data"] == {"order_id": ORDER, "rejected": True}
    assert state["rpc"][-1] == ("merchant_reject_prepurchase_refund", {"p_actor_id": ADMIN, "p_merchant_id": MERCHANT, "p_order_id": ORDER, "p_reason": "이미 식사 준비"})
    assert client.post(f"{URL}/{ORDER}/reject", json={"reason": " "}, headers=AUTH).status_code == 422
    state["rpc_error"] = {"merchant_reject_prepurchase_refund": "REFUND_NOT_REQUESTED"}
    assert client.post(f"{URL}/{ORDER}/reject", json={"reason": "거절합니다"}, headers=AUTH).status_code == 409


def test_list_puts_open_requests_first_and_survives_a_missing_migration(harness):
    client, state = harness
    row = lambda order, **extra: {"company_id": COMPANY, "quantity": 10, "unit_price": 7500, "refund_requested_at": None, "refund_reason": None,
                                  "refund_hold_at": None, "refunded_at": None,
                                  "payment_orders": {"order_id": order, "payment_method": "CARD", "status": "done", "approved_at": "2026-12-16T03:00:00+00:00"}, **extra}
    state["rows"] = [row("o-done", refunded_at="2026-12-16T07:00:00+00:00", refund_reason="잘못 구매"),
                     row("o-run", refund_requested_at="2026-12-16T05:00:00+00:00", refund_hold_at="2026-12-16T05:01:00+00:00"),
                     row(ORDER, refund_requested_at="2026-12-16T06:00:00+00:00", refund_reason="수량 오류",
                         payment_orders={"order_id": ORDER, "payment_method": "BANK", "status": "done", "approved_at": "2026-12-16T03:00:00+00:00"})]
    items = client.get(URL, headers=AUTH).json()["data"]["items"]
    assert [(item["order_id"], item["status"], item["can_decide"], item["can_resume"]) for item in items] == [
        (ORDER, "requested", True, False), ("o-run", "processing", False, True), ("o-done", "refunded", False, False)]
    assert items[0] == {"order_id": ORDER, "company_name": "선구매상사", "quantity": 10, "amount": 75000, "paid_by": "bank",
                        "purchased_at": "2026-12-16T03:00:00+00:00", "requested_at": "2026-12-16T06:00:00+00:00", "reason": "수량 오류",
                        "refunded_at": None, "status": "requested", "can_decide": True, "can_resume": False}
    assert state["params"]["merchant_id"] == f"eq.{MERCHANT}"
    state["missing"] = True
    assert client.get(URL, headers=AUTH).json()["data"] == {"available": False, "items": []}
