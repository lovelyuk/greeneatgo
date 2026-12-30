from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException

from app.auth import bearer_token
from app.services.invite_codes import new_company_invite_code
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.acting import acting_actor, header_present
from app.admin_themes import ADMIN_THEME_ROLES, DEFAULT_ADMIN_THEME, normalize_admin_theme
from app.schemas import AdminPhoneUpdateRequest, AdminPreferencesUpdateRequest, CompanyBusinessProfileUpdateRequest, ProfileNameUpdateRequest
from app.services.join_flow import JoinFlowError
from app.services.sms import normalize_mobile
from app.services.company_meal_status import company_meal_status
from app.services.subsidy_charge import without_subsidy_charges
from app.services.vouchers import decorate_bonus_voucher_transactions

router = APIRouter(tags=["me"])
COMPANY_PROFILE_SELECT = "id,name,biz_reg_no,status,representative_name,business_type,business_item,address,contact_name,contact_email,contact_phone,tax_invoice_email,created_at"
# `sub_biz_no` (종사업장번호) arrives with migration 0084.
COMPANY_SUB_BIZ_SELECT = COMPANY_PROFILE_SELECT + ",sub_biz_no"
COMPANY_PROFILE_OPTIONAL_FIELDS = ("representative_name", "business_type", "business_item", "address", "contact_name", "tax_invoice_email")


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _company_profile(repo: JoinRepository, company_id: str) -> dict | None:
    try:
        try:
            rows = repo.client.rest_get(
                "companies", {"select": COMPANY_SUB_BIZ_SELECT, "id": f"eq.{company_id}", "limit": "1"})
        except SupabaseHttpError as exc:
            if "sub_biz_no" not in (exc.body or ""):
                raise
            rows = [{**row, "sub_biz_no": None} for row in repo.client.rest_get(
                "companies", {"select": COMPANY_PROFILE_SELECT, "id": f"eq.{company_id}", "limit": "1"})]
    except SupabaseHttpError as exc:
        if not any(field in exc.body for field in COMPANY_PROFILE_OPTIONAL_FIELDS) and "PGRST204" not in exc.body:
            raise
        rows = repo.client.rest_get(
            "companies",
            {"select": "id,name,biz_reg_no,status,contact_email,contact_phone,created_at", "id": f"eq.{company_id}", "limit": "1"},
        )
        rows = [{**row, **{field: None for field in COMPANY_PROFILE_OPTIONAL_FIELDS}} for row in rows]
    return rows[0] if rows else None


def _new_invite_code() -> str:
    return new_company_invite_code()


def _ensure_invite_code(repo: JoinRepository, company_id: str) -> str | None:
    codes = repo.client.rest_get(
        "company_invite_codes",
        {"select": "code", "company_id": f"eq.{company_id}", "is_active": "eq.true", "order": "created_at.desc", "limit": "1"},
    )
    if codes:
        return codes[0]["code"]
    for _ in range(5):
        code = _new_invite_code()
        try:
            repo.client.rest_post("company_invite_codes", {"company_id": company_id, "code": code, "is_active": True})
            return code
        except SupabaseHttpError as exc:
            if "duplicate" not in exc.body.lower() and "unique" not in exc.body.lower():
                raise
    return None


def _month_start_utc() -> datetime:
    now = datetime.now(timezone.utc)
    kst = timezone(timedelta(hours=9))
    local = now.astimezone(kst)
    return datetime(local.year, local.month, 1, tzinfo=kst).astimezone(timezone.utc)


HISTORY_DAYS = 400   # 내역 tab can move back about a year
HISTORY_LIMIT = 1000


def _history_since() -> str:
    return (datetime.now(timezone.utc) - timedelta(days=HISTORY_DAYS)).isoformat().replace("+00:00", "Z")


def my_share(row: dict) -> int:
    """What the user paid themselves for one meal row (the app shows only this).

    A company-subsidized voucher meal records the full price in ``amount``; the
    company part is settled on the web, so the user's part is ``employee_paid_amount``.
    Personal vouchers already record the user's own price (a bonus voucher is 0)."""
    if row.get("pay_type") == "subsidized":
        return abs(int(row.get("employee_paid_amount") or 0))
    return abs(int(row.get("amount") or 0))


