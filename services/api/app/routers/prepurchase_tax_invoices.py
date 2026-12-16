"""A tax invoice per prepaid purchase (migration 0092).

The company asks for one on a purchase it did not pay by card; the restaurant issues it through Popbill with the
same document builder as a settlement invoice. Nothing here touches settlements or their invoices.
"""
import logging
from datetime import date, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException

from app.auth import bearer_token
from app.config import get_settings
from app.repositories.settlements import SettlementRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.routers.settlements import (
    _popbill_error, _popbill_test_mode, _provider, _rejection_message, get_popbill_service, get_settlement_repository,
)
from app.services.join_flow import JoinFlowError
from app.services.popbill_service import PopbillConfig, PopbillError, PopbillService

logger = logging.getLogger(__name__)
company_router = APIRouter(prefix="/admin/company-prepurchase/tax-invoices", tags=["company-prepurchase"])
merchant_router = APIRouter(prefix="/admin/merchant/prepurchase-tax-invoices", tags=["merchant-admin"])

_FIELDS = ("id,batch_id,company_id,merchant_id,tax_type,write_date,supply_amount,vat_amount,total_amount,status,"
           "requested_at,issued_at,failure_message,failed_at")
_RPC_ERRORS = {
    "FORBIDDEN": (403, "이 세금계산서를 처리할 권한이 없어요"),
    "PREPURCHASE_BATCH_NOT_FOUND": (404, "구매 내역을 찾을 수 없어요"),
    "TAX_INVOICE_NOT_FOUND": (404, "세금계산서 요청을 찾을 수 없어요"),
    "CARD_PAYMENT_NO_TAX_INVOICE": (409, "카드로 결제한 구매는 카드 매출전표가 증빙이라 세금계산서를 요청할 수 없어요"),
    "TAX_TYPE_UNCLASSIFIED": (409, "식당의 과세 유형이 설정되지 않았어요. 식당에 문의해 주세요"),
    "BUSINESS_PROFILE_INCOMPLETE": (422, "회사 정보의 사업자 정보(사업자번호·대표자·주소·업태·종목·세금계산서 이메일·담당자)를 먼저 입력해 주세요"),
    "SUPPLIER_PROFILE_INCOMPLETE": (422, "식당의 공급자 정보가 아직 입력되지 않았어요. 식당에 문의해 주세요"),
    "REFUND_REQUESTED": (409, "환불을 요청한 구매는 세금계산서를 요청할 수 없어요"),
    "PREPURCHASE_AMOUNT_INVALID": (409, "이 구매 금액으로는 세금계산서를 만들 수 없어요"),
    "ISSUE_ATTEMPT_CONFLICT": (409, "다른 발행 처리가 진행 중이에요. 잠시 후 다시 시도해 주세요"),
}
_MIGRATION_MESSAGE = "선구매 세금계산서를 쓰려면 DB 설정(0092)이 필요해요"


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _migration_missing(exc: SupabaseHttpError) -> bool:
    body = exc.body or ""
    return (("PGRST202" in body or "PGRST205" in body or "Could not find" in body or "42P01" in body)
            and "prepurchase_tax_invoice" in body)


def _rpc_error(exc: SupabaseHttpError) -> HTTPException:
    if _migration_missing(exc):
        return _error(503, "MIGRATION_REQUIRED", _MIGRATION_MESSAGE)
    for code, (status, message) in _RPC_ERRORS.items():
        if code in (exc.body or ""):
            return _error(status, code, message)
    return _error(502, "SUPABASE_ERROR", "세금계산서 요청을 처리하지 못했어요")


def _actor(repo: SettlementRepository, token: str, role: str):
    try:
        return repo.actor(token, role)
    except JoinFlowError as exc:
        raise _error(403, "FORBIDDEN", exc.message) from exc
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc


def _public(invoice: dict | None) -> dict | None:
    if not invoice:
        return None
    return {key: invoice.get(key) for key in (
        "id", "status", "tax_type", "write_date", "supply_amount", "vat_amount", "total_amount",
        "requested_at", "issued_at", "failure_message")}


