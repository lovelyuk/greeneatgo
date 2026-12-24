"""식권환불: find a member by phone, see every purchase with what is left of it, and the latest refunds.

Read-only. The refund itself is POST /admin/merchant/refunds (one refund per purchase, all unused vouchers of it):
the amounts here come from the same calculation and are computed again under row locks when it is confirmed.
"""
from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth import bearer_token
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.routers.merchant_admin import _REFUND_ORDER_SELECT, _error, _merchant_admin, _paged_get
from app.routers.merchant_voucher_charge import _masked_phone, _member_name, find_member, is_manual_charge
from app.services.join_flow import JoinFlowError
from app.services.refunds import calculate_refund

router = APIRouter(prefix="/admin/merchant/voucher-refund", tags=["merchant-admin"])

_REQUEST_STATES = {"completed": "completed", "failed": "failed", "reconciliation_required": "check"}


def _guard(call):
    try:
        return call()
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "환불 정보를 불러오지 못했어요") from exc


def order_row(order: dict, vouchers: list[dict]) -> dict:
    """One purchase. state: refundable | used_up | manual | processing | refunded | unavailable."""
    quote = calculate_refund(order, vouchers)
    money = quote.refund_amount > 0 or quote.point_amount > 0
    status = order.get("status")
    if status == "refunded":
        state = "refunded"
    elif status != "done":
        state = "processing"
    elif is_manual_charge(order):
        state = "manual"
    elif not (quote.refundable and money):
        state = "used_up"
    elif int(order.get("amount") or 0) > 0 and not (order.get("provider_payment_key") and order.get("payment_method")):
        state = "unavailable"      # POST /refunds refuses it: no payment to cancel
    else:
        state = "refundable"
    can = state == "refundable"
    return {
        "order_id": order["order_id"], "product_name": order.get("product_name"),
        "purchased_at": order.get("approved_at") or order.get("created_at"),
        "payment_method": order.get("payment_method"), "paid_amount": int(order.get("amount") or 0),
        "total_count": len(vouchers),
        "used_count": sum(1 for row in vouchers if row.get("status") == "used"),
        "remaining_count": sum(1 for row in vouchers if row.get("status") == "unused"),
        "state": state, "refund_amount": quote.refund_amount if can else 0,
        "point_amount": quote.point_amount if can else 0,
        "refund_count": quote.refunded_voucher_count if can else 0,
        "forfeited_bonus_count": quote.forfeited_voucher_count if can else 0,
    }


def _member_orders(repo: JoinRepository, merchant_id: str, user_id: str) -> list[dict]:
    orders = _paged_get(repo, "payment_orders", {
        "select": _REFUND_ORDER_SELECT, "merchant_id": f"eq.{merchant_id}", "user_id": f"eq.{user_id}",
        "pay_type": "in.(direct,voucher,subsidized)", "status": "in.(done,refund_processing,refunded)",
        "order": "approved_at.desc,created_at.desc",
    })
    if not orders:
        return []
    by_order: dict[str, list[dict]] = {}
    for voucher in _paged_get(repo, "vouchers", {
        "select": "id,order_id,issue_index,status", "order_id": f"in.({','.join(str(row['id']) for row in orders)})",
        "order": "id.asc",
    }):
        by_order.setdefault(str(voucher["order_id"]), []).append(voucher)
    return [order_row(order, by_order.get(str(order["id"]), [])) for order in orders]


def _recent(repo: JoinRepository, merchant_id: str, limit: int) -> list[dict]:
    rows = repo.client.rest_get("refund_requests", {
        "select": "id,order_id,user_id,requested_by,status,refund_amount,point_amount,refunded_voucher_count,"
                  "failure_code,failure_message,created_at,completed_at",
        "merchant_id": f"eq.{merchant_id}", "order": "created_at.desc", "limit": str(limit),
    })
    if not rows:
        return []
    order_ids = sorted({str(row["order_id"]) for row in rows})
    orders = {str(row["id"]): row for row in repo.client.rest_get("payment_orders", {
        "select": "id,product_name,amount,pay_type", "id": f"in.({','.join(order_ids)})"})}
    people = sorted({str(row[key]) for row in rows for key in ("user_id", "requested_by") if row.get(key)})
    users = {str(row["id"]): row for row in repo.client.rest_get("app_users", {
        "select": "id,display_name,phone", "id": f"in.({','.join(people)})"})}
    items = []
    for row in rows:
        order = orders.get(str(row["order_id"]), {})
        if order.get("pay_type") == "prepurchase":
            continue      # shown in 업체 정보 → 선구매
        member = users.get(str(row.get("user_id")), {})
        items.append({
            "id": row["id"], "created_at": row.get("completed_at") or row.get("created_at"),
            "member_name": _member_name(member.get("display_name")), "member_phone": _masked_phone(member.get("phone")),
            "product_name": order.get("product_name"), "paid_amount": int(order.get("amount") or 0),
            "refund_amount": int(row.get("refund_amount") or 0), "point_amount": int(row.get("point_amount") or 0),
            "refund_count": int(row.get("refunded_voucher_count") or 0),
            "state": _REQUEST_STATES.get(str(row.get("status")), "processing"),
            "failure_code": row.get("failure_code"), "failure_message": row.get("failure_message"),
            "requested_by": users.get(str(row.get("requested_by")), {}).get("display_name") or "-",
        })
    return items


@router.get("")
def voucher_refund_overview(limit: int = Query(default=50, ge=1, le=200), token: str = Depends(bearer_token)):
    repo = JoinRepository()

    def run():
        _, merchant_id = _merchant_admin(repo, token)
        return {"ok": True, "data": {"items": _recent(repo, merchant_id, limit)}, "error": None}
    return _guard(run)


@router.get("/member")
def voucher_refund_member(phone: str = Query(min_length=9, max_length=20), token: str = Depends(bearer_token)):
    """The member and all their purchases at this restaurant, newest first. The whole number is needed."""
    repo = JoinRepository()

    def run():
        _, merchant_id = _merchant_admin(repo, token)
        member = find_member(repo, phone)
        company = None
        if member.get("company_id"):
            found = repo.client.rest_get("companies", {"select": "name", "id": f"eq.{member['company_id']}", "limit": "1"})
            company = found[0].get("name") if found else None
        orders = _member_orders(repo, merchant_id, member["id"])
        return {"ok": True, "data": {
            "user_id": member["id"], "name": _member_name(member.get("display_name")),
            "phone": _masked_phone(member.get("phone")),
            "member_type": "회사 직원" if member.get("role") == "employee" else "개인 회원", "company_name": company,
            "remaining_count": sum(row["remaining_count"] for row in orders),
            "refundable_amount": sum(row["refund_amount"] for row in orders),
            "refundable_points": sum(row["point_amount"] for row in orders),
            "orders": orders,
        }, "error": None}
    return _guard(run)
