from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import time
from datetime import datetime, timedelta, timezone
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any, Callable

import bcrypt

from app.config import Settings, get_settings
from app.repositories.supabase_http import SupabaseHttpClient, SupabaseHttpError
from app.services.firebase_auth import (
    create_phone_custom_token,
    firebase_uid_to_internal_uuid,
    phone_firebase_uid,
)
from app.services.sms import SolapiSmsService


logger = logging.getLogger(__name__)


class PhoneAuthError(RuntimeError):
    def __init__(self, status: int, code: str, message: str, *, retry_after: int | None = None):
        super().__init__(code)
        self.status = status
        self.code = code
        self.message = message
        self.retry_after = retry_after


@dataclass(frozen=True)
class PhoneAuthRepository:
    client: SupabaseHttpClient
    settings: Settings
    sms: Any
    code_factory: Callable[[], int]
    token_factory: Callable[[], str]
    begin_send_retry_delay: float

    def __init__(
        self,
        client: SupabaseHttpClient | None = None,
        settings: Settings | None = None,
        sms: Any | None = None,
        *,
        code_factory: Callable[[], int] | None = None,
        token_factory: Callable[[], str] | None = None,
        begin_send_retry_delay: float = 0.5,
    ) -> None:
        settings = settings or get_settings()
        object.__setattr__(self, "client", client or SupabaseHttpClient(settings))
        object.__setattr__(self, "settings", settings)
        object.__setattr__(self, "sms", sms or SolapiSmsService(settings))
        object.__setattr__(self, "code_factory", code_factory or (lambda: secrets.randbelow(900000) + 100000))
        object.__setattr__(self, "token_factory", token_factory or (lambda: secrets.token_urlsafe(32)))
        object.__setattr__(self, "begin_send_retry_delay", begin_send_retry_delay)

    @staticmethod
    def _token_hash(token: str) -> str:
        return hashlib.sha256(token.encode("utf-8")).hexdigest()

    def _code_proof(self, *, phone: str, purpose: str, code: str) -> str:
        """Bind an OTP to its exact login context without exposing the pepper to SQL."""
        context = b"greeneatgo-phone-otp-proof-v1\x00" + b"\x00".join(
            value.encode("utf-8") for value in (phone, purpose, code)
        )
        return hmac.new(
            self.settings.otp_pepper.encode("utf-8"), context, hashlib.sha256
        ).hexdigest()

    def _consume_failed_send(self, verification_id: str) -> None:
        try:
            self.client.rpc("phone_auth_finish_send", {
                "p_verification_id": verification_id,
                "p_provider_msg_id": None,
                "p_delivered": False,
            })
        except SupabaseHttpError:
            # Undelivered rows remain unverifiable even if consuming encounters
            # a transient database failure.
            pass

    def _fixed_code(self, phone: str, purpose: str) -> str | None:
        """Store reviewers cannot receive Korean SMS: one configured number uses a
        fixed 6-digit code instead (REVIEW_LOGIN_PHONE / REVIEW_LOGIN_CODE).
        TEST_LOGIN_ACCOUNTS adds numbers for our own tests in the same way.
        Rate limits and attempt limits still apply; any other number is unaffected."""
        if purpose != "signup_login":
            return None
        number, code = self.settings.review_login_phone, self.settings.review_login_code
        if number and phone == number and len(code) == 6 and code.isdigit():
            return code
        return dict(self.settings.test_login_accounts).get(phone)

    def _is_review_login(self, phone: str, purpose: str) -> bool:
        return self._fixed_code(phone, purpose) is not None

    def _begin_send(self, payload: dict[str, str]) -> dict:
        """Retry once on a gateway/server error (e.g. Supabase restarting PostgREST).
        If the first call had actually committed, the retry only sees the 60s
        cooldown and the user gets the normal "try again later" answer."""
        try:
            return self.client.rpc("phone_auth_begin_send", payload)
        except SupabaseHttpError as exc:
            if exc.status < 500:
                raise
            logger.warning("phone_auth_begin_send failed (HTTP %s), retrying once: %.300s", exc.status, exc.body)
            time.sleep(self.begin_send_retry_delay)
            return self.client.rpc("phone_auth_begin_send", payload)

    def _forget_old_review_sends(self, phone: str, purpose: str) -> None:
        """The store-review number sends no SMS, but App Review may log in many
        times a day (several reviewers, re-checks). Forget its sends older than
        10 minutes so the hourly/daily caps never lock reviewers out; the 60s
        cooldown and the attempt limit still apply. Tokens live 5 minutes after
        a code is verified (codes expire in 3), so nothing in use is removed."""
        if not self._is_review_login(phone, purpose):
            return
        now = datetime.now(timezone.utc)
        cutoff = (now - timedelta(minutes=10)).isoformat().replace("+00:00", "Z")
        aged = (now - timedelta(days=2)).isoformat().replace("+00:00", "Z")
        try:
            # service_role may update (not delete) these rows: age them past the
            # 1-day window; the 7-day purge in phone_auth_begin_send removes them.
            self.client.rest_patch("phone_verifications", {"phone": f"eq.{phone}", "created_at": f"lt.{cutoff}"},
                                   {"created_at": aged})
        except SupabaseHttpError as exc:
            logger.warning("could not clear old review-login sends: %.200s", exc.body)

    def send(self, *, phone: str, purpose: str, request_ip: str) -> dict[str, int]:
        self._forget_old_review_sends(phone, purpose)
        result = self._begin_send({
            "p_phone": phone, "p_purpose": purpose, "p_request_ip": request_ip,
        })
        if result.get("status") != "created":
            retry = int(result.get("retry_after") or 60)
            raise PhoneAuthError(429, "RATE_LIMITED", "잠시 후 다시 시도해 주세요", retry_after=retry)
        verification_id = result["verification_id"]
        fixed = self._fixed_code(phone, purpose)
        try:
            code = fixed if fixed is not None else f"{self.code_factory():06d}"
            code_proof = self._code_proof(phone=phone, purpose=purpose, code=code)
            code_hash = bcrypt.hashpw(
                code_proof.encode(),
                bcrypt.gensalt(rounds=self.settings.otp_bcrypt_rounds),
            ).decode().replace("$2b$", "$2a$", 1)
            hash_set = self.client.rpc("phone_auth_set_code_hash", {
                "p_verification_id": verification_id, "p_code_hash": code_hash,
            })
            if hash_set is not True:
                raise SupabaseHttpError(502, "OTP hash reservation was not pending")
            delivery = (SimpleNamespace(message_id="store-review-account") if fixed is not None
                        else self.sms.send_verification_code(phone, code))
        except Exception:
            # Once a rate-limit slot has been reserved, every local/provider
            # failure must make it permanently unverifiable before returning.
            self._consume_failed_send(verification_id)
            raise PhoneAuthError(502, "SMS_SEND_FAILED", "문자를 보내지 못했어요. 잠시 후 다시 시도해 주세요.") from None
        self.client.rpc("phone_auth_finish_send", {
            "p_verification_id": verification_id, "p_provider_msg_id": delivery.message_id, "p_delivered": True,
        })
        return {"expires_in": 180, "resend_after": 60}

    def verify(self, *, phone: str, code: str, purpose: str) -> dict[str, Any]:
        raw_token = self.token_factory()
        result = self.client.rpc("phone_auth_verify", {
            "p_phone": phone, "p_purpose": purpose,
            "p_code_proof": self._code_proof(phone=phone, purpose=purpose, code=code),
            "p_token_hash": self._token_hash(raw_token),
        })
        status = result.get("status")
        if status == "expired":
            raise PhoneAuthError(400, "CODE_EXPIRED", "인증번호가 만료되었어요. 다시 받아주세요.")
        if status == "invalid_code":
            raise PhoneAuthError(400, "INVALID_CODE", "인증번호가 올바르지 않아요")
        if status == "too_many_attempts":
            raise PhoneAuthError(429, "TOO_MANY_ATTEMPTS", "시도 횟수를 초과했어요. 인증번호를 다시 받아주세요.")
        if status == "unavailable":
            raise PhoneAuthError(403, "ACCOUNT_UNAVAILABLE", "이용할 수 없는 계정이에요")
        if status == "ambiguous":
            raise PhoneAuthError(409, "PHONE_AMBIGUOUS", "계정 확인이 필요해요. 고객센터로 문의해 주세요.")
        if status == "existing":
            user_id = result["user_id"]
            return {
                "status": "existing",
                "custom_token": create_phone_custom_token(phone, internal_id=user_id),
                "display_name": result.get("display_name"),
            }
        if status == "new":
            return {"status": "new", "verification_token": raw_token, "expires_in": 300}
        if status == "verified" and purpose == "change_phone":
            return {"status": "verified", "verification_token": raw_token, "expires_in": 300}
        raise PhoneAuthError(502, "PHONE_AUTH_ERROR", "휴대폰 인증 처리 중 오류가 발생했어요")

    def signup(self, *, verification_token: str, display_name: str) -> dict[str, Any]:
        token_hash = self._token_hash(verification_token)
        probe = self.client.rpc("phone_auth_signup", {
            "p_token_hash": token_hash, "p_display_name": display_name,
        })
        status = probe.get("status")
        if status == "invalid_token":
            raise PhoneAuthError(400, "INVALID_VERIFICATION_TOKEN", "인증 정보가 만료됐거나 이미 사용됐어요")
        if status == "invalid_name":
            raise PhoneAuthError(400, "INVALID_NAME", "이름은 1자 이상 20자 이하로 입력해 주세요")
        if status == "unavailable":
            raise PhoneAuthError(403, "ACCOUNT_UNAVAILABLE", "이용할 수 없는 계정이에요")
        if status == "ambiguous":
            raise PhoneAuthError(409, "PHONE_AMBIGUOUS", "계정 확인이 필요해요. 고객센터로 문의해 주세요.")
        if status == "id_conflict":
            raise PhoneAuthError(409, "ACCOUNT_ID_CONFLICT", "계정 정보를 안전하게 연결할 수 없어요. 고객센터로 문의해 주세요.")
        if status != "ok" or not probe.get("phone") or not probe.get("user_id"):
            raise PhoneAuthError(502, "PHONE_AUTH_ERROR", "휴대폰 가입 처리 중 오류가 발생했어요")
        phone = probe["phone"]
        account_id = str(probe["user_id"])
        deterministic_id = firebase_uid_to_internal_uuid(phone_firebase_uid(phone))
        company_name = self._link_bulk_invite_on_signup(account_id)
        data = {
            "custom_token": create_phone_custom_token(
                phone,
                internal_id=None if account_id == deterministic_id else account_id,
            ),
            "account_id": account_id,
        }
        if company_name:
            # The company admin had registered this number in bulk: the new
            # account is already that company's employee.
            data["employee_company_name"] = company_name
        return data

    def _link_bulk_invite_on_signup(self, account_id: str) -> str | None:
        """Link a just-created account to the company that pre-registered its number.

        The number was proven by SMS a moment ago. The database only links an
        account created within minutes that owns nothing; anything else is left
        for the in-app question. A failure here never fails the signup.
        """
        try:
            result = self.client.rpc("respond_employee_bulk_invite", {
                "p_user_id": account_id, "p_invite_id": None, "p_accept": True, "p_fresh_only": True,
            })
        except SupabaseHttpError:
            return None
        if isinstance(result, dict) and result.get("status") == "accepted":
            return result.get("company_name")
        return None

    def change(self, *, verification_token: str, actor_id: str) -> dict[str, Any]:
        result = self.client.rpc("phone_auth_change", {
            "p_token_hash": self._token_hash(verification_token), "p_actor_id": actor_id,
        })
        status = result.get("status")
        if status == "invalid_token":
            raise PhoneAuthError(400, "INVALID_VERIFICATION_TOKEN", "인증 정보가 만료됐거나 이미 사용됐어요")
        if status == "conflict":
            raise PhoneAuthError(409, "PHONE_ALREADY_IN_USE", "이미 다른 계정에서 사용 중인 휴대폰 번호예요")
        if status == "not_found":
            raise PhoneAuthError(404, "ACCOUNT_NOT_FOUND", "계정을 찾을 수 없어요")
        if status == "forbidden":
            raise PhoneAuthError(403, "FORBIDDEN", "휴대폰 번호를 변경할 권한이 없어요")
        if status != "ok":
            raise PhoneAuthError(502, "PHONE_AUTH_ERROR", "휴대폰 번호 변경 중 오류가 발생했어요")
        return {"phone": result["phone"]}