def _voucher_month_usage(repo: JoinRepository, user_id: str) -> tuple[int, int]:
    month_start = _month_start_utc().isoformat().replace("+00:00", "Z")
    count = 0
    amount = 0
    offset = 0
    page_size = 1000
    while True:
        rows = repo.client.rest_get(
            "normal_meal_transactions",
            {
                "select": "amount",
                "user_id": f"eq.{user_id}",
                "pay_type": "eq.voucher",
                "kind": "eq.spend",
                "created_at": f"gte.{month_start}",
                "limit": str(page_size),
                "offset": str(offset),
            },
        )
        count += len(rows)
        amount += sum(abs(int(row.get("amount") or 0)) for row in rows)
        if len(rows) < page_size:
            return count, amount
        offset += page_size


def _employee_invite_offer(repo: JoinRepository, user_id: str) -> dict | None:
    """The company that registered this personal member's verified number, if any.

    Optional extra: a missing function (migration 0078 not applied) or any
    database error just means no offer."""
    try:
        offer = repo.client.rpc("employee_bulk_invite_offer", {"p_user_id": user_id})
    except SupabaseHttpError:
        return None
    if not isinstance(offer, dict) or not offer.get("invite_id") or not offer.get("company_name"):
        return None
    return {"invite_id": offer["invite_id"], "company_name": offer["company_name"],
            "display_name": offer.get("display_name"), "department": offer.get("department")}


def _today_start_utc() -> datetime:
    kst = timezone(timedelta(hours=9))
    local = datetime.now(timezone.utc).astimezone(kst)
    return datetime(local.year, local.month, local.day, tzinfo=kst).astimezone(timezone.utc)


def _employee_company(repo: JoinRepository, company_id: str | None, usage: dict) -> tuple[dict | None, dict | None]:
    """An employee's company name and whether the company allowance can be used now.

    Employees get the name only (business details stay with the company admin).
    A read failure never breaks /me: the home card then shows no status."""
    if not company_id:
        return None, None
    try:
        rows = repo.client.rest_get("companies", {"select": "id,name,status", "id": f"eq.{company_id}", "limit": "1"})
        if not rows:
            return None, None
        from app.routers.pay import _policy_from_row, daily_count_limit_of, meal_policy_row  # same as the payment path

        policy_row = meal_policy_row(repo, company_id)
        status = company_meal_status(
            count_today=int(usage.get("today_count") or 0),
            daily_count_limit=daily_count_limit_of(policy_row),
            policy=_policy_from_row(policy_row),
            now=datetime.now(timezone.utc),
            spent_today=int(usage.get("today_used") or 0),
            spent_month=int(usage.get("month_used") or 0),
            monthly_limit=int(usage.get("monthly_limit") or 0),
            company_active=rows[0].get("status") == "active",
        )
        return {"id": rows[0]["id"], "name": rows[0].get("name")}, status
    except (SupabaseHttpError, ValueError, TypeError, KeyError):
        return None, None


def _account_numbers(repo: JoinRepository, user_id: str, profile) -> dict:
    """Monthly limit and points: from the profile already read, else from the database."""
    limit, points = getattr(profile, "monthly_limit", None), getattr(profile, "point_balance", None)
    if isinstance(limit, int) and isinstance(points, int):
        return {"monthly_limit": limit, "point_balance": points}
    rows = repo.client.rest_get("app_users", {"select": "monthly_limit,point_balance", "id": f"eq.{user_id}", "limit": "1"})
    return rows[0] if rows else {}


