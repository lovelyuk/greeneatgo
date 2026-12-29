"""Company admin view of prepaid meal tickets (선구매 현황): what was bought and what is left."""
import re
import secrets
import uuid
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from app.auth import bearer_token
from app.config import get_settings
from app.repositories.company_usage import CompanyUsageRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.services.join_flow import JoinFlowError

router = APIRouter(prefix="/admin/company-prepurchase", tags=["company-prepurchase"])

# At or below this many tickets the screen warns that a top-up is due.
LOW_REMAINING = 10


def get_company_prepurchase_repository() -> CompanyUsageRepository:
    return CompanyUsageRepository()


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


MAX_PURCHASE_QUANTITY = 1000
_METHODS = {"card": "TOTAL", "bank": "BANK"}
_ORDER_ID = re.compile(r"^GE-P-[0-9a-f]{32}$")
_RPC_ERRORS = {
    "INVALID_QUANTITY": (422, f"식권은 한 번에 1~{MAX_PURCHASE_QUANTITY}식까지 구매할 수 있어요"),
    "INVALID_PAYMENT_METHOD": (422, "결제 수단을 골라 주세요"),
    "FORBIDDEN": (403, "회사관리자만 구매할 수 있어요"),
    "PREPURCHASE_CONTRACT_NOT_FOUND": (409, "이 식당과의 선구매 계약이 없거나 이용이 중지됐어요"),
    "PREPURCHASE_PRICE_NOT_SET": (409, "식당에서 1식 단가를 아직 정하지 않았어요. 식당에 문의해 주세요"),
    "TAX_TYPE_UNCLASSIFIED": (409, "식당의 과세 유형이 설정되지 않아 결제할 수 없어요. 식당에 문의해 주세요"),
    "AMOUNT_TOO_LARGE": (422, "한 번에 결제할 수 있는 금액을 넘었어요. 수량을 줄여 주세요"),
    "REASON_REQUIRED": (422, "환불 사유를 입력해 주세요"),
    "ORDER_NOT_FOUND": (404, "구매 주문을 찾을 수 없어요"),
    "ORDER_NOT_REFUNDABLE": (409, "환불할 수 있는 구매가 아니에요"),
    "PREPURCHASE_ALREADY_USED": (409, "이미 사용한 식권이 있는 구매는 환불할 수 없어요"),
    "TAX_INVOICE_EXISTS": (409, "세금계산서를 요청했거나 발행한 구매는 환불할 수 없어요"),
    "REFUND_IN_PROGRESS": (409, "환불이 처리 중이라 바꿀 수 없어요"),
}
_MIGRATION_MESSAGE = "이 기능을 쓰려면 DB 설정(0091·0093)이 필요해요"


def _empty() -> dict:
    return {"enabled": False, "prepurchase_only": False, "subsidy_only": False, "low_remaining": LOW_REMAINING,
            "total_purchased": 0, "total_remaining": 0, "items": [],
            "purchase_available": False, "max_purchase_quantity": MAX_PURCHASE_QUANTITY}


def _migration_missing(exc: SupabaseHttpError) -> bool:
    body = exc.body or ""
    return (("PGRST202" in body or "PGRST205" in body or "Could not find" in body or "42P01" in body)
            and ("company_prepurchase_order" in body or "prepurchase_refund" in body))


def _rpc_error(exc: SupabaseHttpError) -> HTTPException:
    if _migration_missing(exc):
        return _error(503, "MIGRATION_REQUIRED", _MIGRATION_MESSAGE)
    for code, (status, message) in _RPC_ERRORS.items():
        if code in (exc.body or ""):
            return _error(status, code, message)
    return _error(502, "SUPABASE_ERROR", "식권구매를 처리하지 못했어요")


_REFUND_COLUMNS = "refund_requested_at,refund_reason,refund_rejected_at,refund_rejected_reason,refund_hold_at"


def _paid_batches(client, company: str) -> tuple[bool, bool, dict[str, dict]]:
    """Batches the company paid for itself, by batch id: (purchasing available, refunds available, rows).

    (False, False, {}) on a database without 0091; refunds are off on one without 0093.
    """
    base = {"company_id": company, "batch_id": "not.is.null", "limit": "500"}
    try:
        rows = client.rest_get("company_prepurchase_orders", {
            "select": f"batch_id,{_REFUND_COLUMNS},payment_orders(order_id,payment_method,status)", **base})
        refunds = True
    except SupabaseHttpError:
        try:
            rows = client.rest_get("company_prepurchase_orders", {
                "select": "batch_id,payment_orders(order_id,payment_method)", **base})
        except SupabaseHttpError:
            return False, False, {}
        refunds = False
    return True, refunds, {str(row["batch_id"]): {**(row.get("payment_orders") or {}), **{
        key: row.get(key) for key in _REFUND_COLUMNS.split(",")}} for row in rows}


