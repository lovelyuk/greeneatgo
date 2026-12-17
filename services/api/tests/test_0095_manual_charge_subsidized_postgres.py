"""0095 식권충전 for an employee of a subsidized company: company vouchers billed like a bought subsidized voucher.

Runs on PostgreSQL 16 (TEST_DATABASE_URL), plus static checks.
"""
from pathlib import Path

import pytest

from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures)
from tests.test_settlement_postgres import parties, settlement_db  # noqa: F401  (fixture)

ROOT = Path(__file__).resolve().parents[3]
SQL = (ROOT / "supabase" / "migrations" / "0095_manual_charge_subsidized.sql").read_text(encoding="utf-8")
PRICE, COMPANY, RESTAURANT = 2000, 1500, 0
CHARGE = "select merchant_manual_voucher_charge(%s,%s,%s,%s,%s,%s,%s,%s,%s)"
REVOKE = "select merchant_revoke_manual_voucher_charge(%s,%s,%s,%s)"


def test_migration_is_additive_and_service_role_only():
    lowered = SQL.lower()
    for word in ("drop table", "drop column", "delete from", "truncate", "alter column", "drop function"):
        assert word not in lowered, word
    assert lowered.count("pg_get_constraintdef(oid)") == 2 and lowered.count("if position(marker in def) = 0 then") == 2
    for signature in ("merchant_manual_voucher_charge(uuid, uuid, uuid, uuid, int, text, int, text, text)",
                      "merchant_revoke_manual_voucher_charge(uuid, uuid, text, text)"):
        assert f"revoke all on function public.{signature} from public, anon, authenticated;" in lowered
        assert f"grant execute on function public.{signature} to service_role;" in lowered
    body = SQL[SQL.index("create or replace function public.merchant_manual_voucher_charge("):]
    assert body[body.index("begin"):].lstrip("begin").lstrip().startswith("if p_quantity is null or p_quantity < 1 or p_quantity > 100 then")
    # the company queue key is the one consume_subsidized_voucher takes
    assert lowered.count("'voucher-refund-queue:' || p_user_id::text || ':' || v_company::text || ':' || p_merchant_id::text") == 1
    assert "'voucher-refund-queue:' || o.user_id::text || ':' || o.company_id::text || ':' || o.merchant_id::text" in lowered


def refused(conn, code, sql, args):
    import psycopg
    try:
        with conn.transaction():
            conn.execute(sql, args)
    except psycopg.Error as exc:
        assert code in str(exc), (code, str(exc)[:300])
        return
    raise AssertionError(f"not refused: {code}")


def _scene(pg, subsidy=True):
    company, other_company, merchant, other_merchant, _, _, actor, _ = parties(pg)
    pg.execute("update companies set status='active' where id in (%s,%s)", (company, other_company))
    pg.execute("""insert into merchant_companies(merchant_id,company_id,status,created_by,subsidy_enabled,
                                                 unit_price,company_subsidy_amount,restaurant_subsidy_amount)
                  values(%s,%s,'active',%s,%s,%s,%s,%s)""", (merchant, company, actor, subsidy, PRICE, COMPANY if subsidy else 0, RESTAURANT))
    # a ledger company (contract without subsidy)
    pg.execute("""insert into merchant_companies(merchant_id,company_id,status,created_by,subsidy_enabled,unit_price,company_subsidy_amount,restaurant_subsidy_amount)
                  values(%s,%s,'active',%s,false,%s,0,0)""", (merchant, other_company, actor, PRICE))
    new_user = lambda role, company_id, phone: pg.execute(
        "insert into app_users(id,company_id,display_name,role,status,phone,monthly_limit) values(gen_random_uuid(),%s,'회원',%s,'active',%s,200000) returning id",
        (company_id, role, phone)).fetchone()[0]
    product = pg.execute("""insert into voucher_products(merchant_id,name,voucher_count,bonus_count,unit_price,tax_type)
                            values (%s,'1장',1,0,%s,'taxable') returning id""", (merchant, PRICE)).fetchone()[0]
    return dict(company=company, other_company=other_company, merchant=merchant, actor=actor, product=product,
                employee=new_user("employee", company, "01011112222"), ledger=new_user("employee", other_company, "01033334444"),
                customer=new_user("customer", None, "01055556666"))


