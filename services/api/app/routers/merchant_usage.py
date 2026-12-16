"""Restaurant 사용 내역: meals served, per day and company, and per month.

Same counting as the dashboard's usage basis (`merchant_revenue`): 사용수량 = meals
minus cancelled meals, 사용금액 = what each meal is worth on the usage basis. Read-only.
"""
from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth import bearer_token
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.routers.merchant_admin import KST, _error, _merchant_admin, _paged_get
from app.routers.merchant_revenue import PERSONAL, PERSONAL_NAME, _company_names, _instant, _party_of_meal, _usage_amount
from app.services.join_flow import JoinFlowError
from app.services.subsidy_charge import is_subsidy_charge

router = APIRouter(prefix="/admin/merchant/usage", tags=["merchant-admin"])

MAX_PERIOD_DAYS = 731


def _bounds(period_from: date | None, period_to: date | None) -> tuple[str, str] | None:
    """UTC instants of the KST period; None = the whole history (both dates left out)."""
    if period_from is None and period_to is None:
        return None
    if period_from is None or period_to is None:
        raise _error(422, "INVALID_DATE_RANGE", "조회 시작일과 종료일을 함께 골라 주세요")
    if period_from > period_to:
        raise _error(422, "INVALID_DATE_RANGE", "조회 시작일은 종료일보다 늦을 수 없어요")
    if (period_to - period_from).days + 1 > MAX_PERIOD_DAYS:
        raise _error(422, "INVALID_DATE_RANGE", f"조회 기간은 최대 {MAX_PERIOD_DAYS}일까지 선택할 수 있어요")
    start = datetime.combine(period_from, time.min, tzinfo=KST)
    end = datetime.combine(period_to + timedelta(days=1), time.min, tzinfo=KST)
    return start.astimezone(timezone.utc).isoformat(), end.astimezone(timezone.utc).isoformat()


def _months(first: str, last: str) -> list[str]:
    year, month = int(first[:4]), int(first[5:7])
    out = []
    while f"{year:04d}-{month:02d}" <= last:
        out.append(f"{year:04d}-{month:02d}")
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return out


def _usage(repo: JoinRepository, merchant_id: str, bounds: tuple[str, str] | None,
           period_from: date | None, period_to: date | None, company: str | None) -> dict:
    params = {
        "select": "id,company_id,amount,kind,pay_type,company_subsidy_amount,settlement_total_amount,flags,created_at",
        "merchant_id": f"eq.{merchant_id}", "kind": "in.(spend,refund,cancel)", "order": "created_at.desc,id.desc",
    }
    if bounds:
        params["and"] = f"(created_at.gte.{bounds[0]},created_at.lt.{bounds[1]})"
    meals = [row for row in _paged_get(repo, "meal_transactions", params) if not is_subsidy_charge(row)]

    # The company filter lists every company this restaurant has a contract with or served in the period.
    linked = {str(row["company_id"]) for row in _paged_get(repo, "merchant_companies", {
        "select": "company_id", "merchant_id": f"eq.{merchant_id}"}) if row.get("company_id")}
    seen = {_party_of_meal(row) for row in meals}
    names = _company_names(repo, (linked | seen) - {PERSONAL})
    name_of = lambda key: PERSONAL_NAME if key == PERSONAL else names.get(key, "거래처")  # noqa: E731
    companies = sorted(({"key": key, "name": name_of(key)} for key in (linked | seen) - {PERSONAL}), key=lambda item: item["name"])
    companies.append({"key": PERSONAL, "name": PERSONAL_NAME})

    daily: dict[tuple[str, str], dict] = {}
    monthly: dict[str, dict] = {}
    for row in meals:
        key = _party_of_meal(row)
        at = _instant(row.get("created_at"))
        if at is None or (company and key != company):
            continue
        day = at.astimezone(KST).date().isoformat()
        count = 1 if row.get("kind") == "spend" else -1
        amount = _usage_amount(row)
        item = daily.setdefault((day, key), {"date": day, "key": key, "name": name_of(key), "count": 0, "amount": 0})
        item["count"] += count
        item["amount"] += amount
        month = monthly.setdefault(day[:7], {"ym": day[:7], "count": 0, "amount": 0})
        month["count"] += count
        month["amount"] += amount

    # A day whose only meal was cancelled leaves nothing to show.
    rows = [item for item in daily.values() if item["count"] or item["amount"]]
    rows.sort(key=lambda item: (item["date"], item["key"] == PERSONAL, item["name"]))
    rows.sort(key=lambda item: item["date"], reverse=True)
    if period_from and period_to:
        span = _months(period_from.isoformat()[:7], period_to.isoformat()[:7])
    else:
        span = _months(min(monthly), max(monthly)) if monthly else []
    months = [monthly.get(ym, {"ym": ym, "count": 0, "amount": 0}) for ym in span]
    return {
        "companies": companies, "daily": rows, "monthly": months,
        "total": {"count": sum(item["count"] for item in rows), "amount": sum(item["amount"] for item in rows)},
    }


@router.get("")
def merchant_usage(period_from: date | None = Query(default=None, alias="from"),
                   period_to: date | None = Query(default=None, alias="to"),
                   company: str | None = Query(default=None, pattern=r"^(personal|[0-9a-fA-F-]{36})$"),
                   token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        bounds = _bounds(period_from, period_to)
        key = None if company is None else (PERSONAL if company == PERSONAL else company.lower())
        data = _usage(repo, merchant_id, bounds, period_from, period_to, key)
        return {"ok": True, "data": {
            "from": period_from.isoformat() if period_from else None,
            "to": period_to.isoformat() if period_to else None, "company": key, **data}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "사용 내역을 불러오지 못했어요") from exc
