import base64
import binascii
import logging
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import Response

from app.acting import acting_actor
from app.auth import bearer_token
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.routers.products import FALLBACK_DAILY_MENU, today_kst
from app.schemas import DailyMenuUpsertRequest, EmployeeBulkConfirmRequest, EmployeeInviteCreateRequest, EmployeeLimitUpdateRequest, EmployeePointAdjustRequest, EmployeePointChargeRequest, EmployeeProfileUpdateRequest, ImageDeleteRequest, ImageUploadRequest, JoinDecisionRequest, MealPolicyUpdateRequest
from app.routers.pay import daily_count_limit_of, meal_policy_row
from app.services import daily_menu
from app.services.subsidy_charge import is_subsidy_charge, without_subsidy_charges
from app.services.employee_bulk import BulkFileError, RawEmployeeRow, build_template, normalize_phone, read_employee_file, validate_rows
from app.services.join_flow import JoinFlowError
from app.services.product_images import ProductImageError, managed_image_path, normalize_product_image
from app.services.push_notifications import send_individual_point_push

# The column default of app_users.monthly_limit (infra/migrations/0011).
DEFAULT_MONTHLY_LIMIT = 200000

router = APIRouter(prefix="/admin", tags=["admin"])
MAX_IMAGE_BYTES = 5 * 1024 * 1024
IMAGE_TYPES = {
    "image/jpeg": ("jpg", (b"\xff\xd8\xff",)),
    "image/png": ("png", (b"\x89PNG\r\n\x1a\n",)),
    "image/webp": ("webp", (b"RIFF",)),
    "image/gif": ("gif", (b"GIF87a", b"GIF89a")),
}
logger = logging.getLogger(__name__)


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _handle_join_error(exc: JoinFlowError) -> HTTPException:
    status = 403 if str(exc.code) == "FORBIDDEN" else 400
    return _error(status, str(exc.code), exc.message)


@router.get("/join-requests")
def list_join_requests(token: str = Depends(bearer_token)):
    try:
        rows = JoinRepository().list_pending_join_requests(actor_token=token)
        return {"ok": True, "data": {"items": rows}, "error": None}
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "Supabase 처리 중 오류가 발생했어요") from exc


@router.post("/join-requests/{user_id}/approve")
def approve_join_request(user_id: str, _: JoinDecisionRequest | None = None, token: str = Depends(bearer_token)):
    try:
        row = JoinRepository().approve(actor_token=token, user_id=user_id)
        return {"ok": True, "data": row, "error": None}
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "Supabase 처리 중 오류가 발생했어요") from exc


@router.post("/join-requests/{user_id}/reject")
def reject_join_request(user_id: str, payload: JoinDecisionRequest, token: str = Depends(bearer_token)):
    if not payload.reason:
        raise _error(400, "REASON_REQUIRED", "거절 사유를 입력해 주세요")
    try:
        row = JoinRepository().reject(actor_token=token, user_id=user_id, reason=payload.reason)
        return {"ok": True, "data": row, "error": None}
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "Supabase 처리 중 오류가 발생했어요") from exc


def _company_admin(repo: JoinRepository, token: str, *, acting: str | None = None):
    """The company admin behind this token.

    `acting` names the action for endpoints a platform admin may use on a company's
    behalf (header X-Acting-Company, see app/acting.py). Endpoints that do not pass it
    refuse a platform admin exactly as before.
    """
    actor_auth = repo.auth_user_from_token(token)
    actor = repo.get_profile(actor_auth.id, email=actor_auth.email)
    if acting:
        stand_in = acting_actor(repo, actor, action=acting)
        if stand_in is not None:
            return stand_in
    if actor is None or actor.role != "company_admin" or actor.status != "active" or not actor.company_id:
        raise JoinFlowError("FORBIDDEN", "회사관리자만 조회할 수 있어요")
    return actor


def _month_bounds() -> tuple[str, str]:
    now = datetime.now(timezone.utc)
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    if start.month == 12:
        next_month = start.replace(year=start.year + 1, month=1)
    else:
        next_month = start.replace(month=start.month + 1)
    return start.isoformat(), next_month.isoformat()


def _paged_rest_get(repo: JoinRepository, table: str, params: dict[str, str]) -> list[dict]:
    rows: list[dict] = []
    page_size = 500
    while True:
        page_params = {**params, "limit": str(page_size), "offset": str(len(rows))}
        page = repo.client.rest_get(table, page_params)
        rows.extend(page)
        if len(page) < page_size:
            return rows


def _bulk_existing(repo: JoinRepository, company_id: str) -> tuple[set[str], set[str]]:
    params = {"select": "phone,employee_no", "company_id": f"eq.{company_id}", "order": "id.asc"}
    users = _paged_rest_get(repo, "app_users", params)
    invites = _paged_rest_get(repo, "employee_bulk_invites", params)
    phones = {str(row["phone"]) for row in users + invites if row.get("phone")}
    employee_nos = {str(row["employee_no"]) for row in users + invites if row.get("employee_no")}
    return phones, employee_nos


