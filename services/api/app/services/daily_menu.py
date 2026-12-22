"""Photos of a day's buffet menu.

One menu has up to five photos, in order (``image_urls``, migration 0099). ``image_url`` is kept and is
always the first photo, so app versions that know a single photo keep working. Everything here also
works before 0099 is applied: reads fall back to the one photo, and a save of at most one photo goes
through without the new column.
"""
from __future__ import annotations

from app.repositories.supabase_http import SupabaseHttpError

TABLE = "merchant_daily_menus"
BASE_COLUMNS = "id,merchant_id,service_date,title,menu_text,image_url,is_active,updated_at"
MAX_IMAGES = 5


def _missing_photos_column(exc: SupabaseHttpError) -> bool:
    return "image_urls" in (exc.body or "")


def clean_urls(urls) -> list[str]:
    """Non-empty addresses, in order, without repeats, at most MAX_IMAGES."""
    out: list[str] = []
    for url in urls or []:
        if isinstance(url, str) and url.strip() and url.strip() not in out:
            out.append(url.strip())
    return out[:MAX_IMAGES]


def with_photos(row: dict) -> dict:
    """The row with ``image_urls`` always a list and ``image_url`` its first entry."""
    urls = clean_urls(row.get("image_urls")) or clean_urls([row.get("image_url")])
    return {**row, "image_urls": urls, "image_url": urls[0] if urls else None}


def read_menus(client, filters: dict) -> list[dict]:
    try:
        rows = client.rest_get(TABLE, {"select": f"{BASE_COLUMNS},image_urls", **filters})
    except SupabaseHttpError as exc:
        if not _missing_photos_column(exc):
            raise
        rows = client.rest_get(TABLE, {"select": BASE_COLUMNS, **filters})      # 0099 not applied yet
    return [with_photos(row) for row in rows]


class PhotosNeedMigration(Exception):
    """More than one photo was sent while the table still has room for one."""


def save_menu(client, existing_id: str | None, values: dict, urls: list[str]) -> dict:
    """Insert or update one menu with its photos."""
    full = {**values, "image_url": urls[0] if urls else None, "image_urls": urls}

    def write(row: dict) -> dict:
        if existing_id:
            return client.rest_patch(TABLE, {"id": f"eq.{existing_id}"}, row)[0]
        return client.rest_post(TABLE, row)[0]

    try:
        return with_photos(write(full))
    except SupabaseHttpError as exc:
        if not _missing_photos_column(exc):
            raise
        if len(urls) > 1:
            raise PhotosNeedMigration() from exc
        return with_photos(write({key: value for key, value in full.items() if key != "image_urls"}))
