"""선구매 현황 for the company admin: read-only, scoped to the token's company."""
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.repositories.supabase_http import SupabaseHttpError
from app.routers.company_prepurchase import LOW_REMAINING, get_company_prepurchase_repository
from app.services.join_flow import JoinErrorCode, JoinFlowError, UserProfile

COMPANY = "11111111-1111-4111-8111-111111111111"
M1 = "22222222-2222-4222-8222-222222222222"
M2 = "33333333-3333-4333-8333-333333333333"
AUTH = {"Authorization": "Bearer access-token"}


class FakeClient:
    def __init__(self):
        self.links = [{"merchant_id": M1, "status": "active", "ended_at": None, "prepurchase_enabled": True, "subsidy_enabled": False,
                       "unit_price": 7500, "tax_type": "taxable"}]
        self.batches = [
            {"id": "b2", "merchant_id": M1, "purchase_quantity": 50, "unit_price": 7000, "total_amount": 350000, "remaining_quantity": 50, "purchased_at": "2026-12-01T00:00:00Z"},
            {"id": "b1", "merchant_id": M1, "purchase_quantity": 100, "unit_price": 7500, "total_amount": 750000, "remaining_quantity": 4, "purchased_at": "2026-08-04T00:00:00Z"},
        ]
        self.billed = []
        self.paid, self.details, self.orders, self.rpc_calls, self.rpc_error = [], [], [], [], None
        self.invoiced, self.refunded, self.refund_columns = [], [], True
        self.calls = []
        self.fail = None

    def rest_get(self, table, params):
        self.calls.append((table, dict(params)))
        if self.fail and table == self.fail[0]:
            raise self.fail[1]
        if table == "merchant_companies":
            return self.links
        if table == "merchant_company_prepurchase_batches":
            return self.batches
        if table == "merchants":
            return [{"id": M1, "name": "합성식당"}, {"id": M2, "name": "다른식당"}]
        if table == "settlements":
            return self.billed
        if table == "company_prepurchase_orders":
            if self.paid is None:        # a database without 0091
                raise SupabaseHttpError(404, '{"code":"PGRST205","message":"Could not find the table public.company_prepurchase_orders"}')
            if "order_id" in params:
                return self.details
            if "refunded_at" in params:
                return self.refunded
            if "refund_requested_at" in params["select"] and not self.refund_columns:      # a database without 0093
                raise SupabaseHttpError(400, '{"code":"42703","message":"column company_prepurchase_orders.refund_requested_at does not exist"}')
            return self.paid
        if table == "payment_orders":
            return self.orders
        if table == "prepurchase_tax_invoices":
            return self.invoiced
        raise AssertionError(table)

    def rpc(self, name, args):
        self.rpc_calls.append((name, args))
        if self.rpc_error:
            raise SupabaseHttpError(400, self.rpc_error)
        if name == "company_request_prepurchase_refund":
            return {"order_id": args["p_order_id"], "requested_at": "2026-12-16T05:00:00+00:00", "idempotent": False}
        if name == "company_withdraw_prepurchase_refund":
            return {"order_id": args["p_order_id"], "withdrawn": True}
        return {"order_id": args["p_order_id"], "checkout_token": args["p_checkout_token"], "amount": args["p_quantity"] * 7500,
                "quantity": args["p_quantity"], "unit_price": 7500, "payment_method": args["p_method"], "merchant_name": "합성식당"}


class FakeRepo:
    def __init__(self):
        self.client = FakeClient()
        self.allowed = True

    def actor(self, token):
        if not self.allowed:
            raise JoinFlowError(JoinErrorCode.FORBIDDEN, "회사관리자만 이용 내역을 조회할 수 있어요")
        return UserProfile(id="admin", email="admin@example.com", display_name="Admin", role="company_admin", status="active", company_id=COMPANY)


@pytest.fixture
def harness():
    repo = FakeRepo()
    app.dependency_overrides[get_company_prepurchase_repository] = lambda: repo
    with TestClient(app) as client:
        yield client, repo
    app.dependency_overrides.clear()


def _get(client):
    return client.get("/v1/admin/company-prepurchase", headers=AUTH)


