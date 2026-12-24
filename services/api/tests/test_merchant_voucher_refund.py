"""식권환불: one row per purchase with what can be refunded, and the refund history. Read-only endpoints."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers.merchant_voucher_refund import order_row, router
from app.services.join_flow import JoinFlowError

HEADERS = {"Authorization": "Bearer fixture"}
MERCHANT, ADMIN, MEMBER = "merchant-1", "admin-1", "member-1"
URL = "/v1/admin/merchant/voucher-refund"


def order(key, **extra):
    return {"id": key, "order_id": f"GE-{key}", "user_id": MEMBER, "product_name": "식권 10장", "amount": 80000, "status": "done",
            "pay_type": "voucher", "payment_method": "CARD", "provider_payment_key": "trx", "approved_at": "2026-12-10T03:00:00+00:00",
            "voucher_count": 10, "paid_voucher_count": 10, "bonus_voucher_count": 0, "point_amount": 0, **extra}


def vouchers(key, used, total=10, left="unused"):
    return [{"id": f"{key}-{i}", "order_id": key, "issue_index": i, "status": "used" if i <= used else left} for i in range(1, total + 1)]


@pytest.mark.parametrize("extra,used,total,expected", [
    ({}, 0, 10, ("refundable", 80000, 10, 0)),
    ({}, 3, 10, ("refundable", 56000, 7, 0)),
    ({"voucher_count": 11, "bonus_voucher_count": 1}, 3, 11, ("refundable", 56000, 7, 1)),
    ({}, 10, 10, ("used_up", 0, 0, 0)),
    # Only the free bonus voucher is left: no money to give back.
    ({"voucher_count": 11, "bonus_voucher_count": 1}, 10, 11, ("used_up", 0, 0, 0)),
    ({"payment_method": "MANUAL_PAID", "provider_payment_key": None}, 0, 10, ("manual", 0, 0, 0)),
    ({"provider_payment_key": None}, 0, 10, ("unavailable", 0, 0, 0)),
    ({"status": "refund_processing"}, 3, 10, ("processing", 0, 0, 0)),
    ({"pay_type": "subsidized", "amount": 65000, "total_employee_burden": 65000}, 3, 10, ("refundable", 45500, 7, 0)),
])
def test_order_row(extra, used, total, expected):
    row = order_row(order("a", **extra), vouchers("a", used, total))
    assert (row["state"], row["refund_amount"], row["refund_count"], row["forfeited_bonus_count"]) == expected
    assert (row["used_count"], row["remaining_count"]) == (used, total - used)


def test_refunded_order_has_nothing_left():
    row = order_row(order("a", status="refunded"), vouchers("a", 3, left="refunded"))
    assert (row["state"], row["refund_amount"], row["remaining_count"]) == ("refunded", 0, 0)


@pytest.fixture
def harness():
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    state = {
        "users": [{"id": MEMBER, "display_name": "김하늘", "phone": "01012345678", "role": "customer", "status": "active", "company_id": None},
                  {"id": ADMIN, "display_name": "사장님", "phone": "01099990000", "role": "merchant_admin"}],
        "orders": [order("new", approved_at="2026-12-24T03:00:00+00:00"), order("old"),
                   order("gift", payment_method="MANUAL_FREE", provider_payment_key=None, amount=0)],
        "vouchers": vouchers("new", 0) + vouchers("old", 5) + vouchers("gift", 0, 2), "requests": [], "calls": []}

    def rest_get(table, params):
        state["calls"].append((table, dict(params)))
        if table == "app_users":
            if "phone" in params:
                return [u for u in state["users"] if params["phone"] == f"eq.{u['phone']}" and u["role"] in ("customer", "employee")]
            return state["users"]
        return {"payment_orders": state["orders"], "vouchers": state["vouchers"], "refund_requests": state["requests"]}.get(table, [])

    with patch("app.routers.merchant_voucher_refund.JoinRepository") as repo, patch(
            "app.routers.merchant_voucher_refund._merchant_admin", return_value=(SimpleNamespace(id=ADMIN), MERCHANT)) as actor:
        repo.return_value.client.rest_get.side_effect = rest_get
        yield TestClient(app), state, actor, repo.return_value.client


def test_member_lists_each_purchase_and_the_totals(harness):
    client, state, _, db = harness
    data = client.get(f"{URL}/member?phone=010-1234-5678", headers=HEADERS).json()["data"]
    assert (data["name"], data["phone"], data["remaining_count"], data["refundable_amount"]) == ("김하늘", "010-****-5678", 17, 120000)
    assert [(row["order_id"], row["state"], row["refund_amount"]) for row in data["orders"]] == [
        ("GE-new", "refundable", 80000), ("GE-old", "refundable", 40000), ("GE-gift", "manual", 0)]
    params = next(params for table, params in state["calls"] if table == "payment_orders")
    assert (params["merchant_id"], params["user_id"]) == (f"eq.{MERCHANT}", f"eq.{MEMBER}")
    assert not db.rpc.called


def test_partial_or_unknown_number_finds_nobody(harness):
    client, state, *_ = harness
    assert client.get(f"{URL}/member?phone=010123456", headers=HEADERS).status_code == 422
    assert client.get(f"{URL}/member?phone=01000001111", headers=HEADERS).status_code == 404
    assert not [call for call in state["calls"] if call[0] == "payment_orders"]


def test_history_shows_result_and_reason_without_prepurchase(harness):
    client, state, *_ = harness
    state["orders"].append(order("pre", pay_type="prepurchase"))
    request = lambda key, status, **extra: {"id": f"r-{key}", "order_id": key, "user_id": MEMBER, "requested_by": ADMIN, "status": status,
                                            "refund_amount": 56000, "refunded_voucher_count": 7, "created_at": "2026-12-24T04:00:00+00:00", **extra}
    state["requests"] = [request("new", "completed"), request("old", "failed", failure_code="9029", failure_message="취소가능 금액 부족"),
                         request("old", "reconciliation_required"), request("old", "provider_in_flight"), request("pre", "completed")]
    items = client.get(URL, headers=HEADERS).json()["data"]["items"]
    assert [row["state"] for row in items] == ["completed", "failed", "check", "processing"]
    assert (items[0]["member_name"], items[0]["member_phone"], items[0]["refund_count"], items[0]["requested_by"]) == ("김하늘", "010-****-5678", 7, "사장님")
    assert items[1]["failure_message"] == "취소가능 금액 부족"


def test_only_the_restaurant_admin(harness):
    client, _, actor, _ = harness
    actor.side_effect = JoinFlowError("FORBIDDEN", "식당관리자만 이용할 수 있어요")
    assert client.get(URL, headers=HEADERS).status_code == 403
    assert client.get(f"{URL}/member?phone=01012345678", headers=HEADERS).status_code == 403