def _charges(pg, order_id):
    """Company charge rows (and reversals) of the vouchers of one order: (kind, signed company amount)."""
    return pg.execute("""select t.kind, t.settlement_total_amount, t.company_id
                         from meal_transactions t join vouchers v on v.id=t.voucher_id join payment_orders o on o.id=v.order_id
                         where o.order_id=%s and coalesce(t.flags,'{}'::jsonb) ? 'subsidy_charge' order by t.id""", (order_id,)).fetchall()


def test_employee_of_subsidized_company_gets_company_vouchers_billed_to_the_company(pg):
    s = _scene(pg)
    pg.execute(SQL)                                                  # safe to run twice (the fixture already ran it)
    for name in ("payment_orders_voucher_columns_check", "payment_orders_coupon_pricing_snapshot_check"):
        definition = pg.execute("select pg_get_constraintdef(oid) from pg_constraint where conname=%s", (name,)).fetchone()[0]
        assert definition.count("(pay_type = 'subsidized'::text) AND (payment_method = 'MANUAL_FREE'::text)") == 1, name
    one = lambda sql, *a: pg.execute(sql, a).fetchone()

    # paid: the employee paid the restaurant 500 per voucher (2,000 - company 1,500)
    paid = one(CHARGE, s["actor"], s["merchant"], s["employee"], s["product"], 2, "paid", 500, "반납분 재충전", "k-paid")[0]
    assert (paid["mode"], paid["quantity"], paid["amount"], paid["balance"], paid["duplicate"]) == ("company", 2, 1000, 2, False), paid
    assert (paid["company_subsidy_amount"], paid["restaurant_subsidy_amount"], paid["company_charge_amount"]) == (COMPANY, RESTAURANT, 3000)
    row = one("""select status,pay_type,payment_method,company_id,amount,gross_amount,total_employee_burden,point_amount,voucher_count,
                        paid_voucher_count,bonus_voucher_count,voucher_purchase_price,company_subsidy_amount,restaurant_subsidy_amount,
                        provider_payment_key,product_name,provider_response->'manual'->>'mode'
                 from payment_orders where order_id=%s""", paid["order_id"])
    assert row == ("done", "subsidized", "MANUAL_PAID", s["company"], 1000, 1000, 1000, 0, 2, 2, 0, 500, COMPANY, RESTAURANT,
                   None, "회사 식권 수기 충전", "company"), row
    vouchers = pg.execute("""select v.company_id,v.purchase_price_won,v.company_subsidy_amount,v.restaurant_subsidy_amount,v.status,v.tax_type
                             from vouchers v join payment_orders o on o.id=v.order_id where o.order_id=%s order by issue_index""",
                          (paid["order_id"],)).fetchall()
    assert vouchers == [(s["company"], 500, COMPANY, RESTAURANT, "unused", "taxable")] * 2, vouchers
    # 0080 trigger: one company charge per voucher at issue
    assert _charges(pg, paid["order_id"]) == [("spend", COMPANY, s["company"])] * 2
    # not a personal voucher: the app's personal balance stays 0
    assert one("select count(*) from vouchers where user_id=%s and company_id is null", s["employee"])[0] == 0

    # idempotent re-call: same order, company balance
    again = one(CHARGE, s["actor"], s["merchant"], s["employee"], s["product"], 2, "paid", 500, None, "k-paid")[0]
    assert (again["duplicate"], again["order_id"], again["mode"], again["balance"]) == (True, paid["order_id"], "company", 2), again
    refused(pg, "IDEMPOTENCY_CONFLICT", CHARGE, (s["actor"], s["merchant"], s["employee"], s["product"], 3, "paid", 500, None, "k-paid"))
    assert len(_charges(pg, paid["order_id"])) == 2

    # free: the employee paid nothing; the company is still billed its subsidy (same as a purchase)
    free = one(CHARGE, s["actor"], s["merchant"], s["employee"], s["product"], 1, "free", 999, None, "k-free")[0]
    assert (free["mode"], free["amount"], free["balance"], free["company_charge_amount"]) == ("company", 0, 3, COMPANY), free
    row = one("""select pay_type,payment_method,amount,gross_amount,total_employee_burden,voucher_purchase_price,product_name
                 from payment_orders where order_id=%s""", free["order_id"])
    assert row == ("subsidized", "MANUAL_FREE", 0, 0, 0, 0, "회사 식권 무료 지급"), row
    assert _charges(pg, free["order_id"]) == [("spend", COMPANY, s["company"])]
    assert one("select count(*) from subsidy_charge_issues")[0] == 0

    # the widened constraints still refuse a non-manual subsidized order with burden 0
    refused(pg, "payment_orders_", "update payment_orders set payment_method='NAVERPAY' where order_id=%s", (free["order_id"],))

    # the counter QR (consume_subsidized_voucher) uses them; charged at purchase, so the meal bills 0
    pg.execute("""update vouchers v set purchased_at = purchased_at - interval '1 minute'
                  from payment_orders o where o.id=v.order_id and o.order_id=%s""", (paid["order_id"],))
    meal = one("select consume_subsidized_voucher(%s,%s,%s,%s)", s["employee"], s["company"], s["merchant"], "meal-1")[0]
    assert (meal["employee_paid_amount"], meal["company_subsidy_amount"], meal["amount"], meal["settlement_total_amount"], meal["remaining"]) \
        == (500, COMPANY, PRICE, 0, 2), meal

    # take-back: refused once used; otherwise vouchers refunded and the company charges reversed
    refused(pg, "MANUAL_CHARGE_ALREADY_USED", REVOKE, (s["actor"], s["merchant"], paid["order_id"], "잘못 넣음"))
    back = one(REVOKE, s["actor"], s["merchant"], free["order_id"], "번호를 잘못 입력")[0]
    assert (back["revoked"], back["duplicate"], back["mode"], back["balance"]) == (True, False, "company", 1), back
    assert _charges(pg, free["order_id"]) == [("spend", COMPANY, s["company"]), ("refund", COMPANY, s["company"])]
    assert one(REVOKE, s["actor"], s["merchant"], free["order_id"], "번호를 잘못 입력")[0]["duplicate"] is True
    assert one("select count(*) from subsidy_charge_issues")[0] == 0
    # net company billing: 3 vouchers charged, 1 reversed
    net = one("""select coalesce(sum(case when kind='spend' then settlement_total_amount else -settlement_total_amount end),0)
                 from meal_transactions where company_id=%s and coalesce(flags,'{}'::jsonb) ? 'subsidy_charge'""", s["company"])[0]
    assert net == 2 * COMPANY
    # and the month's settlement for the company follows (existing settlement triggers)
    settled = one("""select total_amount from settlements where merchant_id=%s and company_id=%s and not is_demo
                     and period_ym=to_char(now() at time zone 'Asia/Seoul','YYYY-MM')""", s["merchant"], s["company"])
    assert settled == (2 * COMPANY,), settled

    last = one("select consume_subsidized_voucher(%s,%s,%s,%s)", s["employee"], s["company"], s["merchant"], "meal-2")[0]
    assert last["remaining"] == 0
    refused(pg, "NO_VOUCHER", "select consume_subsidized_voucher(%s,%s,%s,%s)", (s["employee"], s["company"], s["merchant"], "meal-3"))