def test_lists_purchases_and_what_is_left(harness):
    client, repo = harness
    data = _get(client).json()["data"]
    assert (data["enabled"], data["prepurchase_only"], data["low_remaining"]) == (True, True, LOW_REMAINING)
    assert (data["total_purchased"], data["total_remaining"]) == (150, 54)
    item = data["items"][0]
    assert (item["merchant_name"], item["purchased_quantity"], item["remaining_quantity"]) == ("합성식당", 150, 54)
    assert [(b["id"], b["purchase_quantity"], b["used_quantity"], b["remaining_quantity"], b["unit_price"], b["total_amount"]) for b in item["batches"]] == [
        ("b2", 50, 0, 50, 7000, 350000), ("b1", 100, 96, 4, 7500, 750000)]
    # Every read is scoped to the company from the token.
    for table, params in repo.client.calls:
        if table != "merchants":
            assert params["company_id"] == f"eq.{COMPANY}", table


def test_a_company_without_a_prepaid_contract_gets_an_empty_answer(harness):
    client, repo = harness
    repo.client.links = [{"merchant_id": M1, "status": "active", "ended_at": None, "prepurchase_enabled": False, "subsidy_enabled": False}]
    data = _get(client).json()["data"]
    assert (data["enabled"], data["prepurchase_only"], data["items"]) == (False, False, [])
    assert [table for table, _ in repo.client.calls] == ["merchant_companies"]


@pytest.mark.parametrize("change", ["postpaid_contract", "subsidy", "billed_before"])
def test_billing_menus_stay_when_something_is_or_was_billed(harness, change):
    client, repo = harness
    if change == "postpaid_contract":
        repo.client.links.append({"merchant_id": M2, "status": "active", "ended_at": None, "prepurchase_enabled": False, "subsidy_enabled": False})
    elif change == "subsidy":
        repo.client.links[0]["subsidy_enabled"] = True
    else:
        repo.client.billed = [{"id": "s-1"}]
    data = _get(client).json()["data"]
    assert (data["enabled"], data["prepurchase_only"]) == (True, False)


def test_an_ended_postpaid_contract_does_not_keep_the_menus(harness):
    client, repo = harness
    repo.client.links.append({"merchant_id": M2, "status": "paused", "ended_at": "2026-11-30T00:00:00Z", "prepurchase_enabled": False, "subsidy_enabled": False})
    data = _get(client).json()["data"]
    assert data["prepurchase_only"] is True and len(data["items"]) == 1


def test_only_company_admins_and_errors_are_reported(harness):
    client, repo = harness
    repo.allowed = False
    assert _get(client).status_code == 403
    repo.allowed = True
    repo.client.fail = ("merchant_company_prepurchase_batches", SupabaseHttpError(500, "boom"))
    response = _get(client)
    assert response.status_code == 502 and response.json()["detail"]["code"] == "SUPABASE_ERROR"
    # A database without the prepurchase column answers "not enabled" instead of failing the page.
    repo.client.fail = ("merchant_companies", SupabaseHttpError(400, 'column merchant_companies.prepurchase_enabled does not exist'))
    assert _get(client).json()["data"]["enabled"] is False
    assert client.get("/v1/admin/company-prepurchase").status_code in (401, 403)


ORDERS = "/v1/admin/company-prepurchase/orders"
ORDER = "GE-P-" + "a" * 32


def test_overview_says_what_a_ticket_costs_and_how_each_purchase_was_paid(harness):
    client, repo = harness
    repo.client.paid = [{"batch_id": "b2", "payment_orders": {"order_id": ORDER, "payment_method": "BANK"}}]
    data = _get(client).json()["data"]
    assert (data["purchase_available"], data["max_purchase_quantity"]) == (True, 1000)
    item = data["items"][0]
    assert (item["unit_price"], item["can_purchase"]) == (7500, True)
    assert [(b["id"], b["paid_by"]) for b in item["batches"]] == [("b2", "bank"), ("b1", None)]   # b1: registered by the restaurant
    paid_read = next(params for table, params in repo.client.calls if table == "company_prepurchase_orders")
    assert paid_read["company_id"] == f"eq.{COMPANY}"
    # No price, a paused contract or an unclassified tax type: no order can be placed.
    for change in ({"unit_price": None}, {"unit_price": 0}, {"status": "paused"}, {"tax_type": "unclassified"}):
        repo.client.links = [{"merchant_id": M1, "status": "active", "ended_at": None, "prepurchase_enabled": True,
                              "subsidy_enabled": False, "unit_price": 7500, "tax_type": "taxable", **change}]
        assert _get(client).json()["data"]["items"][0]["can_purchase"] is False, change


