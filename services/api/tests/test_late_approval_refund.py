"""Late approval (cancel → bank transfer completes → approval) is refunded automatically (0096).

Synthetic fixtures only: the Kiwoom cancel call is always mocked, no database is contacted.
"""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.repositories.supabase_http import SupabaseHttpError
from app.routers import payments, platform
from app.services import late_approval_refund as service
from app.services.join_flow import UserProfile
from app.services.kiwoom_payment import KiwoomCancellationOutcomeUnknown, KiwoomPaymentError

ORDER = "00000000-0000-4000-8000-000000000002"
DISCREPANCY = "44957b2b-e42e-45d4-8775-68e62c04ca1d"
REFUND = "00000000-0000-4000-8000-0000000000aa"
TOKEN = "00000000-0000-4000-8000-0000000000bb"
USER = "00000000-0000-4000-8000-000000000001"
SETTINGS = SimpleNamespace(kiwoompay_cpid="FIXTURE", kiwoompay_notification_ips=[], env="development",
                           kiwoompay_base_url="https://apitest.kiwoompay.co.kr", kiwoompay_authorization_key="fixture-key")
PARAMS = dict(CPID="FIXTURE", ORDERNO="GE-S-fixture", DAOUTRX="BGN-fixture", AMOUNT=500, PAYMETHOD="BANK", BANKNAME="기업")
LATE = {"durable": True, "discrepancy_id": DISCREPANCY, "reconciliation_required": True, "fulfilled": False}
CLAIMED = {"acquired": True, "id": REFUND, "status": "provider_in_flight", "processing_token": TOKEN,
           "transaction_id": "BGN-fixture", "amount": 500, "payment_method": "BANK", "order_id": "GE-S-fixture"}
SQL = (Path(__file__).resolve().parents[3] / "supabase" / "migrations" / "0096_late_approval_auto_refund.sql").read_text(encoding="utf-8")


def _notify(rpc_results, cancel=None):
    """Run one approval callback for a canceled BANK order; returns (response, rpc calls, cancel mock)."""
    app = FastAPI()
    app.include_router(payments.router)
    calls = []

    def rpc(name, args):
        calls.append((name, args))
        result = rpc_results.get(name)
        if isinstance(result, Exception):
            raise result
        return result

    with patch.object(payments, "JoinRepository") as cls, patch.object(payments, "get_settings", return_value=SETTINGS), \
            patch.object(service, "cancel_payment") as provider:
        if isinstance(cancel, Exception):
            provider.side_effect = cancel
        else:
            provider.return_value = cancel or {"RESULTCODE": "0000", "AMOUNT": "500"}
        repo = cls.return_value
        repo.client.rest_get.return_value = [dict(id=ORDER, order_id="GE-S-fixture", amount=500, status="canceled",
                                                 requested_payment_method="BANK", pay_type="subsidized")]
        repo.client.rpc.side_effect = rpc
        response = TestClient(app).get("/payments/notification", params=PARAMS)
        return response, calls, provider


def _names(calls):
    return [name for name, _ in calls]


def test_late_approval_is_acknowledged_then_cancelled_at_kiwoom():
    response, calls, provider = _notify({
        "complete_kiwoom_payment_notification": LATE, "claim_late_approval_refund": CLAIMED,
        "record_late_approval_refund_result": {"status": "succeeded"},
    })
    assert response.status_code == 200 and "<RESULT>SUCCESS</RESULT>" in response.text
    assert _names(calls) == ["complete_kiwoom_payment_notification", "claim_late_approval_refund", "record_late_approval_refund_result"]
    claim = calls[1][1]
    assert claim == {"p_discrepancy_id": DISCREPANCY, "p_trigger": "callback", "p_actor_id": None, "p_expected_cpid": "FIXTURE"}
    provider.assert_called_once_with("https://apitest.kiwoompay.co.kr", "fixture-key", "FIXTURE", "BGN-fixture", 500,
                                     pay_method="BANK", cancel_reason="결제 취소 후 승인 자동환불")
    record = calls[2][1]
    assert record["p_refund_id"] == REFUND and record["p_processing_token"] == TOKEN
    assert record["p_outcome"] == "succeeded" and record["p_failure_code"] is None


