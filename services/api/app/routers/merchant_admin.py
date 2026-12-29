from __future__ import annotations

import secrets
from datetime import date, datetime, time, timedelta, timezone
from io import BytesIO
from urllib.parse import quote
from uuid import UUID
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response

from app.auth import bearer_token
from app.services.invite_codes import new_company_invite_code
from app.config import get_settings
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.schemas import CompanyInviteSendRequest, LegacyVoucherClassifyRequest, MerchantCompanyContactEmailUpdateRequest, MerchantCompanyContactPhoneUpdateRequest, MerchantCompanyContractUpdateRequest, MerchantCompanyCreateAndLinkRequest, MerchantCompanyPrepurchaseChargeRequest, MerchantProductCreateRequest, MerchantProductUpdateRequest, MerchantProfileUpdateRequest, MerchantRefundRequest, SettlementCreateRequest, SettlementPaymentConfirmRequest
from app.services.join_flow import JoinErrorCode, JoinFlowError
from app.services.company_invites import send_company_invitation
from app.services.sms import normalize_mobile
from app.services.refunds import calculate_refund
from app.services.kiwoom_payment import KiwoomCancellationOutcomeUnknown, KiwoomPaymentError, cancel_payment
from app.services.payment_completion import payment_receipt_details, payment_receipt_links, payment_receipt_title
from app.services.subsidy_charge import charge_entry_at, company_charge as _subsidy_company_charge, is_subsidy_charge, purchase_entries, without_subsidy_charges
from app.services.vouchers import decorate_bonus_voucher_transactions

router = APIRouter(prefix="/admin/merchant", tags=["merchant-admin"])
KST = ZoneInfo("Asia/Seoul")


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _prepurchase_migration_required(exc: SupabaseHttpError) -> bool:
    body = exc.body or ""
    return "prepurchase_enabled" in body or "0062_merchant_company_prepurchase" in body or (
        ("PGRST202" in body or "Could not find the function" in body)
        and any(name in body for name in (
            "charge_merchant_company_prepurchase",
            "list_merchant_company_prepurchase_inventory",
            "list_merchant_company_prepurchase_charges",
        ))
    )


def _prepurchase_migration_error() -> HTTPException:
    return _error(
        400,
        "MIGRATION_REQUIRED",
        "0062_merchant_company_prepurchase.sql 적용 후 선구매 식권을 사용할 수 있어요",
    )


def _token() -> str:
    return secrets.token_urlsafe(32)


def _invite_code() -> str:
    return new_company_invite_code()


def _ensure_company_invite_code(repo: JoinRepository, company_id: str) -> str:
    rows = repo.client.rest_get(
        "company_invite_codes",
        {"select": "code", "company_id": f"eq.{company_id}", "is_active": "eq.true", "order": "created_at.desc", "limit": "1"},
    )
    if rows:
        return rows[0]["code"]
    for _ in range(5):
        code = _invite_code()
        try:
            repo.client.rest_post("company_invite_codes", {"company_id": company_id, "code": code, "is_active": True})
            return code
        except SupabaseHttpError as exc:
            if "duplicate" not in exc.body.lower() and "unique" not in exc.body.lower():
                raise
    raise _error(502, "INVITE_CODE_CREATE_FAILED", "초대코드를 생성하지 못했어요")


def _merchant_admin(repo: JoinRepository, token: str):
    auth = repo.auth_user_from_token(token)
    actor = repo.get_profile(auth.id, email=auth.email)
    if actor is None or actor.role != "merchant_admin" or actor.status != "active":
        raise JoinFlowError("FORBIDDEN", "식당관리자만 이용할 수 있어요")
    merchant_id = actor.merchant_id
    if not merchant_id:
        legacy = repo.client.rest_get("merchant_admins", {"select": "merchant_id", "user_id": f"eq.{actor.id}", "limit": "1"})
        merchant_id = legacy[0]["merchant_id"] if legacy else None
    if not merchant_id:
        raise JoinFlowError("MERCHANT_NOT_FOUND", "연결된 식당이 없어요")
    return actor, merchant_id


def _company_rows(repo: JoinRepository, ids: list[str]) -> list[dict]:
    if not ids:
        return []
    optional_fields = ("representative_name", "business_type", "business_item", "address", "contact_name", "tax_invoice_email")
    full = "id,name,biz_reg_no,status,representative_name,business_type,business_item,address,contact_name,contact_email,contact_phone,tax_invoice_email,created_at"
    try:
        try:
            return repo.client.rest_get("companies", {"select": full + ",sub_biz_no", "id": f"in.({','.join(ids)})"})
        except SupabaseHttpError as exc:
            if "sub_biz_no" not in (exc.body or ""):
                raise
            # Migration 0084 (종사업장번호) not applied yet.
            return [{**row, "sub_biz_no": None} for row in repo.client.rest_get(
                "companies", {"select": full, "id": f"in.({','.join(ids)})"})]
    except SupabaseHttpError as exc:
        if not any(field in exc.body for field in optional_fields) and "PGRST204" not in exc.body:
            raise
        rows = repo.client.rest_get("companies", {"select": "id,name,biz_reg_no,status,contact_email,contact_phone,created_at", "id": f"in.({','.join(ids)})"})
        return [{**row, **{field: None for field in optional_fields}} for row in rows]


def _merchant_name(repo: JoinRepository, merchant_id: str) -> str:
    rows = repo.client.rest_get(
        "merchants", {"select": "name", "id": f"eq.{merchant_id}", "limit": "1"}
    )
    return (rows[0].get("name") if rows else None) or "그린잇 식당"


def _deliver_company_invite(
    repo: JoinRepository,
    invite: dict,
    company_name: str,
    *,
    sender_name: str,
) -> dict:
    """Text the invitation link. The send columns keep their old names (email_*): they hold
    the state of the last delivery, which is an SMS now."""
    delivery = send_company_invitation(
        phone=invite.get("phone"),
        company_name=company_name,
        token=invite["token"],
        sender_name=sender_name,
    )
    values = {"email_send_status": delivery.status, "email_message_id": delivery.message_id,
              "email_error": delivery.error,
              "email_sent_at": datetime.now(timezone.utc).isoformat() if delivery.status == "sent" else None}
    updated = repo.client.rest_patch("invites", {"id": f"eq.{invite['id']}"}, values)
    return updated[0] if updated else {**invite, **values}


def _invite_phone(repo: JoinRepository, company_id: str, company: dict | None, typed: str | None) -> str:
    """The mobile the invitation goes to: the number typed now (saved as the company contact), else the one on file."""
    if typed and typed.strip():
        mobile = normalize_mobile(typed)
        if not mobile:
            raise _error(422, "INVALID_PHONE", "휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요")
        if normalize_mobile((company or {}).get("contact_phone")) != mobile:
            repo.client.rest_patch("companies", {"id": f"eq.{company_id}"}, {"contact_phone": mobile})
        return mobile
    mobile = normalize_mobile((company or {}).get("contact_phone"))
    if not mobile:
        raise _error(409, "INVITE_PHONE_MISSING", "담당자 휴대폰 번호가 없어 초대 문자를 보낼 수 없어요. 번호를 입력해 주세요")
    return mobile


def _upsert_link(repo: JoinRepository, merchant_id: str, company_id: str, actor_id: str) -> dict:
    existing = repo.client.rest_get(
        "merchant_companies",
        {"select": "*", "merchant_id": f"eq.{merchant_id}", "company_id": f"eq.{company_id}", "limit": "1"},
    )
    if existing:
        return repo.client.rest_patch("merchant_companies", {"id": f"eq.{existing[0]['id']}"}, {"status": "active"})[0]
    link = repo.client.rest_post("merchant_companies", {
        "merchant_id": merchant_id,
        "company_id": company_id,
        "status": "active",
        "created_by": actor_id,
    })[0]
    # Maintain the legacy relation for existing settlement/payment code.
    legacy = repo.client.rest_get(
        "company_merchants",
        {"select": "company_id,merchant_id", "company_id": f"eq.{company_id}", "merchant_id": f"eq.{merchant_id}", "limit": "1"},
    )
    if not legacy:
        repo.client.rest_post("company_merchants", {"company_id": company_id, "merchant_id": merchant_id, "is_active": True})
    return link


def _parse_date(value: str | None, fallback: date) -> date:
    if not value:
        return fallback
    try:
        return date.fromisoformat(value[:10])
    except (TypeError, ValueError) as exc:
        raise _error(400, "INVALID_DATE", "날짜는 YYYY-MM-DD 형식이어야 해요") from exc


def _month_range(today: date | None = None) -> tuple[date, date]:
    today = today or date.today()
    start = today.replace(day=1)
    next_month = date(today.year + (1 if today.month == 12 else 0), 1 if today.month == 12 else today.month + 1, 1)
    return start, next_month - timedelta(days=1)


def _iso_bounds(from_: str | None, to: str | None) -> tuple[str, str, date, date]:
    default_from, default_to = _month_range(datetime.now(KST).date())
    from_date = _parse_date(from_, default_from)
    to_date = _parse_date(to, default_to)
    if from_date > to_date:
        raise _error(400, "INVALID_DATE_RANGE", "시작일은 종료일보다 늦을 수 없어요")
    start = datetime.combine(from_date, time.min, tzinfo=KST).astimezone(timezone.utc)
    end = datetime.combine(to_date + timedelta(days=1), time.min, tzinfo=KST).astimezone(timezone.utc)
    return start.isoformat(), end.isoformat(), from_date, to_date


def _paged_get(repo: JoinRepository, table: str, params: dict[str, str], page_size: int = 1000) -> list[dict]:
    """Read every row rather than silently accepting PostgREST's project row cap."""
    rows: list[dict] = []
    offset = 0
    while True:
        page = repo.client.rest_get(table, {**params, "limit": str(page_size), "offset": str(offset)})
        rows.extend(page)
        if len(page) < page_size:
            return rows
        offset += page_size


LINK_SELECT = "id,merchant_id,company_id,status,settlement_cycle,settlement_day,unit_price,subsidy_enabled,company_subsidy_amount,restaurant_subsidy_amount,tax_type,prepurchase_enabled,created_at"


def _company_links(repo: JoinRepository, params: dict) -> list[dict]:
    """merchant_companies rows with `ended_at` (migration 0085) when the column exists."""
    try:
        return repo.client.rest_get("merchant_companies", {"select": LINK_SELECT + ",ended_at", **params})
    except SupabaseHttpError as exc:
        if "ended_at" not in (exc.body or ""):
            raise
        return [{**row, "ended_at": None} for row in repo.client.rest_get("merchant_companies", {"select": LINK_SELECT, **params})]