def test_overview_hides_purchasing_on_a_database_without_the_migration(harness):
    client, repo = harness
    repo.client.paid = None
    data = _get(client).json()["data"]
    assert data["purchase_available"] is False and data["items"][0]["can_purchase"] is False
    assert (data["total_purchased"], data["total_remaining"]) == (150, 54)      # the rest of the screen still works
    assert all(b["paid_by"] is None for b in data["items"][0]["batches"])


def test_order_is_priced_by_the_database_and_never_by_the_request(harness):
    client, repo = harness
    made = client.post(ORDERS, json={"merchant_id": M1, "quantity": 20, "payment_method": "card"}, headers=AUTH)
    assert made.status_code == 201
    data = made.json()["data"]
    name, args = repo.client.rpc_calls[-1]
    assert name == "create_company_prepurchase_order"
    assert (args["p_actor_id"], args["p_merchant_id"], args["p_quantity"], args["p_method"]) == ("admin", M1, 20, "TOTAL")
    assert set(args) == {"p_actor_id", "p_merchant_id", "p_quantity", "p_method", "p_order_id", "p_checkout_token"}
    assert args["p_order_id"].startswith("GE-P-") and len(args["p_checkout_token"]) >= 32
    assert data == {"order_id": args["p_order_id"], "amount": 150000, "quantity": 20, "unit_price": 7500, "payment_method": "card",
                    "merchant_name": "합성식당", "checkout_url": data["checkout_url"]}
    assert data["checkout_url"].endswith(f"/payments/checkout/{args['p_checkout_token']}")
    client.post(ORDERS, json={"merchant_id": M1, "quantity": 1, "payment_method": "bank"}, headers=AUTH)
    assert repo.client.rpc_calls[-1][1]["p_method"] == "BANK"
    sent = len(repo.client.rpc_calls)
    for bad in ({"merchant_id": M1, "quantity": 0, "payment_method": "card"}, {"merchant_id": M1, "quantity": 1001, "payment_method": "card"},
                {"merchant_id": M1, "quantity": 1, "payment_method": "point"}, {"merchant_id": "x", "quantity": 1, "payment_method": "card"},
                {"merchant_id": M1, "quantity": 1, "payment_method": "card", "unit_price": 1},
                {"merchant_id": M1, "quantity": 1, "payment_method": "card", "amount": 1},
                {"merchant_id": M1, "quantity": 1, "payment_method": "card", "company_id": COMPANY}):
        assert client.post(ORDERS, json=bad, headers=AUTH).status_code == 422, bad
    assert len(repo.client.rpc_calls) == sent
    for raised, status, code in (("PREPURCHASE_CONTRACT_NOT_FOUND", 409, "PREPURCHASE_CONTRACT_NOT_FOUND"), ("PREPURCHASE_PRICE_NOT_SET", 409, "PREPURCHASE_PRICE_NOT_SET"),
                                 ("AMOUNT_TOO_LARGE", 422, "AMOUNT_TOO_LARGE"),
                                 ('{"code":"PGRST202","message":"Could not find the function public.create_company_prepurchase_order"}', 503, "MIGRATION_REQUIRED")):
        repo.client.rpc_error = raised
        response = client.post(ORDERS, json={"merchant_id": M1, "quantity": 1, "payment_method": "card"}, headers=AUTH)
        assert (response.status_code, response.json()["detail"]["code"]) == (status, code)
    repo.allowed = False
    assert client.post(ORDERS, json={"merchant_id": M1, "quantity": 1, "payment_method": "card"}, headers=AUTH).status_code == 403


