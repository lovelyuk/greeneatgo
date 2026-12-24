"""식권충전: a restaurant admin puts vouchers into a member's wallet by hand (migration 0090).

paid  - the restaurant took the money itself (cash, bank transfer): counted as a payment at quantity x unit price.
free  - service or compensation: amount 0, never revenue.
A charge is a voucher order with payment_method MANUAL_PAID / MANUAL_FREE and no provider key, so the provider
refund path never applies to it. It can be taken back here while none of its vouchers was used.

An employee of a company with an active subsidy contract at this restaurant gets COMPANY vouchers (migration 0095):
a subsidized order (pay_type 'subsidized') carrying the contract's company / restaurant subsidy per voucher, used by
the app's company QR (consume_subsidized_voucher) and billed to the company like a bought subsidized voucher.
paid = what the employee paid (default: product price - company - restaurant subsidy), free = the employee paid 0.
"""
import hashlib
import re
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from app.auth import bearer_token
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.routers.merchant_admin import _error, _merchant_admin
from app.services.join_flow import JoinFlowError

router = APIRouter(prefix="/admin/merchant/voucher-charge", tags=["merchant-admin"])

MANUAL_METHODS = ("MANUAL_PAID", "MANUAL_FREE")
MAX_QUANTITY = 100
REPEAT_WINDOW_SECONDS = 60
_PHONE = re.compile(r"^01[016789]\d{7,8}$")
_RPC_ERRORS = {
    "INVALID_QUANTITY": (422, f"식권은 한 번에 1~{MAX_QUANTITY}장까지 넣을 수 있어요"),
    "INVALID_CHARGE_KIND": (422, "유료 또는 무료를 골라 주세요"),
    "INVALID_UNIT_PRICE": (422, "1장 금액을 1원 이상으로 입력해 주세요"),
    "INVALID_IDEMPOTENCY_KEY": (422, "요청을 다시 시도해 주세요"),
    "IDEMPOTENCY_CONFLICT": (409, "같은 요청이 다른 내용으로 이미 처리됐어요. 화면을 새로고침해 주세요"),
    "FORBIDDEN": (403, "식당관리자만 이용할 수 있어요"),
    "MERCHANT_NOT_FOUND": (404, "연결된 식당이 없어요"),
    "MEMBER_NOT_FOUND": (404, "식권을 받을 수 있는 회원이 아니에요"),
    "PRODUCT_NOT_FOUND": (404, "식권 상품을 찾을 수 없어요. 판매 상품을 확인해 주세요"),
    "REASON_REQUIRED": (422, "회수 사유를 입력해 주세요"),
    "MANUAL_CHARGE_NOT_FOUND": (404, "회수할 수 있는 충전 내역이 아니에요"),
    "MANUAL_CHARGE_ALREADY_USED": (409, "이미 사용한 식권이 있어 회수할 수 없어요"),
}
_MIGRATION_MESSAGE = "식권충전을 쓰려면 DB 설정(0090)이 필요해요"
SUBSIDY_MEMBER_TYPE = "보조금 회사 직원"


def is_manual_charge(order: dict) -> bool:
    return str(order.get("payment_method") or "").upper() in MANUAL_METHODS


def _migration_missing(exc: SupabaseHttpError) -> bool:
    body = exc.body or ""
    return ("PGRST202" in body or "Could not find the function" in body) and "manual_voucher_charge" in body


def _rpc_error(exc: SupabaseHttpError) -> HTTPException:
    if _migration_missing(exc):
        return _error(503, "MIGRATION_REQUIRED", _MIGRATION_MESSAGE)
    for code, (status, message) in _RPC_ERRORS.items():
        if code in (exc.body or ""):
            return _error(status, code, message)
    return _error(502, "SUPABASE_ERROR", "식권충전을 처리하지 못했어요")


def _digits(phone: str) -> str:
    digits = re.sub(r"\D", "", phone or "")
    if digits.startswith("82") and len(digits) >= 11:
        digits = "0" + digits[2:]
    return digits


def _masked_name(name: str | None) -> str:
    text = (name or "").strip()
    if len(text) <= 1:
        return text or "이름 없음"
    return text[0] + "*" * (len(text) - 2) + (text[-1] if len(text) > 2 else "*")


def _masked_phone(phone: str | None) -> str:
    digits = _digits(phone or "")
    return f"{digits[:3]}-****-{digits[-4:]}" if len(digits) >= 10 else "-"


def _unit_price(product: dict) -> int:
    """What one voucher of this product costs a buyer (sale price over paid vouchers, bonus vouchers not counted)."""
    count = int(product.get("voucher_count") or 0) or 1
    sale = product.get("sale_price")
    total = float(sale) if sale is not None else float(product.get("unit_price") or 0) * count
    return max(1, int(round(total / count)))


def _products(repo: JoinRepository, merchant_id: str) -> list[dict]:
    rows = repo.client.rest_get("voucher_products", {
        "select": "id,name,voucher_count,unit_price,sale_price,status,display_order", "merchant_id": f"eq.{merchant_id}",
        "deleted_at": "is.null", "order": "voucher_count.asc,display_order.asc,created_at.asc",
    })
    return [{"id": row["id"], "name": row.get("name") or "식권", "unit_price": _unit_price(row)} for row in rows]


def _balance(repo: JoinRepository, user_id: str, merchant_id: str, company_id: str | None = None) -> int:
    """Unused vouchers at this restaurant of the wallet a charge goes to: the member's own (company_id null),
    or for a subsidized employee the company's (the ones the app's company QR uses)."""
    rows = repo.client.rest_get("vouchers", {
        "select": "id", "user_id": f"eq.{user_id}", "merchant_id": f"eq.{merchant_id}",
        "status": "eq.unused", "company_id": f"eq.{company_id}" if company_id else "is.null", "limit": "1000",
    })
    return len(rows)


def _subsidy_contract(repo: JoinRepository, member: dict, merchant_id: str) -> dict | None:
    """The active subsidy contract of the member's company here (same test as the DB function), else None."""
    if member.get("role") != "employee" or not member.get("company_id"):
        return None
    rows = repo.client.rest_get("merchant_companies", {
        "select": "company_id,subsidy_enabled,company_subsidy_amount,restaurant_subsidy_amount,status",
        "merchant_id": f"eq.{merchant_id}", "company_id": f"eq.{member['company_id']}", "status": "eq.active",
        "subsidy_enabled": "is.true", "limit": "1",
    })
    return rows[0] if rows and rows[0].get("subsidy_enabled") else None


def _charge_row(order: dict, users: dict[str, dict], used: dict[str, int], companies: dict[str, str] | None = None) -> dict:
    companies = companies or {}
    manual = (order.get("provider_response") or {}).get("manual") or {}
    revoked = (order.get("provider_response") or {}).get("manual_revoked") or {}
    member = users.get(str(order.get("user_id")), {})
    by = users.get(str(manual.get("charged_by")), {})
    used_count = used.get(str(order["id"]), 0)
    status = "revoked" if order.get("status") == "canceled" else "active"
    company_mode = order.get("pay_type") == "subsidized"
    company_subsidy = int(order.get("company_subsidy_amount") or 0) if company_mode else 0
    quantity = int(order.get("voucher_count") or 0)
    return {
        "order_id": order.get("order_id"), "created_at": order.get("approved_at") or order.get("created_at"),
        "kind": "paid" if str(order.get("payment_method")).upper() == "MANUAL_PAID" else "free",
        "member_name": _masked_name(member.get("display_name")), "member_phone": _masked_phone(member.get("phone")),
        "quantity": int(order.get("voucher_count") or 0), "used_count": used_count,
        "unit_price": int(float(order.get("voucher_purchase_price") or 0)), "amount": int(order.get("amount") or 0),
        "memo": manual.get("memo"), "charged_by": by.get("display_name") or "-",
        "status": status, "revoke_reason": revoked.get("reason"), "revoked_at": revoked.get("revoked_at"),
        "can_revoke": status == "active" and used_count == 0,
        "mode": "company" if company_mode else "personal",
        "company_name": companies.get(str(order.get("company_id"))) if company_mode else None,
        "company_subsidy_amount": company_subsidy, "company_charge_amount": company_subsidy * quantity,
    }


def _charges(repo: JoinRepository, merchant_id: str, limit: int) -> list[dict]:
    orders = repo.client.rest_get("payment_orders", {
        "select": "id,order_id,user_id,amount,status,pay_type,company_id,company_subsidy_amount,payment_method,voucher_count,"
                  "voucher_purchase_price,provider_response,approved_at,created_at",
        "merchant_id": f"eq.{merchant_id}", "payment_method": f"in.({','.join(MANUAL_METHODS)})",
        "status": "in.(done,canceled)", "order": "created_at.desc", "limit": str(limit),
    })
    if not orders:
        return []
    ids = sorted({str(row["id"]) for row in orders})
    used: dict[str, int] = {}
    for voucher in repo.client.rest_get("vouchers", {
        "select": "order_id", "order_id": f"in.({','.join(ids)})", "status": "eq.used", "limit": "10000"}):
        used[str(voucher["order_id"])] = used.get(str(voucher["order_id"]), 0) + 1
    people = sorted({str(row["user_id"]) for row in orders} | {
        str(((row.get("provider_response") or {}).get("manual") or {}).get("charged_by")) for row in orders} - {"None"})
    users = {str(row["id"]): row for row in repo.client.rest_get("app_users", {
        "select": "id,display_name,phone", "id": f"in.({','.join(people)})"})} if people else {}
    company_ids = sorted({str(row["company_id"]) for row in orders if row.get("pay_type") == "subsidized" and row.get("company_id")})
    companies = {str(row["id"]): row.get("name") for row in repo.client.rest_get("companies", {
        "select": "id,name", "id": f"in.({','.join(company_ids)})"})} if company_ids else {}
    return [_charge_row(order, users, used, companies) for order in orders]


def _guard(call):
    try:
        return call()
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _rpc_error(exc) from exc


@router.get("")
def voucher_charge_overview(limit: int = Query(default=50, ge=1, le=200), token: str = Depends(bearer_token)):
    """Products to price a charge with and the latest manual charges of this restaurant."""
    repo = JoinRepository()

    def run():
        _, merchant_id = _merchant_admin(repo, token)
        return {"ok": True, "data": {"products": _products(repo, merchant_id), "items": _charges(repo, merchant_id, limit),
                                     "max_quantity": MAX_QUANTITY}, "error": None}
    return _guard(run)


@router.get("/member")
def voucher_charge_member(phone: str = Query(min_length=9, max_length=20), token: str = Depends(bearer_token)):
    """One member by the whole phone number. A partial number never matches, so the list of members cannot be browsed."""
    repo = JoinRepository()

    def run():
        _, merchant_id = _merchant_admin(repo, token)
        digits = _digits(phone)
        if not _PHONE.fullmatch(digits):
            raise _error(422, "INVALID_PHONE", "휴대폰 번호를 끝까지 입력해 주세요 (예: 01012345678)")
        rows = repo.client.rest_get("app_users", {
            "select": "id,display_name,phone,role,status,company_id", "phone": f"eq.{digits}",
            "role": "in.(customer,employee)", "status": "eq.active", "limit": "2",
        })
        if not rows:
            raise _error(404, "MEMBER_NOT_FOUND", "이 번호로 가입한 회원이 없어요. 앱에서 먼저 가입해야 해요")
        if len(rows) > 1:
            raise _error(409, "MEMBER_AMBIGUOUS", "같은 번호의 회원이 여러 명이라 넣을 수 없어요. 고객센터에 문의해 주세요")
        member = rows[0]
        company = None
        if member.get("company_id"):
            found = repo.client.rest_get("companies", {"select": "name", "id": f"eq.{member['company_id']}", "limit": "1"})
            company = found[0].get("name") if found else None
        contract = _subsidy_contract(repo, member, merchant_id)
        if contract is None:
            member_type = "회사 직원" if member.get("role") == "employee" else "개인 회원"
            subsidy = {"charge_mode": "personal", "company_subsidy_amount": 0, "restaurant_subsidy_amount": 0}
        else:
            # Goes into the company (subsidy) vouchers the app's company QR uses, so that is the balance shown.
            member_type = SUBSIDY_MEMBER_TYPE
            subsidy = {"charge_mode": "company", "company_subsidy_amount": int(contract.get("company_subsidy_amount") or 0),
                       "restaurant_subsidy_amount": int(contract.get("restaurant_subsidy_amount") or 0)}
        return {"ok": True, "data": {
            "user_id": member["id"], "name": _masked_name(member.get("display_name")), "phone": _masked_phone(member.get("phone")),
            "member_type": member_type, "company_name": company,
            "voucher_balance": _balance(repo, member["id"], merchant_id, member["company_id"] if contract else None),
            **subsidy,
        }, "error": None}
    return _guard(run)


class ChargeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: UUID
    product_id: UUID
    quantity: int = Field(ge=1, le=MAX_QUANTITY)
    kind: str = Field(pattern="^(paid|free)$")
    unit_price: int | None = Field(default=None, ge=1, le=1_000_000)
    memo: str | None = Field(default=None, max_length=200)
    idempotency_key: str = Field(min_length=8, max_length=80)
    confirm_repeat: bool = False      # the admin saw RECENT_CHARGE and wants a second charge


def _ask_before_repeat(repo: JoinRepository, merchant_id: str, payload: ChargeRequest) -> None:
    """Refuse once when this member was charged here within the last minute, so the admin is asked.

    The key alone does not cover it: a page reload or a new member lookup after a slow answer makes a new key.
    A resend of the same request (same key) goes through: the DB function answers with the stored charge.
    """
    now = datetime.now(timezone.utc)
    rows = repo.client.rest_get("payment_orders", {
        "select": "order_id,voucher_count,payment_method,created_at", "merchant_id": f"eq.{merchant_id}",
        "user_id": f"eq.{payload.user_id}", "payment_method": f"in.({','.join(MANUAL_METHODS)})", "status": "eq.done",
        "created_at": f"gte.{(now - timedelta(seconds=REPEAT_WINDOW_SECONDS)).strftime('%Y-%m-%dT%H:%M:%SZ')}",
        "order": "created_at.desc", "limit": "20",
    })
    # Same formula as merchant_manual_voucher_charge (0095).
    digest = hashlib.md5(f"{merchant_id}:{payload.idempotency_key}".encode("utf-8"), usedforsecurity=False).hexdigest()
    if not rows or any(row.get("order_id") == f"GE-M-{digest[:20].upper()}" for row in rows):
        return
    kind = "유료" if str(rows[0].get("payment_method")).upper() == "MANUAL_PAID" else "무료"
    raise _error(409, "RECENT_CHARGE", f"1분 안에 이 회원에게 {kind} 식권 {int(rows[0].get('voucher_count') or 0)}장을 이미 넣었어요")


@router.post("", status_code=201)
def voucher_charge(payload: ChargeRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()

    def run():
        actor, merchant_id = _merchant_admin(repo, token)
        if payload.kind == "paid" and payload.unit_price is None:
            raise _error(422, "INVALID_UNIT_PRICE", _RPC_ERRORS["INVALID_UNIT_PRICE"][1])
        if not payload.confirm_repeat:
            _ask_before_repeat(repo, merchant_id, payload)
        result = repo.client.rpc("merchant_manual_voucher_charge", {
            "p_actor_id": actor.id, "p_merchant_id": merchant_id, "p_user_id": str(payload.user_id),
            "p_product_id": str(payload.product_id), "p_quantity": payload.quantity, "p_kind": payload.kind,
            "p_unit_price": payload.unit_price if payload.kind == "paid" else None,
            "p_memo": payload.memo, "p_idempotency_key": payload.idempotency_key,
        })
        return {"ok": True, "data": result, "error": None}
    return _guard(run)


class RevokeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=2, max_length=200)


@router.post("/{order_id}/revoke")
def voucher_charge_revoke(order_id: str, payload: RevokeRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()

    def run():
        actor, merchant_id = _merchant_admin(repo, token)
        if not re.fullmatch(r"GE-M-[0-9A-F]{20}", order_id):
            raise _error(404, "MANUAL_CHARGE_NOT_FOUND", _RPC_ERRORS["MANUAL_CHARGE_NOT_FOUND"][1])
        result = repo.client.rpc("merchant_revoke_manual_voucher_charge", {
            "p_actor_id": actor.id, "p_merchant_id": merchant_id, "p_order_id": order_id, "p_reason": payload.reason.strip(),
        })
        return {"ok": True, "data": result, "error": None}
    return _guard(run)
