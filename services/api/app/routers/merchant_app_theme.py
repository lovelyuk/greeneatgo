"""The customer-app look a restaurant chooses for its customers (merchants.app_theme, migration 0098).

The app shows it to customers who left their own setting on "선택 안 함".
Everything here keeps working before 0098 is applied: reads answer "no choice", the write says what is missing.
"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, field_validator

from app.auth import bearer_token
from app.repositories.join_repository import JoinRepository
from app.repositories.supabase_http import SupabaseHttpError
from app.routers.merchant_admin import _error, _merchant_admin
from app.services.join_flow import JoinFlowError

router = APIRouter(prefix="/admin/merchant/app-theme", tags=["merchant-admin"])

# id -> the name the app's own picker shows. Order = the order of the app's picker.
APP_THEMES: dict[str, str] = {
    "sunny": "노랑",
    "green": "화이트 그린",
    "ticket": "종이 식권",
    "lemon": "레몬 화이트",
    "dark": "다크",
}
DEFAULT_APP_THEME = "sunny"


def _column_missing(exc: SupabaseHttpError) -> bool:
    return "PGRST204" in exc.body or "app_theme" in exc.body


def read_app_themes(repo: JoinRepository, merchant_ids: list[str]) -> dict[str, str | None]:
    """app_theme per restaurant. Any failure (the column not there yet, a hiccup) means "no choice": a look is never worth failing a list for."""
    if not merchant_ids:
        return {}
    try:
        rows = repo.client.rest_get("merchants", {
            "select": "id,app_theme", "id": f"in.({','.join(merchant_ids)})",
        })
    except SupabaseHttpError:
        return {}
    return {str(row.get("id")): row.get("app_theme") if row.get("app_theme") in APP_THEMES else None for row in rows}


class AppThemeUpdate(BaseModel):
    app_theme: str

    @field_validator("app_theme")
    @classmethod
    def known_theme(cls, value: str) -> str:
        if value not in APP_THEMES:
            raise ValueError("알 수 없는 테마예요")
        return value


def _payload(app_theme: str | None, migration_required: bool) -> dict:
    # A restaurant that never chose is on the default look: the screen always shows one of the five as on.
    return {
        "app_theme": app_theme if app_theme in APP_THEMES else DEFAULT_APP_THEME,
        "default_app_theme": DEFAULT_APP_THEME,
        "options": [{"id": theme_id, "label": label} for theme_id, label in APP_THEMES.items()],
        "migration_required": migration_required,
    }


@router.get("")
def get_app_theme(token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        try:
            rows = repo.client.rest_get("merchants", {"select": "id,app_theme", "id": f"eq.{merchant_id}", "limit": "1"})
        except SupabaseHttpError as exc:
            if not _column_missing(exc):
                raise
            return {"ok": True, "data": _payload(None, True), "error": None}
        if not rows:
            raise _error(404, "MERCHANT_NOT_FOUND", "식당 정보를 찾을 수 없어요")
        value = rows[0].get("app_theme")
        return {"ok": True, "data": _payload(value if value in APP_THEMES else None, False), "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "앱 테마 설정을 불러오지 못했어요") from exc


@router.put("")
def put_app_theme(payload: AppThemeUpdate, token: str = Depends(bearer_token)):
    repo = JoinRepository()
    try:
        _, merchant_id = _merchant_admin(repo, token)
        try:
            rows = repo.client.rest_patch("merchants", {"id": f"eq.{merchant_id}"}, {"app_theme": payload.app_theme})
        except SupabaseHttpError as exc:
            if _column_missing(exc):
                raise _error(400, "MIGRATION_REQUIRED", "0098_merchant_app_theme.sql 적용 후 앱 테마를 저장할 수 있어요") from exc
            raise
        if not rows:
            raise _error(404, "MERCHANT_NOT_FOUND", "식당 정보를 찾을 수 없어요")
        return {"ok": True, "data": _payload(payload.app_theme, False), "error": None}
    except HTTPException:
        raise
    except JoinFlowError as exc:
        raise _error(403, str(exc.code), exc.message) from exc
    except SupabaseHttpError as exc:
        raise _error(502, "SUPABASE_ERROR", "앱 테마를 저장하지 못했어요") from exc