def test_status_is_paid_only_once_the_tickets_are_credited(harness):
    client, repo = harness
    order = {"id": "o1", "order_id": ORDER, "user_id": "admin", "company_id": COMPANY, "amount": 150000, "status": "ready",
             "pay_type": "prepurchase", "payment_method": None, "requested_payment_method": "TOTAL", "approved_at": None}
    repo.client.orders = [order]
    repo.client.details = [{"quantity": 20, "unit_price": 7500, "batch_id": None}]
    read = lambda: client.get(f"{ORDERS}/{ORDER}", headers=AUTH).json()["data"]
    assert read() == {"order_id": ORDER, "status": "pending", "amount": 150000, "quantity": 20, "paid_by": None, "approved_at": None}
    order.update(status="done", payment_method="CARD", approved_at="2026-12-16T03:00:00+00:00")
    assert read()["status"] == "pending"                       # approved but not credited yet is not shown as paid
    repo.client.details = [{"quantity": 20, "unit_price": 7500, "batch_id": "b9"}]
    assert read() == {"order_id": ORDER, "status": "paid", "amount": 150000, "quantity": 20, "paid_by": "card", "approved_at": "2026-12-16T03:00:00+00:00"}
    order.update(status="canceled")
    assert read()["status"] == "closed"
    lookup = next(params for table, params in repo.client.calls if table == "payment_orders")
    assert (lookup["order_id"], lookup["company_id"], lookup["pay_type"]) == (f"eq.{ORDER}", f"eq.{COMPANY}", "eq.prepurchase")
    repo.client.orders = []
    assert client.get(f"{ORDERS}/{ORDER}", headers=AUTH).status_code == 404
    before = len(repo.client.calls)
    assert client.get(f"{ORDERS}/GE-V-someone-elses", headers=AUTH).status_code == 404      # not a prepaid order id: no read at all
    assert len(repo.client.calls) == before


def test_card_window_is_issued_only_for_the_callers_own_ready_order(harness, monkeypatch):
    client, repo = harness
    repo.join_repo = object()
    seen = []
    monkeypatch.setattr("app.routers.payments.sdk_checkout_response",
                        lambda join_repo, settings, order, *urls: (seen.append((join_repo, order, urls)) or {"ok": True, "data": {"sdk_mode": "DEV"}, "error": None}))
    repo.client.orders = [{"id": "o1", "order_id": ORDER, "user_id": "admin", "amount": 150000, "status": "ready", "pay_type": "prepurchase"}]
    assert client.post(f"{ORDERS}/{ORDER}/sdk", headers=AUTH).json()["data"] == {"sdk_mode": "DEV"}
    lookup = [params for table, params in repo.client.calls if table == "payment_orders"][-1]
    assert (lookup["user_id"], lookup["status"], lookup["company_id"], lookup["pay_type"]) == ("eq.admin", "eq.ready", f"eq.{COMPANY}", "eq.prepurchase")
    assert seen[0][0] is repo.join_repo and seen[0][1]["order_id"] == ORDER
    repo.client.orders = []
    assert client.post(f"{ORDERS}/{ORDER}/sdk", headers=AUTH).status_code == 404
    assert len(seen) == 1


def _paid(batch, **extra):
    return {"batch_id": batch, "refund_requested_at": None, "refund_reason": None, "refund_rejected_at": None, "refund_rejected_reason": None,
            "refund_hold_at": None, "payment_orders": {"order_id": ORDER, "payment_method": "CARD", "status": "done"}, **extra}