def _refund_state(order: dict | None, batch: dict, has_invoice: bool, refunds: bool) -> dict | None:
    """What the company can do about a refund of this purchase (None when it never paid through the provider)."""
    if order is None or not refunds:
        return None
    status = ("processing" if order.get("refund_hold_at") or order.get("status") == "refund_processing"
              else "requested" if order.get("refund_requested_at") else "rejected" if order.get("refund_rejected_at") else None)
    unused = int(batch["remaining_quantity"]) == int(batch["purchase_quantity"])
    blocked = "used" if not unused and status != "processing" else "tax_invoice" if has_invoice else None
    return {"status": status, "requested_at": order.get("refund_requested_at"), "reason": order.get("refund_reason"),
            "rejected_reason": order.get("refund_rejected_reason") if status == "rejected" else None,
            "can_request": status in (None, "rejected") and blocked is None, "can_withdraw": status == "requested",
            "blocked": blocked if status in (None, "rejected") else None}


def _refunded(client, company: str, names: dict[str, str | None]) -> list[dict]:
    try:
        rows = client.rest_get("company_prepurchase_orders", {
            "select": "merchant_id,quantity,unit_price,refunded_at,refund_reason", "company_id": company,
            "refunded_at": "not.is.null", "order": "refunded_at.desc", "limit": "100"})
    except SupabaseHttpError:
        return []
    return [{"merchant_name": names.get(str(row["merchant_id"])), "quantity": int(row["quantity"]),
             "amount": int(row["quantity"]) * int(row["unit_price"]), "refunded_at": row["refunded_at"],
             "reason": row.get("refund_reason")} for row in rows]


def _paid_by(order: dict | None) -> str | None:
    if order is None:
        return None
    return "bank" if str(order.get("payment_method") or "").upper() == "BANK" else "card"


