from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException

from app.auth import bearer_token
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.schemas import InviteAcceptRequest, InviteClaimRequest
from app.services.sms import normalize_mobile

router = APIRouter(prefix="/invites", tags=["invites"])


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _names(repo: JoinRepository, invite: dict) -> dict:
    """Who invites whom, for the sign-up page header. Never blocks the page: a failed read leaves the names out."""
    out = {"company_name": None, "merchant_name": None}
    try:
        merchant_id = invite.get("merchant_id")
        if invite.get("company_id"):
            rows = repo.client.rest_get("companies", {"select": "name", "id": f"eq.{invite['company_id']}", "limit": "1"})
            out["company_name"] = rows[0].get("name") if rows else None
            if not merchant_id and invite.get("invited_by"):
                who = repo.client.rest_get("app_users", {"select": "merchant_id", "id": f"eq.{invite['invited_by']}", "limit": "1"})
                merchant_id = who[0].get("merchant_id") if who else None
        if merchant_id:
            rows = repo.client.rest_get("merchants", {"select": "name", "id": f"eq.{merchant_id}", "limit": "1"})
            out["merchant_name"] = rows[0].get("name") if rows else None
    except SupabaseHttpError:
        pass
    return out


def _parse_dt(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _valid_invite(repo: JoinRepository, token: str) -> dict:
    rows = repo.client.rest_get("invites", {"select": "*", "token": f"eq.{token}", "limit": "1"})
    if not rows:
        raise _error(404, "INVITE_NOT_FOUND", "초대를 찾을 수 없어요")
    invite = rows[0]
    if invite.get("status") != "pending":
        raise _error(400, "INVITE_NOT_PENDING", "이미 사용되었거나 만료된 초대예요")
    if _parse_dt(invite["expires_at"]) < datetime.now(timezone.utc):
        repo.client.rest_patch("invites", {"id": f"eq.{invite['id']}"}, {"status": "expired"})
        raise _error(400, "INVITE_EXPIRED", "만료된 초대예요")
    return invite


@router.get("/{token}")
def get_invite(token: str):
    repo = JoinRepository()
    try:
        invite = _valid_invite(repo, token)
        return {"ok": True, "data": {**{k: invite.get(k) for k in ("id", "role", "merchant_id", "company_id", "phone", "email", "status", "expires_at")},
                                     **_names(repo, invite)}, "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if "PGRST205" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0008_mealledger_v23.sql 적용 후 초대를 확인할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "초대를 확인하는 중 오류가 발생했어요") from exc


@router.post("/{token}/accept")
def accept_invite(token: str, payload: InviteAcceptRequest):
    """Create the operator account server-side from a valid invite (D-18).

    Public Supabase signup can stay disabled: the invite token (delivered to the
    invited address) is the authorization, and the service role creates an
    already-confirmed auth user bound to the invited e-mail. The invite is
    reserved (pending -> claimed) before any account is created so one token can
    never create two accounts; failures release it again.
    """
    repo = JoinRepository()
    try:
        invite = _valid_invite(repo, token)
        email = (invite.get("email") or payload.email or "").strip().lower()
        if not email:
            raise _error(422, "INVITE_EMAIL_REQUIRED", "로그인에 사용할 이메일을 입력해 주세요")
        if invite.get("email") and payload.email and payload.email.strip().lower() != email:
            raise _error(403, "INVITE_EMAIL_MISMATCH", "초대받은 이메일로만 가입할 수 있어요")
        mobile = normalize_mobile(payload.phone)
        if payload.phone and payload.phone.strip() and not mobile:
            raise _error(422, "INVALID_PHONE", "휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요")
        reserved = repo.client.rest_patch("invites", {"id": f"eq.{invite['id']}", "status": "eq.pending"}, {"status": "claimed"})
        if not reserved:
            raise _error(409, "INVITE_NOT_PENDING", "이미 사용되었거나 처리 중인 초대예요")
        role = invite["role"]
        display_name = (payload.display_name or "").strip() or ("식당관리자" if role == "merchant_admin" else "회사관리자")
        try:
            auth_user = repo.client.auth_admin_create_user(email=email, password=payload.password,
                                                          user_metadata={"display_name": display_name})
        except SupabaseHttpError as exc:
            repo.client.rest_patch("invites", {"id": f"eq.{invite['id']}", "status": "eq.claimed"}, {"status": "pending"})
            if exc.status == 422 and ("already" in exc.body.lower() or "exists" in exc.body.lower()):
                raise _error(409, "EMAIL_ALREADY_REGISTERED", "이미 가입된 이메일이에요. 다른 이메일을 쓰거나 운영자에게 문의해 주세요") from exc
            if exc.status == 422:
                raise _error(422, "PASSWORD_REJECTED", "비밀번호가 보안 기준에 맞지 않아요. 더 길고 복잡하게 입력해 주세요") from exc
            raise
        now = datetime.now(timezone.utc).isoformat()
        try:
            user = repo.client.rest_post("app_users", {
                "id": auth_user.id, "display_name": display_name, "role": role, "status": "active",
                "company_id": invite.get("company_id") if role == "company_admin" else None,
                "merchant_id": invite.get("merchant_id") if role == "merchant_admin" else None,
                "approved_at": now, "rejected_at": None,
            })[0]
        except SupabaseHttpError:
            repo.client.auth_admin_delete_user(auth_user.id)
            repo.client.rest_patch("invites", {"id": f"eq.{invite['id']}", "status": "eq.claimed"}, {"status": "pending"})
            raise
        repo.client.rest_patch("invites", {"id": f"eq.{invite['id']}"}, {"status": "accepted", "accepted_at": now})
        if role == "company_admin" and invite.get("company_id"):
            repo.client.rest_patch("companies", {"id": f"eq.{invite['company_id']}"}, {"status": "active"})
        if mobile:
            # Recovery number for the SMS password reset (0097). The account already exists, so a
            # missing column or a failed write must not undo the sign-up: it can be set later in settings.
            try:
                repo.client.rest_patch("app_users", {"id": f"eq.{auth_user.id}"}, {"admin_phone": mobile})
            except SupabaseHttpError:
                pass
        return {"ok": True, "data": {"email": email, "user": {"id": user["id"], "role": role}, "invite_status": "accepted"}, "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "초대 수락 중 오류가 발생했어요") from exc


@router.post("/{token}/claim")
def claim_invite(token: str, payload: InviteClaimRequest, access_token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        invite = _valid_invite(repo, token)
        auth_user = repo.auth_user_from_token(access_token)
        if invite.get("email") and (auth_user.email or "").strip().lower() != invite["email"].strip().lower():
            raise _error(403, "INVITE_EMAIL_MISMATCH", "초대받은 이메일 계정으로 가입해 주세요")
        role = invite["role"]
        values = {
            "id": auth_user.id,
            "display_name": payload.display_name or ("식당관리자" if role == "merchant_admin" else "회사관리자"),
            "role": role,
            "status": "active",
            "company_id": invite.get("company_id") if role == "company_admin" else None,
            "merchant_id": invite.get("merchant_id") if role == "merchant_admin" else None,
            "approved_at": datetime.now(timezone.utc).isoformat(),
            "rejected_at": None,
        }
        existing = repo.get_profile(auth_user.id)
        if existing and role == "company_admin" and existing.role == "company_admin" and existing.status == "active" and invite.get("company_id"):
            # One login for several companies (0094): the invited company joins this login's list.
            # An invitation with an e-mail was checked against this login above; one without
            # (texted to the contact's phone) is authorized by holding the link, as a new account is.
            try:
                joined = repo.client.rpc("company_admin_join_company", {"p_user_id": auth_user.id, "p_invite_id": invite["id"]})
            except SupabaseHttpError as exc:
                body = exc.body or ""
                if "PGRST202" in body or "Could not find" in body:
                    raise _error(503, "MIGRATION_REQUIRED", "기존 계정에 업체를 추가하려면 DB 설정(0094)이 필요해요") from exc
                if "INVITE_NOT_PENDING" in body or "INVITE_EXPIRED" in body:
                    raise _error(400, "INVITE_NOT_PENDING", "이미 사용되었거나 만료된 초대예요") from exc
                raise
            return {"ok": True, "data": {"user": {"id": auth_user.id, "role": role}, "invite_status": "accepted",
                                         "added_company_id": joined.get("company_id")}, "error": None}
        if existing:
            raise _error(409, "USER_PROFILE_EXISTS", "이미 운영자/직원 프로필이 있는 계정이에요. 초대 수락은 새 이메일 계정으로 진행해 주세요")
        user = repo.client.rest_post("app_users", values)[0]
        accepted_at = datetime.now(timezone.utc).isoformat()
        repo.client.rest_patch("invites", {"id": f"eq.{invite['id']}"}, {"status": "accepted", "accepted_at": accepted_at})
        if role == "company_admin" and invite.get("company_id"):
            repo.client.rest_patch("companies", {"id": f"eq.{invite['company_id']}"}, {"status": "active"})
        return {"ok": True, "data": {"user": user, "invite_status": "accepted"}, "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if "PGRST205" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0008_mealledger_v23.sql 적용 후 초대를 claim할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "초대 claim 중 오류가 발생했어요") from exc
