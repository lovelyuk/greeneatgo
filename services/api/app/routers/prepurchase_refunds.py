"""Restaurant side of a prepaid purchase refund (migration 0093): the requests, 승인 (provider cancel) and 거절.

The claim is specific to this order kind; every step after it is the existing refund machinery
(attempt started -> provider success -> finalize / fail), so a provider cancellation is never sent twice.
"""
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.auth import bearer_token
from app.config import get_settings
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.routers.merchant_admin import _merchant_admin
from app.services.join_flow import JoinFlowError
from app.services.kiwoom_payment import KiwoomCancellationOutcomeUnknown, KiwoomPaymentError, cancel_payment

router = APIRouter(prefix="/admin/merchant/prepurchase-refunds", tags=["merchant-admin"])

_ORDER_ID = re.compile(r"^GE-P-[0-9a-f]{32}$")
_RPC_ERRORS = {
    "FORBIDDEN": (403, "식당관리자만 이용할 수 있어요"),
    "ORDER_NOT_FOUND": (404, "구매 주문을 찾을 수 없어요"),
    "REASON_REQUIRED": (422, "거절 사유를 입력해 주세요"),
    "REFUND_NOT_REQUESTED": (409, "업체가 환불을 요청한 구매가 아니에요"),
    "ORDER_NOT_REFUNDABLE": (409, "환불할 수 있는 구매가 아니에요"),
    "PREPURCHASE_ALREADY_USED": (409, "업체가 이미 식권을 사용해 환불할 수 없어요"),
    "TAX_INVOICE_EXISTS": (409, "세금계산서를 요청했거나 발행한 구매는 환불할 수 없어요"),
    "PAYMENT_KEY_MISSING": (409, "결제 거래번호가 없어 자동 환불할 수 없어요"),
    "REFUND_IN_PROGRESS": (409, "환불이 처리 중이에요"),
}


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _rpc_error(exc: SupabaseHttpError) -> HTTPException:
    body = exc.body or ""
    if ("PGRST202" in body or "PGRST205" in body or "Could not find" in body or "42703" in body) and (
            "prepurchase_refund" in body or "refund_requested_at" in body or "company_prepurchase_orders" in body):
        return _error(503, "MIGRATION_REQUIRED", "선구매 환불을 쓰려면 DB 설정(0093)이 필요해요")
    for code, (status, message) in _RPC_ERRORS.items():
        if code in body:
            return _error(status, code, message)
    return _error(502, "REFUND_FAILED", "환불 처리 중 오류가 발생했어요")


def _order_id(value: str) -> str:
    if not _ORDER_ID.fullmatch(value):
        raise _error(404, "ORDER_NOT_FOUND", _RPC_ERRORS["ORDER_NOT_FOUND"][1])
    return value


@router.get("")
def refund_requests(token: str = Depends(bearer_token)):
    """Open requests first, then refunds in progress and the latest completed ones."""
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        try:
            rows = repo.client.rest_get("company_prepurchase_orders", {
                "select": "company_id,quantity,unit_price,refund_requested_at,refund_reason,refund_hold_at,refunded_at,"
                          "payment_orders(order_id,payment_method,status,approved_at)",
                "merchant_id": f"eq.{merchant_id}", "or": "(refund_requested_at.not.is.null,refunded_at.not.is.null)",
                "order": "refund_requested_at.desc.nullslast,refunded_at.desc", "limit": "200"})
        except SupabaseHttpError as exc:
            if _rpc_error(exc).detail["code"] == "MIGRATION_REQUIRED":
                return {"ok": True, "data": {"available": False, "items": []}, "error": None}
            raise
        ids = sorted({str(row["company_id"]) for row in rows})
        names = {str(row["id"]): row.get("name") for row in repo.client.rest_get(
            "companies", {"select": "id,name", "id": f"in.({','.join(ids)})", "limit": "500"})} if ids else {}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
    items = []
    for row in rows:
        order = row.get("payment_orders") or {}
        status = ("refunded" if row.get("refunded_at") else "processing" if row.get("refund_hold_at") or order.get("status") == "refund_processing"
                  else "requested")
        items.append({
            "order_id": order.get("order_id"), "company_name": names.get(str(row["company_id"])),
            "quantity": int(row["quantity"]), "amount": int(row["quantity"]) * int(row["unit_price"]),
            "paid_by": "bank" if str(order.get("payment_method") or "").upper() == "BANK" else "card",
            "purchased_at": order.get("approved_at"), "requested_at": row.get("refund_requested_at"),
            "reason": row.get("refund_reason"), "refunded_at": row.get("refunded_at"), "status": status,
            "can_decide": status == "requested", "can_resume": status == "processing",
        })
    order_of = {"requested": 0, "processing": 1, "refunded": 2}
    items.sort(key=lambda item: order_of[item["status"]])
    return {"ok": True, "data": {"available": True, "items": items}, "error": None}


class RejectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=2, max_length=200)


@router.post("/{order_id}/reject")
def reject_refund(order_id: str, payload: RejectRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        repo.client.rpc("merchant_reject_prepurchase_refund", {
            "p_actor_id": actor.id, "p_merchant_id": merchant_id, "p_order_id": _order_id(order_id), "p_reason": payload.reason.strip()})
        return {"ok": True, "data": {"order_id": order_id, "rejected": True}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc


@router.post("/{order_id}/approve")
def approve_refund(order_id: str, token: str = Depends(bearer_token)):
    """Cancel the payment at the provider and take the tickets back. The whole purchase or nothing."""
    repo = JoinRepository()
    claim, merchant_id = None, None
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        claim = repo.client.rpc("claim_company_prepurchase_refund", {
            "p_actor_id": actor.id, "p_merchant_id": merchant_id, "p_order_id": _order_id(order_id)})
        provider_succeeded = bool(claim.get("provider_succeeded"))
        processing_token = claim.get("processing_token")
        pg_response = None
        if not provider_succeeded and not claim.get("acquired"):
            code = str(claim.get("error_code") or "REFUND_IN_PROGRESS")
            manual = code in {"REFUND_RECONCILIATION_REQUIRED", "REFUND_PROVIDER_ATTEMPT_IN_FLIGHT"}
            raise _error(409, code, "키움페이 거래를 수동으로 확인해야 하는 환불이에요" if manual else "다른 환불 요청이 처리 중이에요")
        if not provider_succeeded:
            amount, transaction_id = int(claim.get("refund_amount") or 0), claim.get("provider_payment_key")
            method = str(claim.get("payment_method") or "").strip().upper()
            if amount <= 0 or not transaction_id or not method:
                raise KiwoomPaymentError(409, "PAYMENT_KEY_MISSING", _RPC_ERRORS["PAYMENT_KEY_MISSING"][1])
            settings = get_settings()
            # The point of no return is stored before the provider's non-idempotent cancellation call.
            attempt = repo.client.rpc("mark_purchase_order_refund_provider_attempt_started", {
                "p_refund_request_id": claim["refund_request_id"], "p_merchant_id": merchant_id, "p_processing_token": processing_token})
            if not isinstance(attempt, dict) or attempt.get("status") != "provider_in_flight":
                raise _error(502, "REFUND_PROVIDER_ATTEMPT_START_FAILED", "환불 시도 상태를 저장하지 못했어요")
            pg_response = cancel_payment(
                settings.kiwoompay_base_url, settings.kiwoompay_authorization_key, settings.kiwoompay_cpid,
                transaction_id, amount, pay_method=method, cancel_reason="선구매식권환불")
            repo.client.rpc("record_purchase_order_refund_provider_success", {
                "p_refund_request_id": claim["refund_request_id"], "p_merchant_id": merchant_id,
                "p_processing_token": processing_token, "p_pg_response": pg_response})
        result = repo.client.rpc("finalize_purchase_order_refund", {
            "p_refund_request_id": claim["refund_request_id"], "p_merchant_id": merchant_id, "p_pg_response": pg_response})
        return {"ok": True, "data": {"order_id": order_id, "status": "refunded", "refund_amount": int(result.get("refund_amount") or 0)}, "error": None}
    except HTTPException:
        raise
    except KiwoomCancellationOutcomeUnknown as exc:
        if claim and merchant_id:
            try:
                repo.client.rpc("mark_purchase_order_refund_reconciliation_required", {
                    "p_refund_request_id": claim["refund_request_id"], "p_merchant_id": merchant_id,
                    "p_processing_token": claim.get("processing_token"), "p_failure_code": exc.code,
                    "p_failure_message": exc.message, "p_reconciliation_details": exc.details})
            except SupabaseHttpError:
                pass      # an uncertain provider result is never released for retry
        raise _error(502, exc.code, exc.message) from exc
    except KiwoomPaymentError as exc:
        if claim and merchant_id and claim.get("processing_token"):
            try:
                repo.client.rpc("fail_purchase_order_refund", {
                    "p_refund_request_id": claim["refund_request_id"], "p_merchant_id": merchant_id,
                    "p_processing_token": claim.get("processing_token"), "p_failure_code": exc.code, "p_failure_message": exc.message})
            except SupabaseHttpError:
                pass
        raise _error(exc.status if 400 <= exc.status < 500 else 502, exc.code, exc.message) from exc
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc
