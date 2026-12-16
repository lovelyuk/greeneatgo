"""Tax invoice per prepaid purchase: who can ask, who can issue, and that nothing is sent twice."""
from datetime import date
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.repositories.supabase_http import SupabaseHttpError
from app.routers import prepurchase_tax_invoices as module
from app.routers.settlements import get_popbill_service, get_settlement_repository
from app.services.join_flow import JoinErrorCode, JoinFlowError, UserProfile
from app.services.popbill_service import PopbillError

COMPANY = "11111111-1111-4111-8111-111111111111"
MERCHANT = "22222222-2222-4222-8222-222222222222"
B1, B2, B3 = (f"3333333{n}-3333-4333-8333-333333333333" for n in (1, 2, 3))
INV = "44444444-4444-4444-8444-444444444444"
AUTH = {"Authorization": "Bearer access-token"}
CO, ME = "/v1/admin/company-prepurchase/tax-invoices", "/v1/admin/merchant/prepurchase-tax-invoices"


def invoice(**extra):
    return {"id": INV, "batch_id": B1, "company_id": COMPANY, "merchant_id": MERCHANT, "tax_type": "taxable", "write_date": "2026-12-01",
            "supply_amount": 681818, "vat_amount": 68182, "total_amount": 750000, "status": "requested",
            "requested_at": "2026-12-16T03:00:00+00:00", "issued_at": None, "failure_message": None, "failed_at": None,
            "invoicer_mgt_key": "GEkey", **extra}


class FakeClient:
    def __init__(self):
        self.invoices = []
        self.batches = [{"id": B1, "merchant_id": MERCHANT, "purchase_quantity": 100, "unit_price": 7500, "total_amount": 750000, "purchased_at": "2026-11-30T16:30:00+00:00"},
                        {"id": B2, "merchant_id": MERCHANT, "purchase_quantity": 2, "unit_price": 7500, "total_amount": 15000, "purchased_at": "2026-12-10T03:00:00+00:00"},
                        {"id": B3, "merchant_id": MERCHANT, "purchase_quantity": 3, "unit_price": 7500, "total_amount": 22500, "purchased_at": "2026-12-11T03:00:00+00:00"}]
        self.paid = [{"batch_id": B2, "payment_orders": {"payment_method": "CARD"}}, {"batch_id": B3, "payment_orders": {"payment_method": "BANK"}}]
        self.calls, self.rpcs, self.rpc_error, self.missing = [], [], None, False
        self.claim = {"action": "issue", "attempt_token": "tok-1"}

    def rest_get(self, table, params):
        self.calls.append((table, dict(params)))
        if table == "prepurchase_tax_invoices":
            if self.missing:
                raise SupabaseHttpError(404, '{"code":"PGRST205","message":"Could not find the table public.prepurchase_tax_invoices"}')
            rows = self.invoices
            if "id" in params:
                rows = [row for row in rows if params["id"] == f"eq.{row['id']}"]
            if "batch_id" in params:
                rows = [row for row in rows if params["batch_id"] == f"eq.{row['batch_id']}"]
            return rows
        if table == "merchant_company_prepurchase_batches":
            return self.batches
        if table == "merchants":
            return [{"id": MERCHANT, "name": "합성식당"}]
        if table == "companies":
            return [{"id": COMPANY, "name": "선구매상사", "sub_biz_no": "0001"}]
        if table == "company_prepurchase_orders":
            return self.paid
        raise AssertionError(table)

    def rpc(self, name, args):
        self.rpcs.append((name, args))
        if self.rpc_error:
            raise SupabaseHttpError(400, self.rpc_error)
        if name == "company_request_prepurchase_tax_invoice":
            return {"id": INV, "status": "requested", "idempotent": False}
        if name == "merchant_claim_prepurchase_tax_invoice_issue":
            return {**self.claim, "tax_invoice": invoice(recipient_snapshot={"name": "선구매상사"})}
        return {"id": INV, "status": {"success": "issued", "rejected": "failed", "not_sent": "requested"}.get(args["p_outcome"], "issuing")}


class FakeRepo:
    def __init__(self):
        self.client = FakeClient()
        self.role = "company_admin"
        self.ready = {"supplier_ready": True, "corp_matches": True}

    def actor(self, token, role):
        if role != self.role:
            raise JoinFlowError(JoinErrorCode.FORBIDDEN, "이 정산을 처리할 권한이 없어요")
        return UserProfile(id="actor", email="a@example.com", display_name="A", role=role, status="active",
                           company_id=COMPANY if role == "company_admin" else None, merchant_id=MERCHANT if role == "merchant_admin" else None)

    def supplier_popbill_readiness(self, merchant_id, corp_num):
        return self.ready


