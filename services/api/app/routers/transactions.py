from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException

from app.auth import bearer_token
from app.config import get_settings
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.routers.pay import _map_rpc_error as _map_pay_error, charge_ledger_meal
from app.schemas import KioskReceiptRedeemRequest, MemberQrRedeemRequest, TransactionScanRequest
from app.services import kiosk_receipt, meal_qr
from app.services.names import masked_name
from app.services.parallel import start
from app.services.vouchers import parse_qr_data, resolve_voucher_merchant

router = APIRouter(prefix="/transactions", tags=["transactions"])


def _error(status: int, code: str, message: str, **extra) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message, **extra})


def _merchant(repo: JoinRepository, qr_data: str) -> dict:
    try:
        column, value = parse_qr_data(qr_data)
    except ValueError as exc:
        raise _error(400, "INVALID_QR", "QR을 다시 스캔해 주세요") from exc
    rows = repo.client.rest_get("merchants", {
        "select": "id,name,qr_token,avg_price,lat,lng,status", column: f"eq.{value}", "status": "eq.active", "limit": "1",
    })
    if not rows:
        raise _error(400, "INVALID_QR", "QR을 다시 스캔해 주세요")
    return rows[0]


def _map_rpc_error(exc: SupabaseHttpError) -> HTTPException:
    body = exc.body or ""
    if "NO_VOUCHER" in body:
        return _error(402, "NO_VOUCHER", "보유 식권이 없습니다", result="fail", reason="no_voucher")
    if "SUBSIDY_NOT_ACTIVE" in body:
        return _error(400, "CONTRACT_ENDED", "식당과 회사의 계약이 종료됐어요")
    if "INVALID_QUANTITY" in body:
        return _error(400, "INVALID_QUANTITY", "한 번에 1~10장까지 사용할 수 있어요")
    if "consume_vouchers_many" in body or "consume_subsidized_vouchers_many" in body:
        return _error(400, "MIGRATION_REQUIRED", "여러 장 사용은 아직 준비 중이에요")
    if "IDEMPOTENCY_CONFLICT" in body:
        return _error(409, "IDEMPOTENCY_CONFLICT", "이미 다른 결제에 사용된 요청 키예요")
    if "TAX_TYPE_UNCLASSIFIED" in body:
        return _error(409, "TAX_TYPE_UNCLASSIFIED", "과세 유형이 설정되지 않아 결제할 수 없어요")
    return _error(502, "SUPABASE_ERROR", "QR 결제를 처리하지 못했어요")


# Company-side refusals after which a ledger employee may pay with a personal voucher.
COMPANY_REFUSAL_CODES = frozenset({
    "MONTHLY_LIMIT", "DAILY_LIMIT", "MEAL_LIMIT", "OUT_OF_WINDOW", "WEEKEND_BLOCKED",
    "NOT_AFFILIATED", "PRICE_NOT_CONFIGURED", "PREPURCHASE_INVENTORY_EMPTY", "COMPANY_NOT_ACTIVE",
    "DAILY_COUNT_LIMIT", "CONTRACT_ENDED",
})


def personal_voucher_balance(repo: JoinRepository, user_id: str, merchant_id: str | None = None) -> int:
    """Unused ordinary vouchers the user bought themselves (not company-subsidized)."""
    params = {
        "select": "id", "user_id": f"eq.{user_id}", "status": "eq.unused",
        "company_id": "is.null", "limit": "1000",
    }
    if merchant_id:
        params["merchant_id"] = f"eq.{merchant_id}"
    return len(repo.client.rest_get("vouchers", params))


def _consume_personal_voucher(repo: JoinRepository, profile, merchant: dict, idempotency_key: str,
                              quantity: int = 1) -> dict:
    args = {"p_user_id": profile.id, "p_merchant_id": merchant["id"], "p_idempotency_key": idempotency_key}
    # One voucher keeps the original function; several go through the all-or-nothing wrapper (0083).
    result = (repo.client.rpc("consume_voucher", args) if quantity == 1
              else repo.client.rpc("consume_vouchers_many", {**args, "p_quantity": quantity}))
    return {"result": "success", "pay_type": "voucher", "remaining": result["remaining"], "quantity": quantity,
        "transaction": result, "merchant": {"id": merchant["id"], "name": merchant["name"]}}


