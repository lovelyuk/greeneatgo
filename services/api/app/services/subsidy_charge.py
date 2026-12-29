"""Company subsidies billed when the voucher is bought (migration 0080).

A subsidized voucher writes a "charge" row in meal_transactions for the company at
purchase time (and a reversal row if the unused voucher is refunded). Those rows
are billing entries, not meals: settlement screens show them, everything that
lists or counts meals must leave them out. The meal row written when the voucher
is used later carries a settlement amount of 0.
"""


def _flags(row: dict) -> dict:
    flags = row.get("flags")
    return flags if isinstance(flags, dict) else {}


def is_subsidy_charge(row: dict) -> bool:
    """A purchase charge or its reversal (not a meal)."""
    return _flags(row).get("subsidy_charge") is True


def is_charged_at_purchase(row: dict) -> bool:
    """A meal whose company subsidy was already billed when the voucher was bought."""
    return _flags(row).get("charged_at_purchase") is True


def without_subsidy_charges(rows: list[dict]) -> list[dict]:
    return [row for row in rows if not is_subsidy_charge(row)]


def company_charge(row: dict) -> int:
    """Unsigned amount a subsidized row bills the company.

    The settlement amount when present (0 for a meal charged at purchase),
    otherwise the subsidy column (rows older than the settlement snapshot)."""
    if row.get("settlement_total_amount") is not None:
        return int(row.get("settlement_total_amount") or 0)
    return int(row.get("company_subsidy_amount") or 0)


def charge_entry_at(row: dict) -> str:
    """When a charge shows up in sales: the purchase; for a reversal, the moment of the refund."""
    if row.get("kind") == "spend":
        return str(row.get("created_at") or "")
    return str(_flags(row).get("refunded_at") or row.get("created_at") or "")


def purchase_entries(charges: list[dict]) -> list[dict]:
    """One line per purchase (and one per refund) out of the per-voucher charge rows."""
    grouped: dict[tuple, dict] = {}
    for row in charges:
        kind = "spend" if row.get("kind") == "spend" else "refund"
        at = charge_entry_at(row)
        # Vouchers of one refund are reversed a few milliseconds apart: group them by minute.
        key = (kind, str(_flags(row).get("order_id") or row.get("id")), "" if kind == "spend" else at[:16])
        entry = grouped.setdefault(key, {
            "id": f"subsidy-{kind}-{row.get('id')}", "kind": kind, "pay_type": "subsidized", "subsidy_purchase": True,
            "user_id": row.get("user_id"), "company_id": row.get("company_id"),
            "amount": 0, "company_subsidy_amount": 0, "voucher_count": 0, "created_at": at,
        })
        entry["company_subsidy_amount"] += company_charge(row)
        entry["voucher_count"] += 1
        entry["amount"] = -entry["company_subsidy_amount"] if kind == "spend" else entry["company_subsidy_amount"]
    return list(grouped.values())