def test_overview_says_what_can_be_refunded(harness):
    client, repo = harness
    refund = lambda: _get(client).json()["data"]["items"][0]["batches"]
    repo.client.paid = [_paid("b2")]                                   # b2: 50 bought, 50 left (unused); b1: registered by the restaurant
    b2, b1 = refund()
    assert b2["order_id"] == ORDER and b2["refund"] == {"status": None, "requested_at": None, "reason": None, "rejected_reason": None,
                                                        "can_request": True, "can_withdraw": False, "blocked": None}
    assert b1["refund"] is None and b1["order_id"] is None           # never paid through the provider: nothing to refund here
    repo.client.paid = [_paid("b2", refund_requested_at="2026-12-16T05:00:00+00:00", refund_reason="잘못 구매")]
    assert (refund()[0]["refund"]["status"], refund()[0]["refund"]["can_request"], refund()[0]["refund"]["can_withdraw"]) == ("requested", False, True)
    repo.client.paid = [_paid("b2", refund_hold_at="2026-12-16T05:01:00+00:00", refund_requested_at="2026-12-16T05:00:00+00:00")]
    assert (refund()[0]["refund"]["status"], refund()[0]["refund"]["can_withdraw"]) == ("processing", False)
    repo.client.paid = [_paid("b2", refund_rejected_at="2026-12-16T06:00:00+00:00", refund_rejected_reason="이미 준비")]
    assert (refund()[0]["refund"]["status"], refund()[0]["refund"]["rejected_reason"], refund()[0]["refund"]["can_request"]) == ("rejected", "이미 준비", True)
    # A tax invoice request or a used ticket blocks it.
    repo.client.paid, repo.client.invoiced = [_paid("b2")], [{"batch_id": "b2"}]
    assert (refund()[0]["refund"]["can_request"], refund()[0]["refund"]["blocked"]) == (False, "tax_invoice")
    repo.client.paid, repo.client.invoiced = [_paid("b1")], []          # b1: 100 bought, 4 left
    assert (refund()[1]["refund"]["can_request"], refund()[1]["refund"]["blocked"]) == (False, "used")
    # Refunded purchases leave the list and are reported separately.
    repo.client.refunded = [{"merchant_id": M1, "quantity": 10, "unit_price": 7500, "refunded_at": "2026-12-16T07:00:00+00:00", "refund_reason": "잘못 구매"}]
    assert _get(client).json()["data"]["refunded"] == [{"merchant_name": "합성식당", "quantity": 10, "amount": 75000,
                                                         "refunded_at": "2026-12-16T07:00:00+00:00", "reason": "잘못 구매"}]
    # A database without 0093: buying still works, refunds are simply not offered.
    repo.client.refund_columns = False
    old = _get(client).json()["data"]
    assert old["purchase_available"] is True and old["refunded"] == [] and all(b["refund"] is None for b in old["items"][0]["batches"])
    assert old["items"][0]["batches"][1]["paid_by"] == "card"


def test_refund_request_and_withdraw(harness):
    client, repo = harness
    made = client.post(f"{ORDERS}/{ORDER}/refund-request", json={"reason": " 수량을 잘못 입력 "}, headers=AUTH)
    assert made.status_code == 200 and made.json()["data"] == {"order_id": ORDER, "requested_at": "2026-12-16T05:00:00+00:00"}
    assert repo.client.rpc_calls[-1] == ("company_request_prepurchase_refund", {"p_actor_id": "admin", "p_order_id": ORDER, "p_reason": "수량을 잘못 입력"})
    assert client.delete(f"{ORDERS}/{ORDER}/refund-request", headers=AUTH).json()["data"] == {"order_id": ORDER, "withdrawn": True}
    assert repo.client.rpc_calls[-1] == ("company_withdraw_prepurchase_refund", {"p_actor_id": "admin", "p_order_id": ORDER})
    sent = len(repo.client.rpc_calls)
    assert client.post(f"{ORDERS}/{ORDER}/refund-request", json={"reason": "x"}, headers=AUTH).status_code == 422
    assert client.post(f"{ORDERS}/{ORDER}/refund-request", json={"reason": "환불", "amount": 1}, headers=AUTH).status_code == 422
    assert client.post(f"{ORDERS}/GE-V-other/refund-request", json={"reason": "환불"}, headers=AUTH).status_code == 404
    assert client.delete(f"{ORDERS}/GE-V-other/refund-request", headers=AUTH).status_code == 404
    assert len(repo.client.rpc_calls) == sent
    for raised, status in (("PREPURCHASE_ALREADY_USED", 409), ("TAX_INVOICE_EXISTS", 409), ("ORDER_NOT_REFUNDABLE", 409), ("ORDER_NOT_FOUND", 404), ("REFUND_IN_PROGRESS", 409)):
        repo.client.rpc_error = raised
        response = client.post(f"{ORDERS}/{ORDER}/refund-request", json={"reason": "환불"}, headers=AUTH)
        assert (response.status_code, response.json()["detail"]["code"]) == (status, raised)
    repo.client.rpc_error = '{"code":"PGRST202","message":"Could not find the function public.company_request_prepurchase_refund"}'
    assert client.post(f"{ORDERS}/{ORDER}/refund-request", json={"reason": "환불"}, headers=AUTH).json()["detail"]["code"] == "MIGRATION_REQUIRED"
    repo.allowed = False
    assert client.post(f"{ORDERS}/{ORDER}/refund-request", json={"reason": "환불"}, headers=AUTH).status_code == 403