def _employee_usage(repo: JoinRepository, user_id: str, profile=None) -> dict:
    all_rows = repo.client.rest_get(
        "normal_meal_transactions",
        {"select": "id,amount,employee_paid_amount,kind,tx_code,meal_window,product_name,merchant_id,voucher_id,created_at,pay_type,flags", "user_id": f"eq.{user_id}", "order": "created_at.desc"},
    )
    # A subsidy charged to the company at purchase (0080) is not something the employee ate or spent.
    all_rows = without_subsidy_charges(all_rows)
    # Meals paid with a personal voucher are the employee's own money: they are
    # listed, but never count toward the company balance or monthly limit.
    rows = [row for row in all_rows if row.get("pay_type") != "voucher"]
    held = repo.client.rest_get("vouchers", {
        "select": "id,company_id", "user_id": f"eq.{user_id}", "status": "eq.unused", "limit": "1000",
    })
    personal_voucher_balance = sum(1 for row in held if not row.get("company_id"))
    # Vouchers bought with the company's subsidy: the app caps "how many" on the QR with it.
    subsidized_voucher_balance = len(held) - personal_voucher_balance
    account = _account_numbers(repo, user_id, profile)
    monthly_limit = int(account.get("monthly_limit") or 200000)
    month_start = _month_start_utc()
    today_start = _today_start_utc()
    balance = sum(int(row.get("amount") or 0) for row in rows)
    month_used = 0
    today_used = 0
    today_count = 0   # company-ledger meals today (a cancelled one gives its turn back)
    recent_spends = []
    for row in rows:
        # A meal the restaurant cancelled gives its amount back (0079).
        if row.get("kind") not in ("spend", "cancel", "refund"):
            continue
        created_at = row.get("created_at")
        if created_at:
            created = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
            if created >= month_start:
                amount = abs(int(row.get("amount") or 0))
                month_used += amount if row.get("kind") == "spend" else -amount
                if created >= today_start:
                    today_used += amount if row.get("kind") == "spend" else -amount
                    if row.get("pay_type") == "ledger":
                        today_count += 1 if row.get("kind") == "spend" else -1
    month_used = max(month_used, 0)
    today_used = max(today_used, 0)
    today_count = max(today_count, 0)
    since = _history_since()
    history_spends = [row for row in all_rows
                      if row.get("kind") == "spend" and (row.get("created_at") or "") >= since][:HISTORY_LIMIT]
    recent_spends = history_spends[:3]
    merchant_ids = sorted({str(row.get("merchant_id")) for row in history_spends if row.get("merchant_id")})
    merchants = {}
    if merchant_ids:
        merchant_rows = repo.client.rest_get("merchants", {"select": "id,name", "id": f"in.({','.join(merchant_ids)})"})
        merchants = {row["id"]: row["name"] for row in merchant_rows}
    def history_item(row: dict) -> dict:
        item = {
            "id": row.get("id"),
            "amount": my_share(row),
            "kind": "voucher_use" if row.get("pay_type") in ("voucher", "subsidized") else row.get("kind"),
            "title": row.get("product_name") or row.get("meal_window") or "식대 사용",
            "merchant_name": merchants.get(row.get("merchant_id"), ""),
            "created_at": row.get("created_at"),
            "pay_source": "personal" if row.get("pay_type") == "voucher" else "company",
        }
        if row.get("voucher_id"):
            item["voucher_id"] = row.get("voucher_id")
        return item

    employee_history = [history_item(row) for row in history_spends]
    recent_transactions = [
        {
            "id": row.get("id"),
            "amount": my_share(row),
            "kind": row.get("kind"),
            "title": row.get("product_name") or row.get("meal_window") or "식대 사용",
            "merchant_name": merchants.get(row.get("merchant_id"), ""),
            "created_at": row.get("created_at"),
            "pay_source": "personal" if row.get("pay_type") == "voucher" else "company",
        }
        for row in recent_spends
    ]
    point_rows = repo.client.rest_get("point_transactions", {"select": "id,type,amount,balance_after,reason,related_voucher_id,related_order_id,created_at", "user_id": f"eq.{user_id}", "order": "created_at.desc", "limit": "50"})
    return {
        "balance": balance,
        "monthly_limit": monthly_limit,
        "remaining_limit": max(monthly_limit - month_used, 0),
        "month_used": month_used,
        "today_used": today_used,
        "today_count": today_count,
        "recent_transactions": recent_transactions,
        "voucher_balance": None,
        "personal_voucher_balance": personal_voucher_balance,
        "subsidized_voucher_balance": subsidized_voucher_balance,
        "voucher_use_history": employee_history,
        "voucher_month_used_count": 0,
        "voucher_month_used_amount": 0,
        "point_balance": int(account.get("point_balance") or 0),
        "point_transactions": point_rows,
    }


