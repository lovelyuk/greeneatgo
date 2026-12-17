"""식권충전: member lookup, charge, list and revoke through the API (the database part is in the postgres test)."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.repositories.supabase_http import SupabaseHttpError
from app.routers.merchant_voucher_charge import router
from app.services.join_flow import JoinFlowError

AUTH = {"Authorization": "Bearer fixture"}
MERCHANT = "22222222-2222-4222-8222-222222222222"
ADMIN = "11111111-1111-4111-8111-111111111111"
MEMBER = "66666666-6666-4666-8666-666666666666"
PRODUCT = "77777777-7777-4777-8777-777777777777"
URL = "/v1/admin/merchant/voucher-charge"
ORDER = "GE-M-0123456789ABCDEF0123"


@pytest.fixture
def harness():
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    state = {"users": [{"id": MEMBER, "display_name": "김하늘", "phone": "01012345678", "role": "customer", "status": "active", "company_id": None},
                       {"id": ADMIN, "display_name": "사장님", "phone": "01099990000", "role": "merchant_admin", "status": "active"}],
             "orders": [], "vouchers": [{"id": "v1"}, {"id": "v2"}], "rpc": [], "calls": [], "rpc_error": None}
    with patch("app.routers.merchant_voucher_charge.JoinRepository") as repo_class, patch(
        "app.routers.merchant_voucher_charge._merchant_admin", return_value=(SimpleNamespace(id=ADMIN), MERCHANT),
    ) as actor:
        def rest_get(table, params):
            state["calls"].append((table, dict(params)))
            if table == "app_users":
                if "phone" in params:
                    return [u for u in state["users"] if f"eq.{u['phone']}" == params["phone"] and u["role"] in ("customer", "employee")]
                return [u for u in state["users"] if u["id"] in params["id"]]
            if table == "voucher_products":
                return [{"id": PRODUCT, "name": "1장", "voucher_count": 1, "unit_price": "8000", "sale_price": "8000"},
                        {"id": "p10", "name": "10장 묶음", "voucher_count": 10, "unit_price": "8000", "sale_price": "75000"}]
            if table == "vouchers":
                return [{"order_id": "o-used"}] if "order_id" in params else state["vouchers"]
            if table == "payment_orders":
                return state["orders"]
            if table == "merchant_companies":
                return [row for row in state.get("links", []) if params.get("company_id") == f"eq.{row['company_id']}"]
            if table == "companies":
                return [{"name": "보조금상사"}]
            return []

        def rpc(name, args):
            state["rpc"].append((name, args))
            if state["rpc_error"]:
                raise SupabaseHttpError(400, state["rpc_error"])
            return {"order_id": ORDER, "quantity": args.get("p_quantity"), "amount": 24000, "balance": 5, "duplicate": False}

        repo_class.return_value.client.rest_get.side_effect = rest_get
        repo_class.return_value.client.rpc.side_effect = rpc
        yield TestClient(app), state, actor


def test_member_is_found_only_by_the_whole_number_and_shown_masked(harness):
    client, state, _ = harness
    data = client.get(f"{URL}/member?phone=010-1234-5678", headers=AUTH).json()["data"]
    assert data == {"user_id": MEMBER, "name": "김*늘", "phone": "010-****-5678", "member_type": "개인 회원",
                    "company_name": None, "voucher_balance": 2, "chargeable": True, "blocked_reason": None}
    lookup = next(params for table, params in state["calls"] if table == "app_users")
    assert lookup["phone"] == "eq.01012345678" and lookup["role"] == "in.(customer,employee)" and lookup["status"] == "eq.active"
    balance = next(params for table, params in state["calls"] if table == "vouchers")
    assert balance["merchant_id"] == f"eq.{MERCHANT}" and balance["status"] == "eq.unused" and balance["company_id"] == "is.null"
    assert client.get(f"{URL}/member?phone=%2B821012345678", headers=AUTH).status_code == 200      # +82 form
    for partial in ("010123456", "0101234", "0212345678"):
        response = client.get(f"{URL}/member?phone={partial}", headers=AUTH)
        assert response.status_code == 422, partial
    missing = client.get(f"{URL}/member?phone=01000001111", headers=AUTH)
    assert missing.status_code == 404 and missing.json()["detail"]["code"] == "MEMBER_NOT_FOUND"
    # A restaurant admin's own number is not a member.
    assert client.get(f"{URL}/member?phone=01099990000", headers=AUTH).status_code == 404
    state["users"].append({**state["users"][0], "id": "dup"})
    assert client.get(f"{URL}/member?phone=01012345678", headers=AUTH).json()["detail"]["code"] == "MEMBER_AMBIGUOUS"


def test_charge_sends_the_callers_restaurant_and_a_price_only_when_paid(harness):
    client, state, _ = harness
    body = {"user_id": MEMBER, "product_id": PRODUCT, "quantity": 3, "kind": "paid", "unit_price": 8000, "memo": "계좌이체", "idempotency_key": "key-00000001"}
    response = client.post(URL, json=body, headers=AUTH)
    assert response.status_code == 201 and response.json()["data"]["balance"] == 5
    assert state["rpc"][-1] == ("merchant_manual_voucher_charge", {
        "p_actor_id": ADMIN, "p_merchant_id": MERCHANT, "p_user_id": MEMBER, "p_product_id": PRODUCT, "p_quantity": 3,
        "p_kind": "paid", "p_unit_price": 8000, "p_memo": "계좌이체", "p_idempotency_key": "key-00000001"})
    client.post(URL, json={**body, "kind": "free", "unit_price": 8000}, headers=AUTH)
    assert state["rpc"][-1][1]["p_kind"] == "free" and state["rpc"][-1][1]["p_unit_price"] is None
    sent = len(state["rpc"])
    for bad in ({**body, "quantity": 0}, {**body, "quantity": 101}, {**body, "kind": "gift"}, {**body, "unit_price": 0},
                {k: v for k, v in body.items() if k != "unit_price"}, {**body, "merchant_id": MERCHANT}, {**body, "idempotency_key": "short"}):
        assert client.post(URL, json=bad, headers=AUTH).status_code == 422, bad
    assert len(state["rpc"]) == sent
    for raised, status, code in (("MEMBER_NOT_FOUND", 404, "MEMBER_NOT_FOUND"), ("PRODUCT_NOT_FOUND", 404, "PRODUCT_NOT_FOUND"),
                                 ("IDEMPOTENCY_CONFLICT", 409, "IDEMPOTENCY_CONFLICT"),
                                 ('{"code":"PGRST202","message":"Could not find the function public.merchant_manual_voucher_charge"}', 503, "MIGRATION_REQUIRED")):
        state["rpc_error"] = raised
        response = client.post(URL, json=body, headers=AUTH)
        assert (response.status_code, response.json()["detail"]["code"]) == (status, code)


def test_overview_lists_products_and_charges_with_what_can_be_taken_back(harness):
    client, state, _ = harness
    state["orders"] = [
        {"id": "o-new", "order_id": ORDER, "user_id": MEMBER, "amount": 24000, "status": "done", "payment_method": "MANUAL_PAID", "voucher_count": 3,
         "voucher_purchase_price": "8000.0000", "provider_response": {"manual": {"kind": "paid", "charged_by": ADMIN, "memo": "계좌이체"}}, "approved_at": "2026-12-16T03:00:00+00:00"},
        {"id": "o-used", "order_id": "GE-M-00000000000000000002", "user_id": MEMBER, "amount": 0, "status": "done", "payment_method": "MANUAL_FREE", "voucher_count": 2,
         "voucher_purchase_price": "0", "provider_response": {"manual": {"kind": "free", "charged_by": ADMIN}}, "approved_at": "2026-12-15T03:00:00+00:00"},
        {"id": "o-back", "order_id": "GE-M-00000000000000000003", "user_id": MEMBER, "amount": 8000, "status": "canceled", "payment_method": "MANUAL_PAID", "voucher_count": 1,
         "voucher_purchase_price": "8000", "provider_response": {"manual": {"kind": "paid", "charged_by": ADMIN}, "manual_revoked": {"reason": "번호 오류", "revoked_at": "2026-12-14T04:00:00+00:00"}}, "approved_at": "2026-12-14T03:00:00+00:00"},
    ]
    data = client.get(URL, headers=AUTH).json()["data"]
    assert data["products"] == [{"id": PRODUCT, "name": "1장", "unit_price": 8000}, {"id": "p10", "name": "10장 묶음", "unit_price": 7500}]
    assert data["max_quantity"] == 100
    first, used, back = data["items"]
    assert first == {"order_id": ORDER, "created_at": "2026-12-16T03:00:00+00:00", "kind": "paid", "member_name": "김*늘", "member_phone": "010-****-5678",
                     "quantity": 3, "used_count": 0, "unit_price": 8000, "amount": 24000, "memo": "계좌이체", "charged_by": "사장님",
                     "status": "active", "revoke_reason": None, "revoked_at": None, "can_revoke": True}
    assert (used["kind"], used["amount"], used["used_count"], used["can_revoke"]) == ("free", 0, 1, False)
    assert (back["status"], back["revoke_reason"], back["can_revoke"]) == ("revoked", "번호 오류", False)
    orders = next(params for table, params in state["calls"] if table == "payment_orders")
    assert orders["merchant_id"] == f"eq.{MERCHANT}" and orders["payment_method"] == "in.(MANUAL_PAID,MANUAL_FREE)"


def test_revoke_needs_a_reason_and_a_manual_order_id(harness):
    client, state, actor = harness
    response = client.post(f"{URL}/{ORDER}/revoke", json={"reason": "번호를 잘못 입력"}, headers=AUTH)
    assert response.status_code == 200
    assert state["rpc"][-1] == ("merchant_revoke_manual_voucher_charge", {
        "p_actor_id": ADMIN, "p_merchant_id": MERCHANT, "p_order_id": ORDER, "p_reason": "번호를 잘못 입력"})
    sent = len(state["rpc"])
    assert client.post(f"{URL}/{ORDER}/revoke", json={"reason": " "}, headers=AUTH).status_code == 422
    assert client.post(f"{URL}/GE-V-12345678/revoke", json={"reason": "잘못 넣음"}, headers=AUTH).status_code == 404   # an ordinary order
    assert len(state["rpc"]) == sent
    state["rpc_error"] = "MANUAL_CHARGE_ALREADY_USED"
    used = client.post(f"{URL}/{ORDER}/revoke", json={"reason": "잘못 넣음"}, headers=AUTH)
    assert (used.status_code, used.json()["detail"]["code"]) == (409, "MANUAL_CHARGE_ALREADY_USED")
    actor.side_effect = JoinFlowError("FORBIDDEN", "식당관리자만 이용할 수 있어요")
    for call in (lambda: client.get(URL, headers=AUTH), lambda: client.get(f"{URL}/member?phone=01012345678", headers=AUTH),
                 lambda: client.post(URL, json={}, headers=AUTH), lambda: client.post(f"{URL}/{ORDER}/revoke", json={"reason": "잘못 넣음"}, headers=AUTH)):
        assert call().status_code in (403, 422)


def test_a_subsidy_company_employee_gets_no_hand_charged_personal_voucher(harness):
    """보조금 계약 회사 직원은 개인 식권을 받지 않는다 — 회사 QR이 쓰지 않는 식권이 화면에만 보여 헷갈리므로."""
    client, state, _ = harness
    state["users"][0].update(role="employee", company_id="c-sub")
    state["links"] = [{"company_id": "c-sub", "subsidy_enabled": True, "status": "active"}]
    data = client.get(f"{URL}/member?phone=01012345678", headers=AUTH).json()["data"]
    assert (data["member_type"], data["chargeable"]) == ("보조금 회사 직원", False)
    assert "보조금" in data["blocked_reason"]
    body = {"user_id": MEMBER, "product_id": PRODUCT, "quantity": 1, "kind": "free", "idempotency_key": "key-00000009"}
    response = client.post(URL, json=body, headers=AUTH)
    assert (response.status_code, response.json()["detail"]["code"]) == (409, "SUBSIDY_EMPLOYEE_NOT_CHARGEABLE")
    assert state["rpc"] == []
    # A ledger company (no subsidy) or an ended contract: hand charging works as before.
    for link in ({"company_id": "c-sub", "subsidy_enabled": False, "status": "active"},):
        state["links"] = [link]
        assert client.get(f"{URL}/member?phone=01012345678", headers=AUTH).json()["data"]["chargeable"] is True
        assert client.post(URL, json=body, headers=AUTH).status_code == 201