@pytest.mark.parametrize("error,outcome", [
    (KiwoomPaymentError(502, "KIWOOMPAY_CANCEL_READY_REJECTED", "거절"), "failed"),
    (KiwoomPaymentError(502, "9999", "취소 불가 거래"), "failed"),
    (KiwoomCancellationOutcomeUnknown(502, "KIWOOMPAY_CANCEL_OUTCOME_UNKNOWN", "확인 불가", details={"x": 1}), "reconciliation_required"),
    (RuntimeError("boom"), "reconciliation_required"),
])
def test_refund_failure_never_breaks_the_callback_ack(error, outcome):
    response, calls, provider = _notify({
        "complete_kiwoom_payment_notification": LATE, "claim_late_approval_refund": CLAIMED,
        "record_late_approval_refund_result": {"status": outcome},
    }, cancel=error)
    assert response.status_code == 200 and "<RESULT>SUCCESS</RESULT>" in response.text
    provider.assert_called_once()
    record = calls[-1][1]
    assert record["p_outcome"] == outcome and record["p_failure_code"]
    if outcome == "reconciliation_required" and isinstance(error, KiwoomCancellationOutcomeUnknown):
        assert record["p_reconciliation_details"] == {"x": 1}


def test_resent_callback_never_cancels_twice():
    response, calls, provider = _notify({
        "complete_kiwoom_payment_notification": LATE,
        "claim_late_approval_refund": {"acquired": False, "id": REFUND, "status": "succeeded", "review_reason": None},
    })
    assert "<RESULT>SUCCESS</RESULT>" in response.text
    provider.assert_not_called()
    assert _names(calls) == ["complete_kiwoom_payment_notification", "claim_late_approval_refund"]


def test_order_that_is_not_clearly_given_up_is_only_marked_for_review():
    response, calls, provider = _notify({
        "complete_kiwoom_payment_notification": LATE,
        "claim_late_approval_refund": {"acquired": False, "id": REFUND, "status": "review_required", "review_reason": "ORDER_STOP_UNPROVEN"},
    })
    assert "<RESULT>SUCCESS</RESULT>" in response.text
    provider.assert_not_called()


def test_normal_approval_does_not_touch_refunds():
    response, calls, provider = _notify({"complete_kiwoom_payment_notification": {"fulfilled": True, "durable": True}})
    assert "<RESULT>SUCCESS</RESULT>" in response.text
    assert _names(calls) == ["complete_kiwoom_payment_notification"]
    provider.assert_not_called()


def test_claim_storage_failure_keeps_the_ack_and_sends_nothing():
    response, calls, provider = _notify({
        "complete_kiwoom_payment_notification": LATE,
        "claim_late_approval_refund": SupabaseHttpError(404, "relation payment_late_approval_refunds does not exist"),
    })
    assert response.status_code == 200 and "<RESULT>SUCCESS</RESULT>" in response.text
    provider.assert_not_called()


def test_result_storage_failure_after_cancel_is_swallowed():
    response, calls, provider = _notify({
        "complete_kiwoom_payment_notification": LATE, "claim_late_approval_refund": CLAIMED,
        "record_late_approval_refund_result": SupabaseHttpError(500, "down"),
    })
    assert "<RESULT>SUCCESS</RESULT>" in response.text
    provider.assert_called_once()


# --- platform admin ---------------------------------------------------------

def _platform(role="platform_admin", rest=None, rpc=None, cancel=None):
    app = FastAPI()
    app.include_router(platform.router)
    calls = []
    profile = UserProfile(id="admin-1", email="a@example.test", display_name="운영자", role=role, status="active")

    def rest_get(table, params):
        calls.append(("get", table, dict(params)))
        return (rest or {}).get(table, [])

    def do_rpc(name, args):
        calls.append(("rpc", name, args))
        return (rpc or {}).get(name)

    stack = [patch.object(platform, "JoinRepository"), patch.object(platform, "get_settings", return_value=SETTINGS),
             patch.object(service, "cancel_payment", return_value=cancel or {"RESULTCODE": "0000"})]
    return app, calls, profile, rest_get, do_rpc, stack


def _run(role, method, path, rest=None, rpc=None):
    app, calls, profile, rest_get, do_rpc, stack = _platform(role, rest, rpc)
    with stack[0] as cls, stack[1], stack[2] as provider:
        repo = cls.return_value
        repo.auth_user_from_token.return_value = SimpleNamespace(id="admin-1", email="a@example.test")
        repo.get_profile.return_value = profile
        repo.client.rest_get.side_effect = rest_get
        repo.client.rpc.side_effect = do_rpc
        response = getattr(TestClient(app), method)(path, headers={"Authorization": "Bearer fixture"})
        return response, calls, provider


