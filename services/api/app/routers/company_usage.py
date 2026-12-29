from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth import bearer_token
from app.company_usage_schemas import CompanyMonthlyUsageResponse
from app.repositories.company_usage import CompanyUsageRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.services.join_flow import JoinFlowError
from app.services.subsidy_charge import company_charge

KST = timezone(timedelta(hours=9))

router = APIRouter(prefix="/admin/company-usage", tags=["company-usage"])


def get_company_usage_repository() -> CompanyUsageRepository:
    return CompanyUsageRepository()


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _database_error(exc: SupabaseHttpError) -> HTTPException:
    # PostgREST reports an absent RPC as PGRST202/404. This can occur briefly when
    # API code reaches production before migration 0040; report it explicitly and
    # never substitute dashboard mock data.
    if "PGRST202" in exc.body or (
        "company_monthly_usage" in exc.body and "schema cache" in exc.body.lower()
    ):
        return _error(
            503,
            "COMPANY_USAGE_MIGRATION_REQUIRED",
            "회사 이용 내역 데이터베이스 마이그레이션이 필요해요",
        )
    if "COMPANY_USAGE_ACTOR_FORBIDDEN" in exc.body:
        return _error(403, "FORBIDDEN", "회사관리자만 이용 내역을 조회할 수 있어요")
    if "COMPANY_USAGE_MONTH_INVALID" in exc.body or "COMPANY_USAGE_INPUT_INVALID" in exc.body:
        return _error(422, "INVALID_PERIOD_YM", "조회 월은 YYYY-MM 형식이어야 해요")
    if exc.status in (401, 403):
        return _error(401, "UNAUTHENTICATED", "로그인이 필요해요")
    return _error(502, "SUPABASE_ERROR", "회사 이용 내역을 조회하지 못했어요")


def _with_usage_amount(data: object) -> object:
    """Until migration 0088 is applied the database has no usage_amount: show the
    company-charged amount instead (identical for ledger companies)."""
    if not isinstance(data, dict):
        return data
    rows = [data.get("summary"), *(data.get("daily") or []), *(data.get("employees") or [])]
    for row in rows:
        if isinstance(row, dict) and "usage_amount" not in row and "company_charge_amount" in row:
            row["usage_amount"] = row["company_charge_amount"]
    return data


@router.get("", response_model=CompanyMonthlyUsageResponse)
def company_monthly_usage(
    ym: str = Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$"),
    token: str = Depends(bearer_token),
    repo: CompanyUsageRepository = Depends(get_company_usage_repository),
):
    # Regex rejects malformed values; strptime also rejects impossible/calendar
    # values and non-zero-padded years without allowing a tenant-controlled ID.
    try:
        datetime.strptime(ym, "%Y-%m")
    except ValueError as exc:
        raise _error(422, "INVALID_PERIOD_YM", "조회 월은 YYYY-MM 형식이어야 해요") from exc

    try:
        actor = repo.actor(token)
        assert actor.company_id is not None
        data = _with_usage_amount(repo.monthly_usage(actor.id, actor.company_id, ym))
    except JoinFlowError as exc:
        raise _error(403, "FORBIDDEN", exc.message) from exc
    except SupabaseHttpError as exc:
        raise _database_error(exc) from exc
    return {"ok": True, "data": data, "error": None}


@router.get("/subsidy")
def company_monthly_subsidy(
    ym: str = Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$"),
    token: str = Depends(bearer_token),
    repo: CompanyUsageRepository = Depends(get_company_usage_repository),
):
    """보조금 내역: vouchers bought and the subsidy billed for them, on the purchase date (same basis as the settlement)."""
    try:
        start = datetime.strptime(ym, "%Y-%m").replace(tzinfo=KST)
    except ValueError as exc:
        raise _error(422, "INVALID_PERIOD_YM", "조회 월은 YYYY-MM 형식이어야 해요") from exc
    end = (start + timedelta(days=32)).replace(day=1)
    try:
        actor = repo.actor(token)
        assert actor.company_id is not None
        # A meal bills 0 when its voucher was charged at purchase, so it drops out here.
        rows = [row for row in repo.subsidy_rows(
            actor.company_id, start.astimezone(timezone.utc).isoformat(), end.astimezone(timezone.utc).isoformat())
            if not row.get("is_demo") and company_charge(row) > 0]
        people = repo.people(sorted({str(row["user_id"]) for row in rows if row.get("user_id")}))
    except JoinFlowError as exc:
        raise _error(403, "FORBIDDEN", exc.message) from exc
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "보조금 내역을 조회하지 못했어요") from exc

    daily: dict[str, dict] = {}
    employees: dict[str, dict] = {}
    for row in rows:
        sign = 1 if row.get("kind") == "spend" else -1
        user_id = str(row.get("user_id"))
        day = datetime.fromisoformat(str(row["created_at"]).replace("Z", "+00:00")).astimezone(KST).date().isoformat()
        for bucket, key in ((daily, day), (employees, user_id)):
            item = bucket.setdefault(key, {"count": 0, "amount": 0, "by_user": {}})
            item["count"] += sign
            item["amount"] += sign * company_charge(row)
            item["by_user"][user_id] = item["by_user"].get(user_id, 0) + sign

    def person(user_id: str) -> dict:
        user = people.get(user_id) or {}
        same = str(user.get("company_id")) == str(actor.company_id)   # moved away: no number or department
        return {"user_id": user_id, "display_name": (user.get("display_name") or "").strip() or "알 수 없는 사용자",
                "employee_no": user.get("employee_no") if same else None, "department": user.get("department") if same else None}

    people_rows = [{**person(user_id), "count": item["count"], "amount": item["amount"]}
                   for user_id, item in employees.items() if item["count"] or item["amount"]]
    people_rows.sort(key=lambda item: (-item["amount"], item["display_name"], item["user_id"]))
    return {"ok": True, "data": {
        "ym": ym,
        "count": sum(item["count"] for item in employees.values()),
        "amount": sum(item["amount"] for item in employees.values()),
        "daily": [{"date": day, "people": sum(1 for n in item["by_user"].values() if n > 0), "count": item["count"], "amount": item["amount"]}
                  for day, item in sorted(daily.items()) if item["count"] or item["amount"]],
        "employees": people_rows,
    }, "error": None}
