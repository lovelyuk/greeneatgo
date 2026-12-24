"""Text the company contact that a settlement statement was sent (or sent again after a revision)."""
from __future__ import annotations

import logging
from typing import Any

from app.services.company_invites import _one_line, pc_address
from app.services.sms import SmsDeliveryError, mask_phone, normalize_mobile, send_text_sms

logger = logging.getLogger(__name__)


def settlement_notice_message(detail: dict[str, Any], *, resent: bool) -> str:
    supplier = _one_line((detail.get("supplier_information") or {}).get("name"), "식당")
    business = detail.get("business_information") or {}
    company = _one_line(business.get("name"), "업체")
    # Branch offices share one name and often one contact: the number tells their statements apart.
    if branch := _one_line(business.get("sub_biz_no"), ""):
        company += f" (종사업장 {branch})"
    document = "수정한 정산서" if resent else "정산서"
    return (
        f"[밥대리] {supplier}에서 {company} {document}를 보냈어요.\n\n"
        f"정산 기간: {detail.get('period_from')} ~ {detail.get('period_to')}\n"
        f"정산 금액: {int(detail.get('total_amount') or 0):,}원\n\n"
        f"PC에서 로그인한 뒤 '청구 내역'에서 확인해 주세요.\nPC 주소: {pc_address()}"
    )


def notify_settlement_sent(detail: dict[str, Any], *, resent: bool) -> dict[str, Any]:
    """Never raises: the settlement is already sent, a failed text is only reported."""
    try:
        mobile = normalize_mobile((detail.get("business_information") or {}).get("contact_phone"))
        if not mobile:
            return {"status": "no_mobile", "phone": None}
        send_text_sms(mobile, settlement_notice_message(detail, resent=resent))
        return {"status": "sent", "phone": mask_phone(mobile)}
    except SmsDeliveryError:
        return {"status": "failed", "phone": mask_phone(mobile)}
    except Exception:  # noqa: BLE001 - see docstring
        logger.exception("Settlement sent but the notice text could not be prepared")
        return {"status": "failed", "phone": None}
