"""Refund a Kiwoom approval that arrived after its order was already given up (0096).

The customer stopped checkout in the app, then the bank transfer completed anyway and
Kiwoom's approval reached an order that is no longer payable. complete_kiwoom_payment_notification
only records that as a 'late_approval' discrepancy; this module cancels the provider
transaction so the customer gets the money back.

The database decides eligibility and guards duplicates (claim_late_approval_refund);
Kiwoom's cancel is not idempotent, so the claim stores the point of no return before
the call and an unknown provider outcome is never retried automatically.
"""
from __future__ import annotations

import logging
from typing import Any

from app.services.kiwoom_payment import KiwoomCancellationOutcomeUnknown, KiwoomPaymentError, cancel_payment

logger = logging.getLogger(__name__)

CANCEL_REASON = "결제 취소 후 승인 자동환불"
RETRYABLE_STATUSES = frozenset({"failed", "review_required"})


def refund_late_approval(repo, settings, discrepancy_id: str, *, trigger: str, actor_id: str | None = None) -> dict[str, Any]:
    """Claim and cancel one late-approved provider transaction.

    Returns {'attempted', 'refund_id', 'status', 'review_reason', 'failure_code', 'failure_message'}.
    Raises SupabaseHttpError when the claim itself cannot be stored (nothing was sent).
    """
    claim = repo.client.rpc("claim_late_approval_refund", {
        "p_discrepancy_id": str(discrepancy_id), "p_trigger": trigger,
        "p_actor_id": str(actor_id) if actor_id else None,
        "p_expected_cpid": settings.kiwoompay_cpid,
    })
    if not isinstance(claim, dict):
        raise ValueError("Invalid late approval claim")
    outcome = {
        "attempted": False, "refund_id": claim.get("id"), "status": claim.get("status"),
        "review_reason": claim.get("review_reason"), "failure_code": None, "failure_message": None,
    }
    if not claim.get("acquired"):
        return outcome
    token = claim.get("processing_token")
    amount = int(claim.get("amount") or 0)
    status, response, code, message, details = "reconciliation_required", None, None, None, None
    try:
        response = cancel_payment(
            settings.kiwoompay_base_url, settings.kiwoompay_authorization_key, settings.kiwoompay_cpid,
            str(claim["transaction_id"]), amount,
            pay_method=str(claim.get("payment_method") or "").strip().upper(),
            cancel_reason=CANCEL_REASON,
        )
        status = "succeeded"
    except KiwoomCancellationOutcomeUnknown as exc:
        code, message, details = exc.code, exc.message, exc.details
    except KiwoomPaymentError as exc:
        # Refused before or by the provider with an explicit result: nothing was cancelled.
        status, code, message = "failed", exc.code, exc.message
    except Exception as exc:  # the request may have been sent: never retry blindly
        code, message = "UNEXPECTED", type(exc).__name__
    outcome.update(attempted=True, status=status, failure_code=code, failure_message=message)
    try:
        repo.client.rpc("record_late_approval_refund_result", {
            "p_refund_id": claim["id"], "p_processing_token": token, "p_outcome": status,
            "p_provider_response": response, "p_failure_code": code, "p_failure_message": message,
            "p_reconciliation_details": details,
        })
    except Exception:
        # The row stays 'provider_in_flight' (shown as 확인 필요); never released for retry.
        logger.error("late_approval_refund_result_not_stored status=%s", status)
    return outcome


def auto_refund_late_approval(repo, settings, discrepancy_id: str) -> None:
    """Background task after a late approval callback has been acknowledged. Never raises."""
    try:
        result = refund_late_approval(repo, settings, discrepancy_id, trigger="callback")
        level = logging.INFO if result.get("status") in {"succeeded", "not_late_approval"} else logging.WARNING
        logger.log(level, "late_approval_auto_refund status=%s reason=%s code=%s",
                   result.get("status"), result.get("review_reason"), result.get("failure_code"))
    except Exception:
        logger.error("late_approval_auto_refund_failed")