@router.get("/employees/template")
def employee_bulk_template(layout: str = "basic", token: str = Depends(bearer_token)):
    """`layout=team`: the form with a 팀 column (부서, 팀, 이름, 사번, 전화번호)."""
    repo = JoinRepository()
    try:
        _company_admin(repo, token, acting="employees.template")
        if layout not in ("basic", "team"):
            raise _error(422, "INVALID_TEMPLATE_LAYOUT", "양식 종류를 확인해 주세요")
        name = "employee_bulk_template_team.xlsx" if layout == "team" else "employee_bulk_template.xlsx"
        return Response(
            content=build_template(with_team=layout == "team"),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename={name}"},
        )
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc


@router.post("/employees/bulk-upload/parse")
async def parse_employee_bulk(file: UploadFile = File(...), token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token, acting="employees.bulk_parse")
        assert actor.company_id is not None
        content = await file.read(10 * 1024 * 1024 + 1)
        if len(content) > 10 * 1024 * 1024:
            raise BulkFileError("파일은 10MB 이하여야 해요")
        rows = read_employee_file(file.filename or "", content)
        phones, employee_nos = _bulk_existing(repo, actor.company_id)
        result = validate_rows(rows, company_id=actor.company_id, existing_phones=phones, existing_employee_nos=employee_nos)
        return {"ok": True, "data": result, "error": None}
    except BulkFileError as exc:
        raise _error(400, "INVALID_BULK_FILE", str(exc)) from exc
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "직원 중복 정보를 확인하지 못했어요") from exc


@router.post("/employees/bulk-upload/confirm")
def confirm_employee_bulk(payload: EmployeeBulkConfirmRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token, acting="employees.bulk_confirm")
        assert actor.company_id is not None
        submitted = [RawEmployeeRow(
            row=row.row, department=row.department, name=row.name,
            employee_no=row.employee_no, phone=row.phone, auto_generated=row.auto_generated,
        ) for row in payload.valid_rows]
        phones, employee_nos = _bulk_existing(repo, actor.company_id)
        checked = validate_rows(submitted, company_id=actor.company_id, existing_phones=phones, existing_employee_nos=employee_nos)
        if checked["errors"] or len(checked["valid"]) != len(submitted):
            raise HTTPException(status_code=422, detail={
                "code": "BULK_ROWS_INVALID",
                "message": "미리보기 이후 데이터가 변경되었어요. 파일을 다시 확인해 주세요",
                "errors": checked["errors"],
            })
        rpc_rows = [{
            "department": row["department"], "display_name": row["name"],
            "employee_no": row["employee_no"], "phone": row["phone"],
        } for row in checked["valid"]]
        created_count = repo.client.rpc("confirm_employee_bulk_invites", {
            "p_company_id": actor.company_id, "p_rows": rpc_rows,
        })
        return {"ok": True, "data": {"created_count": int(created_count)}, "error": None}
    except HTTPException:
        raise
    except BulkFileError as exc:
        raise _error(422, "BULK_ROWS_INVALID", str(exc)) from exc
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if any(code in exc.body for code in ("DUPLICATE_", "INVALID_BULK")) or exc.status == 409:
            raise _error(422, "BULK_ROWS_CHANGED", "다른 등록과 중복됐어요. 파일을 다시 업로드해 주세요") from exc
        raise _error(502, "SUPABASE_ERROR", "직원 초대를 저장하지 못했어요") from exc


_INVITE_REASONS = {
    "이름 누락": "이름을 입력해 주세요",
    "전화번호 형식 오류": "전화번호 형식을 확인해 주세요 (예: 010-1234-5678)",
    "이미 등록된 번호": "이미 등록된 번호예요",
    "이미 등록된 사번": "이미 등록된 사번이에요",
}


@router.post("/employees/invites")
def create_employee_invite(payload: EmployeeInviteCreateRequest, token: str = Depends(bearer_token)):
    """Add one employee by hand. Same validation and storage as one bulk-file row,
    so joining works the same way (new signup links at once, an existing member is asked)."""
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token, acting="employees.add")
        assert actor.company_id is not None
        phones, employee_nos = _bulk_existing(repo, actor.company_id)
        checked = validate_rows(
            [RawEmployeeRow(row=2, department=payload.department, name=payload.name,
                            employee_no=payload.employee_no, phone=normalize_phone(payload.phone))],
            company_id=actor.company_id, existing_phones=phones, existing_employee_nos=employee_nos,
        )
        if checked["errors"] or len(checked["valid"]) != 1:
            reason = checked["errors"][0]["reason"] if checked["errors"] else ""
            raise _error(422, "EMPLOYEE_INVITE_INVALID", _INVITE_REASONS.get(reason, "입력한 내용을 확인해 주세요"))
        row = checked["valid"][0]
        created_count = repo.client.rpc("confirm_employee_bulk_invites", {
            "p_company_id": actor.company_id,
            "p_rows": [{"department": row["department"], "display_name": row["name"],
                        "employee_no": row["employee_no"], "phone": row["phone"]}],
        })
        if int(created_count or 0) != 1:
            raise _error(422, "EMPLOYEE_INVITE_INVALID", "이미 등록된 번호예요")
        return {"ok": True, "data": {"invite": {
            "display_name": row["name"], "phone": row["phone"], "department": row["department"],
            "employee_no": row["employee_no"], "status": "invited"}}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if any(code in exc.body for code in ("DUPLICATE_", "INVALID_BULK")) or exc.status == 409:
            raise _error(422, "EMPLOYEE_INVITE_INVALID", "이미 등록된 번호 또는 사번이에요") from exc
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "직원을 등록하지 못했어요") from exc


