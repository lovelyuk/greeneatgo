"""0088 replaces company_monthly_usage: it may only add the usage_amount figure."""
from pathlib import Path

from tests.test_0081_dashboard_counts_migration import _changed, _function

MIGRATIONS = Path(__file__).parents[3] / "supabase" / "migrations"
OLD = (MIGRATIONS / "0081_dashboard_counts_skip_subsidy_charges.sql").read_text(encoding="utf-8")
NEW = (MIGRATIONS / "0088_company_usage_amount.sql").read_text(encoding="utf-8")


def test_only_usage_amount_lines_are_added():
    old = _function(OLD, "company_monthly_usage")
    new = _function(NEW, "company_monthly_usage")
    added, removed = _changed(old, new)
    # One existing line gains a trailing comma so the new column can follow it.
    assert removed == ["coalesce(t.employee_paid_amount, 0)::bigint as employee_amount"], removed
    assert added[0] == "coalesce(t.employee_paid_amount, 0)::bigint as employee_amount,"
    assert len(added) == 8 and all("usage_amount" in line for line in added[1:]), added


def test_grants_stay_service_role_only():
    tail = NEW[NEW.index("end $$;"):].lower()
    assert "revoke all on function public.company_monthly_usage(uuid, uuid, text) from public, anon, authenticated, service_role;" in tail
    assert "grant execute on function public.company_monthly_usage(uuid, uuid, text) to service_role;" in tail
    lowered = NEW.lower()
    for word in ("drop ", "alter table", "delete from", "update public", "insert into"):
        assert word not in lowered, word