def test_individual_and_ledger_members_keep_personal_vouchers(pg):
    s = _scene(pg)
    one = lambda sql, *a: pg.execute(sql, a).fetchone()
    for member, key in ((s["customer"], "k-c"), (s["ledger"], "k-l")):
        got = one(CHARGE, s["actor"], s["merchant"], member, s["product"], 2, "paid", 2000, None, key)[0]
        assert (got["mode"], got["amount"], got["balance"], got["company_id"], got["company_charge_amount"]) == ("personal", 4000, 2, None, 0), got
        row = one("select pay_type,company_id,product_name from payment_orders where order_id=%s", got["order_id"])
        assert row == ("voucher", None, "식권 수기 충전"), row
        assert one("select voucher_balance(%s)", member)[0] == 2
        assert _charges(pg, got["order_id"]) == []
        back = one(REVOKE, s["actor"], s["merchant"], got["order_id"], "잘못 넣음")[0]
        assert (back["mode"], back["balance"]) == ("personal", 0), back
    free = one(CHARGE, s["actor"], s["merchant"], s["customer"], s["product"], 1, "free", None, None, "k-cf")[0]
    assert (free["mode"], free["amount"]) == ("personal", 0)
    assert one("select pay_type,payment_method from payment_orders where order_id=%s", free["order_id"]) == ("voucher", "MANUAL_FREE")


def test_ended_or_disabled_subsidy_falls_back_to_personal(pg):
    s = _scene(pg, subsidy=False)
    got = pg.execute(CHARGE, (s["actor"], s["merchant"], s["employee"], s["product"], 1, "paid", 2000, None, "k-x")).fetchone()[0]
    assert got["mode"] == "personal", got
