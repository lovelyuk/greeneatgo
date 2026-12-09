"""Forgotten password for operator accounts (식당관리자 · 회사관리자 · 플랫폼 관리자).

The login screen asks for the e-mail, the server mails a one-time link, and the
link opens a screen that sets a new password. Nobody is told whether an address
has an account: every well-formed request gets the same answer.
"""
from __future__ import annotations

import hashlib
import json
import logging
import secrets
from email.utils import parseaddr
from html import escape
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.config import get_settings
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError

router = APIRouter(prefix="/auth/password-reset", tags=["auth"])
log = logging.getLogger(__name__)

LINK_MINUTES = 30
REQUESTED = {"ok": True, "data": {"requested": True, "valid_minutes": LINK_MINUTES}, "error": None}


class PasswordResetRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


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


def reset_url(token: str) -> str:
    return f"{get_settings().admin_app_url}/?reset={token}"


def send_reset_mail(email: str, token: str, opener=None) -> bool:
    """Mail the link through SendGrid (the same sender as company invitations)."""
    opener = opener or urlopen
    settings = get_settings()
    from_address = parseaddr(settings.invite_email_from)[1].strip().lower()
    if not settings.sendgrid_api_key or "@" not in from_address:
        log.error("password reset mail not sent: SendGrid key or sender address is not configured")
        return False
    link = escape(reset_url(token), quote=True)
    html = (
        "<h2>밥대리 관리자 비밀번호 재설정</h2>"
        "<p>아래 버튼을 눌러 새 비밀번호를 정해 주세요.</p>"
        f'<p><a href="{link}">새 비밀번호 정하기</a></p>'
        f"<p>이 링크는 {LINK_MINUTES}분 동안, 한 번만 쓸 수 있어요.</p>"
        "<p>요청한 적이 없다면 이 메일은 무시하셔도 됩니다. 비밀번호는 바뀌지 않아요.</p>"
    )
    message = {
        "personalizations": [{"to": [{"email": email.strip().lower()}]}],
        "from": {"email": from_address, "name": "밥대리"},
        "subject": "[밥대리] 관리자 비밀번호 재설정",
        "content": [{"type": "text/html", "value": html}],
        # The link is a credential: keep SendGrid from rewriting it through a tracking redirect.
        "tracking_settings": {"click_tracking": {"enable": False, "enable_text": False}},
    }
    request = Request(
        "https://api.sendgrid.com/v3/mail/send", data=json.dumps(message).encode("utf-8"), method="POST",
        headers={"Authorization": f"Bearer {settings.sendgrid_api_key}", "Content-Type": "application/json",
                 "User-Agent": "greeneatgo-api/1.0"})
    try:
        with opener(request, timeout=15) as response:
            response.read()
        return True
    except HTTPError as exc:
        log.error("password reset mail rejected by SendGrid: HTTP %s", exc.code)
    except (URLError, TimeoutError) as exc:
        log.error("password reset mail transport failure: %s", type(exc).__name__)
    return False


@router.post("/request")
def request_password_reset(payload: PasswordResetRequest):
    repo = JoinRepository()
    token = secrets.token_urlsafe(32)
    try:
        result = repo.client.rpc("password_reset_begin", {
            "p_email": payload.email.strip().lower(), "p_token_hash": _hash(token), "p_ttl_minutes": LINK_MINUTES})
    except SupabaseHttpError as exc:
        if _missing(exc, "password_reset_begin"):
            raise _error(400, "MIGRATION_REQUIRED", "비밀번호 재설정은 아직 준비 중이에요. 운영자에게 문의해 주세요") from exc
        raise _error(502, "SUPABASE_ERROR", "요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요") from exc
    if isinstance(result, dict) and result.get("status") == "sent" and result.get("email"):
        if not send_reset_mail(result["email"], token):
            # The stored link can never reach the user: drop it so a retry is not throttled.
            try:
                repo.client.rest_delete("password_reset_requests", {"token_hash": f"eq.{_hash(token)}"})
            except SupabaseHttpError:
                pass
            raise _error(503, "MAIL_UNAVAILABLE", "메일을 보내지 못했어요. 잠시 후 다시 시도해 주세요")
    # 'ignored' and 'throttled' answer exactly like 'sent'.
    return REQUESTED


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

    def finish(done: bool) -> None:
        try:
            repo.client.rpc("password_reset_finish", {"p_token_hash": token_hash, "p_done": done})
        except SupabaseHttpError:
            log.error("password reset: could not close the claim (done=%s)", done)

    try:
        repo.client.auth_admin_set_password(claim["user_id"], payload.password)
    except SupabaseHttpError as exc:
        finish(False)  # the link stays usable for another try
        if exc.status == 422:
            raise _error(422, "PASSWORD_REJECTED", "비밀번호가 보안 기준에 맞지 않아요. 더 길고 복잡하게 입력해 주세요") from exc
        raise _error(502, "SUPABASE_ERROR", "비밀번호를 바꾸지 못했어요. 잠시 후 다시 시도해 주세요") from exc
    finish(True)
    return {"ok": True, "data": {"changed": True}, "error": None}