@router.delete("/employees/bulk-invites/{invite_id}")
def delete_bulk_invite(invite_id: str, token: str = Depends(bearer_token)):
    """Remove a registered-but-not-joined row (typo, person who will not join).

    Only rows of the admin's own company that nobody has claimed: the status filter
    is part of the delete, so a row claimed a moment earlier is left alone."""
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token, acting="employees.delete_staged")
        invite_id = invite_id.removeprefix("bulk:")
        try:
            uuid.UUID(invite_id)
        except ValueError as exc:
            raise _error(404, "INVITE_NOT_FOUND", "등록 정보를 찾을 수 없어요") from exc
        deleted = repo.client.rest_delete("employee_bulk_invites", {
            "id": f"eq.{invite_id}", "company_id": f"eq.{actor.company_id}", "status": "in.(invited,declined)",
        })
        if not deleted:
            raise _error(404, "INVITE_NOT_FOUND", "이미 가입했거나 삭제된 직원이에요")
        return {"ok": True, "data": {"deleted": True}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "삭제하지 못했어요") from exc


@router.delete("/employees/{user_id}")
def remove_employee(user_id: str, token: str = Depends(bearer_token)):
    """Take a member off this company (사원 삭제).

    The person's app account stays: they become a personal member again, so another
    company can register and link them (e.g. test company → the real one). Past meals,
    settlements and vouchers keep their records. Company points must be settled first,
    because they are the company's money."""
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token, acting="employees.remove")
        try:
            uuid.UUID(user_id)
        except ValueError as exc:
            raise _error(404, "EMPLOYEE_NOT_FOUND", "직원을 찾을 수 없어요") from exc
        own = {"id": f"eq.{user_id}", "company_id": f"eq.{actor.company_id}", "role": "eq.employee"}
        rows = repo.client.rest_get("app_users", {"select": "id,display_name,point_balance,point_reserved", **own, "limit": "1"})
        if not rows:
            raise _error(404, "EMPLOYEE_NOT_FOUND", "이미 삭제됐거나 이 회사 직원이 아니에요")
        points = int(rows[0].get("point_balance") or 0)
        if points > 0 or int(rows[0].get("point_reserved") or 0) > 0:
            raise _error(409, "EMPLOYEE_HAS_POINTS", f"포인트 {points:,} P가 남아 있어요. 직원 관리에서 목표 잔액을 0으로 조정한 뒤 삭제해 주세요")
        # The filter repeats company and role, so a member who moved a moment ago is left alone.
        patched = repo.client.rest_patch("app_users", own, {
            "role": "customer", "company_id": None, "group_id": None, "employee_no": None,
            # monthly_limit is NOT NULL in the table (default 200000): writing null there refused the whole
            # update, so nobody could be removed. A personal member carries the default like any new account.
            "department": None, "monthly_limit": DEFAULT_MONTHLY_LIMIT, "approved_at": None, "rejected_at": None, "status": "active",
        })
        if not patched:
            raise _error(404, "EMPLOYEE_NOT_FOUND", "이미 삭제됐거나 이 회사 직원이 아니에요")
        # This company's registration row for the person goes too, so the app does not offer it again.
        repo.client.rest_delete("employee_bulk_invites", {"company_id": f"eq.{actor.company_id}", "claimed_by": f"eq.{user_id}"})
        logger.info("employee removed: company=%s user=%s by=%s", actor.company_id, user_id, actor.id)
        return {"ok": True, "data": {"removed": True}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "직원을 삭제하지 못했어요") from exc


