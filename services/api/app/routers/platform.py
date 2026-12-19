from __future__ import annotations

import hashlib
import json
import secrets
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth import bearer_token
from app.config import get_settings
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.schemas import InviteCreateRequest, PlatformMerchantCreateRequest
from app.services.failed_order_review import FailedOrderReview
from app.services.join_flow import JoinFlowError
from app.services.late_approval_refund import refund_late_approval

router = APIRouter(prefix="/admin/platform", tags=["platform"])


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _platform_admin(repo: JoinRepository, token: str):
    auth = repo.auth_user_from_token(token)
    actor = repo.get_profile(auth.id, email=auth.email)
    if actor is None or actor.role != "platform_admin" or actor.status != "active":
        raise JoinFlowError("FORBIDDEN", "플랫폼 운영자만 이용할 수 있어요")
    return actor


def _token() -> str:
    return secrets.token_urlsafe(32)


@router.post("/payment-orders/{order_id}/review")
def review_failed_order(order_id: UUID, payload: FailedOrderReview, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _platform_admin(repo, token)
        evidence = payload.model_dump(mode='json', exclude={'dry_run'})
        # Bind the canonical evidence to this exact internal order and actor.
        evidence.update(order_id=str(order_id), actor_id=str(actor.id))
        canonical = json.dumps(evidence, sort_keys=True, separators=(',', ':'), ensure_ascii=True)
        result = repo.client.rpc('review_failed_payment_order', {
            'p_actor_id': str(actor.id), 'p_order_id': str(order_id),
            'p_evidence': evidence, 'p_evidence_sha256': hashlib.sha256(canonical.encode()).hexdigest(),
            'p_canonical_evidence': canonical, 'p_dry_run': payload.dry_run,
        })
        return {'ok': True, 'data': result, 'error': None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(409, 'FINALIZATION_REVIEW_CONFLICT', '증빙 또는 주문 상태를 확인해 주세요') from exc


_LATE_REFUND_FIELDS = (
    "id,discrepancy_id,order_id,cpid,transaction_id,status,review_reason,last_trigger,attempt_count,"
    "failure_code,failure_message,attempted_at,completed_at,updated_at"
)
_LATE_ORDER_FIELDS = "id,order_id,status,amount,product_name,merchant_name,pay_type,requested_payment_method,user_id"


def _late_approval_item(event: dict, refund: dict | None, order: dict | None) -> dict:
    payload = event.get("payload") if isinstance(event.get("payload"), dict) else {}
    status = refund.get("status") if refund else "not_attempted"
    return {
        "id": event["id"], "received_at": event.get("received_at"), "transaction_id": event.get("transaction_id"),
        "amount": event.get("amount"), "payment_method": event.get("payment_method"),
        "bank_name": payload.get("BANKNAME"), "settled_at": payload.get("SETTDATE") or payload.get("SETTLEDATE"),
        "order": {key: order.get(key) for key in ("order_id", "status", "amount", "product_name", "merchant_name", "pay_type")} if order else None,
        "refund": {key: refund.get(key) for key in ("id", "status", "review_reason", "last_trigger", "attempt_count",
                                                     "failure_code", "failure_message", "attempted_at", "completed_at")} if refund else None,
        "status": status,
        # Kiwoom cancel is not idempotent: only a refused or never-attempted transaction may be sent again.
        "can_retry": status in {"not_attempted", "failed", "review_required"},
    }


@router.get("/late-approvals")
def list_late_approvals(limit: int = Query(default=50, ge=1, le=200), token: str = Depends(bearer_token)):
    """Kiwoom approvals that arrived after their order was given up, with the refund outcome (0096)."""
    repo = JoinRepository()
    try:
        _platform_admin(repo, token)
        events = repo.client.rest_get("payment_callback_discrepancies", {
            "select": "id,order_id,cpid,transaction_id,amount,payment_method,payload,received_at",
            "kind": "eq.late_approval", "order": "received_at.desc", "limit": str(limit),
        })
        transactions = sorted({str(e["transaction_id"]) for e in events})
        refunds = repo.client.rest_get("payment_late_approval_refunds", {
            "select": _LATE_REFUND_FIELDS, "transaction_id": f"in.({','.join(transactions)})",
        }) if transactions else []
        order_ids = sorted({str(e["order_id"]) for e in events if e.get("order_id")})
        orders = repo.client.rest_get("payment_orders", {
            "select": _LATE_ORDER_FIELDS, "id": f"in.({','.join(order_ids)})",
        }) if order_ids else []
        by_trx = {(str(r["cpid"]), str(r["transaction_id"])): r for r in refunds}
        by_order = {str(o["id"]): o for o in orders}
        items = [_late_approval_item(e, by_trx.get((str(e["cpid"]), str(e["transaction_id"]))), by_order.get(str(e.get("order_id"))))
                 for e in events]
        return {"ok": True, "data": {"items": items}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "취소 후 승인 목록을 불러오지 못했어요") from exc


@router.post("/late-approvals/{discrepancy_id}/refund")
def retry_late_approval_refund(discrepancy_id: UUID, token: str = Depends(bearer_token)):
    """Refund (or retry) one late approval. The database re-checks eligibility and duplicates."""
    repo = JoinRepository()
    try:
        actor = _platform_admin(repo, token)
        result = refund_late_approval(repo, get_settings(), str(discrepancy_id), trigger="platform_admin", actor_id=str(actor.id))
        if result.get("status") == "not_late_approval":
            raise _error(404, "LATE_APPROVAL_NOT_FOUND", "취소 후 승인 기록을 찾을 수 없어요")
        return {"ok": True, "data": result, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if "LATE_APPROVAL_NOT_FOUND" in exc.body:
            raise _error(404, "LATE_APPROVAL_NOT_FOUND", "취소 후 승인 기록을 찾을 수 없어요") from exc
        raise _error(502, "SUPABASE_ERROR", "환불 요청을 저장하지 못했어요") from exc


@router.get("/merchants")
def list_merchants(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _platform_admin(repo, token)
        rows = repo.client.rest_get(
            "merchants",
            {"select": "id,name,owner_phone,category,avg_price,qr_token,status,created_at", "order": "created_at.desc", "limit": "100"},
        )
        return {"ok": True, "data": {"items": rows}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "식당 목록을 불러오는 중 오류가 발생했어요") from exc


@router.get("/merchants/{merchant_id}/companies")
def list_merchant_companies(merchant_id: UUID, token: str = Depends(bearer_token)):
    """Companies linked to one restaurant, for picking the company to manage on its behalf."""
    repo = JoinRepository()
    try:
        _platform_admin(repo, token)
        links = repo.client.rest_get("merchant_companies", {
            "select": "company_id,status,subsidy_enabled,prepurchase_enabled,unit_price,company_subsidy_amount",
            "merchant_id": f"eq.{merchant_id}", "limit": "1000"})
        ids = [str(link["company_id"]) for link in links]
        if not ids:
            return {"ok": True, "data": {"items": []}, "error": None}
        id_filter = f"in.({','.join(ids)})"
        companies = {str(row["id"]): row for row in repo.client.rest_get("companies", {
            "select": "id,name,biz_reg_no,sub_biz_no,status,contact_email", "id": id_filter, "limit": "1000"})}

        def count(table: str, extra: dict) -> dict[str, int]:
            totals: dict[str, int] = {}
            for row in repo.client.rest_get(table, {"select": "company_id", "company_id": id_filter, "limit": "20000", **extra}):
                key = str(row["company_id"])
                totals[key] = totals.get(key, 0) + 1
            return totals

        employees = count("app_users", {"role": "eq.employee"})
        admins = count("app_users", {"role": "eq.company_admin"})
        staged = count("employee_bulk_invites", {"status": "in.(invited,declined)"})
        items = []
        for link in links:
            cid = str(link["company_id"])
            company = companies.get(cid)
            if not company:
                continue
            items.append({
                "company_id": cid, "name": company.get("name"), "biz_reg_no": company.get("biz_reg_no"),
                "sub_biz_no": company.get("sub_biz_no"), "company_status": company.get("status"),
                "contact_email": company.get("contact_email"), "link_status": link.get("status"),
                "subsidy_enabled": bool(link.get("subsidy_enabled")),
                "prepurchase_enabled": bool(link.get("prepurchase_enabled")),
                "employee_count": employees.get(cid, 0), "staged_count": staged.get(cid, 0), "admin_count": admins.get(cid, 0),
            })
        items.sort(key=lambda item: (not item["subsidy_enabled"], item["name"] or "", item["sub_biz_no"] or ""))
        return {"ok": True, "data": {"items": items}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "업체 목록을 불러오는 중 오류가 발생했어요") from exc


@router.post("/merchants/{merchant_id}/companies/{company_id}/activate")
def activate_company(merchant_id: UUID, company_id: UUID, token: str = Depends(bearer_token)):
    """Open a company whose admin has not signed up yet ('invited' -> 'active').

    Staff on the company's registered list are linked at app sign-up only while the company is active,
    and a company normally becomes active when its admin accepts the invitation. This lets the platform
    admin open it first. Nothing else changes: no account is created and no message is sent."""
    repo = JoinRepository()
    try:
        _platform_admin(repo, token)
        links = repo.client.rest_get("merchant_companies", {
            "select": "company_id", "merchant_id": f"eq.{merchant_id}", "company_id": f"eq.{company_id}", "limit": "1"})
        rows = repo.client.rest_get("companies", {"select": "id,name,status", "id": f"eq.{company_id}", "limit": "1"}) if links else []
        if not rows:
            raise _error(404, "COMPANY_NOT_FOUND", "이 식당에 연결된 업체를 찾을 수 없어요")
        company = rows[0]
        if company.get("status") == "active":
            return {"ok": True, "data": {"company_id": str(company_id), "company_status": "active", "changed": False}, "error": None}
        if company.get("status") != "invited":
            raise _error(409, "COMPANY_NOT_INVITED", "초대 중인 업체만 활성화할 수 있어요")
        # The status filter makes a second press, or a race with the admin's own sign-up, a no-op.
        repo.client.rest_patch("companies", {"id": f"eq.{company_id}", "status": "eq.invited"}, {"status": "active"})
        return {"ok": True, "data": {"company_id": str(company_id), "company_status": "active", "changed": True}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "업체를 활성화하지 못했어요") from exc


@router.post("/merchants")
def create_merchant(payload: PlatformMerchantCreateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _platform_admin(repo, token)
        invite_token = _token()
        row = repo.client.rest_post("merchants", {
            "name": payload.name,
            "owner_phone": payload.owner_phone,
            "category": payload.category,
            "avg_price": payload.avg_price,
            "qr_token": f"QR-{invite_token[:18]}",
            "view_token": f"VIEW-{invite_token[19:37]}",
            "status": "active",
        })[0]
        return {"ok": True, "data": row, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "식당을 등록하는 중 오류가 발생했어요") from exc


@router.post("/merchants/{merchant_id}/invite")
def invite_merchant_admin(merchant_id: str, payload: InviteCreateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _platform_admin(repo, token)
        merchants = repo.client.rest_get("merchants", {"select": "id,name", "id": f"eq.{merchant_id}", "limit": "1"})
        if not merchants:
            raise JoinFlowError("MERCHANT_NOT_FOUND", "식당을 찾을 수 없어요")
        row = repo.client.rest_post("invites", {
            "token": _token(),
            "role": "merchant_admin",
            "merchant_id": merchant_id,
            "phone": payload.phone,
            "invited_by": actor.id,
            "expires_at": (datetime.now(timezone.utc) + timedelta(days=7)).isoformat(),
        })[0]
        # SMS/Kakao provider is not connected yet; return the token so the operator can deliver it manually.
        return {"ok": True, "data": {**row, "delivery": "manual"}, "error": None}
    except JoinFlowError as exc:
        status = 404 if str(exc.code) == "MERCHANT_NOT_FOUND" else 403
        raise _error(status, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if "PGRST205" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0008_mealledger_v23.sql 적용 후 초대를 만들 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "식당관리자 초대를 만드는 중 오류가 발생했어요") from exc
