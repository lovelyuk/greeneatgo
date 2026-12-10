"""0089 replaces company_monthly_usage: only the usage_amount expression may differ from 0088."""
from pathlib import Path

from tests.test_0081_dashboard_counts_migration import _changed, _function

MIGRATIONS = Path(__file__).parents[3] / "supabase" / "migrations"
OLD = (MIGRATIONS / "0088_company_usage_amount.sql").read_text(encoding="utf-8")
NEW = (MIGRATIONS / "0089_prepurchase_usage_amount.sql").read_text(encoding="utf-8")


def test_only_the_usage_amount_expression_changes():
    added, removed = _changed(_function(OLD, "company_monthly_usage"), _function(NEW, "company_monthly_usage"))
    assert len(added) == 1 and len(removed) == 1, (added, removed)
    assert removed[0].endswith("as usage_amount -- 0088") and "prepurchase" not in removed[0]
    assert added[0].endswith("as usage_amount -- 0088, 0089")
    # The new line is the old one with the prepaid case inserted before the final else.
    case = (" when t.flags->>'prepurchase' = 'true' then coalesce((select b.unit_price from public.merchant_company_prepurchase_batches b"
            " where b.id::text = t.flags->>'prepurchase_batch_id'), t.total_amount, abs(t.amount), 0)")
    assert added[0].replace(case, "").replace(" -- 0088, 0089", " -- 0088") == removed[0]


def test_grants_stay_service_role_only_and_nothing_is_written():
    tail = NEW[NEW.index("end $$;"):].lower()
    assert "revoke all on function public.company_monthly_usage(uuid, uuid, text) from public, anon, authenticated, service_role;" in tail
    assert "grant execute on function public.company_monthly_usage(uuid, uuid, text) to service_role;" in tail
    lowered = NEW.lower()
    for word in ("drop ", "alter table", "delete from", "update public", "insert into"):
        assert word not in lowered, word