@router.get("/employees")
def list_employees(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token, acting="employees.list")
        migration_required = False
        try:
            employees = _paged_rest_get(repo,
                "app_users",
                {"select": "id,display_name,employee_no,phone,department,status,monthly_limit,point_balance,approved_at,created_at", "company_id": f"eq.{actor.company_id}", "role": "eq.employee", "order": "created_at.desc"},
            )
        except SupabaseHttpError as exc:
            if "monthly_limit" not in exc.body and "PGRST204" not in exc.body:
                raise
            migration_required = True
            employees = _paged_rest_get(repo,
                "app_users",
                {"select": "id,display_name,status,approved_at,created_at", "company_id": f"eq.{actor.company_id}", "role": "eq.employee", "order": "created_at.desc"},
            )
        bulk_migration_required = migration_required
        staged_invites = []
        if not migration_required:
            try:
                staged_invites = _paged_rest_get(repo,
                    "employee_bulk_invites",
                    {"select": "*", "company_id": f"eq.{actor.company_id}", "status": "in.(invited,declined)", "order": "created_at.desc"},
                )
                staged_invites = [{
                    "id": row["id"], "display_name": row.get("display_name"), "employee_no": row.get("employee_no"),
                    "phone": row.get("phone"), "department": row.get("department"), "status": row.get("status"),
                    "created_at": row.get("created_at"),
                    # 'declined': the member was asked in the app and refused (0078).
                    "declined_at": row.get("declined_at"),
                } for row in staged_invites]
            except SupabaseHttpError as exc:
                if "employee_bulk_invites" not in exc.body and "PGRST205" not in exc.body:
                    raise
                bulk_migration_required = True
        user_ids = [row["id"] for row in employees]
        start_iso, end_iso = _month_bounds()
        month_start = datetime.fromisoformat(start_iso)
        month_end = datetime.fromisoformat(end_iso)
        tx_rows = []
        if user_ids:
            tx_rows = _paged_rest_get(repo,
                "meal_transactions",
                {
                    "select": "user_id,amount,kind,is_demo,settlement_total_amount,flags,created_at",
                    "company_id": f"eq.{actor.company_id}",
                    "created_at": f"gte.{start_iso}",
                    "order": "id.asc",
                },
            )
        stats = {user_id: {"used": 0, "recent": None} for user_id in user_ids}
        for tx in tx_rows:
            user_id = tx.get("user_id")
            if user_id not in stats or tx.get("kind") != "spend" or is_subsidy_charge(tx):
                continue
            created = tx.get("created_at")
            if not created:
                continue
            created_dt = datetime.fromisoformat(created.replace("Z", "+00:00"))
            if not (month_start <= created_dt < month_end):
                continue
            display_amount = tx.get("settlement_total_amount") if tx.get("is_demo") else tx.get("amount")
            stats[user_id]["used"] += abs(int(display_amount or 0))
            if stats[user_id]["recent"] is None or created > stats[user_id]["recent"]:
                stats[user_id]["recent"] = created
        items = []
        point_rows = _paged_rest_get(repo, "point_transactions", {"select": "user_id,amount,created_at", "company_id": f"eq.{actor.company_id}", "type": "eq.charge", "order": "created_at.desc"}) if user_ids and not migration_required else []
        recent_charge = {}
        for point in point_rows:
            recent_charge.setdefault(point["user_id"], point)
        for employee in employees:
            employee_stats = stats.get(employee["id"], {"used": 0, "recent": None})
            items.append({
                **employee,
                "monthly_limit": employee.get("monthly_limit") if employee.get("monthly_limit") is not None else 200000,
                "month_used": employee_stats["used"],
                "recent_used_at": employee_stats["recent"],
                "point_balance": int(employee.get("point_balance") or 0),
                "recent_point_charge": recent_charge.get(employee["id"]),
            })
        items.extend({
            **invite,
            "id": f"bulk:{invite['id']}",
            "is_staged": True,
            "monthly_limit": 200000,
            "month_used": 0,
            "recent_used_at": None,
        } for invite in staged_invites)
        return {"ok": True, "data": {
            "items": items,
            "migration_required": migration_required,
            "bulk_migration_required": bulk_migration_required,
        }, "error": None}
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "직원 목록을 불러오는 중 오류가 발생했어요") from exc


@router.post("/employees/bulk-invites/{invite_id}/reinvite")
def reinvite_bulk_invite(invite_id: str, token: str = Depends(bearer_token)):
    """Offer the company again to a registered member who declined in the app."""
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token, acting="employees.reinvite")
        invite_id = invite_id.removeprefix("bulk:")
        try:
            uuid.UUID(invite_id)
        except ValueError as exc:
            raise _error(404, "INVITE_NOT_FOUND", "초대를 찾을 수 없어요") from exc
        changed = repo.client.rpc("reinvite_employee_bulk_invite", {
            "p_company_id": actor.company_id, "p_invite_id": invite_id,
        })
        if changed is not True:
            raise _error(404, "INVITE_NOT_FOUND", "다시 초대할 수 있는 상태가 아니에요")
        return {"ok": True, "data": {"status": "invited"}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "다시 초대하지 못했어요") from exc


@router.patch("/employees/{user_id}/limit")
def update_employee_limit(user_id: str, payload: EmployeeLimitUpdateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token)
        rows = repo.client.rest_get("app_users", {"select": "id,company_id,role", "id": f"eq.{user_id}", "company_id": f"eq.{actor.company_id}", "role": "eq.employee", "limit": "1"})
        if not rows:
            raise _error(404, "EMPLOYEE_NOT_FOUND", "직원을 찾을 수 없어요")
        updated = repo.client.rest_patch("app_users", {"id": f"eq.{user_id}"}, {"monthly_limit": payload.monthly_limit})[0]
        return {"ok": True, "data": {"employee": updated}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if "monthly_limit" in exc.body or "PGRST204" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0011_employee_monthly_limit.sql 적용 후 한도를 저장할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "직원 한도를 저장하는 중 오류가 발생했어요") from exc