def _company_name(repo: JoinRepository, company_id: str) -> str | None:
    rows = repo.client.rest_get("companies", {"select": "name", "id": f"eq.{company_id}", "limit": "1"})
    return rows[0]["name"] if rows else None


def consume_meal(repo: JoinRepository, profile, merchant: dict, idempotency_key: str, gps=None,
                 pay_source: str | None = None, quantity: int = 1) -> dict:
    """Use one voucher (or a ledger meal) for profile at merchant.

    Shared by the buyer-scans-store-QR path and the counter-scans-member-QR path
    so both charge by exactly the same rules and RPCs. `pay_source="personal"`
    lets an employee pay with a voucher they bought themselves; that meal has no
    company_id, so it never reaches the company's bill or limits."""
    if profile.role == "employee" and pay_source == "personal":
        return _consume_personal_voucher(repo, profile, merchant, idempotency_key, quantity)
    if profile.role == "employee" and profile.company_id:
        links = repo.client.rest_get("merchant_companies", {
            "select": "unit_price,status,subsidy_enabled", "merchant_id": f"eq.{merchant['id']}",
            "company_id": f"eq.{profile.company_id}", "limit": "1",
        })
        if links and links[0].get("status") != "active":
            # Contract ended or paused. A subsidized voucher already paid for is still
            # honoured (0085); the company itself pays for nothing any more.
            if not links[0].get("subsidy_enabled"):
                raise _error(400, "CONTRACT_ENDED", "식당과 회사의 계약이 종료됐어요")
        amount = int(links[0]["unit_price"]) if links and links[0].get("unit_price") is not None else None
        if amount is None or amount <= 0:
            raise _error(400, "PRICE_NOT_CONFIGURED", "식당 계약 단가가 설정되지 않았어요")
        if links[0].get("subsidy_enabled"):
            args = {"p_user_id": profile.id, "p_company_id": profile.company_id, "p_merchant_id": merchant["id"], "p_idempotency_key": idempotency_key}
            name_read = start(_company_name, repo, profile.company_id)
            result = (repo.client.rpc("consume_subsidized_voucher", args) if quantity == 1
                      else repo.client.rpc("consume_subsidized_vouchers_many", {**args, "p_quantity": quantity}))
            return {"result": "success", "pay_type": "subsidized", "quantity": quantity, "company_name": name_read.result(), "remaining": result["remaining"], "transaction": result}
        return {"ledger_amount": amount}  # ledger: caller pays with the buyer's own token
    if profile.role == "customer":
        return _consume_personal_voucher(repo, profile, merchant, idempotency_key, quantity)
    raise _error(403, "ACCOUNT_TYPE_NOT_SUPPORTED", "이 계정은 QR 결제를 사용할 수 없어요")