def _customer_usage(repo: JoinRepository, user_id: str) -> dict:
    voucher_balance = int(repo.client.rpc("voucher_balance", {"p_user_id": user_id}) or 0)
    voucher_rows = repo.client.rest_get(
        "normal_meal_transactions",
        {
            "select": "id,amount,kind,product_name,merchant_id,voucher_id,created_at,pay_type",
            "user_id": f"eq.{user_id}", "pay_type": "eq.voucher",
            "created_at": f"gte.{_history_since()}",
            "order": "created_at.desc", "limit": str(HISTORY_LIMIT),
        },
    )
    direct_rows = repo.client.rest_get(
        "payment_orders",
        {
            "select": "id,amount,product_name,merchant_name,approved_at,created_at,pay_type",
            "user_id": f"eq.{user_id}", "status": "eq.done", "pay_type": "eq.direct",
            "order": "approved_at.desc", "limit": "20",
        },
    )
    decorate_bonus_voucher_transactions(repo, voucher_rows)
    merchant_ids = sorted({str(row.get("merchant_id")) for row in voucher_rows if row.get("merchant_id")})
    merchants = {}
    if merchant_ids:
        merchant_rows = repo.client.rest_get("merchants", {"select": "id,name", "id": f"in.({','.join(merchant_ids)})"})
        merchants = {row["id"]: row["name"] for row in merchant_rows}
    voucher_month_used_count, voucher_month_used_amount = _voucher_month_usage(repo, user_id)
    voucher_history = [
        {
            "id": row.get("id"), "voucher_id": row.get("voucher_id"),
            "amount": my_share(row), "kind": "voucher_use",
            "is_bonus": row.get("is_bonus") is True,
            "title": row.get("product_name") or "식권 사용",
            "merchant_name": merchants.get(row.get("merchant_id"), ""),
            "created_at": row.get("created_at"),
        }
        for row in voucher_rows
    ]
    direct_history = [
        {
            "id": row.get("id"), "amount": int(row.get("amount") or 0),
            "kind": "payment", "title": row.get("product_name") or "상품 결제",
            "merchant_name": row.get("merchant_name") or "",
            "created_at": row.get("approved_at") or row.get("created_at"),
        }
        for row in direct_rows
    ]
    combined = sorted(voucher_history + direct_history, key=lambda row: row.get("created_at") or "", reverse=True)
    point_users = repo.client.rest_get(
        "app_users", {"select": "point_balance", "id": f"eq.{user_id}", "limit": "1"}
    )
    point_rows = repo.client.rest_get(
        "point_transactions",
        {"select": "id,type,amount,balance_after,reason,related_voucher_id,related_order_id,created_at",
         "user_id": f"eq.{user_id}", "order": "created_at.desc", "limit": "50"},
    )
    return {
        "balance": None, "monthly_limit": None, "remaining_limit": None, "month_used": None,
        "recent_transactions": combined[:3], "voucher_balance": voucher_balance,
        "voucher_use_history": voucher_history,
        "voucher_month_used_count": voucher_month_used_count,
        "voucher_month_used_amount": voucher_month_used_amount,
        "point_balance": int(point_users[0].get("point_balance") or 0) if point_users else 0,
        "point_transactions": point_rows,
    }