@router.patch("/employees/{user_id}")
def update_employee_profile(user_id: str, payload: EmployeeProfileUpdateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token, acting="employees.update")
        rows = repo.client.rest_get("app_users", {"select": "id,company_id,role", "id": f"eq.{user_id}", "company_id": f"eq.{actor.company_id}", "role": "eq.employee", "limit": "1"})
        if not rows:
            raise _error(404, "EMPLOYEE_NOT_FOUND", "직원을 찾을 수 없어요")
        updated = repo.client.rpc("update_company_employee_no", {
            "p_company_id": actor.company_id,
            "p_user_id": user_id,
            "p_employee_no": payload.employee_no,
        })
        patched = repo.client.rest_patch(
            "app_users",
            {"id": f"eq.{user_id}", "company_id": f"eq.{actor.company_id}", "role": "eq.employee"},
            {"department": payload.department, "display_name": payload.display_name, "phone": payload.phone},
        )
        if patched:
            updated = patched[0]
        return {"ok": True, "data": {"employee": updated}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if "DUPLICATE_EMPLOYEE_NO" in exc.body:
            raise _error(409, "DUPLICATE_EMPLOYEE_NO", "이미 사용 중이거나 초대 대기 중인 사번이에요") from exc
        if "update_company_employee_no" in exc.body or "PGRST202" in exc.body or "PGRST204" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0017 마이그레이션 적용 후 사번을 저장할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "직원 정보를 저장하는 중 오류가 발생했어요") from exc


def _meal_policy_data(row: dict | None) -> dict:
    windows = row.get("meal_windows") if row else None
    if not windows:
        return {
            "enabled": False,
            "lunch_enabled": True,
            "dinner_enabled": True,
            "lunch_start": "11:00",
            "lunch_end": "14:00",
            "dinner_start": "17:30",
            "dinner_end": "20:30",
            "daily_count_limit": daily_count_limit_of(row),
        }
    by_name = {item.get("name"): item for item in windows if isinstance(item, dict)}
    lunch = by_name.get("중식")
    dinner = by_name.get("석식")
    # Restricted when at least one named meal window is stored; a window that is
    # missing is switched off (e.g. lunch only).
    enabled = bool(lunch or dinner)
    return {
        "enabled": enabled,
        "lunch_enabled": bool(lunch) or not enabled,
        "dinner_enabled": bool(dinner) or not enabled,
        "lunch_start": (lunch or {}).get("start", "11:00"),
        "lunch_end": (lunch or {}).get("end", "14:00"),
        "dinner_start": (dinner or {}).get("start", "17:30"),
        "dinner_end": (dinner or {}).get("end", "20:30"),
        # Company-paid meals one employee may have per day; None = no limit.
        "daily_count_limit": daily_count_limit_of(row),
    }


def _policy_windows(payload: MealPolicyUpdateRequest) -> list[dict]:
    if not payload.enabled:
        return [{"name": "상시", "start": "00:00", "end": "23:59", "per_meal_limit": 10000000}]
    windows = []
    if payload.lunch_enabled:
        windows.append({"name": "중식", "start": payload.lunch_start, "end": payload.lunch_end, "per_meal_limit": 10000000})
    if payload.dinner_enabled:
        windows.append({"name": "석식", "start": payload.dinner_start, "end": payload.dinner_end, "per_meal_limit": 10000000})
    return windows


@router.get("/meal-policy")
def get_meal_policy(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token)
        row = meal_policy_row(repo, actor.company_id, "id,meal_windows,daily_limit,weekend_allowed")
        return {"ok": True, "data": _meal_policy_data(row), "error": None}
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "식대 사용시간 설정을 불러오는 중 오류가 발생했어요") from exc


@router.put("/meal-policy")
def update_meal_policy(payload: MealPolicyUpdateRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token)
        rows = repo.client.rest_get("meal_policies", {"select": "id", "company_id": f"eq.{actor.company_id}", "group_id": "is.null", "limit": "1"})
        body = {
            "company_id": actor.company_id,
            "group_id": None,
            "meal_windows": _policy_windows(payload),
            "daily_limit": None,
            "weekend_allowed": True,
            "daily_count_limit": payload.daily_count_limit,
        }

        def save(values: dict) -> dict:
            if rows:
                return repo.client.rest_patch("meal_policies", {"id": f"eq.{rows[0]['id']}"}, values)[0]
            return repo.client.rest_post("meal_policies", values)[0]

        try:
            row = save(body)
        except SupabaseHttpError as exc:
            # Column from migration 0083 not there yet: hours still save, a count cannot.
            if "daily_count_limit" not in (exc.body or ""):
                raise
            if payload.daily_count_limit is not None:
                raise _error(400, "MIGRATION_REQUIRED", "하루 사용 횟수 설정은 아직 준비 중이에요") from exc
            row = save({key: value for key, value in body.items() if key != "daily_count_limit"})
        return {"ok": True, "data": _meal_policy_data(row), "error": None}
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "식대 사용시간 설정을 저장하는 중 오류가 발생했어요") from exc