@router.post("/scan")
def scan(payload: TransactionScanRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        auth = repo.auth_user_from_token(token)
        profile = repo.get_profile(auth.id, email=auth.email)
        if profile is None or profile.status != "active":
            raise _error(403, "ACCOUNT_INACTIVE", "비활성화된 계정입니다")
        merchant = _merchant(repo, payload.qr_data)
        pilot_merchant = resolve_voucher_merchant(repo, get_settings().pilot_merchant_id)
        if not pilot_merchant or merchant["id"] != pilot_merchant["id"]:
            raise _error(400, "INVALID_QR", "QR을 다시 스캔해 주세요")

        try:
            used = consume_meal(repo, profile, merchant, payload.idempotency_key, pay_source=payload.pay_source,
                                quantity=payload.quantity)
            if "ledger_amount" not in used:
                return used
            # Ledger employee (no subsidy): company ledger with GPS/policy checks.
            try:
                payment = charge_ledger_meal(repo, profile, merchant, used["ledger_amount"], payload.gps,
                                             payload.idempotency_key, payload.quantity)
            except SupabaseHttpError as exc:
                if exc.status in (401, 403):
                    raise
                raise _map_pay_error(exc) from exc
        except HTTPException as exc:
            # The company will not pay this meal. Tell the app how many personal
            # vouchers the employee holds here so it can offer them instead.
            detail = exc.detail if isinstance(exc.detail, dict) else {}
            if (profile.role == "employee" and payload.pay_source != "personal"
                    and detail.get("code") in COMPANY_REFUSAL_CODES):
                try:
                    balance = personal_voucher_balance(repo, profile.id, merchant["id"])
                except SupabaseHttpError:
                    balance = 0
                raise HTTPException(status_code=exc.status_code, detail={
                    **detail, "personal_voucher_balance": balance,
                }) from exc
            raise
        companies = repo.client.rest_get("companies", {
            "select": "name", "id": f"eq.{profile.company_id}", "limit": "1",
        })
        return {"result": "success", "pay_type": "ledger", "quantity": payload.quantity,
            "company_name": companies[0]["name"] if companies else None,
            "remaining": None, "transaction": payment}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _map_rpc_error(exc) from exc


@router.get("/member-qr")
def member_qr(source: str = "company", quantity: int = 1, token: str = Depends(bearer_token)):
    """Issue the buyer's 60-second meal QR (shown in the app/web, read by the counter scanner).

    `source=personal` (employees): the QR pays with the holder's own voucher.
    `quantity`: how many meals one scan of this QR pays for."""
    if not 1 <= quantity <= meal_qr.MAX_QUANTITY:
        raise _error(422, "INVALID_QUANTITY", "한 번에 1~10장까지 사용할 수 있어요")
    repo = JoinRepository()
    try:
        auth = repo.auth_user_from_token(token)
        profile = repo.get_profile(auth.id, email=auth.email)
    except SupabaseHttpError as exc:
        raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
    if profile is None or profile.status != "active" or profile.role not in {"customer", "employee"}:
        raise _error(403, "ACCOUNT_TYPE_NOT_SUPPORTED", "이 계정은 QR 결제를 사용할 수 없어요")
    personal = source == "personal" and profile.role == "employee"
    code, expires_at = meal_qr.issue(profile.id, get_settings().meal_qr_secret, personal=personal, quantity=quantity)
    return {"ok": True, "data": {
        "code": code, "expires_at": expires_at, "ttl": meal_qr.TTL_SECONDS,
        "pay_source": "personal" if personal else "company", "quantity": quantity,
    }, "error": None}


@router.get("/member-qr/balance")
def member_qr_balance(kind: Literal["voucher", "personal", "subsidized", "ledger"], token: str = Depends(bearer_token)):
    """The one number an open QR screen watches; it goes down when the QR is used.

    Asked every 1.5 seconds per open QR, so it costs one database read. /me costs
    many, and at lunch those reads slowed the counter's own scans.
    `ledger` has nothing to count: it is this month's company spending, negated."""
    repo = JoinRepository()
    try:
        user_id = repo.auth_user_from_token(token).id
        if kind == "voucher":
            balance = int(repo.client.rpc("voucher_balance", {"p_user_id": user_id}) or 0)
        elif kind == "ledger":
            from app.routers.me import _month_start_utc
            from app.services.subsidy_charge import without_subsidy_charges

            rows = without_subsidy_charges(repo.client.rest_get("normal_meal_transactions", {
                "select": "amount,kind,pay_type,flags", "user_id": f"eq.{user_id}",
                "created_at": f"gte.{_month_start_utc().isoformat().replace('+00:00', 'Z')}",
            }))
            balance = -sum(abs(int(row.get("amount") or 0)) * (1 if row.get("kind") == "spend" else -1)
                           for row in rows
                           if row.get("pay_type") != "voucher" and row.get("kind") in ("spend", "cancel", "refund"))
        else:
            balance = len(repo.client.rest_get("vouchers", {
                "select": "id", "user_id": f"eq.{user_id}", "status": "eq.unused",
                "company_id": "is.null" if kind == "personal" else "not.is.null", "limit": "1000",
            }))
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "식권 수를 불러오지 못했어요") from exc
    return {"ok": True, "data": {"kind": kind, "balance": balance}, "error": None}


