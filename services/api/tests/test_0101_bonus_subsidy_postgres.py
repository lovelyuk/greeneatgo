"""0101: a bonus voucher bills the company subsidy too. Static checks, and PostgreSQL 16 when TEST_DATABASE_URL is set."""
from pathlib import Path

import pytest

from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures)
from tests.test_0080_subsidy_purchase_billing_postgres import _buy, _scene, _settlement, _use
from tests.test_settlement_postgres import settlement_db  # noqa: F401  (fixture)

SQL = (Path(__file__).resolve().parents[3] / "supabase/migrations/0101_bonus_voucher_subsidy_billed.sql").read_text(encoding="utf-8")


def test_only_new_purchases_are_touched():
    assert SQL.count("-- 0101: bonus vouchers too") == 1
    assert "case when i<=o.paid_voucher_count then o.restaurant_subsidy_amount else 0 end" in SQL
    for word in ("drop ", "delete from", "truncate", "alter table", "update vouchers", "update public.vouchers"):
        assert word not in SQL.lower(), word


@pytest.mark.parametrize("count,bonus,billed", [(10, 1, 16500), (10, 0, 15000), (1, 0, 1500)])
def test_the_three_examples(pg, count, bonus, billed):  # noqa: F811
    pg.execute(SQL)
    pg.execute(SQL)      # twice is safe
    s = _scene(pg)
    order, vouchers = _buy(pg, s, count=count, bonus=bonus, subsidy=1500)
    assert _settlement(pg, s)[4] == billed
    for _ in vouchers:                                       # eating them all, the bonus too, adds nothing
        used = _use(pg, s)
        assert (used["company_subsidy_amount"], used["settlement_total_amount"]) == (1500, 0)
    assert _settlement(pg, s)[4] == billed
    assert pg.execute("select count(*) from subsidy_charge_issues").fetchone()[0] == 0


def test_a_refund_takes_the_bonus_subsidy_back(pg):  # noqa: F811
    pg.execute(SQL)
    s = _scene(pg)
    order, vouchers = _buy(pg, s, count=10, bonus=1, subsidy=1500)
    for _ in range(3):
        _use(pg, s)
    pg.execute("update vouchers set status=case when issue_index>10 then 'forfeited' else 'refunded' end where order_id=%s and status='unused'", (order,))
    assert _settlement(pg, s)[4] == 3 * 1500                 # only the three eaten stay on the bill
    assert pg.execute("select count(*) from subsidy_charge_issues").fetchone()[0] == 0