def _change_employee_points(user_id: str, mode: str, value: int, reason: str, confirmed: bool, token: str):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token)
        result = repo.client.rpc("company_admin_change_points", {"p_admin_id": actor.id, "p_employee_id": user_id, "p_mode": mode, "p_value": value, "p_reason": reason, "p_confirmed": confirmed})
        if mode == "charge":
            try:
                rows = repo.client.rest_get("device_tokens", {"select": "fcm_token", "account_id": f"eq.{user_id}", "is_active": "eq.true"})
                send_individual_point_push(tokens=[row["fcm_token"] for row in rows], amount=value, balance=int(result["point_balance"]))
            except Exception:
                logger.exception("Point charge committed but push failed for %s", user_id)
        return {"ok": True, "data": result, "error": None}
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        for code, status in {"EMPLOYEE_NOT_FOUND": 404, "REASON_REQUIRED": 422, "WELFARE_DEDUCTION_CONFIRMATION_REQUIRED": 422, "INVALID_TARGET_BALANCE": 409, "NO_CHANGE": 409}.items():
            if code in exc.body:
                raise _error(status, code, code) from exc
        raise _error(502, "POINT_CHANGE_FAILED", "포인트 변경을 저장하지 못했어요") from exc


@router.post("/employees/{user_id}/points/charge")
def charge_employee_points(user_id: str, payload: EmployeePointChargeRequest, token: str = Depends(bearer_token)):
    return _change_employee_points(user_id, "charge", payload.amount, "관리자 직접 충전", True, token)


@router.post("/employees/{user_id}/points/adjust")
def adjust_employee_points(user_id: str, payload: EmployeePointAdjustRequest, token: str = Depends(bearer_token)):
    return _change_employee_points(user_id, "adjust", payload.target_balance, "관리자 잔액 조정", False, token)


@router.get("/employees/{user_id}/points")
def employee_points(user_id: str, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token)
        employees = repo.client.rest_get("app_users", {"select": "id,display_name,point_balance", "id": f"eq.{user_id}", "company_id": f"eq.{actor.company_id}", "role": "eq.employee", "limit": "1"})
        if not employees:
            raise _error(404, "EMPLOYEE_NOT_FOUND", "직원을 찾을 수 없어요")
        items = repo.client.rest_get("point_transactions", {"select": "id,type,amount,balance_after,reason,processed_by,related_voucher_id,related_order_id,created_at", "user_id": f"eq.{user_id}", "order": "created_at.desc", "limit": "100"})
        return {"ok": True, "data": {"employee": employees[0], "items": items}, "error": None}
    except HTTPException: raise
    except JoinFlowError as exc: raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc: raise _error(502, "POINT_HISTORY_FAILED", "포인트 내역을 불러오지 못했어요") from exc