class FakeProvider:
    def __init__(self):
        self.issued, self.in_use, self.error = [], False, None

    def certificate_readiness(self):
        return None

    def issue(self, tax_invoice, *, allow_delayed_issue=False):
        self.issued.append((tax_invoice, allow_delayed_issue))
        if self.error:
            raise self.error
        return SimpleNamespace(reconciled=False)

    def management_key_in_use(self, key):
        return self.in_use

    def get_view_url(self, key):
        return SimpleNamespace(url=f"https://popbill.test/view/{key}", expires_in=30)

    def get_pdf_url(self, key):
        return SimpleNamespace(url=f"https://popbill.test/pdf/{key}", expires_in=30)


@pytest.fixture
def harness(monkeypatch):
    repo, provider = FakeRepo(), FakeProvider()
    app.dependency_overrides[get_settlement_repository] = lambda: repo
    app.dependency_overrides[get_popbill_service] = lambda: provider
    monkeypatch.setattr(module, "_popbill_test_mode", lambda: False)
    monkeypatch.setattr(module.PopbillConfig, "from_settings", classmethod(lambda cls, settings: SimpleNamespace(corp_num="1234567891")))
    monkeypatch.setattr(module, "issue_deadline_passed", lambda write_date, today=None: False)
    with TestClient(app) as client:
        yield client, repo, provider
    app.dependency_overrides.clear()


def test_company_list_says_which_purchases_can_ask(harness):
    client, repo, _ = harness
    repo.client.invoices = [invoice(status="issued", issued_at="2026-12-16T04:00:00+00:00")]
    data = client.get(CO, headers=AUTH).json()["data"]
    assert data["available"] is True
    rows = {row["batch_id"]: row for row in data["items"]}
    assert rows[B1]["invoice"]["status"] == "issued" and rows[B1]["can_request"] is False and rows[B1]["paid_by"] is None
    assert (rows[B2]["paid_by"], rows[B2]["can_request"], rows[B2]["invoice"]) == ("card", False, None)     # card slip is the evidence
    assert (rows[B3]["paid_by"], rows[B3]["can_request"]) == ("bank", True)
    assert "invoicer_mgt_key" not in rows[B1]["invoice"] and rows[B1]["invoice"]["total_amount"] == 750000
    for table, params in repo.client.calls:
        if table != "merchants":
            assert params["company_id"] == f"eq.{COMPANY}", table
    # Without the migration the screen still lists purchases, and nothing can be asked.
    repo.client.missing = True
    old = client.get(CO, headers=AUTH).json()["data"]
    assert old["available"] is False and not any(row["can_request"] for row in old["items"]) and len(old["items"]) == 3


def test_company_request_and_its_refusals(harness):
    client, repo, _ = harness
    assert client.post(f"{CO}/{B3}/request", headers=AUTH).json()["data"] == {"id": INV, "status": "requested"}
    assert repo.client.rpcs[-1] == ("company_request_prepurchase_tax_invoice", {"p_actor_id": "actor", "p_batch_id": B3})
    assert client.post(f"{CO}/not-a-uuid/request", headers=AUTH).status_code == 422
    for raised, status in (("CARD_PAYMENT_NO_TAX_INVOICE", 409), ("BUSINESS_PROFILE_INCOMPLETE", 422), ("PREPURCHASE_BATCH_NOT_FOUND", 404),
                           ("SUPPLIER_PROFILE_INCOMPLETE", 422), ("TAX_TYPE_UNCLASSIFIED", 409)):
        repo.client.rpc_error = raised
        response = client.post(f"{CO}/{B3}/request", headers=AUTH)
        assert (response.status_code, response.json()["detail"]["code"]) == (status, raised)
    repo.client.rpc_error = '{"code":"PGRST202","message":"Could not find the function public.company_request_prepurchase_tax_invoice"}'
    assert client.post(f"{CO}/{B3}/request", headers=AUTH).json()["detail"]["code"] == "MIGRATION_REQUIRED"
    repo.role = "merchant_admin"
    assert client.post(f"{CO}/{B3}/request", headers=AUTH).status_code == 403
    assert client.get(CO, headers=AUTH).status_code == 403


def test_documents_open_only_for_an_issued_invoice_of_the_caller(harness):
    client, repo, _ = harness
    repo.client.invoices = [invoice()]
    assert client.get(f"{CO}/{B1}/view-url", headers=AUTH).status_code == 409
    repo.client.invoices = [invoice(status="issued")]
    assert client.get(f"{CO}/{B1}/view-url", headers=AUTH).json()["data"] == {"url": "https://popbill.test/view/GEkey", "expires_in": 30}
    assert client.get(f"{CO}/{B1}/pdf-url", headers=AUTH).json()["data"]["url"] == "https://popbill.test/pdf/GEkey"
    lookup = [params for table, params in repo.client.calls if table == "prepurchase_tax_invoices"][-1]
    assert (lookup["batch_id"], lookup["company_id"]) == (f"eq.{B1}", f"eq.{COMPANY}")
    repo.role = "merchant_admin"
    assert client.get(f"{ME}/{INV}/view-url", headers=AUTH).json()["data"]["url"].endswith("/view/GEkey")
    lookup = [params for table, params in repo.client.calls if table == "prepurchase_tax_invoices"][-1]
    assert (lookup["id"], lookup["merchant_id"]) == (f"eq.{INV}", f"eq.{MERCHANT}")


