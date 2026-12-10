"""Company admin view of prepaid meal tickets (선구매 현황): what was bought and what is left."""
from fastapi import APIRouter, Depends, HTTPException

from app.auth import bearer_token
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


def _empty() -> dict:
    return {"enabled": False, "prepurchase_only": False, "low_remaining": LOW_REMAINING,
            "total_purchased": 0, "total_remaining": 0, "items": []}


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
                "select": "merchant_id,status,ended_at,prepurchase_enabled,subsidy_enabled",
                "company_id": company, "limit": "200"})
        except SupabaseHttpError as exc:
            if "prepurchase_enabled" not in exc.body and "ended_at" not in exc.body:
                raise
            return {"ok": True, "data": _empty(), "error": None}  # database predates prepurchase
        current = [link for link in links if not link.get("ended_at")]
        prepaid = [link for link in current if link.get("prepurchase_enabled")]
        if not prepaid:
            return {"ok": True, "data": _empty(), "error": None}

        batches = client.rest_get("merchant_company_prepurchase_batches", {
            "select": "id,merchant_id,purchase_quantity,unit_price,total_amount,remaining_quantity,purchased_at",
            "company_id": company, "order": "purchased_at.desc,id.desc", "limit": "500"})
        ids = sorted({str(link["merchant_id"]) for link in prepaid})
        names = {str(row["id"]): row.get("name") for row in client.rest_get(
            "merchants", {"select": "id,name", "id": f"in.({','.join(ids)})", "limit": "200"})}
        items = []
        for link in prepaid:
            merchant_id = str(link["merchant_id"])
            own = [batch for batch in batches if str(batch["merchant_id"]) == merchant_id]
            items.append({
                "merchant_id": merchant_id, "merchant_name": names.get(merchant_id), "link_status": link.get("status"),
                "purchased_quantity": sum(int(batch["purchase_quantity"]) for batch in own),
                "remaining_quantity": sum(int(batch["remaining_quantity"]) for batch in own),
                "batches": [{
                    "id": batch["id"], "purchased_at": batch["purchased_at"],
                    "purchase_quantity": int(batch["purchase_quantity"]), "unit_price": int(batch["unit_price"]),
                    "total_amount": int(batch["total_amount"]), "remaining_quantity": int(batch["remaining_quantity"]),
                    "used_quantity": int(batch["purchase_quantity"]) - int(batch["remaining_quantity"]),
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
            "enabled": True, "prepurchase_only": prepurchase_only, "low_remaining": LOW_REMAINING,
            "total_purchased": sum(item["purchased_quantity"] for item in items),
            "total_remaining": sum(item["remaining_quantity"] for item in items),
            "items": items,
        }, "error": None}
    except JoinFlowError as exc:
        raise _error(403, "FORBIDDEN", exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "선구매 현황을 조회하지 못했어요") from exc