@router.post("/member-qr/redeem")
def redeem_member_qr(payload: MemberQrRedeemRequest, token: str = Depends(bearer_token)):
    """Restaurant counter: redeem a scanned member QR at this merchant.

    The code says how many meals it pays for (1 unless the diner chose more); all of
    them are recorded or none."""
    from app.routers.merchant_admin import JoinFlowError, _merchant_admin

    repo = JoinRepository()
    claim = None
    try:
        # The signature check needs no database, so the member can be read while the
        # counter's own login is checked. Nothing is answered before that check.
        bad_code = member_read = None
        try:
            claim = meal_qr.verify(payload.code, get_settings().meal_qr_secret)
            member_read = start(repo.get_profile, claim.user_id)
        except meal_qr.MealQrError as exc:
            bad_code = exc
        try:
            _, merchant_id = _merchant_admin(repo, token)
        except JoinFlowError as exc:
            raise _error(403, "FORBIDDEN", "식당관리자 계정으로 로그인해 주세요") from exc
        if bad_code is not None:
            raise _error(400, bad_code.code, bad_code.message) from bad_code
        merchants = repo.client.rest_get("merchants", {
            "select": "id,name,qr_token,lat,lng,status", "id": f"eq.{merchant_id}", "status": "eq.active", "limit": "1",
        })
        if not merchants:
            raise _error(403, "MERCHANT_NOT_ACTIVE", "식당이 활성 상태가 아니에요")
        merchant = merchants[0]
        member = member_read.result()
        if member is None or member.status != "active":
            raise _error(403, "ACCOUNT_INACTIVE", "사용할 수 없는 회원이에요")
        used = consume_meal(repo, member, merchant, claim.idempotency_key, pay_source=claim.pay_source,
                            quantity=claim.quantity)
        if "ledger_amount" in used:
            # Company-ledger employee: the signed QR names the employee, so the counter can
            # charge the company ledger by the same rules as the store-QR path (limits, meal
            # hours, weekend, contract). No GPS: the scan happens at the restaurant's counter.
            name_read = start(_company_name, repo, member.company_id)
            try:
                payment = charge_ledger_meal(repo, member, merchant, used["ledger_amount"], None,
                                             claim.idempotency_key, claim.quantity)
            except SupabaseHttpError as exc:
                if exc.status in (401, 403):
                    raise
                raise _map_pay_error(exc) from exc   # limits, contract, count: the company's reason
            return {
                "ok": True,
                "data": {
                    "result": "success",
                    "duplicate": bool(payment.get("duplicate")),
                    "pay_type": "ledger",
                    "quantity": claim.quantity,
                    "member_name": masked_name(member.display_name),
                    "company_name": name_read.result(),
                    "remaining": None,
                    "amount": payment.get("amount"),
                    "transaction_id": payment.get("id"),
                    "used_at": payment.get("created_at"),
                },
                "error": None,
            }
        tx = used.get("transaction") or {}
        return {
            "ok": True,
            "data": {
                "result": "success",
                "duplicate": bool(tx.get("duplicate")),
                "pay_type": used["pay_type"],
                "quantity": claim.quantity,
                "member_name": masked_name(member.display_name),
                "remaining": used.get("remaining"),
                "amount": tx.get("total_amount", tx.get("amount")),
                "transaction_id": tx.get("id"),
                "used_at": tx.get("created_at"),
            },
            "error": None,
        }
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        if claim is not None and claim.quantity > 1 and "NO_VOUCHER" in (exc.body or ""):
            # Fewer vouchers here than the diner chose: none was used.
            raise _error(402, "NOT_ENOUGH_VOUCHERS", f"이 식당에서 쓸 수 있는 식권이 {claim.quantity}장보다 적어요") from exc
        raise _map_rpc_error(exc) from exc