def _invoices(repo: SettlementRepository, **filters) -> list[dict] | None:
    """None on a database without 0092."""
    try:
        return repo.client.rest_get("prepurchase_tax_invoices", {
            "select": _FIELDS, "order": "requested_at.desc", "limit": "500", **filters})
    except SupabaseHttpError as exc:
        if _migration_missing(exc):
            return None
        raise


def _card_paid_batches(repo: SettlementRepository, company_filter: dict) -> dict[str, str]:
    """batch id -> 'card' | 'bank' for purchases the company paid through the provider."""
    try:
        rows = repo.client.rest_get("company_prepurchase_orders", {
            "select": "batch_id,payment_orders(payment_method)", "batch_id": "not.is.null", "limit": "500", **company_filter})
    except SupabaseHttpError:
        return {}
    return {str(row["batch_id"]): ("bank" if str((row.get("payment_orders") or {}).get("payment_method") or "").upper() == "BANK" else "card")
            for row in rows}


def issue_deadline_passed(write_date: object, *, today: date | None = None) -> bool:
    """The same conservative rule as a settlement invoice: refused once the whole following month has passed."""
    try:
        written = date.fromisoformat(str(write_date))
    except ValueError:
        return False
    index = written.year * 12 + (written.month - 1) + 2
    return (today or datetime.now(ZoneInfo("Asia/Seoul")).date()) >= date(index // 12, index % 12 + 1, 1)


# ---------------------------------------------------------------- company
@company_router.get("")
def company_list(token: str = Depends(bearer_token), repo: SettlementRepository = Depends(get_settlement_repository)):
    """Every prepaid purchase of the company with its invoice state and whether one can be asked for."""
    actor = _actor(repo, token, "company_admin")
    company = f"eq.{actor.company_id}"
    try:
        invoices = _invoices(repo, company_id=company)
        batches = repo.client.rest_get("merchant_company_prepurchase_batches", {
            "select": "id,merchant_id,purchase_quantity,unit_price,total_amount,purchased_at",
            "company_id": company, "order": "purchased_at.desc,id.desc", "limit": "500"})
        ids = sorted({str(row["merchant_id"]) for row in batches})
        names = {str(row["id"]): row.get("name") for row in repo.client.rest_get(
            "merchants", {"select": "id,name", "id": f"in.({','.join(ids)})", "limit": "200"})} if ids else {}
        paid = _card_paid_batches(repo, {"company_id": company})
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    by_batch = {str(row["batch_id"]): row for row in invoices or []}
    items = []
    for batch in batches:
        batch_id, paid_by = str(batch["id"]), paid.get(str(batch["id"]))
        invoice = by_batch.get(batch_id)
        items.append({
            "batch_id": batch_id, "merchant_name": names.get(str(batch["merchant_id"])), "purchased_at": batch["purchased_at"],
            "quantity": int(batch["purchase_quantity"]), "unit_price": int(batch["unit_price"]), "total_amount": int(batch["total_amount"]),
            "paid_by": paid_by, "invoice": _public(invoice),
            "can_request": invoices is not None and invoice is None and paid_by != "card",
        })
    return {"ok": True, "data": {"available": invoices is not None, "items": items}, "error": None}


@company_router.post("/{batch_id}/request")
def company_request(batch_id: UUID, token: str = Depends(bearer_token), repo: SettlementRepository = Depends(get_settlement_repository)):
    actor = _actor(repo, token, "company_admin")
    try:
        result = repo.client.rpc("company_request_prepurchase_tax_invoice", {"p_actor_id": actor.id, "p_batch_id": str(batch_id)})
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    return {"ok": True, "data": {"id": result.get("id"), "status": result.get("status")}, "error": None}


def _document_url(repo: SettlementRepository, service, kind: str, **filters) -> dict:
    try:
        rows = repo.client.rest_get("prepurchase_tax_invoices", {"select": "id,status,invoicer_mgt_key", "limit": "1", **filters})
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    if not rows or rows[0].get("status") != "issued":
        raise _error(409, "POPBILL_DOCUMENT_NOT_FOUND", "발행된 세금계산서가 없어요")
    try:
        provider = _provider(service)
        result = provider.get_view_url(rows[0]["invoicer_mgt_key"]) if kind == "view" else provider.get_pdf_url(rows[0]["invoicer_mgt_key"])
    except PopbillError as exc:
        raise _popbill_error(exc) from exc
    return {"ok": True, "data": {"url": result.url, "expires_in": result.expires_in}, "error": None}


@company_router.get("/{batch_id}/view-url")
def company_view(batch_id: UUID, token: str = Depends(bearer_token), repo: SettlementRepository = Depends(get_settlement_repository),
                 service: PopbillService = Depends(get_popbill_service)):
    actor = _actor(repo, token, "company_admin")
    return _document_url(repo, service, "view", batch_id=f"eq.{batch_id}", company_id=f"eq.{actor.company_id}")


@company_router.get("/{batch_id}/pdf-url")
def company_pdf(batch_id: UUID, token: str = Depends(bearer_token), repo: SettlementRepository = Depends(get_settlement_repository),
                service: PopbillService = Depends(get_popbill_service)):
    actor = _actor(repo, token, "company_admin")
    return _document_url(repo, service, "pdf", batch_id=f"eq.{batch_id}", company_id=f"eq.{actor.company_id}")


# ---------------------------------------------------------------- restaurant
@merchant_router.get("")
def merchant_list(token: str = Depends(bearer_token), repo: SettlementRepository = Depends(get_settlement_repository)):
    actor = _actor(repo, token, "merchant_admin")
    try:
        invoices = _invoices(repo, merchant_id=f"eq.{actor.merchant_id}")
        if not invoices:
            return {"ok": True, "data": {"available": invoices is not None, "items": []}, "error": None}
        ids = sorted({str(row["company_id"]) for row in invoices})
        names = {str(row["id"]): row.get("name") for row in repo.client.rest_get(
            "companies", {"select": "id,name", "id": f"in.({','.join(ids)})", "limit": "500"})}
        batch_ids = sorted({str(row["batch_id"]) for row in invoices})
        batches = {str(row["id"]): row for row in repo.client.rest_get("merchant_company_prepurchase_batches", {
            "select": "id,purchase_quantity,unit_price,purchased_at", "id": f"in.({','.join(batch_ids)})",
            "merchant_id": f"eq.{actor.merchant_id}", "limit": "500"})}
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    items = []
    for row in invoices:
        batch = batches.get(str(row["batch_id"]), {})
        items.append({**(_public(row) or {}), "company_name": names.get(str(row["company_id"])),
                      "purchased_at": batch.get("purchased_at"), "quantity": int(batch.get("purchase_quantity") or 0),
                      "unit_price": int(batch.get("unit_price") or 0),
                      "can_issue": row.get("status") in ("requested", "failed", "issuing")})
    return {"ok": True, "data": {"available": True, "items": items}, "error": None}


def _finalize(repo, actor, invoice_id, token, outcome, code=None, message=None) -> dict:
    return repo.client.rpc("merchant_finalize_prepurchase_tax_invoice_issue", {
        "p_actor_id": actor.id, "p_merchant_id": actor.merchant_id, "p_invoice_id": str(invoice_id),
        "p_attempt_token": token, "p_outcome": outcome, "p_failure_code": code, "p_failure_message": message})


@merchant_router.post("/{invoice_id}/issue")
def merchant_issue(invoice_id: UUID, token: str = Depends(bearer_token), repo: SettlementRepository = Depends(get_settlement_repository),
                   service: PopbillService = Depends(get_popbill_service)):
    """Issue once. An attempt whose outcome is unknown is checked with Popbill before anything is sent again."""
    actor = _actor(repo, token, "merchant_admin")
    allow_delayed = _popbill_test_mode()      # live mode never force-issues a late document
    try:
        rows = repo.client.rest_get("prepurchase_tax_invoices", {
            "select": "id,status,write_date,company_id", "id": f"eq.{invoice_id}", "merchant_id": f"eq.{actor.merchant_id}", "limit": "1"})
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    if not rows:
        raise _error(404, "TAX_INVOICE_NOT_FOUND", _RPC_ERRORS["TAX_INVOICE_NOT_FOUND"][1])
    if rows[0]["status"] == "issued":
        return {"ok": True, "data": {"id": rows[0]["id"], "status": "issued"}, "error": None}
    if not allow_delayed and issue_deadline_passed(rows[0].get("write_date")):
        raise _error(422, "TAX_INVOICE_ISSUE_DEADLINE_PASSED", "세금계산서 발행기한이 지났어요. 지연발행 가능 여부를 세무 담당자와 확인해 주세요")
    provider = _provider(service)
    try:
        supplier = repo.supplier_popbill_readiness(str(actor.merchant_id), PopbillConfig.from_settings(get_settings()).corp_num)
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    if not supplier["supplier_ready"]:
        raise _error(422, "SUPPLIER_PROFILE_INCOMPLETE", "공급자 필수 사업자 정보를 모두 입력해 주세요")
    if not supplier["corp_matches"]:
        raise _error(422, "POPBILL_CORP_NUMBER_MISMATCH", "식당 사업자번호와 팝빌 연동 사업자번호가 일치하지 않아요")
    try:
        provider.certificate_readiness()
    except PopbillError as exc:
        raise _popbill_error(exc) from exc
    try:
        claim = repo.client.rpc("merchant_claim_prepurchase_tax_invoice_issue", {
            "p_actor_id": actor.id, "p_merchant_id": actor.merchant_id, "p_invoice_id": str(invoice_id)})
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    invoice, attempt = claim.get("tax_invoice") or {}, claim.get("attempt_token")
    try:
        if claim["action"] == "already_issued":
            return {"ok": True, "data": {"id": invoice.get("id"), "status": "issued"}, "error": None}
        if claim["action"] == "reconcile":
            in_use = provider.management_key_in_use(invoice.get("invoicer_mgt_key", ""))
            result = _finalize(repo, actor, invoice_id, attempt, "success" if in_use else "not_sent")
            return {"ok": True, "data": {**result, "reconciled": True}, "error": None}
        # 종사업장번호 is not part of the stored recipient copy: it is read from the company now.
        company = repo.client.rest_get("companies", {"select": "sub_biz_no", "id": f"eq.{rows[0]['company_id']}", "limit": "1"})
        sub_biz_no = ((company[0] if company else {}).get("sub_biz_no") or "").strip()
        if sub_biz_no and isinstance(invoice.get("recipient_snapshot"), dict):
            invoice = {**invoice, "recipient_snapshot": {**invoice["recipient_snapshot"], "tax_reg_id": sub_biz_no}}
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    except PopbillError as exc:
        raise _popbill_error(exc) from exc
    try:
        issued = provider.issue(invoice, allow_delayed_issue=allow_delayed)
    except PopbillError as exc:
        logger.warning("Popbill prepurchase invoice issue failed code=%s provider_code=%s", exc.code, exc.provider_code)
        rejected = exc.code in ("POPBILL_INVALID_INPUT", "POPBILL_ISSUE_REJECTED")
        try:
            _finalize(repo, actor, invoice_id, attempt, "rejected" if rejected else "reconciliation_required",
                      "POPBILL_ISSUE_REJECTED" if rejected else None, _rejection_message(exc) if rejected else None)
        except SupabaseHttpError as db_exc:
            raise _rpc_error(db_exc) from db_exc
        raise _popbill_error(exc) from exc
    try:
        result = _finalize(repo, actor, invoice_id, attempt, "success")
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    return {"ok": True, "data": {**result, "reconciled": issued.reconciled}, "error": None}


@merchant_router.get("/{invoice_id}/view-url")
def merchant_view(invoice_id: UUID, token: str = Depends(bearer_token), repo: SettlementRepository = Depends(get_settlement_repository),
                  service: PopbillService = Depends(get_popbill_service)):
    actor = _actor(repo, token, "merchant_admin")
    return _document_url(repo, service, "view", id=f"eq.{invoice_id}", merchant_id=f"eq.{actor.merchant_id}")


@merchant_router.get("/{invoice_id}/pdf-url")
def merchant_pdf(invoice_id: UUID, token: str = Depends(bearer_token), repo: SettlementRepository = Depends(get_settlement_repository),
                 service: PopbillService = Depends(get_popbill_service)):
    actor = _actor(repo, token, "merchant_admin")
    return _document_url(repo, service, "pdf", id=f"eq.{invoice_id}", merchant_id=f"eq.{actor.merchant_id}")
