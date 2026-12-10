"""Migration 0089 on PostgreSQL 16: a prepaid meal's 사용금액 is its ticket's purchase price."""
import uuid

from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures)
from tests.test_0081_dashboard_counts_postgres import _today, _usage
from tests.test_settlement_postgres import parties, settlement_db  # noqa: F401  (fixture)


def _scene(pg, prepaid=True):
    company, _, merchant, _, company_actor, _, actor, _ = parties(pg)
    pg.execute("update companies set status='active' where id=%s", (company,))
    pg.execute("""insert into merchant_companies(merchant_id,company_id,status,created_by,prepurchase_enabled,unit_price,tax_type)
                  values(%s,%s,'active',%s,%s,8000,'taxable')""", (merchant, company, actor, prepaid))
    employee = pg.execute("""insert into app_users(id,company_id,display_name,role,status,monthly_limit)
                             values(gen_random_uuid(),%s,'직원','employee','active',200000) returning id""", (company,)).fetchone()[0]
    return dict(company=company, merchant=merchant, actor=actor, company_actor=company_actor, employee=employee)


def _pay(pg, s):
    return pg.execute("""select public.process_meal_pay(p_user_id=>%s,p_company_id=>%s,p_merchant_id=>%s,p_amount=>8000,
                           p_tx_code=>%s,p_meal_window=>'중식',p_flags=>'{}'::jsonb,p_idempotency_key=>%s,
                           p_product_id=>null,p_product_name=>null,p_product_price=>null)""",
                      (s["employee"], s["company"], s["merchant"], uuid.uuid4().hex[:10], str(uuid.uuid4()))).fetchone()[0]


def test_prepaid_meals_are_valued_at_the_batch_price_and_cancels_subtract(pg):
    s = _scene(pg)
    _, month, _ = _today(pg)
    # Bought at 7,500 although the contract price is 8,000: the purchase price is what was paid.
    pg.execute("select public.charge_merchant_company_prepurchase(%s,%s,%s,5,7500,'k1')", (s["merchant"], s["company"], s["actor"]))
    for _ in range(3):
        _pay(pg, s)
    data = _usage(pg, s, month)
    summary = data["summary"]
    assert (summary["spend_count"], summary["usage_amount"]) == (3, 3 * 7500)
    assert summary["company_charge_amount"] == 0            # prepaid meals are still not billed again
    assert data["daily"][0]["usage_amount"] == 3 * 7500
    assert data["employees"][0]["usage_amount"] == 3 * 7500
    # A cancelled prepaid meal gives the ticket back and leaves the amount.
    original = pg.execute("select id,user_id,company_id,merchant_id,created_at from meal_transactions where company_id=%s order by id limit 1", (s["company"],)).fetchone()
    pg.execute("""insert into meal_transactions(user_id,company_id,merchant_id,amount,kind,pay_type,tx_code,meal_window,
                    tax_type,supply_amount,vat_amount,total_amount,settlement_tax_type,settlement_supply_amount,settlement_vat_amount,
                    settlement_total_amount,created_at,original_transaction_id)
                  values(%s,%s,%s,8000,'cancel','ledger',%s,'중식','taxable',7273,727,8000,'taxable',7273,727,8000,%s,%s)""",
               (original[1], original[2], original[3], uuid.uuid4().hex[:10], original[4], original[0]))
    after = _usage(pg, s, month)["summary"]
    assert (after["spend_count"], after["reversal_count"], after["usage_amount"]) == (3, 1, 2 * 7500)
    assert pg.execute("select sum(remaining_quantity) from merchant_company_prepurchase_batches where company_id=%s", (s["company"],)).fetchone()[0] == 3


def test_postpaid_meals_are_unchanged(pg):
    s = _scene(pg, prepaid=False)
    _, month, _ = _today(pg)
    _pay(pg, s)
    _pay(pg, s)
    summary = _usage(pg, s, month)["summary"]
    assert (summary["spend_count"], summary["usage_amount"]) == (2, 2 * 8000)
    assert summary["usage_amount"] == summary["company_charge_amount"]
