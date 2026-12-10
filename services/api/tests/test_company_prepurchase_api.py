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
        self.links = [{"merchant_id": M1, "status": "active", "ended_at": None, "prepurchase_enabled": True, "subsidy_enabled": False}]
        self.batches = [
            {"id": "b2", "merchant_id": M1, "purchase_quantity": 50, "unit_price": 7000, "total_amount": 350000, "remaining_quantity": 50, "purchased_at": "2026-12-01T00:00:00Z"},
            {"id": "b1", "merchant_id": M1, "purchase_quantity": 100, "unit_price": 7500, "total_amount": 750000, "remaining_quantity": 4, "purchased_at": "2026-08-04T00:00:00Z"},
        ]
        self.billed = []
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
        raise AssertionError(table)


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
