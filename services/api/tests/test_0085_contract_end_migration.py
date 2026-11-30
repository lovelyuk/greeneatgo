"""0085 replaces consume_subsidized_voucher: exactly one line may differ from 0080."""
import difflib
import re
from pathlib import Path

ROOT = Path(__file__).parents[3] / "supabase" / "migrations"
OLD = (ROOT / "0080_subsidy_billed_at_purchase.sql").read_text(encoding="utf-8")
NEW = (ROOT / "0085_company_contract_end_and_delete.sql").read_text(encoding="utf-8")


def _function(sql: str, name: str) -> list[str]:
    text = sql[sql.index(f"create or replace function public.{name}("):]
    opener = re.search(r"\bas\s+(\$\w*\$)", text, re.I)
    body = text[opener.end():text.index(opener.group(1), opener.end())]
    return [re.sub(r"\s+", " ", line).strip() for line in body.splitlines() if line.strip()]


def test_only_the_contract_status_check_changed():
    old, new = _function(OLD, "consume_subsidized_voucher"), _function(NEW, "consume_subsidized_voucher")
    diff = [line for line in difflib.unified_diff(old, new, lineterm="", n=0) if line[:1] in "+-" and line[:3] not in ("+++", "---")]
    assert len(diff) == 2, diff
    removed, added = diff[0][1:], diff[1][1:]
    assert "status='active' and subsidy_enabled" in removed
    assert "status in ('active','paused') and subsidy_enabled" in added and added.endswith("-- 0085")
    assert removed.replace("status='active'", "status in ('active','paused')") == added.replace("  -- 0085", "").replace(" -- 0085", "")
    # Same signature and grants as before.
    head = lambda sql: sql[sql.index("create or replace function public.consume_subsidized_voucher("):].split("\n", 2)[:2]
    assert head(OLD) == head(NEW)
    for line in ("revoke all on function public.consume_subsidized_voucher(uuid,uuid,uuid,text) from public,anon,authenticated;",
                 "grant execute on function public.consume_subsidized_voucher(uuid,uuid,uuid,text) to service_role;"):
        assert line in NEW


def test_delete_function_never_deletes_business_records():
    body = "\n".join(_function(NEW, "merchant_delete_unused_company")).lower()
    deleted = re.findall(r"delete from public\.(\w+)", body)
    assert deleted == ["meal_policies", "company_invite_codes", "invites", "employee_groups", "company_merchants",
                       "merchant_companies", "companies"]
    for table in ("app_users", "meal_transactions", "settlements", "tax_invoices", "vouchers", "payment_orders",
                  "point_transactions", "employee_bulk_invites", "employee_join_audit_logs"):
        assert f"delete from public.{table}" not in body
    assert "revoke all on function public.merchant_delete_unused_company(uuid,uuid,uuid) from public, anon, authenticated;" in NEW
