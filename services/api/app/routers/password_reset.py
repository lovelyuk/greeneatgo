"""Forgotten password for operator accounts (식당관리자 · 회사관리자 · 플랫폼 관리자).

The login screen asks for the login e-mail and the mobile number registered on the
account, the server texts a 6-digit code to the number on file (Solapi), and the code
plus a new password finish the change. No mail is sent. Nobody is told whether an
address has an account or which number it uses: every well-formed request gets the same answer.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import uuid

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator

from app.config import get_settings
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.services.sms import SmsDeliveryError, normalize_mobile, send_text_sms

router = APIRouter(prefix="/auth/password-reset", tags=["auth"])
log = logging.getLogger(__name__)

CODE_MINUTES = 10


class PasswordResetRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    phone: str = Field(min_length=9, max_length=40)

    @field_validator("phone")
    @classmethod
    def mobile_digits(cls, value: str) -> str:
        mobile = normalize_mobile(value)
        if not mobile:
            raise ValueError("휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요")
        return mobile


class PasswordResetCodeConfirm(BaseModel):
    request_id: str = Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    code: str = Field(pattern=r"^[0-9]{6}$")
    password: str = Field(min_length=8, max_length=72)


class PasswordResetConfirm(BaseModel):
    token: str = Field(min_length=20, max_length=200, pattern=r"^[A-Za-z0-9_-]+$")
    password: str = Field(min_length=8, max_length=72)


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _missing(exc: SupabaseHttpError, name: str) -> bool:
    body = exc.body or ""
    return name in body and ("PGRST202" in body or "42883" in body)


def _code_hash(request_id: str, code: str) -> str:
    """Keyed hash of the texted code: a database read alone cannot be searched for the six digits."""
    return hmac.new(get_settings().otp_pepper.encode("utf-8"), f"operator-reset:{request_id}:{code}".encode("utf-8"),
                    hashlib.sha256).hexdigest()


def reset_message(code: str) -> str:
    return f"[밥대리] 관리자 비밀번호 재설정 인증번호 {code}\n타인에게 알려주지 마세요."


@router.post("/request")
def request_password_reset(payload: PasswordResetRequest):
    """Text a 6-digit code to the mobile number the operator registered.

    The answer is the same for an unknown e-mail, a number that is not the one on file and a
    throttled request: the screen never tells which accounts exist or what number they use."""
    repo = JoinRepository()
    request_id = str(uuid.uuid4())
    code = f"{secrets.randbelow(1_000_000):06d}"
    answer = {"ok": True, "data": {"requested": True, "request_id": request_id, "valid_minutes": CODE_MINUTES}, "error": None}
    try:
        result = repo.client.rpc("password_reset_sms_begin", {
            "p_email": payload.email.strip().lower(), "p_phone": payload.phone, "p_request_id": request_id,
            "p_code_hash": _code_hash(request_id, code), "p_ttl_minutes": CODE_MINUTES})
    except SupabaseHttpError as exc:
        if _missing(exc, "password_reset_sms_begin"):
            raise _error(400, "MIGRATION_REQUIRED", "비밀번호 재설정은 아직 준비 중이에요. 운영자에게 문의해 주세요") from exc
        raise _error(502, "SUPABASE_ERROR", "요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요") from exc
    if isinstance(result, dict) and result.get("status") == "sent" and result.get("phone"):
        try:
            send_text_sms(result["phone"], reset_message(code))       # the number on file, not what was typed
        except SmsDeliveryError as exc:
            # The stored code can never reach the user: drop it so a retry is not throttled.
            try:
                repo.client.rest_delete("password_reset_requests", {"id": f"eq.{request_id}"})
            except SupabaseHttpError:
                pass
            raise _error(503, "SMS_UNAVAILABLE", "문자를 보내지 못했어요. 잠시 후 다시 시도해 주세요") from exc
    return answer


@router.post("/confirm-code")
def confirm_password_reset_code(payload: PasswordResetCodeConfirm):
    repo = JoinRepository()
    code_hash = _code_hash(payload.request_id, payload.code)
    try:
        claim = repo.client.rpc("password_reset_sms_claim", {"p_request_id": payload.request_id, "p_code_hash": code_hash})
    except SupabaseHttpError as exc:
        if _missing(exc, "password_reset_sms_claim"):
            raise _error(400, "MIGRATION_REQUIRED", "비밀번호 재설정은 아직 준비 중이에요. 운영자에게 문의해 주세요") from exc
        raise _error(502, "SUPABASE_ERROR", "요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요") from exc
    if not isinstance(claim, dict) or claim.get("status") != "claimed" or not claim.get("user_id"):
        raise _error(400, "RESET_CODE_INVALID", "인증번호가 맞지 않거나 만료됐어요. 문자를 다시 확인하거나 인증번호를 새로 받아 주세요")
    return _change_password(repo, claim["user_id"], code_hash, payload.password)


def _change_password(repo: JoinRepository, user_id: str, token_hash: str, password: str) -> dict:
    def finish(done: bool) -> None:
        try:
            repo.client.rpc("password_reset_finish", {"p_token_hash": token_hash, "p_done": done})
        except SupabaseHttpError:
            log.error("password reset: could not close the claim (done=%s)", done)

    try:
        repo.client.auth_admin_set_password(user_id, password)
    except SupabaseHttpError as exc:
        finish(False)  # the code or link stays usable for another try
        if exc.status == 422:
            raise _error(422, "PASSWORD_REJECTED", "비밀번호가 보안 기준에 맞지 않아요. 더 길고 복잡하게 입력해 주세요") from exc
        raise _error(502, "SUPABASE_ERROR", "비밀번호를 바꾸지 못했어요. 잠시 후 다시 시도해 주세요") from exc
    finish(True)
    return {"ok": True, "data": {"changed": True}, "error": None}


@router.post("/confirm")
def confirm_password_reset(payload: PasswordResetConfirm):
    repo = JoinRepository()
    token_hash = _hash(payload.token)
    invalid = _error(400, "RESET_LINK_INVALID", "링크가 만료됐거나 이미 사용됐어요. 로그인 화면에서 다시 요청해 주세요")
    try:
        claim = repo.client.rpc("password_reset_claim", {"p_token_hash": token_hash})
    except SupabaseHttpError as exc:
        if _missing(exc, "password_reset_claim"):
            raise _error(400, "MIGRATION_REQUIRED", "비밀번호 재설정은 아직 준비 중이에요. 운영자에게 문의해 주세요") from exc
        raise _error(502, "SUPABASE_ERROR", "요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요") from exc
    if not isinstance(claim, dict) or claim.get("status") != "claimed" or not claim.get("user_id"):
        raise invalid

    return _change_password(repo, claim["user_id"], token_hash, payload.password)