@router.get("")
def company_prepurchase(
    token: str = Depends(bearer_token),
    repo: CompanyUsageRepository = Depends(get_company_prepurchase_repository),
):
    """Read-only. The company comes from the token, never from the request."""
    try:
        actor = repo.actor(token)
        company = f"eq.{actor.company_id}"
        client = repo.client
        try:
            links = client.rest_get("merchant_companies", {
                "select": "merchant_id,status,ended_at,prepurchase_enabled,subsidy_enabled,unit_price,tax_type",
                "company_id": company, "limit": "200"})
        except SupabaseHttpError as exc:
            if "prepurchase_enabled" not in exc.body and "ended_at" not in exc.body:
                raise
            return {"ok": True, "data": _empty(), "error": None}  # database predates prepurchase
        current = [link for link in links if not link.get("ended_at")]
        prepaid = [link for link in current if link.get("prepurchase_enabled")]
        # Every current contract is a subsidy one: 사용 내역 becomes 보조금 내역 in the company admin.
        subsidy_only = bool(current) and all(link.get("subsidy_enabled") for link in current)
        if not prepaid:
            return {"ok": True, "data": {**_empty(), "subsidy_only": subsidy_only}, "error": None}

        batches = client.rest_get("merchant_company_prepurchase_batches", {
            "select": "id,merchant_id,purchase_quantity,unit_price,total_amount,remaining_quantity,purchased_at",
            "company_id": company, "order": "purchased_at.desc,id.desc", "limit": "500"})
        ids = sorted({str(link["merchant_id"]) for link in prepaid})
        names = {str(row["id"]): row.get("name") for row in client.rest_get(
            "merchants", {"select": "id,name", "id": f"in.({','.join(ids)})", "limit": "200"})}
        purchase_available, refunds_available, paid = _paid_batches(client, company)
        invoiced: set[str] = set()
        if refunds_available and paid:
            try:
                invoiced = {str(row["batch_id"]) for row in client.rest_get("prepurchase_tax_invoices", {
                    "select": "batch_id", "company_id": company, "limit": "500"})}
            except SupabaseHttpError:
                invoiced = set()
        items = []
        for link in prepaid:
            merchant_id = str(link["merchant_id"])
            unit_price = int(link.get("unit_price") or 0)
            own = [batch for batch in batches if str(batch["merchant_id"]) == merchant_id]
            items.append({
                "merchant_id": merchant_id, "merchant_name": names.get(merchant_id), "link_status": link.get("status"),
                # What one more ticket costs now, and whether this contract can take an order.
                "unit_price": unit_price or None,
                "can_purchase": bool(purchase_available and link.get("status") == "active" and unit_price > 0
                                     and link.get("tax_type") in ("taxable", "tax_free")),
                "purchased_quantity": sum(int(batch["purchase_quantity"]) for batch in own),
                "remaining_quantity": sum(int(batch["remaining_quantity"]) for batch in own),
                "batches": [{
                    "id": batch["id"], "purchased_at": batch["purchased_at"],
                    "purchase_quantity": int(batch["purchase_quantity"]), "unit_price": int(batch["unit_price"]),
                    "total_amount": int(batch["total_amount"]), "remaining_quantity": int(batch["remaining_quantity"]),
                    "used_quantity": int(batch["purchase_quantity"]) - int(batch["remaining_quantity"]),
                    # card / bank when the company paid here, None when the restaurant registered it.
                    "paid_by": _paid_by(paid.get(str(batch["id"]))),
                    "order_id": (paid.get(str(batch["id"])) or {}).get("order_id"),
                    "refund": _refund_state(paid.get(str(batch["id"])), batch, str(batch["id"]) in invoiced, refunds_available),
                } for batch in own],
            })
        items.sort(key=lambda item: item["merchant_name"] or "")

        # Billing menus are hidden only when nothing was ever billed: every current
        # contract is prepaid and no settlement carries an amount.
        prepurchase_only = len(prepaid) == len(current) and not any(link.get("subsidy_enabled") for link in current)
        if prepurchase_only:
            billed = client.rest_get("settlements", {
                "select": "id", "company_id": company, "is_demo": "eq.false", "total_amount": "gt.0", "limit": "1"})
            prepurchase_only = not billed
        return {"ok": True, "data": {
            "enabled": True, "prepurchase_only": prepurchase_only, "subsidy_only": subsidy_only, "low_remaining": LOW_REMAINING,
            "purchase_available": purchase_available, "max_purchase_quantity": MAX_PURCHASE_QUANTITY,
            "refunded": _refunded(client, company, names) if refunds_available else [],
            "total_purchased": sum(item["purchased_quantity"] for item in items),
            "total_remaining": sum(item["remaining_quantity"] for item in items),
            "items": items,
        }, "error": None}
    except JoinFlowError as exc:
        raise _error(403, "FORBIDDEN", exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "선구매 현황을 조회하지 못했어요") from exc


class PurchaseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")   # the price is the contract's, never the client's
    merchant_id: UUID
    quantity: int = Field(ge=1, le=MAX_PURCHASE_QUANTITY)
    payment_method: Literal["card", "bank"]


def _guard(call):
    try:
        return call()
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, "FORBIDDEN", exc.message) from exc
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc


@router.post("/orders", status_code=201)
def prepaid_order_create(
    payload: PurchaseRequest, token: str = Depends(bearer_token),
    repo: CompanyUsageRepository = Depends(get_company_prepurchase_repository),
):
    """A ready order for quantity x the contract's unit price. Nothing is credited until the provider approves."""
    def run():
        actor = repo.actor(token)
        order_id, checkout_token = f"GE-P-{uuid.uuid4().hex}", secrets.token_urlsafe(32)
        made = repo.client.rpc("create_company_prepurchase_order", {
            "p_actor_id": actor.id, "p_merchant_id": str(payload.merchant_id), "p_quantity": payload.quantity,
            "p_method": _METHODS[payload.payment_method], "p_order_id": order_id, "p_checkout_token": checkout_token,
        })
        return {"ok": True, "data": {
            "order_id": made["order_id"], "amount": int(made["amount"]), "quantity": int(made["quantity"]),
            "unit_price": int(made["unit_price"]), "payment_method": payload.payment_method,
            "merchant_name": made.get("merchant_name"),
            "checkout_url": f"{get_settings().public_api_base_url}/payments/checkout/{made['checkout_token']}",
        }, "error": None}
    return _guard(run)


_ORDER_FIELDS = "id,order_id,user_id,company_id,amount,status,pay_type,payment_method,requested_payment_method,approved_at"