@router.get("/employees/{user_id}/transactions")
def employee_transactions(user_id: str, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _company_admin(repo, token)
        rows = repo.client.rest_get("app_users", {"select": "id,display_name,employee_no,phone,department,company_id,role", "id": f"eq.{user_id}", "company_id": f"eq.{actor.company_id}", "role": "eq.employee", "limit": "1"})
        if not rows:
            raise _error(404, "EMPLOYEE_NOT_FOUND", "직원을 찾을 수 없어요")
        tx_rows = repo.client.rest_get(
            "meal_transactions",
            {"select": "id,amount,kind,tx_code,meal_window,is_demo,settlement_total_amount,product_name,product_price,merchant_id,flags,created_at", "user_id": f"eq.{user_id}", "order": "created_at.desc", "limit": "100"},
        )
        tx_rows = without_subsidy_charges(tx_rows)  # the employee's meals, not billing entries
        for tx in tx_rows:
            if tx.get("is_demo"):
                total = int(tx.get("settlement_total_amount") or 0)
                tx["amount"] = -total if tx.get("kind") == "spend" else total
        merchant_ids = sorted({str(row.get("merchant_id")) for row in tx_rows if row.get("merchant_id")})
        merchants = {}
        if merchant_ids:
            merchant_rows = repo.client.rest_get("merchants", {"select": "id,name", "id": f"in.({','.join(merchant_ids)})"})
            merchants = {row["id"]: row["name"] for row in merchant_rows}
        items = [{**row, "merchant_name": merchants.get(row.get("merchant_id"), "-")} for row in tx_rows]
        return {"ok": True, "data": {"employee": rows[0], "items": items}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "직원 이용내역을 불러오는 중 오류가 발생했어요") from exc


def _active_admin(repo: JoinRepository, token: str):
    actor_auth = repo.auth_user_from_token(token)
    actor = repo.get_profile(actor_auth.id, email=actor_auth.email)
    if actor is None or actor.role not in ("company_admin", "merchant_admin") or actor.status != "active":
        raise JoinFlowError("FORBIDDEN", "관리자만 이용할 수 있어요")
    return actor


def _admin_merchant(repo: JoinRepository, actor) -> dict:
    if actor.role == "merchant_admin":
        merchant_id = actor.merchant_id
        if not merchant_id:
            links = repo.client.rest_get(
                "merchant_admins",
                {"select": "merchant_id", "user_id": f"eq.{actor.id}", "limit": "1"},
            )
            merchant_id = links[0]["merchant_id"] if links else None
    else:
        if not actor.company_id:
            raise JoinFlowError("FORBIDDEN", "회사 정보가 없어요")
        links = repo.client.rest_get(
            "company_merchants",
            {"select": "merchant_id", "company_id": f"eq.{actor.company_id}", "is_active": "eq.true", "limit": "1"},
        )
        merchant_id = links[0]["merchant_id"] if links else None
    if not merchant_id:
        raise JoinFlowError("MERCHANT_NOT_FOUND", "운영 식당이 아직 연결되지 않았어요")
    merchants = repo.client.rest_get(
        "merchants",
        {"select": "id,name,category,avg_price,qr_token", "id": f"eq.{merchant_id}", "limit": "1"},
    )
    if not merchants:
        raise JoinFlowError("MERCHANT_NOT_FOUND", "운영 식당을 찾을 수 없어요")
    return merchants[0]



@router.post("/images")
def upload_merchant_image(payload: ImageUploadRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _active_admin(repo, token)
        merchant = _admin_merchant(repo, actor)
        image_type = payload.content_type.lower().split(";", 1)[0].strip()
        if image_type not in IMAGE_TYPES:
            raise _error(400, "INVALID_IMAGE_TYPE", "JPEG, PNG, WEBP, GIF 이미지만 업로드할 수 있어요")
        try:
            content = base64.b64decode(payload.data_base64.split(",", 1)[-1], validate=True)
        except (ValueError, binascii.Error) as exc:
            raise _error(400, "INVALID_IMAGE_DATA", "올바른 base64 이미지가 아니에요") from exc
        if not content or len(content) > MAX_IMAGE_BYTES:
            raise _error(400, "IMAGE_TOO_LARGE", "이미지는 5MB 이하여야 해요")
        extension, signatures = IMAGE_TYPES[image_type]
        valid_signature = any(content.startswith(signature) for signature in signatures)
        if image_type == "image/webp":
            valid_signature = valid_signature and len(content) >= 12 and content[8:12] == b"WEBP"
        if not valid_signature:
            raise _error(400, "INVALID_IMAGE_DATA", "파일 내용과 이미지 형식이 일치하지 않아요")
        object_path = f"{merchant['id']}/{uuid.uuid4().hex}.{extension}"
        image_url = repo.client.upload_public_object("merchant-images", object_path, content, image_type)
        return {"ok": True, "data": {"image_url": image_url, "filename": payload.filename, "content_type": image_type, "size": len(content)}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "IMAGE_UPLOAD_FAILED", "이미지 저장소 업로드에 실패했어요") from exc


@router.post("/product-images")
def upload_product_image(payload: ImageUploadRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _active_admin(repo, token)
        merchant = _admin_merchant(repo, actor)
        image_type = payload.content_type.lower().split(";", 1)[0].strip()
        if image_type not in {"image/jpeg", "image/png", "image/webp"}:
            raise _error(400, "INVALID_IMAGE_TYPE", "JPG, PNG, WEBP 이미지만 업로드할 수 있어요")
        try:
            content = base64.b64decode(payload.data_base64.split(",", 1)[-1], validate=True)
        except (ValueError, binascii.Error) as exc:
            raise _error(400, "INVALID_IMAGE_DATA", "올바른 base64 이미지가 아니에요") from exc
        if not content or len(content) > MAX_IMAGE_BYTES:
            raise _error(400, "IMAGE_TOO_LARGE", "크롭된 이미지는 5MB 이하여야 해요")
        try:
            encoded = normalize_product_image(content)
        except ProductImageError as exc:
            raise _error(400, "INVALID_PRODUCT_IMAGE", str(exc)) from exc
        object_path = f"{merchant['id']}/products/{uuid.uuid4().hex}.webp"
        image_url = repo.client.upload_public_object("merchant-images", object_path, encoded, "image/webp")
        return {"ok": True, "data": {"image_url": image_url, "filename": payload.filename, "content_type": "image/webp", "size": len(encoded), "width": 800, "height": 800}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "IMAGE_UPLOAD_FAILED", "상품 이미지 저장소 업로드에 실패했어요") from exc


@router.delete("/product-images")
def delete_product_image(payload: ImageDeleteRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _active_admin(repo, token)
        merchant = _admin_merchant(repo, actor)
        object_path = managed_image_path(
            payload.image_url,
            repo.client.settings.supabase_url,
            "merchant-images",
            merchant["id"],
        )
        if object_path is None:
            raise _error(400, "INVALID_IMAGE_URL", "이 식당이 업로드한 이미지가 아니에요")
        reference_filters = {
            "select": "id",
            "merchant_id": f"eq.{merchant['id']}",
            "image_url": f"eq.{payload.image_url}",
            "limit": "1",
        }
        if repo.client.rest_get("merchant_products", reference_filters) or repo.client.rest_get("voucher_products", reference_filters):
            raise _error(409, "IMAGE_STILL_IN_USE", "현재 상품에서 사용 중인 이미지는 삭제할 수 없어요")
        repo.client.delete_public_objects("merchant-images", [object_path])
        return {"ok": True, "data": {"deleted": True}, "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "IMAGE_DELETE_FAILED", "상품 이미지 삭제에 실패했어요") from exc



@router.get("/daily-menu")
def get_daily_menu(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _active_admin(repo, token)
        merchant = _admin_merchant(repo, actor)
        try:
            repo.client.rest_delete(
                "merchant_daily_menus",
                {"merchant_id": f"eq.{merchant['id']}", "service_date": f"lt.{today_kst()}"},
            )
            rows = daily_menu.read_menus(repo.client, {
                "merchant_id": f"eq.{merchant['id']}",
                "service_date": f"gte.{today_kst()}",
                "order": "service_date.asc",
            })
            menus = rows
            menu = next((item for item in menus if item["service_date"] == today_kst()), None)
            migration_required = False
        except SupabaseHttpError as exc:
            if "image_url" in exc.body or "PGRST204" in exc.body:
                legacy_rows = repo.client.rest_get(
                    "merchant_daily_menus",
                    {"select": "id,merchant_id,service_date,title,menu_text,is_active,updated_at", "merchant_id": f"eq.{merchant['id']}", "service_date": f"gte.{today_kst()}", "order": "service_date.asc"},
                )
                menus = [{**item, "image_url": None} for item in legacy_rows]
                menu = next((item for item in menus if item["service_date"] == today_kst()), None)
                migration_required = True
            elif "PGRST205" in exc.body:
                menu = FALLBACK_DAILY_MENU
                menus = []
                migration_required = True
            else:
                raise
        return {"ok": True, "data": {"merchant": merchant, "today_menu": menu, "menus": menus, "service_date": today_kst(), "migration_required": migration_required}, "error": None}
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if exc.status in (401, 403):
            raise _error(401, "UNAUTHENTICATED", "로그인이 필요해요") from exc
        raise _error(502, "SUPABASE_ERROR", "오늘 메뉴를 불러오는 중 오류가 발생했어요") from exc


@router.put("/daily-menu")
def upsert_daily_menu(payload: DailyMenuUpsertRequest, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        actor = _active_admin(repo, token)
        merchant = _admin_merchant(repo, actor)
        service_date = payload.service_date.isoformat()
        if service_date < today_kst():
            raise _error(400, "PAST_DATE", "지난 날짜의 메뉴는 저장할 수 없어요")
        repo.client.rest_delete(
            "merchant_daily_menus",
            {"merchant_id": f"eq.{merchant['id']}", "service_date": f"lt.{today_kst()}"},
        )
        existing = repo.client.rest_get(
            "merchant_daily_menus",
            {"select": "id", "merchant_id": f"eq.{merchant['id']}", "service_date": f"eq.{service_date}", "limit": "1"},
        )
        values = {
            "merchant_id": merchant["id"],
            "service_date": service_date,
            "title": payload.title,
            "menu_text": payload.menu_text,
            "is_active": payload.is_active,
            "updated_at": datetime.now().isoformat(),
        }
        # The photo list when the page sends one; an older page sends its single photo.
        urls = daily_menu.clean_urls(payload.image_urls if payload.image_urls is not None else [payload.image_url])
        try:
            row = daily_menu.save_menu(repo.client, existing[0]["id"] if existing else None, values, urls)
        except daily_menu.PhotosNeedMigration as exc:
            raise _error(400, "MIGRATION_REQUIRED", "0099_daily_menu_photos.sql 적용 후 사진을 여러 장 저장할 수 있어요") from exc
        return {"ok": True, "data": row, "error": None}
    except JoinFlowError as exc:
        raise _handle_join_error(exc) from exc
    except SupabaseHttpError as exc:
        if "PGRST205" in exc.body or "image_url" in exc.body or "PGRST204" in exc.body:
            raise _error(400, "MIGRATION_REQUIRED", "0016_merchant_images_and_settlement_periods.sql 적용 후 오늘 메뉴 이미지를 저장할 수 있어요") from exc
        raise _error(502, "SUPABASE_ERROR", "오늘 메뉴를 저장하는 중 오류가 발생했어요") from exc
