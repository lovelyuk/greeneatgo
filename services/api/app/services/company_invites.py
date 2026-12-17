from __future__ import annotations

from dataclasses import dataclass

from app.config import get_settings
from app.services.sms import SmsDeliveryError, normalize_mobile, send_text_sms


@dataclass(frozen=True)
class InviteDelivery:
    status: str
    message_id: str | None = None
    error: str | None = None


def invitation_url(token: str) -> str:
    settings = get_settings()
    return f"{settings.admin_app_url}/?invite={token}"


def pc_address() -> str:
    """The admin site as a person would type it on a PC (no scheme)."""
    return get_settings().admin_app_url.split("://", 1)[-1].rstrip("/")


def _one_line(value: str | None, fallback: str) -> str:
    return " ".join((value or "").split()) or fallback


def invitation_message(*, company_name: str, sender_name: str | None, token: str) -> str:
    """Opened on a phone, used on a PC: the sign-up link, and the PC address written out to find later."""
    return (
        f"[밥대리] {_one_line(sender_name, '식당')}에서 {_one_line(company_name, '업체')} 관리자로 초대했어요.\n\n"
        f"▶ 가입하기 (7일 안에)\n{invitation_url(token)}\n\n"
        f"가입 후에는 PC에서 이용하세요.\nPC 주소: {pc_address()}"
    )


def send_company_invitation(
    *,
    phone: str | None,
    company_name: str,
    token: str,
    sender_name: str | None = None,
) -> InviteDelivery:
    """Text the invitation link to the company contact's mobile through Solapi."""
    mobile = normalize_mobile(phone)
    if not mobile:
        return InviteDelivery("failed", error="담당자 휴대폰 번호가 없거나 휴대폰 번호 형식이 아니에요")
    try:
        delivery = send_text_sms(mobile, invitation_message(company_name=company_name, sender_name=sender_name, token=token))
    except SmsDeliveryError:
        return InviteDelivery("failed", error="문자를 보내지 못했어요. 문자 발송 잔액과 발신번호를 확인해 주세요")
    return InviteDelivery("sent", message_id=delivery.message_id)
