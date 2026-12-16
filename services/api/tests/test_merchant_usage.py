"""Restaurant 사용 내역: per day and company, and per month."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers.merchant_usage import router
from app.services.join_flow import JoinFlowError

AUTH = {"Authorization": "Bearer fixture"}
MERCHANT = "22222222-2222-4222-8222-222222222222"
ACME = "33333333-3333-4333-8333-333333333333"
BETA = "44444444-4444-4444-8444-444444444444"
IDLE = "55555555-5555-4555-8555-555555555555"
URL = "/v1/admin/merchant/usage"


def _meal(row_id, company, amount, kind, pay_type, at, **extra):
    return {"id": row_id, "company_id": company, "amount": amount, "kind": kind, "pay_type": pay_type,
            "company_subsidy_amount": None, "settlement_total_amount": None, "flags": {}, "created_at": at, **extra}


def _tables():
    return {
        "meal_transactions": [
            # ACME ledger: two meals on 11-03 (KST), one cancelled; one meal on 12-01 KST (11-30 16:00 UTC)
            _meal(1, ACME, -8800, "spend", "ledger", "2026-11-03T03:00:00+00:00", settlement_total_amount=8800),
            _meal(2, ACME, -8800, "spend", "ledger", "2026-11-03T03:05:00+00:00", settlement_total_amount=8800),
            _meal(3, ACME, 8800, "cancel", "ledger", "2026-11-03T03:05:00+00:00", settlement_total_amount=8800),
            _meal(4, ACME, -8800, "spend", "ledger", "2026-11-30T16:00:00+00:00", settlement_total_amount=8800),
            # BETA subsidized: worth the company's share
            _meal(5, BETA, -8000, "spend", "subsidized", "2026-11-03T04:00:00+00:00", company_subsidy_amount=3000),
            # a purchase charge is a billing entry, never a meal
            _meal(6, BETA, 0, "spend", "subsidized", "2026-11-03T01:00:00+00:00", company_subsidy_amount=3000, flags={"subsidy_charge": True}),
            # personal voucher meals, also by an employee of a company
            _meal(7, None, -8000, "spend", "voucher", "2026-09-10T03:00:00+00:00"),
            _meal(8, ACME, -8000, "spend", "voucher", "2026-11-03T05:00:00+00:00"),
            # a day whose only meal was cancelled
            _meal(9, BETA, -8000, "spend", "subsidized", "2026-11-05T04:00:00+00:00", company_subsidy_amount=3000),
            _meal(10, BETA, 8000, "cancel", "subsidized", "2026-11-05T04:00:00+00:00", company_subsidy_amount=3000),
        ],
        "merchant_companies": [{"company_id": ACME}, {"company_id": IDLE}],
        "companies": [{"id": ACME, "name": "합성테크"}, {"id": BETA, "name": "가온상사"}, {"id": IDLE, "name": "나래물산"}],
    }


@pytest.fixture
def harness():
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    tables = _tables()
    calls = []
    with patch("app.routers.merchant_usage.JoinRepository") as repo_class, patch(
        "app.routers.merchant_usage._merchant_admin", return_value=(SimpleNamespace(id="actor"), MERCHANT),
    ) as actor:
        def rest_get(table, params):
            calls.append((table, dict(params)))
            rows = tables[table]
            if "id" in params and params["id"].startswith("in.("):
                rows = [row for row in rows if str(row["id"]) in params["id"][4:-1].split(",")]
            if table == "meal_transactions" and "and" in params:
                start, end = params["and"][1:-1].replace("created_at.gte.", "").replace("created_at.lt.", "").split(",")
                rows = [row for row in rows if start <= row["created_at"] < end]
            return rows

        repo_class.return_value.client.rest_get.side_effect = rest_get
        yield TestClient(app), calls, actor


def test_whole_history_lists_each_day_and_company_newest_first(harness):
    client, calls, _ = harness
    data = client.get(URL, headers=AUTH).json()["data"]
    assert (data["from"], data["to"], data["company"]) == (None, None, None)
    assert [(r["date"], r["name"], r["count"], r["amount"]) for r in data["daily"]] == [
        ("2026-12-01", "합성테크", 1, 8800),
        ("2026-11-03", "가온상사", 1, 3000),
        ("2026-11-03", "합성테크", 1, 8800),       # two meals, one cancelled
        ("2026-11-03", "개인 고객", 1, 8000),      # an employee's personal voucher is the diner's own
        ("2026-09-10", "개인 고객", 1, 8000),
    ]
    assert data["total"] == {"count": 5, "amount": 36600}
    # Every month from the first meal to the last, empty months included.
    assert [(m["ym"], m["count"], m["amount"]) for m in data["monthly"]] == [
        ("2026-09", 1, 8000), ("2026-10", 0, 0), ("2026-11", 3, 19800), ("2026-12", 1, 8800)]
    # The filter offers contract companies too, personal customers last.
    assert [c["name"] for c in data["companies"]] == ["가온상사", "나래물산", "합성테크", "개인 고객"]
    meal_params = next(params for table, params in calls if table == "meal_transactions")
    assert meal_params["merchant_id"] == f"eq.{MERCHANT}" and "and" not in meal_params
    assert next(params for table, params in calls if table == "merchant_companies")["merchant_id"] == f"eq.{MERCHANT}"


def test_period_and_company_filters(harness):
    client, calls, _ = harness
    data = client.get(f"{URL}?from=2026-11-01&to=2026-11-30&company={ACME}", headers=AUTH).json()["data"]
    assert [(r["date"], r["name"], r["count"], r["amount"]) for r in data["daily"]] == [("2026-11-03", "합성테크", 1, 8800)]
    assert data["monthly"] == [{"ym": "2026-11", "count": 1, "amount": 8800}]
    assert data["total"] == {"count": 1, "amount": 8800}
    meal_params = next(params for table, params in calls if table == "meal_transactions")
    assert meal_params["and"] == "(created_at.gte.2026-10-31T15:00:00+00:00,created_at.lt.2026-11-30T15:00:00+00:00)"
    personal = client.get(f"{URL}?company=personal", headers=AUTH).json()["data"]
    assert [(r["date"], r["count"]) for r in personal["daily"]] == [("2026-11-03", 1), ("2026-09-10", 1)]
    # A period with no meals still lists its months.
    empty = client.get(f"{URL}?from=2026-01-01&to=2026-02-28&company={IDLE}", headers=AUTH).json()["data"]
    assert empty["daily"] == [] and [m["ym"] for m in empty["monthly"]] == ["2026-01", "2026-02"]


def test_bad_periods_and_other_roles_are_refused(harness):
    client, _, actor = harness
    for query in ("?from=2026-11-01", "?to=2026-11-30", "?from=2026-12-01&to=2026-11-30", "?from=2024-01-01&to=2026-11-30"):
        response = client.get(URL + query, headers=AUTH)
        assert response.status_code == 422 and response.json()["detail"]["code"] == "INVALID_DATE_RANGE", query
    assert client.get(f"{URL}?company=not-a-company", headers=AUTH).status_code == 422
    actor.side_effect = JoinFlowError("FORBIDDEN", "식당 관리자만 볼 수 있어요")
    assert client.get(URL, headers=AUTH).status_code == 403