def _own_order(repo: CompanyUsageRepository, actor, order_id: str, select: str = _ORDER_FIELDS, **filters) -> dict:
    if not _ORDER_ID.fullmatch(order_id):
        raise _error(404, "ORDER_NOT_FOUND", "구매 주문을 찾을 수 없어요")
    rows = repo.client.rest_get("payment_orders", {
        "select": select, "order_id": f"eq.{order_id}", "company_id": f"eq.{actor.company_id}",
        "pay_type": "eq.prepurchase", "limit": "1", **filters})
    if not rows:
        raise _error(404, "ORDER_NOT_FOUND", "구매 주문을 찾을 수 없어요")
    return rows[0]


@router.get("/orders/{order_id}")
def prepaid_order_status(
    order_id: str, token: str = Depends(bearer_token),
    repo: CompanyUsageRepository = Depends(get_company_prepurchase_repository),
):
    """The only source of 'paid': the stored order. Popups and frames never decide it."""
    def run():
        actor = repo.actor(token)
        order = _own_order(repo, actor, order_id)
        details = repo.client.rest_get("company_prepurchase_orders", {
            "select": "quantity,unit_price,batch_id", "order_id": f"eq.{order['id']}", "limit": "1"})
        detail = details[0] if details else {}
        paid = order.get("status") == "done" and bool(detail.get("batch_id"))
        return {"ok": True, "data": {
            "order_id": order["order_id"], "status": "paid" if paid else "pending" if order.get("status") in ("ready", "done") else "closed",
            "amount": int(order["amount"]), "quantity": int(detail.get("quantity") or 0),
            "paid_by": _paid_by(order) if paid else None, "approved_at": order.get("approved_at") if paid else None,
        }, "error": None}
    return _guard(run)


@router.post("/orders/{order_id}/sdk")
def prepaid_order_sdk(
    order_id: str, token: str = Depends(bearer_token),
    return_nonce: Annotated[str | None, Query(pattern=r"^[0-9a-f]{32}$", min_length=32, max_length=32)] = None,
    repo: CompanyUsageRepository = Depends(get_company_prepurchase_repository),
):
    """The PC card window payload for the caller's own ready order (the same one-shot builder as the buyer checkout)."""
    from app.routers.payments import ORDER_SELECT, _checkout_return_urls, sdk_checkout_response

    settings = get_settings()
    success_url, fail_url, close_url = _checkout_return_urls(settings, return_nonce)

    def run():
        actor = repo.actor(token)
        order = _own_order(repo, actor, order_id, ORDER_SELECT, user_id=f"eq.{actor.id}", status="eq.ready")
        return sdk_checkout_response(repo.join_repo, settings, order, success_url, fail_url, close_url)
    return _guard(run)


class RefundRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=2, max_length=200)


@router.post("/orders/{order_id}/refund-request")
def prepaid_refund_request(
    order_id: str, payload: RefundRequest, token: str = Depends(bearer_token),
    repo: CompanyUsageRepository = Depends(get_company_prepurchase_repository),
):
    """Ask the restaurant to refund a purchase with every ticket unused. Nothing is refunded here."""
    def run():
        actor = repo.actor(token)
        if not _ORDER_ID.fullmatch(order_id):
            raise _error(404, "ORDER_NOT_FOUND", _RPC_ERRORS["ORDER_NOT_FOUND"][1])
        result = repo.client.rpc("company_request_prepurchase_refund", {
            "p_actor_id": actor.id, "p_order_id": order_id, "p_reason": payload.reason.strip()})
        return {"ok": True, "data": {"order_id": order_id, "requested_at": result.get("requested_at")}, "error": None}
    return _guard(run)


@router.delete("/orders/{order_id}/refund-request")
def prepaid_refund_withdraw(
    order_id: str, token: str = Depends(bearer_token),
    repo: CompanyUsageRepository = Depends(get_company_prepurchase_repository),
):
    def run():
        actor = repo.actor(token)
        if not _ORDER_ID.fullmatch(order_id):
            raise _error(404, "ORDER_NOT_FOUND", _RPC_ERRORS["ORDER_NOT_FOUND"][1])
        result = repo.client.rpc("company_withdraw_prepurchase_refund", {"p_actor_id": actor.id, "p_order_id": order_id})
        return {"ok": True, "data": {"order_id": order_id, "withdrawn": bool(result.get("withdrawn"))}, "error": None}
    return _guard(run)