EVENT = {"id": DISCREPANCY, "order_id": ORDER, "cpid": "FIXTURE", "transaction_id": "BGN-fixture", "amount": 500,
         "payment_method": "BANK", "payload": {"BANKNAME": "기업", "SETTDATE": "20261217151601", "CPID": "FIXTURE"},
         "received_at": "2026-12-17T06:16:02+00:00"}


def test_platform_lists_late_approvals_with_refund_state():
    other = {**EVENT, "id": "00000000-0000-4000-8000-0000000000cc", "transaction_id": "BGN-2"}
    response, calls, _ = _run("platform_admin", "get", "/admin/platform/late-approvals", rest={
        "payment_callback_discrepancies": [EVENT, other],
        "payment_late_approval_refunds": [{"id": REFUND, "cpid": "FIXTURE", "transaction_id": "BGN-2", "status": "reconciliation_required",
                                           "review_reason": None, "attempt_count": 1}],
        "payment_orders": [{"id": ORDER, "order_id": "GE-S-fixture", "status": "canceled", "amount": 500, "product_name": "식권"}],
    })
    assert response.status_code == 200
    first, second = response.json()["data"]["items"]
    assert first["status"] == "not_attempted" and first["can_retry"] is True and first["bank_name"] == "기업"
    assert first["order"]["order_id"] == "GE-S-fixture" and first["refund"] is None
    assert second["status"] == "reconciliation_required" and second["can_retry"] is False
    discrepancy_query = next(c for c in calls if c[1] == "payment_callback_discrepancies")[2]
    assert discrepancy_query["kind"] == "eq.late_approval"


def test_platform_retry_refunds_with_admin_trigger():
    response, calls, provider = _run("platform_admin", "post", f"/admin/platform/late-approvals/{DISCREPANCY}/refund", rpc={
        "claim_late_approval_refund": CLAIMED, "record_late_approval_refund_result": {"status": "succeeded"}})
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["status"] == "succeeded" and data["attempted"] is True
    claim = next(c for c in calls if c[1] == "claim_late_approval_refund")[2]
    assert claim["p_trigger"] == "platform_admin" and claim["p_actor_id"] == "admin-1"
    provider.assert_called_once()


def test_platform_retry_reports_without_sending_when_not_claimable():
    response, _, provider = _run("platform_admin", "post", f"/admin/platform/late-approvals/{DISCREPANCY}/refund", rpc={
        "claim_late_approval_refund": {"acquired": False, "id": REFUND, "status": "succeeded"}})
    assert response.status_code == 200 and response.json()["data"]["attempted"] is False
    provider.assert_not_called()
    response, _, _ = _run("platform_admin", "post", f"/admin/platform/late-approvals/{DISCREPANCY}/refund", rpc={
        "claim_late_approval_refund": {"acquired": False, "status": "not_late_approval"}})
    assert response.status_code == 404


def test_only_platform_admins_reach_late_approvals():
    for method, path in (("get", "/admin/platform/late-approvals"), ("post", f"/admin/platform/late-approvals/{DISCREPANCY}/refund")):
        response, calls, provider = _run("merchant_admin", method, path)
        assert response.status_code == 403
        assert not [c for c in calls if c[0] == "rpc"]
        provider.assert_not_called()


# --- buyer history ------------------------------------------------------------