def _require_company_link(repo: JoinRepository, merchant_id: str, company_id: str, *, allow_ended: bool = False) -> dict:
    """The restaurant's link to this company. A paused or ended contract can still be
    read (`allow_ended`: past meals, settlements, exports) but not changed."""
    links = _company_links(repo, {"merchant_id": f"eq.{merchant_id}", "company_id": f"eq.{company_id}", "limit": "1"})
    if not links:
        raise JoinFlowError(JoinErrorCode.FORBIDDEN, "연결된 장부업체가 아니에요")
    if links[0].get("status") != "active" and not allow_ended:
        raise JoinFlowError(JoinErrorCode.FORBIDDEN, "계약이 해지됐거나 일시중지된 업체예요")
    return links[0]


def _set_legacy_link(repo: JoinRepository, merchant_id: str, company_id: str, active: bool) -> None:
    repo.client.rest_patch("company_merchants", {
        "company_id": f"eq.{company_id}", "merchant_id": f"eq.{merchant_id}"}, {"is_active": active})


# What stops a company from being deleted, in the order shown to the restaurant.
_COMPANY_RECORD_CHECKS = (
    ("직원 계정", "app_users"), ("식사 기록", "meal_transactions"), ("정산서", "settlements"),
    ("식권", "vouchers"), ("결제 주문", "payment_orders"), ("선구매 내역", "merchant_company_prepurchase_batches"),
    ("등록 대기 직원", "employee_bulk_invites"),
)


def _company_records(repo: JoinRepository, company_id: str) -> list[str]:
    found = []
    for label, table in _COMPANY_RECORD_CHECKS:
        if repo.client.rest_get(table, {"select": "company_id", "company_id": f"eq.{company_id}", "limit": "1"}):
            found.append(label)
    return found


def _company_name(repo: JoinRepository, company_id: str) -> str:
    rows = repo.client.rest_get("companies", {"select": "name", "id": f"eq.{company_id}", "limit": "1"})
    return rows[0]["name"] if rows else company_id


def _contract_from_link(link: dict | None) -> dict | None:
    if not link:
        return None
    cycle = link.get("settlement_cycle")
    day = link.get("settlement_day")
    unit_price = link.get("unit_price")
    if not cycle and unit_price is None:
        return None
    return {
        "settlement_cycle": cycle or "month_end",
        "settlement_day": day,
        "unit_price": unit_price,
        "subsidy_enabled": bool(link.get("subsidy_enabled")),
        "company_subsidy_amount": int(link.get("company_subsidy_amount") or 0),
        "restaurant_subsidy_amount": int(link.get("restaurant_subsidy_amount") or 0),
        "tax_type": link.get("tax_type") or "unclassified",
        "prepurchase_enabled": bool(link.get("prepurchase_enabled")),
        "cycle_label": "월말" if (cycle or "month_end") == "month_end" else f"매월 {day}일",
    }


def _contract_label(link: dict | None) -> str:
    contract = _contract_from_link(link)
    if not contract:
        return "미설정"
    price = contract.get("unit_price")
    price_text = f" · 단가 {int(price):,}원" if price is not None else ""
    return f"{contract['cycle_label']}{price_text}"


def _next_settlement_date_for_contract(link: dict | None) -> str:
    today = date.today()
    contract = _contract_from_link(link)
    if not contract or contract["settlement_cycle"] == "month_end":
        _, last = _month_range(today)
        return last.isoformat()
    day = min(int(contract.get("settlement_day") or 1), 31)
    last_this_month = _month_range(today)[1].day
    candidate = date(today.year, today.month, min(day, last_this_month))
    if candidate < today:
        next_month = date(today.year + (1 if today.month == 12 else 0), 1 if today.month == 12 else today.month + 1, 1)
        last_next_month = _month_range(next_month)[1].day
        candidate = date(next_month.year, next_month.month, min(day, last_next_month))
    return candidate.isoformat()


def _tx_amount(row: dict) -> int:
    amount = int((
        row.get("settlement_total_amount")
        if row.get("is_demo") and row.get("settlement_total_amount") is not None
        else (row.get("amount") or row.get("product_price") or 0)
    ) or 0)
    if row.get("kind") in {"spend", "refund", "cancel"}:
        return abs(amount) if row.get("kind") == "spend" else -abs(amount)
    return amount


def _kst_iso(value: object) -> str:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(KST).isoformat()
    except (TypeError, ValueError):
        return str(value or "")


def _load_vendor_transactions(repo: JoinRepository, merchant_id: str, company_id: str, from_: str | None, to: str | None, q: str | None = None) -> tuple[list[dict], date, date]:
    from_iso, to_iso, from_date, to_date = _iso_bounds(from_, to)
    rows = _paged_get(
        repo,
        "meal_transactions",
        {
            "select": "id,user_id,company_id,merchant_id,amount,kind,tx_code,meal_window,flags,is_demo,product_name,product_price,pay_type,company_subsidy_amount,restaurant_subsidy_amount,employee_paid_amount,settlement_total_amount,created_at",
            "merchant_id": f"eq.{merchant_id}",
            "company_id": f"eq.{company_id}",
            "pay_type": "in.(ledger,subsidized)",
            "and": f"(created_at.gte.{from_iso},created_at.lt.{to_iso})",
            "order": "created_at.desc",
        },
    )
    user_ids = sorted({row["user_id"] for row in rows if row.get("user_id")})
    users = {}
    if user_ids:
        user_rows = repo.client.rest_get("app_users", {"select": "id,display_name,employee_no,department,group_id", "id": f"in.({','.join(user_ids)})"})
        users = {row["id"]: row for row in user_rows}
    group_ids = sorted({str(row["group_id"]) for row in users.values() if row.get("group_id")})
    groups = {}
    if group_ids:
        group_rows = repo.client.rest_get("employee_groups", {"select": "id,name", "id": f"in.({','.join(group_ids)})"})
        groups = {row["id"]: row.get("name") for row in group_rows}
    query = (q or "").strip().lower()
    items = []
    for row in rows:
        user = users.get(row.get("user_id"), {})
        employee_name = user.get("display_name") or "직원"
        employee_no = user.get("employee_no") or str(row.get("user_id") or "")[:8]
        department = user.get("department") or groups.get(user.get("group_id")) or "-"
        if query and query not in f"{department} {employee_name} {employee_no}".lower():
            continue
        amount = _tx_amount(row)
        if row.get("pay_type") == "subsidized":
            # What the company is billed: 0 for a meal whose subsidy was charged at purchase (0080).
            company_charge = _subsidy_company_charge(row)
            amount = company_charge if row.get("kind") == "spend" else -company_charge
        items.append({
            **row,
            "created_at": _kst_iso(row.get("created_at")),
            "amount": amount,
            "employee_name": employee_name,
            "employee_no": employee_no,
            "department": department,
            "menu": row.get("product_name") or row.get("meal_window") or "식대 사용",
            "pay_type": "보조금" if row.get("pay_type") == "subsidized" else ("식권" if row.get("pay_type") == "voucher" else "장부"),
            "status": "refund" if row.get("kind") in {"refund", "cancel"} else "paid",
        })
    return items, from_date, to_date


def _group_days(items: list[dict]) -> list[dict]:
    grouped: dict[str, list[dict]] = {}
    for item in items:
        key = str(item.get("created_at", ""))[:10]
        grouped.setdefault(key, []).append(item)
    days = []
    for key in sorted(grouped.keys(), reverse=True):
        group_items = grouped[key]
        days.append({
            "date": key,
            "subtotal": sum(int(item.get("amount") or 0) for item in group_items),
            "count": len(group_items),
            "items": group_items,
        })
    return days


def _next_settlement_date() -> str:
    _, last = _month_range()
    return last.isoformat()


def _settlement_status(row: dict) -> str:
    if row.get("status") == "paid":
        return "입금완료"
    if row.get("period_to"):
        try:
            due = date.fromisoformat(str(row["period_to"])[:10]) + timedelta(days=10)
        except ValueError:
            due = datetime.now(KST).date()
    else:
        period = row.get("period_ym", "")
        try:
            y, m = [int(part) for part in period.split("-")[:2]]
            due = date(y + (1 if m == 12 else 0), 1 if m == 12 else m + 1, 10)
        except Exception:
            due = datetime.now(KST).date()
    return "연체" if datetime.now(KST).date() > due else "입금대기"


def _ensure_settlements(repo: JoinRepository, merchant_id: str, company_id: str) -> list[dict]:
    tx_rows = repo.client.rest_get(
        "normal_meal_transactions",
        {
            "select": "id,amount,kind,pay_type,company_subsidy_amount,settlement_total_amount,created_at",
            "merchant_id": f"eq.{merchant_id}",
            "company_id": f"eq.{company_id}",
            "pay_type": "in.(ledger,subsidized)",
            "kind": "in.(spend,refund)",
            "limit": "2000",
        },
    )
    aggregates: dict[str, dict[str, int]] = {}
    for row in tx_rows:
        ym = str(row.get("created_at", ""))[:7]
        if not ym:
            continue
        bucket = aggregates.setdefault(ym, {"tx_count": 0, "total_amount": 0})
        bucket["tx_count"] += 1
        charge = _subsidy_company_charge(row) if row.get("pay_type") == "subsidized" else _tx_amount(row)
        bucket["total_amount"] += -charge if row.get("kind") in {"refund", "cancel"} else charge
    existing = repo.client.rest_get(
        "normal_settlements",
        {"select": "id,company_id,merchant_id,period_ym,period_from,period_to,tx_count,total_amount,status,paid_at", "merchant_id": f"eq.{merchant_id}", "company_id": f"eq.{company_id}", "order": "period_from.desc,period_ym.desc"},
    )
    existing_by_period = {row["period_ym"]: row for row in existing}
    for ym, summary in aggregates.items():
        if ym in existing_by_period:
            row = existing_by_period[ym]
            if row.get("status") != "paid" and (row.get("tx_count") != summary["tx_count"] or row.get("total_amount") != summary["total_amount"]):
                repo.client.rest_patch("settlements", {"id": f"eq.{row['id']}"}, {"tx_count": summary["tx_count"], "total_amount": summary["total_amount"]})
        else:
            period_from, period_to = _settlement_period_bounds(ym)
            repo.client.rest_post("settlements", {"company_id": company_id, "merchant_id": merchant_id, "period_ym": ym, "period_from": period_from, "period_to": period_to, "tx_count": summary["tx_count"], "total_amount": summary["total_amount"], "status": "confirmed"})
    return repo.client.rest_get(
        "normal_settlements",
        {"select": "id,company_id,merchant_id,period_ym,period_from,period_to,tx_count,total_amount,status,paid_at", "merchant_id": f"eq.{merchant_id}", "company_id": f"eq.{company_id}", "order": "period_from.desc,period_ym.desc"},
    )


