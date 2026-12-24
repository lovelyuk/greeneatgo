"""0100: a free 식권충전 (old voucher exchange) bills nobody; a paid one still bills the company subsidy.

Static checks, and PostgreSQL 16 when TEST_DATABASE_URL is set.
"""
from pathlib import Path

from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures)
from tests.test_0095_manual_charge_subsidized_postgres import CHARGE, COMPANY, REVOKE, _charges, _scene
from tests.test_settlement_postgres import settlement_db  # noqa: F401  (fixture)

MIGRATIONS = Path(__file__).resolve().parents[3] / "supabase" / "migrations"
SQL = (MIGRATIONS / "0100_free_manual_charge_not_billed.sql").read_text(encoding="utf-8")
OLD = (MIGRATIONS / "0095_manual_charge_subsidized.sql").read_text(encoding="utf-8")


def _function(sql):
    start = sql.index("create or replace function public.merchant_manual_voucher_charge(")
    return sql[start:sql.index("end $$;", start)].splitlines()


def test_only_the_subsidy_lines_changed():
    new, old = _function(SQL), _function(OLD)
    changed = [line.strip() for line in old if line not in new]
    assert changed.pop(0) == "if found then v_company := member.company_id; end if;"
    assert len(changed) == 4 and all("contract.company_subsidy_amount" in line or "trg_voucher_subsidy_charge" in line for line in changed), changed
    assert "revoke all on function public.merchant_manual_voucher_charge(uuid, uuid, uuid, uuid, int, text, int, text, text) from public, anon, authenticated;" in SQL
    for word in ("drop ", "delete from", "truncate", "alter table"):
        assert word not in SQL.lower(), word


def test_free_bills_nobody_and_paid_bills_the_company(pg):  # noqa: F811
    s = _scene(pg)
    pg.execute(SQL)
    one = lambda sql, *a: pg.execute(sql, a).fetchone()
    charge = lambda n, kind, key: one(CHARGE, s["actor"], s["merchant"], s["employee"], s["product"], n, kind, 500, None, key)[0]
    free = charge(3, "free", "x-free")
    assert (free["mode"], free["amount"], free["balance"], free["company_charge_amount"]) == ("company", 0, 3, 0), free
    assert _charges(pg, free["order_id"]) == []
    assert charge(3, "free", "x-free")["duplicate"] is True
    # used through the company QR like any company voucher, worth 0 for everybody
    meal = one("select consume_subsidized_voucher(%s,%s,%s,%s)", s["employee"], s["company"], s["merchant"], "x-meal")[0]
    assert (meal["amount"], meal["settlement_total_amount"], meal["remaining"]) == (0, 0, 2), meal
    paid = charge(2, "paid", "x-paid")
    assert paid["company_charge_amount"] == 2 * COMPANY and len(_charges(pg, paid["order_id"])) == 2
    settled = one("select total_amount from settlements where merchant_id=%s and company_id=%s", s["merchant"], s["company"])
    assert settled == (2 * COMPANY,), settled
    unused = charge(1, "free", "x-back")
    assert one(REVOKE, s["actor"], s["merchant"], unused["order_id"], "잘못 넣음")[0]["revoked"] is True
    assert one("select count(*) from subsidy_charge_issues")[0] == 0
