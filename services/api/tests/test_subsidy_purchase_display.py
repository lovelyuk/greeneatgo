"""보조금 shown once at purchase: 실시간 매출 (merchant) and 보조금 내역 (company)."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.repositories.company_usage import CompanyUsageRepository
from app.routers.company_usage import get_company_usage_repository
from app.routers.merchant_admin import payment_history
from app.services.join_flow import UserProfile

AT = "2026-12-29T01:00:00+00:00"


def charge(n, order, at=AT, user="u1", **extra):
    return {"id": n, "user_id": user, "company_id": "c1", "amount": -1500, "company_subsidy_amount": 1500, "settlement_total_amount": 1500,
            "kind": "spend", "pay_type": "subsidized", "is_demo": False, "created_at": at,
            "flags": {"subsidized": True, "subsidy_charge": True, "order_id": order}, **extra}


def reversal(n, order, refunded_at, at=AT):
    row = charge(n, order, at, kind="refund", amount=1500)
    row["flags"] = {**row["flags"], "subsidy_charge_reversal": True, "refunded_at": refunded_at}
    return row


def meal(n, at="2026-12-29T03:00:00+00:00", **extra):
    return {"id": n, "user_id": "u1", "company_id": "c1", "amount": -8000, "company_subsidy_amount": 1500, "settlement_total_amount": 0,
            "kind": "spend", "pay_type": "subsidized", "is_demo": False, "created_at": at,
            "flags": {"subsidized": True, "charged_at_purchase": True}, **extra}


def _history(rows, reversals, day="2026-12-29", granularity="day"):
    def rest_get(table, params):
        if table == "meal_transactions":
            return reversals if "flags" in params else rows
        if table == "app_users":
            return [{"id": "u1", "display_name": "합성직원", "company_id": "c1"}]
        if table == "companies":
            return [{"id": "c1", "name": "합성보조"}]
        return []

    with patch("app.routers.merchant_admin.JoinRepository") as repo_class:
        repo = repo_class.return_value
        repo.auth_user_from_token.return_value = SimpleNamespace(id="a", email="a@example.com")
        repo.get_profile.return_value = SimpleNamespace(id="a", role="merchant_admin", status="active", merchant_id="m1")
        repo.client.rest_get.side_effect = rest_get
        return payment_history(day, granularity, "token")["data"]["transaction"]


def test_each_purchase_is_one_line_apart_from_the_meals():
    rows = [meal(100), *[charge(n, "bank") for n in range(11)], *[charge(20 + n, "card") for n in range(10)], charge(40, "single")]
    shown = _history(rows, [])
    bought = [item for item in shown["items"] if item.get("subsidy_purchase")]
    assert sorted((item["company_subsidy_amount"], item["voucher_count"]) for item in bought) == [(1500, 1), (15000, 10), (16500, 11)]
    assert {(item["employee_name"], item["company_name"]) for item in bought} == {("합성직원", "합성보조")}
    assert shown["items"][0]["id"] == 100 and shown["detail_count"] == 4      # newest first, the meal is its own line


def test_a_refund_comes_off_on_the_day_of_the_refund():
    back = [reversal(200 + n, "bank", "2026-12-30T02:00:00.12+00:00", at="2026-12-20T01:00:00+00:00") for n in range(11)]
    # The reversal rows sit under the purchase date; that day must not change.
    assert _history(back, back, day="2026-12-20")["items"] == []
    (item,) = _history([], back, day="2026-12-30")["items"]
    assert (item["kind"], item["amount"], item["company_subsidy_amount"], item["voucher_count"]) == ("refund", 16500, 16500, 11)


class Client:
    def __init__(self, rows):
        self.rows, self.calls = rows, []

    def rest_get(self, table, params):
        self.calls.append((table, params))
        if table == "meal_transactions":
            return self.rows
        return [{"id": "u1", "display_name": "가직원", "employee_no": "E1", "department": "개발 / 플랫폼", "company_id": "c1"},
                {"id": "u2", "display_name": "나직원", "employee_no": "E2", "department": "운영", "company_id": "other"}]


@pytest.fixture
def company():
    client = Client([])
    repo = CompanyUsageRepository(SimpleNamespace(client=client))
    repo.actor = lambda token: UserProfile(id="a", email="a@example.com", display_name="A", role="company_admin", status="active", company_id="c1")
    app.dependency_overrides[get_company_usage_repository] = lambda: repo
    with TestClient(app) as http:
        yield http, client
    app.dependency_overrides.clear()


def test_company_page_counts_purchases_on_the_billing_basis(company):
    http, client = company
    client.rows = [*[charge(n, "bank") for n in range(11)], charge(50, "x", at="2026-12-29T16:00:00+00:00", user="u2"), meal(100),
                   charge(60, "gone"), reversal(61, "gone", "2026-12-30T00:00:00+00:00"), charge(70, "demo", is_demo=True)]
    response = http.get("/v1/admin/company-usage/subsidy?ym=2026-12", headers={"Authorization": "Bearer t"})
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert (data["count"], data["amount"]) == (12, 18000)
    assert data["daily"] == [{"date": "2026-12-29", "people": 1, "count": 11, "amount": 16500},
                             {"date": "2026-12-30", "people": 1, "count": 1, "amount": 1500}]     # Seoul date
    assert [(e["display_name"], e["employee_no"], e["count"], e["amount"]) for e in data["employees"]] == [
        ("가직원", "E1", 11, 16500), ("나직원", None, 1, 1500)]                                    # moved away: no number
    table, params = client.calls[0]
    assert params["company_id"] == "eq.c1" and "2026-11-30T15:00:00" in params["and"] and "2026-12-31T15:00:00" in params["and"]


def test_company_page_rejects_a_bad_month(company):
    http, _ = company
    assert http.get("/v1/admin/company-usage/subsidy?ym=2026-13", headers={"Authorization": "Bearer t"}).status_code == 422