def _settlement_period_bounds(period_ym: str) -> tuple[str, str]:
    y, m = [int(part) for part in period_ym.split("-")[:2]]
    first = date(y, m, 1)
    next_month = date(y + (1 if m == 12 else 0), 1 if m == 12 else m + 1, 1)
    last = next_month - timedelta(days=1)
    return first.isoformat(), last.isoformat()


def _xlsx_bytes(rows: list[list[str]]) -> bytes:
    def esc(value: object) -> str:
        return str(value).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    sheet_rows = []
    for r_idx, row in enumerate(rows, start=1):
        cells = []
        for c_idx, value in enumerate(row):
            col = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[c_idx]
            cells.append(f'<c r="{col}{r_idx}" t="inlineStr"><is><t>{esc(value)}</t></is></c>')
        sheet_rows.append(f'<row r="{r_idx}">{"".join(cells)}</row>')
    out = BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
        zf.writestr("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        zf.writestr("xl/workbook.xml", '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="거래내역" sheetId="1" r:id="rId1"/></sheets></workbook>')
        zf.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        zf.writestr("xl/worksheets/sheet1.xml", f'<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{"".join(sheet_rows)}</sheetData></worksheet>')
    return out.getvalue()


def _pdf_bytes(lines: list[str]) -> bytes:
    # Pure-Python renderer with the bundled Korean font (no OS Pango/Cairo).
    from app.services.pdf_render import render_line_document

    return render_line_document(lines)


def _safe_filename(value: str) -> str:
    return "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in value).strip("_") or "vendor"


@router.get("/qr")
def merchant_qr(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    supplier_fields = ("representative_name", "business_type", "business_item", "tax_invoice_email")
    deposit_fields = ("bank_name", "account_number", "account_holder")
    base_select = "id,name,biz_reg_no,address,owner_phone,category,avg_price,qr_token,status"
    supplier_select = f"id,name,biz_reg_no,{','.join(supplier_fields)},address,owner_phone,category,avg_price,qr_token,status"
    try:
        _, merchant_id = _merchant_admin(repo, token)
        try:
            rows = repo.client.rest_get(
                "merchants",
                {"select": f"{supplier_select},{','.join(deposit_fields)}", "id": f"eq.{merchant_id}", "limit": "1"},
            )
            migration_required = False
        except SupabaseHttpError as exc:
            optional_fields = (*supplier_fields, *deposit_fields)
            if "PGRST204" not in exc.body and not any(field in exc.body for field in optional_fields):
                raise
            # A deployment may have the older supplier-profile migration but not 0050.
            # Retry without deposit columns so existing profile data remains visible.
            try:
                rows = repo.client.rest_get(
                    "merchants",
                    {"select": supplier_select, "id": f"eq.{merchant_id}", "limit": "1"},
                )
                rows = [{**row, **{field: None for field in deposit_fields}} for row in rows]
            except SupabaseHttpError as legacy_exc:
                if "PGRST204" not in legacy_exc.body and not any(field in legacy_exc.body for field in supplier_fields):
                    raise
                rows = repo.client.rest_get(
                    "merchants",
                    {"select": base_select, "id": f"eq.{merchant_id}", "limit": "1"},
                )
                rows = [{**row, **{field: None for field in optional_fields}} for row in rows]
            migration_required = True
        if not rows:
            raise _error(404, "MERCHANT_NOT_FOUND", "식당 정보를 찾을 수 없어요")
        merchant = rows[0]
        return {"ok": True, "data": {"merchant": merchant, "qr_token": merchant.get("qr_token"), "migration_required": migration_required}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "매장 QR 정보를 불러오는 중 오류가 발생했어요") from exc


@router.patch("/profile")
def update_merchant_profile(payload: MerchantProfileUpdateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        values = payload.model_dump(exclude_unset=True)
        rows = repo.client.rest_patch(
            "merchants", {"id": f"eq.{merchant_id}"}, values
        )
        if not rows:
            raise _error(404, "MERCHANT_NOT_FOUND", "식당 정보를 찾을 수 없어요")
        return {"ok": True, "data": rows[0], "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        supplier_fields = ("representative_name", "business_type", "business_item", "tax_invoice_email")
        deposit_fields = ("bank_name", "account_number", "account_holder")
        requested_fields = payload.model_fields_set
        if any(field in exc.body for field in deposit_fields) or (
            "PGRST204" in exc.body and any(field in requested_fields for field in deposit_fields)
        ):
            raise _error(400, "MIGRATION_REQUIRED", "0050_merchant_deposit_information.sql 적용 후 입금 정보를 저장할 수 있어요") from exc
        if "PGRST204" in exc.body or any(field in exc.body for field in supplier_fields):
            raise _error(400, "MIGRATION_REQUIRED", "0034_merchant_supplier_profile.sql 적용 후 공급자 정보를 저장할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "공급자 정보를 저장하는 중 오류가 발생했어요") from exc


@router.get("/products")
def list_merchant_products(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        rows = repo.client.rest_get("merchant_products", {
            "select": "id,merchant_id,name,price,category,image_url,is_active,sort_order,tax_type,created_at,updated_at",
            "merchant_id": f"eq.{merchant_id}", "order": "sort_order.asc,created_at.asc",
        })
        return {"ok": True, "data": {"items": rows}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "상품을 불러오지 못했어요") from exc


@router.post("/products", status_code=201)
def create_merchant_product(payload: MerchantProductCreateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        values = {**payload.model_dump(mode="json"), "merchant_id": merchant_id}
        rows = repo.client.rest_post("merchant_products", values)
        if not rows:
            raise _error(409, "MERCHANT_PRODUCT_CREATE_CONFLICT", "상품이 저장되지 않았어요. 다시 확인해 주세요")
        row = rows[0]
        return {"ok": True, "data": row, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "상품을 저장하지 못했어요") from exc


@router.patch("/products/{product_id}")
def update_merchant_product(product_id: UUID, payload: MerchantProductUpdateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        product_key = str(product_id)
        rows = repo.client.rest_get("merchant_products", {
            "select": "id", "id": f"eq.{product_key}", "merchant_id": f"eq.{merchant_id}", "limit": "1",
        })
        if not rows:
            raise _error(404, "MERCHANT_PRODUCT_NOT_FOUND", "상품을 찾을 수 없어요")
        values = payload.model_dump(exclude_unset=True, mode="json")
        values["updated_at"] = datetime.now(timezone.utc).isoformat()
        updated = repo.client.rest_patch("merchant_products", {
            "id": f"eq.{product_key}", "merchant_id": f"eq.{merchant_id}",
        }, values)
        if not updated:
            raise _error(409, "MERCHANT_PRODUCT_UPDATE_CONFLICT", "상품이 동시에 변경되었거나 삭제됐어요")
        return {"ok": True, "data": updated[0], "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "상품을 수정하지 못했어요") from exc


@router.get("/legacy-tax-reviews")
def list_legacy_tax_reviews(
    limit: int = Query(default=50, ge=1, le=50),
    offset: int = Query(default=0, ge=0, le=1000000),
    token: str = Depends(bearer_token),
):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        data = repo.client.rpc("list_legacy_tax_reviews", {
            "p_merchant_id": merchant_id, "p_limit": limit, "p_offset": offset,
        })
        fallback = {"items": [], "total": 0, "has_more": False, "limit": limit, "offset": offset}
        return {"ok": True, "data": data if isinstance(data, dict) else fallback, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "TAX_REVIEW_LOAD_FAILED", "기존 결제 검토 목록을 불러오지 못했어요") from exc


@router.get("/legacy-vouchers")
def list_active_legacy_vouchers(
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=1000000),
    token: str = Depends(bearer_token),
):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        data = repo.client.rpc("list_active_legacy_vouchers", {
            "p_merchant_id": merchant_id, "p_limit": limit, "p_offset": offset,
        })
        fallback = {"items": [], "limit": limit, "offset": offset}
        return {"ok": True, "data": data if isinstance(data, dict) else fallback, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "LEGACY_VOUCHER_LOAD_FAILED", "기존 식권 검토 목록을 불러오지 못했어요") from exc


@router.post("/legacy-vouchers/{voucher_id}/classify")
def classify_active_legacy_voucher(
    voucher_id: UUID,
    payload: LegacyVoucherClassifyRequest,
    token: str = Depends(bearer_token),
):
    repo = JoinRepository()
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        result = repo.client.rpc("classify_legacy_voucher", {
            "p_voucher_id": str(voucher_id), "p_merchant_id": merchant_id,
            "p_actor_id": actor.id, "p_tax_type": payload.tax_type,
            "p_reason": payload.reason,
        })
        return {"ok": True, "data": result, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        errors = {
            "VOUCHER_NOT_FOUND": (404, "VOUCHER_NOT_FOUND", "검토할 식권을 찾을 수 없어요"),
            "VOUCHER_NOT_CLASSIFIABLE": (409, "VOUCHER_NOT_CLASSIFIABLE", "이미 사용되었거나 다른 과세 유형으로 분류된 식권이에요"),
            "INVALID_TAX_CLASSIFICATION": (422, "INVALID_TAX_CLASSIFICATION", "과세 유형과 3자 이상의 사유를 확인해 주세요"),
        }
        for marker, detail in errors.items():
            if marker in exc.body:
                raise _error(*detail) from exc
        raise _error(502, "LEGACY_VOUCHER_CLASSIFY_FAILED", "기존 식권을 분류하지 못했어요") from exc


@router.get("/companies")
def list_companies(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        links = _company_links(repo, {"merchant_id": f"eq.{merchant_id}", "order": "created_at.desc"})
        company_ids = [link["company_id"] for link in links]
        companies = {row["id"]: row for row in _company_rows(repo, company_ids)}
        invites_by_company = {}
        if company_ids:
            invite_rows = repo.client.rest_get(
                "invites",
                {
                    "select": "id,token,company_id,phone,email,status,email_send_status,email_sent_at,email_error,expires_at,accepted_at,created_at",
                    "company_id": f"in.({','.join(company_ids)})",
                    "role": "eq.company_admin",
                    "order": "created_at.desc",
                },
            )
            for invite in invite_rows:
                invites_by_company.setdefault(invite["company_id"], invite)
        items = [{**link, "company": companies.get(link["company_id"]), "invite": invites_by_company.get(link["company_id"]), "contract": _contract_from_link(link), "contract_label": _contract_label(link)} for link in links]
        return {"ok": True, "data": {"items": items}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if _prepurchase_migration_required(exc):
            raise _prepurchase_migration_error() from exc
        if "PGRST205" in exc.body or "settlement_cycle" in exc.body or "unit_price" in exc.body or "PGRST204" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0008_mealledger_v23.sql, 0010_merchant_company_contract.sql 적용 후 장부업체를 관리할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "장부업체 목록을 불러오는 중 오류가 발생했어요") from exc


@router.post("/companies/create-and-link")
def create_and_link_company(payload: MerchantCompanyCreateAndLinkRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        mobile = normalize_mobile(payload.contact_phone or payload.owner_phone)
        if not mobile:
            raise _error(422, "INVITE_PHONE_REQUIRED", "초대 문자를 받을 담당자 휴대폰 번호(010…)를 입력해 주세요")
        company = repo.client.rest_post("companies", {
            "name": payload.name.strip(),
            "status": "invited",
            "contact_email": payload.contact_email.strip().lower(),
            "contact_phone": mobile,
        })[0]
        invite_code = _ensure_company_invite_code(repo, company["id"])
        link = _upsert_link(repo, merchant_id, company["id"], actor.id)
        invite = repo.client.rest_post("invites", {
            "token": _token(),
            "role": "company_admin",
            "company_id": company["id"],
            "phone": mobile,
            "email": company["contact_email"],
            "invited_by": actor.id,
            "expires_at": (datetime.now(timezone.utc) + timedelta(days=7)).isoformat(),
        })[0]
        invite = _deliver_company_invite(
            repo,
            invite,
            company["name"],
            sender_name=_merchant_name(repo, merchant_id),
        )
        return {"ok": True, "data": {"company": {**company, "invite_code": invite_code}, "link": link, "invite": invite}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if "PGRST205" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0008_mealledger_v23.sql 적용 후 장부업체를 만들 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "장부업체 생성 중 오류가 발생했어요") from exc


@router.post("/companies/{company_id}/invite/resend")
def resend_company_invite(company_id: str, payload: CompanyInviteSendRequest | None = None, token: str = Depends(bearer_token)):
    """Text the invitation (again). `phone` in the body corrects the contact's mobile first."""
    repo = JoinRepository()
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id)
        rows = repo.client.rest_get("invites", {"select": "*", "company_id": f"eq.{company_id}",
            "role": "eq.company_admin", "order": "created_at.desc", "limit": "1"})
        company = (_company_rows(repo, [company_id]) or [None])[0]
        if not rows:
            # A company registered without an invitation (e.g. loaded before opening):
            # this is its first invitation. The e-mail is optional: without one the
            # invited person types their own login e-mail on the sign-up page.
            if not company:
                raise _error(404, "COMPANY_NOT_FOUND", "업체를 찾을 수 없어요")
            email = (company.get("contact_email") or "").strip().lower() or None
            mobile = _invite_phone(repo, company_id, company, payload.phone if payload else None)
            created = repo.client.rest_post("invites", {
                "token": _token(), "role": "company_admin", "company_id": company_id,
                "phone": mobile, "email": email, "invited_by": actor.id,
                "expires_at": (datetime.now(timezone.utc) + timedelta(days=7)).isoformat(),
            })[0]
            delivered = _deliver_company_invite(
                repo, created, company["name"],
                sender_name=_merchant_name(repo, merchant_id),
            )
            return {"ok": True, "data": {"invite": delivered, "created": True}, "error": None}
        invite = rows[0]
        if invite.get("status") != "pending":
            raise _error(409, "INVITE_ALREADY_ACCEPTED", "이미 수락된 초대는 재전송할 수 없어요")
        try:
            expires_at = datetime.fromisoformat(str(invite["expires_at"]).replace("Z", "+00:00"))
        except (TypeError, ValueError) as exc:
            raise _error(409, "INVITE_EXPIRED", "만료된 초대는 재전송할 수 없어요") from exc
        if expires_at <= datetime.now(timezone.utc):
            repo.client.rest_patch("invites", {"id": f"eq.{invite['id']}"}, {"status": "expired"})
            raise _error(409, "INVITE_EXPIRED", "만료된 초대는 재전송할 수 없어요")
        mobile = _invite_phone(repo, company_id, company, payload.phone if payload else None)
        if invite.get("phone") != mobile:
            invite = (repo.client.rest_patch("invites", {"id": f"eq.{invite['id']}"}, {"phone": mobile}) or [{**invite, "phone": mobile}])[0]
        delivered = _deliver_company_invite(
            repo,
            invite,
            _company_name(repo, company_id),
            sender_name=_merchant_name(repo, merchant_id),
        )
        return {"ok": True, "data": {"invite": delivered}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "초대 문자를 보내는 중 오류가 발생했어요") from exc


@router.patch("/companies/{company_id}/contact-email")
def update_company_contact_email(company_id: str, payload: MerchantCompanyContactEmailUpdateRequest, token: str = Depends(bearer_token)):
    """Correct the company contact e-mail after the company was added.

    Before the company admin joins, the invitation follows the address: the old
    pending invitation is closed and a fresh one goes to the new e-mail, so a
    mistyped address never needs a second company. After the admin has joined
    only the contact e-mail on file changes; their login account stays as it is."""
    repo = JoinRepository()
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id)
        company = (_company_rows(repo, [company_id]) or [None])[0]
        if not company:
            raise _error(404, "COMPANY_NOT_FOUND", "업체를 찾을 수 없어요")
        email = payload.contact_email.strip().lower()
        current = (company.get("contact_email") or "").strip().lower()
        invites = repo.client.rest_get("invites", {"select": "*", "company_id": f"eq.{company_id}",
            "role": "eq.company_admin", "order": "created_at.desc"})
        joined = any(row.get("status") in ("accepted", "claimed") for row in invites)
        if email == current:
            raise _error(409, "CONTACT_EMAIL_UNCHANGED", "지금 담당자 이메일과 같아요")
        repo.client.rest_patch("companies", {"id": f"eq.{company_id}"}, {"contact_email": email})
        company = {**company, "contact_email": email}
        if joined:
            return {"ok": True, "data": {"company": company, "invite": None, "invite_reissued": False}, "error": None}
        for row in invites:
            if row.get("status") == "pending":
                repo.client.rest_patch("invites", {"id": f"eq.{row['id']}"}, {"status": "expired"})
        created = repo.client.rest_post("invites", {
            "token": _token(), "role": "company_admin", "company_id": company_id,
            "phone": normalize_mobile(company.get("contact_phone")), "email": email, "invited_by": actor.id,
            "expires_at": (datetime.now(timezone.utc) + timedelta(days=7)).isoformat(),
        })[0]
        delivered = _deliver_company_invite(
            repo, created, company["name"],
            sender_name=_merchant_name(repo, merchant_id),
        )
        return {"ok": True, "data": {"company": company, "invite": delivered, "invite_reissued": True}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "담당자 이메일을 바꾸는 중 오류가 발생했어요") from exc


@router.patch("/companies/{company_id}/contact-phone")
def update_company_contact_phone(company_id: str, payload: MerchantCompanyContactPhoneUpdateRequest, token: str = Depends(bearer_token)):
    """Correct the company contact's mobile number after the company was added.

    Nothing is sent. An invitation that is still waiting follows the number, so the next
    "send the invitation again" reaches the right phone; a joined admin's login is untouched."""
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id)
        company = (_company_rows(repo, [company_id]) or [None])[0]
        if not company:
            raise _error(404, "COMPANY_NOT_FOUND", "업체를 찾을 수 없어요")
        mobile = normalize_mobile(payload.contact_phone)
        if not mobile:
            raise _error(422, "INVALID_PHONE", "휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요")
        if normalize_mobile(company.get("contact_phone")) == mobile:
            raise _error(409, "CONTACT_PHONE_UNCHANGED", "지금 연락처와 같아요")
        repo.client.rest_patch("companies", {"id": f"eq.{company_id}"}, {"contact_phone": mobile})
        pending = repo.client.rest_get("invites", {"select": "id,phone,status", "company_id": f"eq.{company_id}",
            "role": "eq.company_admin", "status": "eq.pending"})
        for row in pending:
            if row.get("phone") != mobile:
                repo.client.rest_patch("invites", {"id": f"eq.{row['id']}"}, {"phone": mobile})
        return {"ok": True, "data": {"company": {**company, "contact_phone": mobile}, "invite_pending": bool(pending)}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "연락처를 바꾸는 중 오류가 발생했어요") from exc


@router.post("/companies/{company_id}/terminate")
def terminate_company_contract(company_id: str, token: str = Depends(bearer_token)):
    """End the contract: company-paid meals and new subsidized purchases stop at once.
    Past meals, settlements and invoices stay, and vouchers already bought stay usable."""
    repo = JoinRepository()
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        link = _require_company_link(repo, merchant_id, company_id, allow_ended=True)
        try:
            updated = repo.client.rest_patch("merchant_companies", {"id": f"eq.{link['id']}"}, {
                "status": "paused", "ended_at": datetime.now(timezone.utc).isoformat(), "ended_by": actor.id})[0]
        except SupabaseHttpError as exc:
            if "ended_at" in (exc.body or "") or "ended_by" in (exc.body or ""):
                raise _error(400, "MIGRATION_REQUIRED", "계약 해지는 아직 준비 중이에요") from exc
            raise
        _set_legacy_link(repo, merchant_id, company_id, False)
        return {"ok": True, "data": {"link": updated}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "계약을 해지하는 중 오류가 발생했어요") from exc


@router.post("/companies/{company_id}/restore")
def restore_company_contract(company_id: str, token: str = Depends(bearer_token)):
    """Switch an ended or paused contract back on, with the contract terms it had."""
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        link = _require_company_link(repo, merchant_id, company_id, allow_ended=True)
        try:
            updated = repo.client.rest_patch("merchant_companies", {"id": f"eq.{link['id']}"}, {
                "status": "active", "ended_at": None, "ended_by": None})[0]
        except SupabaseHttpError as exc:
            if "ended_at" not in (exc.body or "") and "ended_by" not in (exc.body or ""):
                raise
            updated = repo.client.rest_patch("merchant_companies", {"id": f"eq.{link['id']}"}, {"status": "active"})[0]
        _set_legacy_link(repo, merchant_id, company_id, True)
        return {"ok": True, "data": {"link": updated}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "계약을 다시 시작하는 중 오류가 발생했어요") from exc


@router.delete("/companies/{company_id}")
def delete_unused_company(company_id: str, token: str = Depends(bearer_token)):
    """Delete a company the restaurant never traded with (registered by mistake, a test).
    Refused when staff, meals, settlements, vouchers or orders exist: end the contract instead."""
    repo = JoinRepository()
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id, allow_ended=True)
        records = _company_records(repo, company_id)
        if records:
            raise HTTPException(status_code=409, detail={
                "code": "COMPANY_HAS_RECORDS", "records": records,
                "message": f"{', '.join(records)}이(가) 있어 삭제할 수 없어요. 계약 해지를 이용해 주세요"})
        try:
            # Atomic, and checked again by the database: any row still pointing at the company stops it.
            result = repo.client.rpc("merchant_delete_unused_company", {
                "p_actor_id": actor.id, "p_merchant_id": merchant_id, "p_company_id": company_id})
        except SupabaseHttpError as exc:
            body = exc.body or ""
            if "COMPANY_HAS_RECORDS" in body:
                raise _error(409, "COMPANY_HAS_RECORDS", "거래 기록이 있어 삭제할 수 없어요. 계약 해지를 이용해 주세요") from exc
            if "merchant_delete_unused_company" in body and ("PGRST202" in body or "42883" in body):
                raise _error(400, "MIGRATION_REQUIRED", "업체 삭제는 아직 준비 중이에요") from exc
            if "COMPANY_NOT_LINKED" in body or "FORBIDDEN" in body:
                raise _error(403, "FORBIDDEN", "삭제할 수 없는 업체예요") from exc
            raise
        return {"ok": True, "data": result, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "업체를 삭제하는 중 오류가 발생했어요") from exc


@router.patch("/companies/{company_id}/contract")
def update_company_contract(company_id: str, payload: MerchantCompanyContractUpdateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        link = _require_company_link(repo, merchant_id, company_id)
        values = {
            "settlement_cycle": payload.settlement_cycle,
            "settlement_day": payload.settlement_day if payload.settlement_cycle == "day" else None,
            "unit_price": payload.unit_price,
        }
        if payload.tax_type is not None:
            values["tax_type"] = payload.tax_type
        if payload.subsidy_enabled is not None:
            values.update({
                "subsidy_enabled": payload.subsidy_enabled,
                "company_subsidy_amount": (payload.company_subsidy_amount or 0) if payload.subsidy_enabled else 0,
                "restaurant_subsidy_amount": (payload.restaurant_subsidy_amount or 0) if payload.subsidy_enabled else 0,
            })
        if payload.prepurchase_enabled is not None:
            values["prepurchase_enabled"] = payload.prepurchase_enabled
        effective_subsidy_enabled = values.get("subsidy_enabled", bool(link.get("subsidy_enabled")))
        effective_company_amount = int(values.get("company_subsidy_amount", link.get("company_subsidy_amount") or 0))
        effective_restaurant_amount = int(values.get("restaurant_subsidy_amount", link.get("restaurant_subsidy_amount") or 0))
        effective_unit_price = int(values.get("unit_price") or 0)
        if effective_subsidy_enabled and (
            effective_unit_price <= 0
            or effective_company_amount + effective_restaurant_amount >= effective_unit_price
        ):
            raise _error(422, "INVALID_SUBSIDY_CONTRACT", "지원금 합계는 단가보다 작아야 해요")
        updated = repo.client.rest_patch("merchant_companies", {"id": f"eq.{link['id']}"}, values)[0]
        return {"ok": True, "data": {"link": updated, "contract": _contract_from_link(updated), "contract_label": _contract_label(updated)}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if _prepurchase_migration_required(exc):
            raise _prepurchase_migration_error() from exc
        if "settlement_cycle" in exc.body or "unit_price" in exc.body or "PGRST204" in exc.body or "PGRST205" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0010_merchant_company_contract.sql 적용 후 계약 정보를 저장할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "계약 정보를 저장하는 중 오류가 발생했어요") from exc


@router.get("/prepurchase-inventory")
@router.get("/prepurchases")
def list_prepurchase_inventory(token: str = Depends(bearer_token)):
    """List active merchant-company contracts with latest charge and balance."""
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        data = repo.client.rpc(
            "list_merchant_company_prepurchase_inventory",
            {"p_merchant_id": merchant_id},
        )
        return {"ok": True, "data": data if isinstance(data, dict) else {"items": []}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if _prepurchase_migration_required(exc):
            raise _prepurchase_migration_error() from exc
        raise _error(502, "PREPURCHASE_INVENTORY_LOAD_FAILED", "선구매 식권 현황을 불러오지 못했어요") from exc


@router.get("/companies/{company_id}/prepurchase-charges")
@router.get("/companies/{company_id}/prepurchases")
def list_prepurchase_charges(
    company_id: str,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    token: str = Depends(bearer_token),
):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id)
        data = repo.client.rpc("list_merchant_company_prepurchase_charges", {
            "p_merchant_id": merchant_id, "p_company_id": company_id,
            "p_limit": limit, "p_offset": offset,
        })
        fallback = {"items": [], "total": 0, "total_remaining": 0, "limit": limit, "offset": offset}
        return {"ok": True, "data": data if isinstance(data, dict) else fallback, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if _prepurchase_migration_required(exc):
            raise _prepurchase_migration_error() from exc
        raise _error(502, "PREPURCHASE_CHARGES_LOAD_FAILED", "선구매 충전 이력을 불러오지 못했어요") from exc


@router.post("/companies/{company_id}/prepurchase-charges", status_code=201)
@router.post("/companies/{company_id}/prepurchases", status_code=201)
def charge_prepurchase(
    company_id: str,
    payload: MerchantCompanyPrepurchaseChargeRequest,
    token: str = Depends(bearer_token),
):
    repo = JoinRepository()
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        # The RPC authenticates actor tenancy and checks a committed idempotency
        # request before mutable contract state, allowing retries after disable.
        result = repo.client.rpc("charge_merchant_company_prepurchase", {
            "p_merchant_id": merchant_id, "p_company_id": company_id,
            "p_actor_id": actor.id, "p_quantity": payload.quantity,
            "p_unit_price": payload.unit_price,
            "p_idempotency_key": payload.idempotency_key,
        })
        return {"ok": True, "data": result, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if _prepurchase_migration_required(exc):
            raise _prepurchase_migration_error() from exc
        errors = {
            "PREPURCHASE_ACTOR_FORBIDDEN": (403, "PREPURCHASE_ACTOR_FORBIDDEN", "이 식당의 충전 권한이 없어요"),
            "PREPURCHASE_NOT_ENABLED": (409, "PREPURCHASE_NOT_ENABLED", "선구매 계약을 먼저 활성화해 주세요"),
            "PREPURCHASE_CONTRACT_NOT_FOUND": (403, "PREPURCHASE_CONTRACT_NOT_FOUND", "활성 계약을 찾을 수 없어요"),
            "INVALID_PREPURCHASE_CHARGE": (422, "INVALID_PREPURCHASE_CHARGE", "충전 수량과 단가를 확인해 주세요"),
            "INVALID_IDEMPOTENCY_KEY": (422, "INVALID_IDEMPOTENCY_KEY", "요청 키를 확인해 주세요"),
            "IDEMPOTENCY_CONFLICT": (409, "IDEMPOTENCY_CONFLICT", "이미 다른 충전에 사용된 요청 키예요"),
        }
        for marker, detail in errors.items():
            if marker in exc.body:
                raise _error(*detail) from exc
        raise _error(502, "PREPURCHASE_CHARGE_FAILED", "선구매 식권을 충전하지 못했어요") from exc


@router.get("/companies/{company_id}/summary")
def vendor_summary(company_id: str, from_: str | None = Query(default=None, alias="from"), to: str | None = None, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        link = _require_company_link(repo, merchant_id, company_id, allow_ended=True)
        _, _, from_date, to_date = _iso_bounds(from_, to)
        summary = repo.client.rpc("merchant_ledger_summary", {
            "p_merchant_id": merchant_id, "p_company_id": company_id,
            "p_period_from": from_date.isoformat(), "p_period_to": to_date.isoformat(),
        })
        settlements = repo.client.rest_get("normal_settlements", {
            "select": "total_amount,status", "merchant_id": f"eq.{merchant_id}", "company_id": f"eq.{company_id}",
        })
        unsettled_amount = sum(int(row.get("total_amount") or 0) for row in settlements if row.get("status") != "paid")
        return {"ok": True, "data": {
            "period": {"from": from_date.isoformat(), "to": to_date.isoformat()},
            "total_amount": int(summary.get("total_amount") or 0),
            "total_count": int(summary.get("total_count") or 0),
            "cancel_count": int(summary.get("cancel_count") or 0),
            "unsettled_amount": unsettled_amount,
            "contract": _contract_from_link(link),
        }, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "업체 요약을 불러오는 중 오류가 발생했어요") from exc


@router.get("/companies/{company_id}/transactions")
def vendor_transactions(company_id: str, from_: str | None = Query(default=None, alias="from"), to: str | None = None, q: str | None = None, cursor: str | None = None, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id, allow_ended=True)
        items, _, _ = _load_vendor_transactions(repo, merchant_id, company_id, from_, to, q)
        return {"ok": True, "data": {"days": _group_days(items), "next_cursor": None}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "업체 거래내역을 불러오는 중 오류가 발생했어요") from exc


@router.get("/companies/{company_id}/settlements")
def vendor_settlements(company_id: str, from_: str | None = Query(default=None, alias="from"), to: str | None = None, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id, allow_ended=True)
        rows = repo.client.rest_get("normal_settlements", {
            "select": "id,company_id,merchant_id,period_ym,period_from,period_to,tx_count,total_amount,status,paid_at",
            "merchant_id": f"eq.{merchant_id}", "company_id": f"eq.{company_id}",
            "order": "period_from.desc,period_ym.desc",
        })
        filter_from = _parse_date(from_, date.min) if from_ else None
        filter_to = _parse_date(to, date.max) if to else None
        if filter_from and filter_to and filter_from > filter_to:
            raise _error(400, "INVALID_DATE_RANGE", "시작일은 종료일보다 늦을 수 없어요")
        items = []
        for row in rows:
            if row.get("period_from") and row.get("period_to"):
                period_from = str(row["period_from"])[:10]
                period_to = str(row["period_to"])[:10]
            else:
                period_from, period_to = _settlement_period_bounds(row["period_ym"])
            row_from, row_to = date.fromisoformat(period_from), date.fromisoformat(period_to)
            if filter_from and row_to < filter_from:
                continue
            if filter_to and row_from > filter_to:
                continue
            items.append({
                "id": row["id"],
                "period_from": period_from,
                "period_to": period_to,
                "amount": row.get("total_amount") or 0,
                "tx_count": row.get("tx_count") or 0,
                "status": _settlement_status(row),
                "paid_at": row.get("paid_at"),
            })
        return {"ok": True, "data": {"items": items}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "정산이력을 불러오는 중 오류가 발생했어요") from exc


@router.post("/companies/{company_id}/settlements")
def create_vendor_settlement(company_id: str, payload: SettlementCreateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id)
        _, _, period_from, period_to = _iso_bounds(payload.period_from, payload.period_to)
        row = repo.client.rpc("create_merchant_settlement", {
            "p_merchant_id": merchant_id, "p_company_id": company_id,
            "p_period_from": period_from.isoformat(), "p_period_to": period_to.isoformat(),
        })
        return {"ok": True, "data": {"settlement": row}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if "SETTLEMENT_PERIOD_OVERLAP" in exc.body:
            raise _error(409, "SETTLEMENT_PERIOD_OVERLAP", "이미 정산된 기간과 겹쳐요") from exc
        if "INVALID_DATE_RANGE" in exc.body:
            raise _error(400, "INVALID_DATE_RANGE", "시작일은 종료일보다 늦을 수 없어요") from exc
        if "period_from" in exc.body or "period_to" in exc.body or "PGRST204" in exc.body or "create_merchant_settlement" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0016 마이그레이션 적용 후 기간 정산을 생성할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "기간 정산을 생성하는 중 오류가 발생했어요") from exc


@router.post("/companies/{company_id}/settlements/{settlement_id}/confirm-payment")
def confirm_vendor_settlement_payment(company_id: str, settlement_id: str, payload: SettlementPaymentConfirmRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id)
        normal_rows = repo.client.rest_get("normal_settlements", {
            "select": "id", "id": f"eq.{settlement_id}",
            "merchant_id": f"eq.{merchant_id}", "company_id": f"eq.{company_id}", "limit": "1",
        })
        if not normal_rows:
            raise _error(404, "SETTLEMENT_NOT_FOUND", "정산 회차를 찾을 수 없어요")
        result = repo.client.rpc("merchant_confirm_settlement_payment_legacy", {
            "p_actor_id": actor.id, "p_merchant_id": merchant_id,
            "p_company_id": company_id, "p_settlement_id": settlement_id,
        })
        return {"ok": True, "data": result, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        if "SETTLEMENT_NOT_FOUND" in exc.body:
            raise _error(404, "SETTLEMENT_NOT_FOUND", "정산 회차를 찾을 수 없어요") from exc
        if "SETTLEMENT_FORBIDDEN" in exc.body:
            raise _error(403, "FORBIDDEN", "이 정산을 처리할 권한이 없어요") from exc
        if "SETTLEMENT_STATE_CONFLICT" in exc.body:
            raise _error(409, "SETTLEMENT_STATE_CONFLICT", "세금계산서 발행 후 입금확인할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "입금확인 처리 중 오류가 발생했어요") from exc


@router.get("/companies/{company_id}/export")
def export_vendor_transactions(company_id: str, format: str = Query(pattern="^(xlsx|pdf)$"), from_: str | None = Query(default=None, alias="from"), to: str | None = None, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        _require_company_link(repo, merchant_id, company_id, allow_ended=True)
        company_name = _company_name(repo, company_id)
        items, from_date, to_date = _load_vendor_transactions(repo, merchant_id, company_id, from_, to)
        total_amount = sum(int(item.get("amount") or 0) for item in items)
        rows = [
            ["기간", from_date.isoformat(), to_date.isoformat()],
            ["총액", str(total_amount), "건수", str(len(items))],
            ["날짜", "시간", "부서", "이름", "사번", "메뉴/내역", "금액"],
        ]
        for item in items:
            created = str(item.get("created_at") or "")
            rows.append([created[:10], created[11:16], item.get("department", "-"), item.get("employee_name", ""), item.get("employee_no", ""), item.get("menu", ""), str(item.get("amount", 0))])
        ym = from_date.isoformat()[:7].replace("-", "")
        base = f"{_safe_filename(company_name)}_{'거래내역' if format == 'xlsx' else '청구서'}_{ym}.{format}"
        disposition = f"attachment; filename=\"vendor_{ym}.{format}\"; filename*=UTF-8''{quote(base)}"
        if format == "xlsx":
            return Response(
                _xlsx_bytes(rows),
                media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                headers={"Content-Disposition": disposition},
            )
        pdf_lines = [f"Greeneat 청구서 - {_merchant_name(repo, merchant_id)}", f"정산 기간: {from_date.isoformat()} ~ {to_date.isoformat()}", f"총 청구금액: {total_amount:,}원", f"거래 건수: {len(items)}건", "날짜 | 시간 | 부서 | 이름 | 사번 | 메뉴/내역 | 금액"]
        pdf_lines.extend([" | ".join(str(value) for value in row) for row in rows[3:]])
        return Response(_pdf_bytes(pdf_lines), media_type="application/pdf", headers={"Content-Disposition": disposition})
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "내보내기 파일을 만드는 중 오류가 발생했어요") from exc


_REFUND_ORDER_SELECT = "id,order_id,user_id,merchant_id,company_id,product_name,amount,status,pay_type,provider_payment_key,payment_method,refund_account,approved_at,created_at,voucher_count,paid_voucher_count,bonus_voucher_count,point_amount,total_employee_burden"


def _order_quotes(repo: JoinRepository, orders: list[dict]) -> list[dict]:
    order_ids = [str(order["id"]) for order in orders]
    vouchers = _paged_get(repo, "vouchers", {
        "select": "id,order_id,issue_index,status", "order_id": f"in.({','.join(order_ids)})",
    }) if order_ids else []
    by_order: dict[str, list[dict]] = {}
    for voucher in vouchers:
        by_order.setdefault(str(voucher["order_id"]), []).append(voucher)
    result = []
    for order in orders:
        order_vouchers = by_order.get(str(order["id"]), [])
        quote = calculate_refund(order, order_vouchers)
        if not quote.refundable:
            continue
        used_count = sum(1 for voucher in order_vouchers if voucher.get("status") == "used")
        unused_count = sum(1 for voucher in order_vouchers if voucher.get("status") == "unused")
        result.append({
            "purchase_order_id": order["order_id"], "account_id": order["user_id"],
            "product_name": order.get("product_name"), "pay_type": order.get("pay_type"),
            "purchased_at": order.get("approved_at") or order.get("created_at"),
            "paid_amount": int(order.get("amount") or 0), "point_amount": quote.point_amount,
            "total_count": len(order_vouchers), "used_count": used_count, "remaining_count": unused_count,
            "refundable": quote.refundable, "refund_amount": quote.refund_amount,
            "refundable_voucher_count": quote.refunded_voucher_count,
            "forfeited_bonus_count": quote.forfeited_voucher_count, "reason": quote.reason,
        })
    return result


@router.get("/customers/search")
def search_refund_customers(query: str = Query(min_length=1, max_length=80), token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        orders = _paged_get(repo, "payment_orders", {
            "select": "user_id", "merchant_id": f"eq.{merchant_id}",
            "pay_type": "in.(direct,voucher,subsidized)", "status": "in.(done,refunded)",
        })
        user_ids = sorted({str(row["user_id"]) for row in orders if row.get("user_id")})
        users = repo.client.rest_get("app_users", {
            "select": "id,display_name,phone,role,status", "id": f"in.({','.join(user_ids)})",
        }) if user_ids else []
        needle = query.strip().lower()
        items = [row for row in users if needle in f"{row.get('display_name') or ''} {row.get('phone') or ''}".lower()]
        return {"ok": True, "data": {"items": items[:30]}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "고객을 검색하지 못했어요") from exc


@router.get("/customers/{account_id}/refundable-orders")
def refundable_orders(account_id: str, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        orders = _paged_get(repo, "payment_orders", {
            "select": _REFUND_ORDER_SELECT, "merchant_id": f"eq.{merchant_id}",
            "user_id": f"eq.{account_id}", "pay_type": "in.(direct,voucher,subsidized)",
            "status": "eq.done", "order": "approved_at.desc,created_at.desc",
        })
        return {"ok": True, "data": {"items": _order_quotes(repo, orders)}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "환불 가능 주문을 불러오지 못했어요") from exc


@router.post("/refunds")
def refund_purchase_order(payload: MerchantRefundRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    claim = None
    merchant_id = None
    try:
        actor, merchant_id = _merchant_admin(repo, token)
        # Re-read ownership and current state immediately before the locked claim.
        rows = repo.client.rest_get("payment_orders", {
            "select": _REFUND_ORDER_SELECT, "order_id": f"eq.{payload.order_id}",
            "merchant_id": f"eq.{merchant_id}", "user_id": f"eq.{payload.account_id}", "limit": "1",
        })
        if not rows:
            raise _error(404, "ORDER_NOT_FOUND", "해당 고객의 구매 주문을 찾을 수 없어요")
        if rows[0].get("pay_type") == "prepurchase":
            raise _error(409, "PREPURCHASE_ORDER", "업체가 결제한 선구매 식권은 업체 정보 → 선구매의 환불 요청에서 처리해 주세요")
        if str(rows[0].get("payment_method") or "").upper() in ("MANUAL_PAID", "MANUAL_FREE"):
            # A manual charge never went through the payment provider: it is taken back in 식권충전.
            raise _error(409, "MANUAL_CHARGE", "수기로 넣은 식권은 식권충전 메뉴의 충전 내역에서 회수해 주세요")
        if int(rows[0].get("amount") or 0) > 0 and not rows[0].get("provider_payment_key"):
            raise _error(409, "PAYMENT_KEY_MISSING", "결제 거래번호가 없어 자동 환불할 수 없어요")
        payment_method = str(rows[0].get("payment_method") or "").strip().upper()
        if int(rows[0].get("amount") or 0) > 0 and not payment_method:
            raise _error(409, "PAYMENT_METHOD_MISSING", "원 결제수단이 없어 자동 환불할 수 없어요")
        account = payload.refund_account.model_dump() if payload.refund_account else rows[0].get("refund_account")
        claim = repo.client.rpc("claim_purchase_order_refund", {
            "p_order_id": rows[0]["id"], "p_merchant_id": merchant_id,
            "p_user_id": payload.account_id, "p_requested_by": actor.id,
            "p_refund_account": account,
        })
        pg_response = None
        amount = int(claim.get("refund_amount") or 0)
        provider_succeeded = bool(claim.get("provider_succeeded"))
        acquired = bool(claim.get("acquired", not provider_succeeded))
        processing_token = claim.get("processing_token")
        if not provider_succeeded and not acquired:
            claim_code = str(claim.get("error_code") or "REFUND_IN_PROGRESS")
            message = (
                "키움페이 거래를 수동으로 확인해야 하는 환불이에요"
                if claim_code in {
                    "REFUND_RECONCILIATION_REQUIRED", "REFUND_PROVIDER_ATTEMPT_IN_FLIGHT"
                }
                else "다른 환불 요청이 처리 중이에요"
            )
            raise _error(409, claim_code, message)
        if not provider_succeeded:
            transaction_id = claim.get("provider_payment_key")
            settings = None
            if amount > 0:
                if not transaction_id:
                    raise _error(409, "PAYMENT_KEY_MISSING", "결제 거래번호가 없어 자동 환불할 수 없어요")
                settings = get_settings()

            # Persist the non-reclaimable point-of-no-return synchronously before
            # Kiwoom's non-idempotent cancellation call. A failed or malformed
            # persistence response must never be followed by a provider request.
            attempt = repo.client.rpc("mark_purchase_order_refund_provider_attempt_started", {
                "p_refund_request_id": claim["refund_request_id"],
                "p_merchant_id": merchant_id,
                "p_processing_token": processing_token,
            })
            if not isinstance(attempt, dict) or attempt.get("status") != "provider_in_flight":
                raise _error(502, "REFUND_PROVIDER_ATTEMPT_START_FAILED", "환불 시도 상태를 저장하지 못했어요")

            if amount > 0:
                assert settings is not None
                pg_response = cancel_payment(
                    settings.kiwoompay_base_url,
                    settings.kiwoompay_authorization_key,
                    settings.kiwoompay_cpid,
                    transaction_id,
                    amount,
                    pay_method=payment_method,
                    cancel_reason="식권구매환불",
                )

            # This durable write intentionally precedes DB finalization. A retry
            # can now skip provider cancellation and idempotently finish vouchers.
            repo.client.rpc("record_purchase_order_refund_provider_success", {
                "p_refund_request_id": claim["refund_request_id"],
                "p_merchant_id": merchant_id,
                "p_processing_token": processing_token,
                "p_pg_response": pg_response or {"point_only": True},
            })
        result = repo.client.rpc("finalize_purchase_order_refund", {
            "p_refund_request_id": claim["refund_request_id"],
            "p_merchant_id": merchant_id, "p_pg_response": pg_response,
        })
        return {"ok": True, "data": result, "error": None}
    except HTTPException:
        raise
    except KiwoomCancellationOutcomeUnknown as exc:
        if claim and merchant_id:
            try:
                repo.client.rpc("mark_purchase_order_refund_reconciliation_required", {
                    "p_refund_request_id": claim["refund_request_id"],
                    "p_merchant_id": merchant_id,
                    "p_processing_token": claim.get("processing_token"),
                    "p_failure_code": exc.code,
                    "p_failure_message": exc.message,
                    "p_reconciliation_details": exc.details,
                })
            except SupabaseHttpError:
                # An uncertain provider result must never be released for retry,
                # even if persisting the safety state needs operator intervention.
                pass
        raise _error(502, exc.code, exc.message) from exc
    except KiwoomPaymentError as exc:
        if claim and merchant_id:
            try:
                repo.client.rpc("fail_purchase_order_refund", {
                    "p_refund_request_id": claim["refund_request_id"],
                    "p_merchant_id": merchant_id,
                    "p_processing_token": claim.get("processing_token"),
                    "p_failure_code": exc.code,
                    "p_failure_message": exc.message,
                })
            except SupabaseHttpError:
                pass
        raise _error(exc.status if 400 <= exc.status < 500 else 502, exc.code, exc.message) from exc
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        code_map = {
            "ORDER_ALREADY_USED": (409, "ORDER_ALREADY_USED", "이미 사용한 보조금 식권은 환불할 수 없어요"),
            "PAID_VOUCHERS_EXHAUSTED": (409, "PAID_VOUCHERS_EXHAUSTED", "유료 식권을 모두 사용해 환불할 금액이 없어요"),
            "REFUND_ALREADY_REQUESTED": (409, "REFUND_ALREADY_REQUESTED", "이미 처리 중이거나 완료된 환불이에요"),
            "REFUND_IN_PROGRESS": (409, "REFUND_IN_PROGRESS", "다른 환불 요청이 처리 중이에요"),
        }
        for marker, detail in code_map.items():
            if marker in exc.body:
                raise _error(*detail) from exc
        raise _error(502, "REFUND_FAILED", "환불 처리 중 오류가 발생했어요") from exc


def _analytics_bounds(selected: date, granularity: str) -> tuple[datetime, datetime, str]:
    if granularity == "year":
        start = datetime(selected.year, 1, 1, tzinfo=KST)
        end = datetime(selected.year + 1, 1, 1, tzinfo=KST)
        return start, end, "%Y-%m"
    if granularity == "month":
        start = datetime(selected.year, selected.month, 1, tzinfo=KST)
        end_date = date(selected.year + (selected.month == 12), 1 if selected.month == 12 else selected.month + 1, 1)
        return start, datetime.combine(end_date, time.min, tzinfo=KST), "%Y-%m-%d"
    start = datetime.combine(selected, time.min, tzinfo=KST)
    return start, start + timedelta(days=1), "%Y-%m-%dT%H:00"


def _bucket(value: object, pattern: str) -> str:
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(KST).strftime(pattern)


def _payment_type_label(value: object) -> str:
    return {"ledger": "장부", "subsidized": "보조금"}.get(str(value or ""), "일반")


def _decorate_transaction_people(repo: JoinRepository, *groups: list[dict]) -> dict[str, dict]:
    rows = [row for group in groups for row in group]
    user_ids = sorted({str(row["user_id"]) for row in rows if row.get("user_id")})
    user_rows = repo.client.rest_get(
        "app_users",
        {"select": "id,display_name,company_id,employee_no,department", "id": f"in.({','.join(user_ids)})"},
    ) if user_ids else []
    users = {row["id"]: row for row in user_rows}
    company_ids = sorted({
        str(company_id)
        for row in rows
        for company_id in (row.get("company_id") or users.get(row.get("user_id"), {}).get("company_id"),)
        if company_id
    })
    company_rows = repo.client.rest_get(
        "companies", {"select": "id,name", "id": f"in.({','.join(company_ids)})"}
    ) if company_ids else []
    companies = {row["id"]: row.get("name") or row["id"] for row in company_rows}
    for row in rows:
        user = users.get(row.get("user_id"), {})
        company_id = row.get("company_id") or user.get("company_id")
        row["employee_name"] = user.get("display_name") or "-"
        row["company_name"] = companies.get(company_id, "일반 고객")
        row["payment_type_label"] = _payment_type_label(row.get("pay_type"))
    return users


def _payment_receipt_descriptor(order: dict, *, entry_kind: str, entry_id: object, source: str) -> dict | None:
    settings = get_settings()
    links = payment_receipt_links(
        order,
        base_url=settings.kiwoompay_base_url,
        cpid=settings.kiwoompay_cpid,
    )
    types = [
        receipt_type
        for receipt_type, url in (
            ("sales_slip", links.get("receipt_url")),
            ("cash_receipt", links.get("cash_receipt_url")),
        )
        if url
    ]
    if not types or not entry_id:
        return None
    return {
        "entry_kind": entry_kind,
        "entry_id": str(entry_id),
        "types": types,
        "source": source,
    }


def _decorate_payment_receipts(payments: list[dict], refunds: list[dict], refund_orders: dict[str, dict]) -> None:
    for row in payments:
        row["receipt"] = _payment_receipt_descriptor(
            row, entry_kind="payment", entry_id=row.get("id"), source="payment",
        )
        row.pop("provider_payment_key", None)
        row.pop("provider_response", None)
    for row in refunds:
        original = refund_orders.get(str(row.get("order_id")), {})
        row["receipt"] = _payment_receipt_descriptor(
            original, entry_kind="refund", entry_id=row.get("id"), source="original_payment",
        )


@router.get("/payment-history")
def payment_history(date_: str = Query(alias="date"), granularity: str = Query(pattern="^(year|month|day|hour|range)$"), token: str = Depends(bearer_token), end_date: str | None = Query(default=None)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        selected = _parse_date(date_, datetime.now(KST).date())
        if granularity == "range":
            selected_end = _parse_date(end_date, selected)
            if selected_end < selected:
                raise _error(400, "INVALID_DATE_RANGE", "종료일은 시작일보다 빠를 수 없어요")
            start = datetime.combine(selected, time.min, tzinfo=KST)
            end = datetime.combine(selected_end + timedelta(days=1), time.min, tzinfo=KST)
            pattern = "%Y-%m-%d"
        else:
            start, end, pattern = _analytics_bounds(selected, granularity)
        start_iso, end_iso = start.astimezone(timezone.utc).isoformat(), end.astimezone(timezone.utc).isoformat()
        txs = _paged_get(repo, "meal_transactions", {
            "select": "id,user_id,company_id,amount,company_subsidy_amount,kind,pay_type,voucher_id,is_demo,settlement_total_amount,flags,created_at", "merchant_id": f"eq.{merchant_id}",
            "and": f"(created_at.gte.{start_iso},created_at.lt.{end_iso})", "order": "created_at.desc",
        })
        payments = _paged_get(repo, "payment_orders", {
            "select": "id,order_id,user_id,company_id,amount,point_amount,status,pay_type,product_name,payment_method,provider_payment_key,provider_response,approved_at,created_at",
            "merchant_id": f"eq.{merchant_id}", "status": "in.(done,refunded)",
            "and": f"(approved_at.gte.{start_iso},approved_at.lt.{end_iso})", "order": "approved_at.desc",
        })
        refunds = _paged_get(repo, "refund_requests", {
            "select": "id,order_id,user_id,refund_amount,point_amount,status,created_at,completed_at",
            "merchant_id": f"eq.{merchant_id}", "status": "eq.completed",
            "and": f"(completed_at.gte.{start_iso},completed_at.lt.{end_iso})", "order": "completed_at.desc",
        })
        refund_order_ids = sorted({str(row["order_id"]) for row in refunds if row.get("order_id")})
        refund_orders = repo.client.rest_get(
            "payment_orders", {"select": "id,pay_type,product_name,payment_method,provider_payment_key,provider_response", "id": f"in.({','.join(refund_order_ids)})", "merchant_id": f"eq.{merchant_id}"}
        ) if refund_order_ids else []
        refund_order_details = {str(row["id"]): row for row in refund_orders}
        for row in refunds:
            order = refund_order_details.get(str(row.get("order_id")), {})
            row["pay_type"] = order.get("pay_type") or "direct"
            row["product_name"] = order.get("product_name") or "환불"
            row["payment_method"] = order.get("payment_method")
        # The company subsidy is shown once, when the vouchers are bought (user decision 2026-12-29).
        # A reversal row is stored under the purchase date, so refunds are read apart and dated by the refund.
        reversals = _paged_get(repo, "meal_transactions", {
            "select": "id,user_id,company_id,kind,company_subsidy_amount,settlement_total_amount,is_demo,flags,created_at",
            "merchant_id": f"eq.{merchant_id}", "pay_type": "eq.subsidized", "kind": "eq.refund",
            "flags": 'cs.{"subsidy_charge_reversal":true}', "order": "created_at.desc,id.desc",
        })
        in_period = lambda row: start <= datetime.fromisoformat(charge_entry_at(row).replace("Z", "+00:00")) < end
        subsidy_rows = purchase_entries([
            *[row for row in txs if is_subsidy_charge(row) and row.get("kind") == "spend" and not row.get("is_demo")],
            *[row for row in reversals if is_subsidy_charge(row) and not row.get("is_demo") and in_period(row)],
        ])
        txs = without_subsidy_charges(txs)  # a purchase charge is a billing entry, not a meal
        decorate_bonus_voucher_transactions(repo, txs)
        for row in txs:
            if row.get("is_demo"):
                total = abs(int(row.get("settlement_total_amount") or 0))
                row["amount"] = -total if row.get("kind") == "spend" else total
        _decorate_payment_receipts(payments, refunds, refund_order_details)
        _decorate_transaction_people(repo, txs, payments, refunds, subsidy_rows)
        series: dict[str, dict[str, int]] = {}
        for row in txs:
            key = _bucket(row["created_at"], pattern)
            item = series.setdefault(key, {"transactions": 0, "transaction_amount": 0, "payments": 0, "payment_amount": 0, "refunds": 0, "refund_amount": 0})
            item["transactions"] += 1; item["transaction_amount"] += _tx_amount(row)
        for row in payments:
            key = _bucket(row.get("approved_at") or row["created_at"], pattern)
            item = series.setdefault(key, {"transactions": 0, "transaction_amount": 0, "payments": 0, "payment_amount": 0, "refunds": 0, "refund_amount": 0})
            item["payments"] += 1; item["payment_amount"] += int(row.get("amount") or 0) + int(row.get("point_amount") or 0)
        for row in refunds:
            key = _bucket(row.get("completed_at") or row["created_at"], pattern)
            item = series.setdefault(key, {"transactions": 0, "transaction_amount": 0, "payments": 0, "payment_amount": 0, "refunds": 0, "refund_amount": 0})
            item["refunds"] += 1; item["refund_amount"] += int(row.get("refund_amount") or 0) + int(row.get("point_amount") or 0)
        points = [{"bucket": key, **series[key]} for key in sorted(series)]
        gross = sum(item["payment_amount"] for item in series.values())
        refunded = sum(item["refund_amount"] for item in series.values())
        tx_series = [{"label": item["bucket"], "value": item["transaction_amount"]} for item in points]
        payment_series = [{"label": item["bucket"], "value": item["payment_amount"] - item["refund_amount"]} for item in points]
        transaction_total = sum(_tx_amount(row) for row in txs)
        is_selected_day = lambda value: datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(KST).date() == selected
        detail_txs = [row for row in txs if is_selected_day(row.get("created_at"))] if granularity in ("day", "hour") else txs
        detail_subsidies = [row for row in subsidy_rows if is_selected_day(row["created_at"])] if granularity in ("day", "hour") else subsidy_rows
        detail_txs = sorted([*detail_txs, *detail_subsidies],
                            key=lambda row: datetime.fromisoformat(str(row["created_at"]).replace("Z", "+00:00")), reverse=True)
        detail_payments = [row for row in payments if is_selected_day(row.get("approved_at") or row.get("created_at"))] if granularity in ("day", "hour") else payments
        detail_refunds = [row for row in refunds if is_selected_day(row.get("completed_at") or row.get("created_at"))] if granularity in ("day", "hour") else refunds
        payment_items = [*detail_payments, *[{**row, "kind": "refund", "amount": -int(row.get("refund_amount") or 0) - int(row.get("point_amount") or 0), "created_at": row.get("completed_at") or row.get("created_at")} for row in detail_refunds]]
        payment_items.sort(key=lambda row: row.get("created_at") or row.get("approved_at") or "", reverse=True)
        shaped = {
            "transaction": {"total": transaction_total, "count": len(txs), "detail_count": len(detail_txs), "series": tx_series, "items": detail_txs},
            "payment": {"total": gross-refunded, "gross_total": gross, "refund_total": refunded,
                        "count": len(payments), "detail_count": len(payment_items), "series": payment_series, "items": payment_items},
        }
        return {"ok": True, "data": {**shaped, "series": points, "rows": payments, "refunds": refunds, "totals": {
            "transaction_count": len(txs), "transaction_amount": sum(abs(int(row.get("amount") or 0)) for row in txs),
            "payment_count": len(payments), "payment_amount": gross, "refund_count": len(refunds),
            "refund_amount": refunded, "net_payment_amount": gross-refunded,
        }}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "결제 분석을 불러오지 못했어요") from exc


_RECEIPT_ORDER_SELECT = (
    "id,order_id,payment_method,provider_payment_key,provider_response,status,"
    "product_name,merchant_name,amount,approved_at"
)


@router.get("/payment-history/receipts/{entry_kind}/{entry_id}/{receipt_type}")
def payment_history_receipt(
    entry_kind: str,
    entry_id: str,
    receipt_type: str,
    response: Response,
    token: str = Depends(bearer_token),
):
    if entry_kind not in {"payment", "refund"} or receipt_type not in {"sales_slip", "cash_receipt"}:
        raise _error(404, "RECEIPT_NOT_FOUND", "영수증을 찾을 수 없어요")
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        source = "payment"
        if entry_kind == "payment":
            orders = repo.client.rest_get("payment_orders", {
                "select": _RECEIPT_ORDER_SELECT,
                "id": f"eq.{entry_id}", "merchant_id": f"eq.{merchant_id}",
                "status": "in.(done,refunded)", "limit": "1",
            })
        else:
            refunds = repo.client.rest_get("refund_requests", {
                "select": "id,order_id,status,refund_amount,point_amount,completed_at",
                "id": f"eq.{entry_id}", "merchant_id": f"eq.{merchant_id}",
                "status": "eq.completed", "limit": "1",
            })
            if not refunds:
                raise _error(404, "RECEIPT_NOT_FOUND", "영수증을 찾을 수 없어요")
            refund = refunds[0]
            orders = repo.client.rest_get("payment_orders", {
                "select": _RECEIPT_ORDER_SELECT,
                "id": f"eq.{refund.get('order_id')}", "merchant_id": f"eq.{merchant_id}",
                "status": "in.(done,refunded)", "limit": "1",
            })
            source = "original_payment"
        if not orders:
            raise _error(404, "RECEIPT_NOT_FOUND", "영수증을 찾을 수 없어요")
        settings = get_settings()
        links = payment_receipt_links(
            orders[0], base_url=settings.kiwoompay_base_url, cpid=settings.kiwoompay_cpid,
        )
        key = "receipt_url" if receipt_type == "sales_slip" else "cash_receipt_url"
        url = links.get(key)
        if not url:
            raise _error(409, "RECEIPT_NOT_AVAILABLE", "발행 완료된 영수증이 없어요")
        title = "현금영수증" if receipt_type == "cash_receipt" else payment_receipt_title(orders[0])
        if source == "original_payment":
            title = f"원결제 {title}"
        response.headers["Cache-Control"] = "private, no-store"
        # `receipt` is our own record (shown in the modal right away); `url` stays the
        # provider's official page, which now asks the viewer to confirm the payment first.
        return {"ok": True, "data": {
            "title": title, "url": url, "source": source,
            "receipt": payment_receipt_details(orders[0]),
        }, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "영수증을 불러오지 못했어요") from exc


@router.get("/transactions")
def list_transactions(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        rows = repo.client.rest_get(
            "meal_transactions",
            {
                "select": "id,user_id,company_id,merchant_id,amount,kind,tx_code,meal_window,flags,is_demo,settlement_total_amount,product_name,product_price,pay_type,voucher_id,created_at",
                "merchant_id": f"eq.{merchant_id}",
                "order": "created_at.desc",
                "limit": "50",
            },
        )
        rows = without_subsidy_charges(rows)  # no "new payment" chime when a subsidized voucher is bought
        for row in rows:
            if row.get("is_demo"):
                total = int(row.get("settlement_total_amount") or 0)
                row["amount"] = -total if row.get("kind") == "spend" else total
        decorate_bonus_voucher_transactions(repo, rows)
        payment_rows = repo.client.rest_get(
            "payment_orders",
            {
                "select": "id,order_id,user_id,merchant_id,amount,status,pay_type,payment_method,product_name,approved_at,created_at",
                "merchant_id": f"eq.{merchant_id}",
                "status": "eq.done",
                "pay_type": "eq.direct",
                "order": "approved_at.desc",
                "limit": "50",
            },
        )
        rows.extend({
            "id": f"kiwoompay-{item['id']}",
            "user_id": item.get("user_id"),
            "company_id": None,
            "merchant_id": item.get("merchant_id"),
            "amount": -abs(int(item.get("amount") or 0)),
            "kind": "payment",
            "tx_code": str(item.get("order_id") or "")[-8:],
            "meal_window": item.get("payment_method") or "키움페이",
            "flags": {"payment_provider": "kiwoompay"},
            "product_name": item.get("product_name"),
            "product_price": int(item.get("amount") or 0),
            "pay_type": item.get("pay_type") or "direct",
            "created_at": item.get("approved_at") or item.get("created_at"),
        } for item in payment_rows)
        rows.sort(key=lambda item: item.get("created_at") or "", reverse=True)
        users = _decorate_transaction_people(repo, rows)
        for item in rows:
            user = users.get(str(item.get("user_id") or ""), {})
            item["employee_no"] = user.get("employee_no") or str(item.get("user_id") or "")[:8] or "-"
            item["department"] = user.get("department") or "-"
        total_count = repo.client.rpc("merchant_payment_feed_count", {"p_merchant_id": merchant_id})
        return {"ok": True, "data": {"items": rows[:50], "total_count": int(total_count or 0)}, "error": None}
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "거래내역을 불러오는 중 오류가 발생했어요") from exc


@router.get("/transactions/{transaction_id}")
def transaction_detail(transaction_id: str, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        rows = repo.client.rest_get("meal_transactions", {
            "select": "id,user_id,company_id,merchant_id,amount,kind,tx_code,meal_window,is_demo,settlement_total_amount,product_name,product_price,pay_type,voucher_id,created_at",
            "id": f"eq.{transaction_id}", "merchant_id": f"eq.{merchant_id}", "limit": "1",
        })
        if not rows:
            raise _error(404, "TRANSACTION_NOT_FOUND", "거래를 찾을 수 없어요")
        item = rows[0]
        if item.get("is_demo"):
            total = int(item.get("settlement_total_amount") or 0)
            item["amount"] = -total if item.get("kind") == "spend" else total
        users = repo.client.rest_get("app_users", {"select": "id,display_name,employee_no,department", "id": f"eq.{item['user_id']}", "limit": "1"})
        user = users[0] if users else {}
        item["employee_name"] = user.get("display_name") or "직원"
        item["employee_no"] = user.get("employee_no") or str(item.get("user_id") or "")[:8] or "-"
        item["department"] = user.get("department") or "-"
        item["amount"] = abs(int(item.get("amount") or item.get("product_price") or 0))
        if item.get("pay_type") == "voucher":
            item["remaining"] = int(repo.client.rpc("voucher_balance", {"p_user_id": item["user_id"]}) or 0)
        return {"ok": True, "data": item, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "거래 알림 상세를 불러오지 못했어요") from exc