def test_purchase_history_and_receipt_show_auto_refunded_late_approval():
    app = FastAPI()
    app.include_router(payments.router)
    order = dict(id=ORDER, order_id="GE-S-fixture", product_name="보조금 식권", merchant_name="합성 식당", merchant_id="m-1",
                 amount=500, status="canceled", pay_type="subsidized", payment_method=None, approved_at=None,
                 created_at="2026-12-17T06:13:31+00:00", voucher_count=1, user_id=USER)
    refund = dict(id=REFUND, discrepancy_id=DISCREPANCY, order_id=ORDER, status="succeeded", amount=500, payment_method="BANK",
                  transaction_id="BGN-fixture", provider_approved_at="2026-12-17T06:16:02+00:00",
                  completed_at="2026-12-17T06:16:05+00:00")
    paid = dict(order_id="GE-V-paid", product_name="식권", merchant_name="합성 식당", amount=8000, status="done",
                payment_method="CARD", approved_at="2026-12-16T00:00:00+00:00")

    def rest_get(table, params):
        if table == "payment_orders":
            if params.get("status") == "in.(done,refund_processing,refunded)":
                return [paid] if "order_id" not in params else []
            return [order]
        if table == "payment_late_approval_refunds":
            return [refund]
        if table == "payment_callback_discrepancies":
            return [{"payload": {"BANKNAME": "기업", "SETTDATE": "20261217151601", "CASHRECAUTHNO": "730914194"}}]
        return []

    with patch.object(payments, "JoinRepository") as cls, patch.object(payments, "get_settings", return_value=SETTINGS), \
            patch.object(payments, "_customer", return_value=(None, SimpleNamespace(id=USER))):
        cls.return_value.client.rest_get.side_effect = rest_get
        client = TestClient(app)
        items = client.get("/payments/history", headers={"Authorization": "Bearer x"}).json()["data"]["items"]
        assert [row["order_id"] for row in items] == ["GE-S-fixture", "GE-V-paid"]
        late = items[0]
        assert late["status"] == "refunded" and late["late_approval_refund"] is True
        assert late["method_label"] == "계좌이체 · 취소 후 승인 → 자동 환불됨"
        assert late["approved_at"] == "2026-12-17T06:16:02+00:00"
        receipt = client.get("/payments/history/GE-S-fixture", headers={"Authorization": "Bearer x"})
        assert receipt.status_code == 200
        data = receipt.json()["data"]
        assert data["refund"]["status"] == "completed" and data["refund"]["refund_amount"] == 500
        assert data["receipt"]["bank_name"] == "기업" and data["summary"]["status"] == "refunded"
        assert data["completion"]["payment"]["transaction_id"] == "BGN-fixture"
        assert data["completion"]["payment"].get("cash_receipt_url") in (None, "")


def test_history_survives_before_the_migration_is_applied():
    app = FastAPI()
    app.include_router(payments.router)

    def rest_get(table, params):
        if table == "payment_late_approval_refunds":
            raise SupabaseHttpError(404, "relation does not exist")
        return []

    with patch.object(payments, "JoinRepository") as cls, \
            patch.object(payments, "_customer", return_value=(None, SimpleNamespace(id=USER))):
        cls.return_value.client.rest_get.side_effect = rest_get
        response = TestClient(app).get("/payments/history", headers={"Authorization": "Bearer x"})
        assert response.status_code == 200 and response.json()["data"]["items"] == []


def test_recovery_reports_the_late_approval_refund_additively():
    app = FastAPI()
    app.include_router(payments.router)
    order = dict(id=ORDER, order_id="GE-S-fixture", user_id=USER, amount=500, status="canceled")

    def rest_get(table, params):
        if table == "payment_orders":
            return [order]
        if table == "payment_late_approval_refunds":
            return [{"status": "succeeded", "amount": 500, "completed_at": "2026-12-17T06:16:05+00:00", "transaction_id": "BGN-fixture"}]
        return []

    with patch.object(payments, "JoinRepository") as cls, patch.object(payments, "get_settings", return_value=SETTINGS), \
            patch.object(payments, "_customer", return_value=(None, SimpleNamespace(id=USER))):
        cls.return_value.client.rest_get.side_effect = rest_get
        data = TestClient(app).get("/payments/recovery", params={"order_id": "GE-S-fixture", "amount": 500},
                                   headers={"Authorization": "Bearer x"}).json()["data"]
    # status/recovery_action keep their contract (web/app validators); the refund is an extra field
    assert data["status"] == "canceled" and data["recovery_action"] == "reconcile"
    assert data["late_approval_refund"] == {"status": "succeeded", "refund_amount": 500, "completed_at": "2026-12-17T06:16:05+00:00"}


# --- migration contract ---------------------------------------------------------

def test_migration_is_additive_rerunnable_and_service_role_only():
    lowered = SQL.lower()
    for word in ("drop table", "drop column", "delete from", "truncate", "alter column", "drop function"):
        assert word not in lowered, word
    assert "create table if not exists public.payment_late_approval_refunds" in lowered
    assert "unique (cpid, transaction_id)" in lowered
    assert "alter table public.payment_late_approval_refunds enable row level security" in lowered
    assert "revoke all on public.payment_late_approval_refunds from public, anon, authenticated, service_role" in lowered
    assert "grant select on public.payment_late_approval_refunds to service_role" in lowered
    for signature in ("claim_late_approval_refund(uuid, text, uuid, text)",
                      "record_late_approval_refund_result(uuid, uuid, text, jsonb, text, text, jsonb)"):
        assert f"revoke all on function public.{signature} from public, anon, authenticated;" in lowered
        assert f"grant execute on function public.{signature} to service_role;" in lowered
    assert service.CANCEL_REASON == "결제 취소 후 승인 자동환불" and len(service.CANCEL_REASON) <= 20