@router.get("/counter-feed")
def counter_feed(token: str = Depends(bearer_token)):
    """View-only counter screen: today's uses at the caller's restaurant, newest first."""
    from app.routers.merchant_admin import JoinFlowError, _merchant_admin
    from app.services import counter_feed as feed

    repo = JoinRepository()
    try:
        try:
            _, merchant_id = _merchant_admin(repo, token)
        except JoinFlowError as exc:
            raise _error(403, "FORBIDDEN", "식당관리자 계정으로 로그인해 주세요") from exc
        return {"ok": True, "data": feed.load(repo.client, merchant_id), "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "사용 내역을 불러오지 못했어요") from exc


@router.post("/kiosk-receipt/redeem")
def redeem_kiosk_receipt(payload: KioskReceiptRedeemRequest, token: str = Depends(bearer_token)):
    """Restaurant counter: use a Tap&Pick kiosk paper receipt once (one meal).

    The kiosk API only says whether the receipt is valid; GreenEat records the
    use. The receipt id is unique in kiosk_receipt_redemptions, so a second scan
    (any counter, any time) is refused with KIOSK_RECEIPT_USED.
    """
    from app.routers.merchant_admin import JoinFlowError, _merchant_admin

    repo = JoinRepository()
    try:
        try:
            profile, merchant_id = _merchant_admin(repo, token)
        except JoinFlowError as exc:
            raise _error(403, "FORBIDDEN", "식당관리자 계정으로 로그인해 주세요") from exc
        receipt_id = kiosk_receipt.extract_receipt_id(payload.code)
        if receipt_id is None:
            raise _error(400, "INVALID_KIOSK_RECEIPT", "키오스크 영수증 QR이 아니에요")
        try:
            kiosk_receipt.ensure_not_expired(receipt_id, getattr(get_settings(), "kiosk_valid_from", None))
        except kiosk_receipt.KioskReceiptError as exc:
            raise _error(exc.status, exc.code, exc.message) from exc
        merchants = repo.client.rest_get("merchants", {
            "select": "id,name,status", "id": f"eq.{merchant_id}", "status": "eq.active", "limit": "1",
        })
        if not merchants:
            raise _error(403, "MERCHANT_NOT_ACTIVE", "식당이 활성 상태가 아니에요")
        used = repo.client.rest_get("kiosk_receipt_redemptions", {
            "select": "redeemed_at,merchant_id", "receipt_id": f"eq.{receipt_id}", "limit": "1",
        })
        if used:
            raise _error(409, "KIOSK_RECEIPT_USED", "이미 사용된 영수증이에요", used_at=used[0].get("redeemed_at"))
        try:
            verified = kiosk_receipt.verify(receipt_id, base_url=get_settings().kiosk_api_base_url)
        except kiosk_receipt.KioskReceiptError as exc:
            raise _error(exc.status, exc.code, exc.message) from exc
        try:
            rows = repo.client.rest_post("kiosk_receipt_redemptions", {
                "receipt_id": receipt_id,
                "merchant_id": str(merchant_id),
                "redeemed_by": str(getattr(profile, "id", profile)),
                "provider_result": verified.provider_result,
            })
        except SupabaseHttpError as exc:
            # Unique violation: another counter used it between our read and write.
            if exc.status == 409 or "23505" in exc.body:
                raise _error(409, "KIOSK_RECEIPT_USED", "이미 사용된 영수증이에요") from exc
            raise
        row = (rows or [{}])[0] if isinstance(rows, list) else (rows or {})
        return {
            "ok": True,
            "data": {
                "result": "success",
                "kind": "kiosk_receipt",
                "receipt_id": receipt_id,
                "used_at": row.get("redeemed_at"),
            },
            "error": None,
        }
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "영수증 사용 기록을 저장하지 못했어요") from exc