def test_restaurant_list_and_issue(harness):
    client, repo, provider = harness
    repo.role = "merchant_admin"
    repo.client.invoices = [invoice()]
    row = client.get(ME, headers=AUTH).json()["data"]["items"][0]
    assert (row["company_name"], row["quantity"], row["unit_price"], row["status"], row["can_issue"]) == ("선구매상사", 100, 7500, "requested", True)
    assert "invoicer_mgt_key" not in row
    issued = client.post(f"{ME}/{INV}/issue", headers=AUTH)
    assert issued.status_code == 200 and issued.json()["data"] == {"id": INV, "status": "issued", "reconciled": False}
    sent, delayed = provider.issued[0]
    assert sent["invoicer_mgt_key"] == "GEkey" and sent["total_amount"] == 750000 and delayed is False       # live mode never force-issues
    assert sent["recipient_snapshot"]["tax_reg_id"] == "0001"                                           # 종사업장번호 read now
    assert [name for name, _ in repo.client.rpcs] == ["merchant_claim_prepurchase_tax_invoice_issue", "merchant_finalize_prepurchase_tax_invoice_issue"]
    assert repo.client.rpcs[-1][1] == {"p_actor_id": "actor", "p_merchant_id": MERCHANT, "p_invoice_id": INV, "p_attempt_token": "tok-1",
                                       "p_outcome": "success", "p_failure_code": None, "p_failure_message": None}


def test_issue_outcomes_are_recorded_and_nothing_is_sent_twice(harness, monkeypatch):
    client, repo, provider = harness
    repo.role = "merchant_admin"
    repo.client.invoices = [invoice()]
    # Popbill rejects: stored as failed with its message.
    provider.error = PopbillError("POPBILL_ISSUE_REJECTED", "rejected", provider_code=-11001021, provider_message="사업자번호 오류")
    assert client.post(f"{ME}/{INV}/issue", headers=AUTH).status_code == 422
    args = repo.client.rpcs[-1][1]
    assert (args["p_outcome"], args["p_failure_code"]) == ("rejected", "POPBILL_ISSUE_REJECTED") and "-11001021" in args["p_failure_message"]
    # The outcome is unknown: the attempt stays open for reconciliation.
    provider.error = PopbillError("POPBILL_RECONCILIATION_REQUIRED", "unknown")
    assert client.post(f"{ME}/{INV}/issue", headers=AUTH).status_code == 503
    assert repo.client.rpcs[-1][1]["p_outcome"] == "reconciliation_required"
    # Next press: the provider is asked first and nothing is issued again.
    provider.error, sent = None, len(provider.issued)
    repo.client.claim = {"action": "reconcile", "attempt_token": "tok-1"}
    provider.in_use = True
    assert client.post(f"{ME}/{INV}/issue", headers=AUTH).json()["data"] == {"id": INV, "status": "issued", "reconciled": True}
    provider.in_use = False
    assert client.post(f"{ME}/{INV}/issue", headers=AUTH).json()["data"]["status"] == "requested"
    assert repo.client.rpcs[-1][1]["p_outcome"] == "not_sent" and len(provider.issued) == sent
    # Already issued, an attempt in flight, a late document, an unready supplier: no provider issue call.
    repo.client.claim = {"action": "already_issued", "attempt_token": None}
    assert client.post(f"{ME}/{INV}/issue", headers=AUTH).json()["data"]["status"] == "issued"
    repo.client.rpc_error = "ISSUE_ATTEMPT_CONFLICT"
    assert client.post(f"{ME}/{INV}/issue", headers=AUTH).status_code == 409
    repo.client.rpc_error = None
    monkeypatch.setattr(module, "issue_deadline_passed", lambda write_date, today=None: True)
    late = client.post(f"{ME}/{INV}/issue", headers=AUTH)
    assert (late.status_code, late.json()["detail"]["code"]) == (422, "TAX_INVOICE_ISSUE_DEADLINE_PASSED")
    monkeypatch.setattr(module, "issue_deadline_passed", lambda write_date, today=None: False)
    repo.ready = {"supplier_ready": True, "corp_matches": False}
    assert client.post(f"{ME}/{INV}/issue", headers=AUTH).json()["detail"]["code"] == "POPBILL_CORP_NUMBER_MISMATCH"
    assert len(provider.issued) == sent
    repo.client.invoices = []
    assert client.post(f"{ME}/{INV}/issue", headers=AUTH).status_code == 404
    repo.role = "company_admin"
    assert client.post(f"{ME}/{INV}/issue", headers=AUTH).status_code == 403


def test_issue_deadline_is_the_end_of_the_following_month():
    assert module.issue_deadline_passed("2026-11-30", today=date(2026, 12, 31)) is False
    assert module.issue_deadline_passed("2026-11-30", today=date(2027, 1, 1)) is True
    assert module.issue_deadline_passed("2026-12-01", today=date(2027, 1, 31)) is False
    assert module.issue_deadline_passed("bad", today=date(2027, 1, 31)) is False
