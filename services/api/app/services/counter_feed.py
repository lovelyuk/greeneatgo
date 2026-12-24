"""Today's meal uses at one restaurant, for a view-only counter screen.

A second screen (kitchen, office) shows what the counter just accepted. It lists successful uses only:
refusals are never recorded, so there is nothing to show for them.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.repositories.supabase_http import SupabaseHttpError
from app.services.names import masked_name
from app.services.subsidy_charge import without_subsidy_charges

KST = timezone(timedelta(hours=9))
MAX_ITEMS = 12
ROW_LIMIT = 1000


def day_start_utc(now: datetime | None = None) -> str:
    """Midnight today in Korea, as a UTC timestamp for the query."""
    now = (now or datetime.now(timezone.utc)).astimezone(KST)
    return now.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc).isoformat()


def group_uses(rows: list[dict]) -> list[dict]:
    """One entry per scan. A scan that pays for several meals writes one row per meal with the same
    member and the same timestamp; purchase-time subsidy charges are billing rows, not meals."""
    uses: dict[tuple, dict] = {}
    for row in without_subsidy_charges(rows):
        if row.get("kind") != "spend":
            continue
        key = (row.get("user_id"), row.get("created_at"))
        use = uses.get(key)
        if use is None:
            uses[key] = {
                "id": str(row["id"]),
                "at": row.get("created_at"),
                "user_id": row.get("user_id"),
                "kind": "ledger" if row.get("pay_type") == "ledger" else "voucher",
                "quantity": 1,
            }
        else:
            use["quantity"] += 1
            use["id"] = min(use["id"], str(row["id"]))        # the same id whatever order the rows arrive in
    return list(uses.values())


def kiosk_uses(rows: list[dict]) -> list[dict]:
    return [{
        "id": f"kiosk-{row['id']}",
        "at": row.get("redeemed_at"),
        "user_id": None,
        "kind": "kiosk",
        "quantity": 1,
        "receipt_tail": str(row.get("receipt_id") or "")[-6:],
    } for row in rows]


def load(client, merchant_id: str, now: datetime | None = None) -> dict:
    since = day_start_utc(now)
    rows = client.rest_get("meal_transactions", {
        "select": "id,user_id,kind,pay_type,flags,created_at",
        "merchant_id": f"eq.{merchant_id}", "kind": "eq.spend", "created_at": f"gte.{since}",
        "order": "created_at.desc", "limit": str(ROW_LIMIT),
    })
    try:
        receipts = client.rest_get("kiosk_receipt_redemptions", {
            "select": "id,receipt_id,redeemed_at",
            "merchant_id": f"eq.{merchant_id}", "redeemed_at": f"gte.{since}",
            "order": "redeemed_at.desc", "limit": "200",
        })
    except SupabaseHttpError as exc:
        if "PGRST205" not in (exc.body or ""):      # only a missing table is tolerated
            raise
        receipts = []
    uses = group_uses(rows) + kiosk_uses(receipts)
    uses.sort(key=lambda use: (use["at"] or "", use["id"]), reverse=True)
    shown = uses[:MAX_ITEMS]
    ids = sorted({use["user_id"] for use in shown if use["user_id"]})
    names = {row["id"]: row.get("display_name") for row in client.rest_get(
        "app_users", {"select": "id,display_name", "id": f"in.({','.join(ids)})"})} if ids else {}
    items = [{
        "id": use["id"], "at": use["at"], "kind": use["kind"], "quantity": use["quantity"],
        "name": "영수증 식권" if use["kind"] == "kiosk" else (masked_name(names.get(use["user_id"])) or "회원"),
        **({"receipt_tail": use["receipt_tail"]} if use["kind"] == "kiosk" else {}),
    } for use in shown]
    return {"items": items, "today_count": len(uses), "today_meals": sum(use["quantity"] for use in uses)}
