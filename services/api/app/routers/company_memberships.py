"""One company-admin login for several companies (migration 0094): the list and the switch.

The login works in one company at a time (app_users.company_id). 업체 전환 moves it to another
company on its list; nothing else changes, so every existing screen simply shows the other company.
"""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict

from app.auth import bearer_token
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError

router = APIRouter(prefix="/admin/company", tags=["company-admin"])


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _missing(exc: SupabaseHttpError) -> bool:
    body = exc.body or ""
    return ("PGRST202" in body or "PGRST205" in body or "42P01" in body or "Could not find" in body) and "company_admin" in body


def _company_admin(repo: JoinRepository, token: str):
    auth = repo.auth_user_from_token(token)
    profile = repo.get_profile(auth.id, email=auth.email)
    if profile is None or profile.status != "active" or profile.role != "company_admin" or not profile.company_id:
        raise _error(403, "FORBIDDEN", "회사관리자만 이용할 수 있어요")
    return profile


@router.get("/memberships")
def memberships(token: str = Depends(bearer_token)):
    """Companies this login can work in, the current one first."""
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token)
        current = str(actor.company_id)
        try:
            ids = {str(row["company_id"]) for row in repo.client.rest_get(
                "company_admin_memberships", {"select": "company_id", "user_id": f"eq.{actor.id}", "limit": "200"})}
            available = True
        except SupabaseHttpError as exc:
            if not _missing(exc):
                raise
            ids, available = set(), False
        ids.add(current)
        rows = repo.client.rest_get("companies", {"select": "id,name,biz_reg_no,sub_biz_no", "id": f"in.({','.join(sorted(ids))})", "limit": "200"})
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "업체 목록을 불러오지 못했어요") from exc
    items = [{"company_id": str(row["id"]), "name": row.get("name"), "biz_reg_no": row.get("biz_reg_no"),
              "sub_biz_no": row.get("sub_biz_no"), "current": str(row["id"]) == current} for row in rows]
    items.sort(key=lambda item: (not item["current"], item["name"] or "", item["sub_biz_no"] or ""))
    return {"ok": True, "data": {"available": available, "items": items}, "error": None}


class SwitchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    company_id: UUID


@router.post("/switch")
def switch_company(payload: SwitchRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token)
        result = repo.client.rpc("company_admin_switch_company", {"p_user_id": actor.id, "p_company_id": str(payload.company_id)})
        return {"ok": True, "data": {"company_id": str(payload.company_id), "changed": bool(result.get("changed"))}, "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if _missing(exc):
            raise _error(503, "MIGRATION_REQUIRED", "업체 전환을 쓰려면 DB 설정(0094)이 필요해요") from exc
        if "NOT_A_MEMBER" in (exc.body or ""):
            raise _error(403, "NOT_A_MEMBER", "이 계정에 연결되지 않은 업체예요") from exc
        if "FORBIDDEN" in (exc.body or ""):
            raise _error(403, "FORBIDDEN", "회사관리자만 이용할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "업체를 전환하지 못했어요") from exc