@router.patch("/me/company")
def update_company_profile(payload: CompanyBusinessProfileUpdateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        auth_user = repo.auth_user_from_token(token)
        profile = repo.get_profile(auth_user.id, email=auth_user.email)
        try:
            # A platform admin filling in the company's profile on its behalf.
            profile = acting_actor(repo, profile, action="company.update") or profile
        except JoinFlowError as exc:
            raise _error(403, "FORBIDDEN", exc.message) from exc
        if profile is None or profile.status != "active" or not profile.company_id or (
                profile.role != "company_admin" and not header_present()):
            raise _error(403, "FORBIDDEN", "회사관리자만 회사 정보를 수정할 수 있어요")
        values = payload.model_dump()
        try:
            rows = repo.client.rest_patch("companies", {"id": f"eq.{profile.company_id}"}, values)
        except SupabaseHttpError as exc:
            # Column from migration 0084 not there yet: the rest of the profile still saves.
            if "sub_biz_no" not in (exc.body or ""):
                raise
            if values.get("sub_biz_no"):
                raise _error(400, "MIGRATION_REQUIRED", "종사업장번호는 아직 저장할 수 없어요") from exc
            values.pop("sub_biz_no", None)
            rows = repo.client.rest_patch("companies", {"id": f"eq.{profile.company_id}"}, values)
        if not rows:
            raise _error(404, "COMPANY_NOT_FOUND", "회사 정보를 찾을 수 없어요")
        return {"ok": True, "data": {"company": _company_profile(repo, profile.company_id)}, "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if "representative_name" in exc.body or "tax_invoice_email" in exc.body or "PGRST204" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0033_company_business_profile.sql 적용 후 회사 정보를 저장할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "회사 정보를 저장하는 중 오류가 발생했어요") from exc


@router.patch("/me")
def update_admin_name(payload: ProfileNameUpdateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        auth_user = repo.auth_user_from_token(token)
        profile = repo.get_profile(auth_user.id, email=auth_user.email)
        if profile is None:
            raise _error(404, "PROFILE_NOT_FOUND", "프로필을 찾을 수 없어요")
        # The target id is always resolved from the bearer token, so users can
        # update their own display name only.
        if profile.role not in {"company_admin", "merchant_admin", "employee", "customer"}:
            raise _error(403, "FORBIDDEN", "이 계정은 이름을 수정할 수 없어요")
        rows = repo.client.rest_patch(
            "app_users",
            {"id": f"eq.{profile.id}"},
            {"display_name": payload.display_name},
        )
        if not rows:
            raise _error(404, "PROFILE_NOT_FOUND", "관리자 프로필을 찾을 수 없어요")
        return {"ok": True, "data": {"display_name": rows[0].get("display_name") or payload.display_name}, "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "관리자 이름을 저장하는 중 오류가 발생했어요") from exc


def _theme_column_missing(exc: SupabaseHttpError) -> bool:
    body = exc.body or ""
    return "admin_ui_theme" in body or "PGRST204" in body or "42703" in body


def _admin_theme(repo: JoinRepository, user_id: str) -> str:
    """Read the saved admin theme; before migration 0070 everyone gets the default."""
    try:
        rows = repo.client.rest_get(
            "app_users", {"select": "admin_ui_theme", "id": f"eq.{user_id}", "limit": "1"},
        )
    except SupabaseHttpError as exc:
        if _theme_column_missing(exc):
            return DEFAULT_ADMIN_THEME
        raise
    return normalize_admin_theme(rows[0].get("admin_ui_theme") if rows else None)


def _admin_phone(repo: JoinRepository, user_id: str) -> str | None:
    """The operator's recovery number; None before migration 0097 as well."""
    try:
        rows = repo.client.rest_get("app_users", {"select": "admin_phone", "id": f"eq.{user_id}", "limit": "1"})
    except SupabaseHttpError:
        return None
    return rows[0].get("admin_phone") if rows else None


@router.put("/me/admin-phone")
def update_admin_phone(payload: AdminPhoneUpdateRequest, token: str = Depends(bearer_token)):
    """An operator sets the mobile number that receives the password-reset code."""
    repo = JoinRepository()
    try:
        auth_user = repo.auth_user_from_token(token)
        profile = repo.get_profile(auth_user.id, email=auth_user.email)
        if profile is None or profile.role not in ADMIN_THEME_ROLES or profile.status != "active":
            raise _error(403, "FORBIDDEN", "관리자 계정만 설정할 수 있어요")
        mobile = normalize_mobile(payload.phone)
        if not mobile:
            raise _error(422, "INVALID_PHONE", "휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요")
        rows = repo.client.rest_patch("app_users", {"id": f"eq.{profile.id}"}, {"admin_phone": mobile})
        if not rows:
            raise _error(404, "PROFILE_NOT_FOUND", "관리자 프로필을 찾을 수 없어요")
        return {"ok": True, "data": {"admin_phone": rows[0].get("admin_phone") or mobile}, "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        body = exc.body or ""
        if "admin_phone" in body or "PGRST204" in body or "42703" in body:
            raise _error(409, "MIGRATION_REQUIRED", "휴대폰 번호 등록은 아직 준비 중이에요. 운영자에게 문의해 주세요") from exc
        raise _error(502, "SUPABASE_ERROR", "휴대폰 번호를 저장하는 중 오류가 발생했어요") from exc


@router.patch("/me/preferences")
def update_admin_preferences(payload: AdminPreferencesUpdateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        auth_user = repo.auth_user_from_token(token)
        profile = repo.get_profile(auth_user.id, email=auth_user.email)
        if profile is None:
            raise _error(404, "PROFILE_NOT_FOUND", "프로필을 찾을 수 없어요")
        # The target id always comes from the bearer token: own account only.
        if profile.role not in ADMIN_THEME_ROLES or profile.status != "active":
            raise _error(403, "FORBIDDEN", "관리자 계정만 화면 테마를 바꿀 수 있어요")
        rows = repo.client.rest_patch(
            "app_users", {"id": f"eq.{profile.id}"}, {"admin_ui_theme": payload.admin_theme},
        )
        if not rows:
            raise _error(404, "PROFILE_NOT_FOUND", "관리자 프로필을 찾을 수 없어요")
        return {"ok": True, "data": {"admin_theme": normalize_admin_theme(rows[0].get("admin_ui_theme"))}, "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        if _theme_column_missing(exc):
            raise _error(409, "MIGRATION_REQUIRED", "0070_admin_ui_theme.sql 적용 후 테마를 저장할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "화면 테마를 저장하는 중 오류가 발생했어요") from exc


WITHDRAWN_NAME = "탈퇴회원"


def _delete_login_identity(repo: JoinRepository, token: str, auth_user_id: str, phone: str | None) -> None:
    """Remove the sign-in identity; the anonymised profile stays for the ledger."""
    from app.services.firebase_auth import is_firebase_token, phone_firebase_uid
    if is_firebase_token(token):
        from firebase_admin import auth as firebase_auth
        from app.services.push_notifications import _firebase_app
        if phone:
            try:
                firebase_auth.delete_user(phone_firebase_uid(phone), app=_firebase_app())
            except Exception:  # already gone or not a phone user; the profile is withdrawn anyway
                pass
    else:
        repo.client.auth_admin_delete_user(auth_user_id)


@router.delete("/me")
def delete_my_account(token: str = Depends(bearer_token)):
    """In-app account deletion for buyers (App Store 5.1.1(v), Google Play).

    Personal data (name, phone, department, employee number, device tokens) is
    removed and the sign-in identity deleted. Payment and meal records stay,
    as tax and e-commerce law require, linked only to the anonymised profile.
    Unused vouchers and points are forfeited (the app warns before this call).
    """
    repo = JoinRepository()
    try:
        auth_user = repo.auth_user_from_token(token)
        profile = repo.get_profile(auth_user.id, email=auth_user.email)
        if profile is None:
            raise _error(404, "PROFILE_NOT_FOUND", "계정을 찾을 수 없어요")
        if profile.role not in {"customer", "employee"}:
            raise _error(403, "ADMIN_ACCOUNT_DELETION", "관리자 계정은 운영자에게 삭제를 요청해 주세요")
        if profile.status != "left":
            # Unpaid checkouts must not complete after withdrawal.
            repo.client.rest_patch("payment_orders", {
                "user_id": f"eq.{profile.id}", "status": "eq.ready",
                "provider_payment_key": "is.null", "point_reserved": "is.false",
            }, {"status": "canceled"})
            repo.client.rest_patch("app_users", {"id": f"eq.{profile.id}"}, {
                "display_name": WITHDRAWN_NAME, "phone": None, "phone_verified_at": None,
                "department": None, "employee_no": None, "status": "left",
            })
            repo.client.rest_delete("device_tokens", {"account_id": f"eq.{profile.id}"})
        _delete_login_identity(repo, token, auth_user.id, profile.phone)
        return {"ok": True, "data": {"deleted": True}, "error": None}
    except HTTPException:
        raise
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "회원 탈퇴를 처리하지 못했어요") from exc


@router.get("/me")
def me(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        auth_user = repo.auth_user_from_token(token)
        profile = repo.get_profile(auth_user.id, email=auth_user.email)
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "Supabase 처리 중 오류가 발생했어요") from exc

    if profile is None:
        return {
            "ok": True,
            "data": {
                "user_id": auth_user.id,
                "email": auth_user.email,
                "status": "no_profile",
            },
            "error": None,
        }

    invite_code = None
    company = None
    company_meal = None
    admin_theme = None
    admin_phone = None
    acting = None
    try:
        stand_in = acting_actor(repo, profile, action="me")
    except JoinFlowError as exc:
        raise _error(403, "FORBIDDEN", exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "사용자 정보를 불러오는 중 오류가 발생했어요") from exc
    usage = {"balance": None, "monthly_limit": None, "remaining_limit": None, "month_used": None,
             "recent_transactions": [], "voucher_balance": None, "voucher_use_history": [],
             "voucher_month_used_count": 0, "voucher_month_used_amount": 0}
    try:
        if profile.role == "company_admin" and profile.company_id:
            invite_code = _ensure_invite_code(repo, profile.company_id)
            company = _company_profile(repo, profile.company_id)
        if stand_in is not None:
            # The admin web shows the company's screens; `acting` tells it who is really logged in.
            company = _company_profile(repo, stand_in.company_id)
            invite_code = _ensure_invite_code(repo, stand_in.company_id)
            acting = {"company_id": stand_in.company_id, "company_name": (company or {}).get("name"),
                      "sections": ["company-info", "employees"]}
        if profile.role == "employee":
            usage = _employee_usage(repo, profile.id, profile)
            company, company_meal = _employee_company(repo, profile.company_id, usage)
        elif profile.role == "customer":
            usage = _customer_usage(repo, profile.id)
        if profile.role in ADMIN_THEME_ROLES:
            admin_theme = _admin_theme(repo, profile.id)
            admin_phone = _admin_phone(repo, profile.id)
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "사용자 정보를 불러오는 중 오류가 발생했어요") from exc
    employee_invite_offer = (
        _employee_invite_offer(repo, profile.id)
        if profile.role == "customer" and profile.status == "active" else None
    )

    return {
        "ok": True,
        "data": {
            "user_id": profile.id,
            "email": auth_user.email,
            "display_name": profile.display_name,
            "phone": profile.phone,
            "company_id": stand_in.company_id if stand_in is not None else profile.company_id,
            "merchant_id": profile.merchant_id,
            "group_id": profile.group_id,
            "role": profile.role,
            # Set only when a platform admin opened a company's screens (X-Acting-Company).
            "acting": acting,
            "account_type": "ledger" if profile.role == "employee" else ("voucher" if profile.role == "customer" else None),
            "status": profile.status,
            # Personal member whose verified number a company registered in bulk:
            # the app asks "OO 직원으로 전환할까요?" (POST /join/bulk-invite/respond).
            "employee_invite_offer": employee_invite_offer,
            "invite_code": invite_code,
            "company": company,
            # Ledger employees: can the company allowance be used right now, and if not why
            # (limits, weekend, meal hours). The app shows it on the home card.
            "company_meal": company_meal,
            "admin_theme": admin_theme,
            # Operators only: the number that receives the password-reset code (None = not registered).
            "admin_phone": admin_phone,
            "balance": usage["balance"],
            "monthly_limit": usage["monthly_limit"],
            "remaining_limit": usage["remaining_limit"],
            "month_used": usage["month_used"],
            "recent_transactions": usage["recent_transactions"],
            "voucher_balance": usage["voucher_balance"],
            # Employees: vouchers bought with their own money (pay choice in the QR tab).
            "personal_voucher_balance": usage.get("personal_voucher_balance"),
            "subsidized_voucher_balance": usage.get("subsidized_voucher_balance"),
            "voucher_use_history": usage["voucher_use_history"],
            "voucher_month_used_count": usage["voucher_month_used_count"],
            "voucher_month_used_amount": usage["voucher_month_used_amount"],
            "point_balance": usage.get("point_balance"),
            "point_transactions": usage.get("point_transactions", []),
        },
        "error": None,
    }
