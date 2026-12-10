"""Migration 0088 on PostgreSQL 16: usage_amount is what the company pays for the meals eaten."""
import uuid

from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures)
from tests.test_0080_subsidy_purchase_billing_postgres import EMPLOYEE, PRICE, SUBSIDY, _buy, _scene, _use
from tests.test_0081_dashboard_counts_postgres import _today, _usage
from tests.test_settlement_postgres import parties, settlement_db  # noqa: F401  (fixture)


def test_subsidy_company_usage_amount_is_the_subsidy_of_the_meals_used(pg):
    s = _scene(pg)
    _, month, now = _today(pg)
    _buy(pg, s, when=now, count=10)
    bought = _usage(pg, s, month)
    # Buying is billing, not usage: nothing is "used" yet.
    assert bought["summary"]["usage_amount"] == 0 and bought["summary"]["company_charge_amount"] == 10 * SUBSIDY
    for _ in range(3):
        _use(pg, s)
    data = _usage(pg, s, month)
    summary = data["summary"]
    assert (summary["spend_count"], summary["usage_amount"]) == (3, 3 * SUBSIDY)
    assert summary["usage_amount"] not in (3 * PRICE, 3 * EMPLOYEE, 10 * SUBSIDY)
    assert [(day["spend_count"], day["usage_amount"]) for day in data["daily"]] == [(3, 3 * SUBSIDY)]
    person = data["employees"][0]
    assert (person["spend_count"], person["usage_amount"]) == (3, 3 * SUBSIDY)
    # The figures 0081 fixed are untouched.
    assert (summary["company_charge_amount"], summary["gross_spend_amount"], summary["employee_paid_amount"]) == (10 * SUBSIDY, 3 * PRICE, 3 * EMPLOYEE)


def test_ledger_company_usage_amount_is_the_company_paid_amount_net_of_cancels(pg):
    s = _scene(pg, subsidy=False)
    _, month, now = _today(pg)
    ids = []
    for _ in range(4):
        ids.append(pg.execute(
            """insert into meal_transactions(user_id,company_id,merchant_id,amount,kind,pay_type,tx_code,meal_window,
                 tax_type,supply_amount,vat_amount,total_amount,
                 settlement_tax_type,settlement_supply_amount,settlement_vat_amount,settlement_total_amount,created_at)
               values(%s,%s,%s,-8800,'spend','ledger',%s,'중식','taxable',8000,800,8800,'taxable',8000,800,8800,%s) returning id""",
            (s["employee"], s["company"], s["merchant"], uuid.uuid4().hex[:10], now)).fetchone()[0])
    pg.execute(
        """insert into meal_transactions(user_id,company_id,merchant_id,amount,kind,pay_type,tx_code,meal_window,
             tax_type,supply_amount,vat_amount,total_amount,
             settlement_tax_type,settlement_supply_amount,settlement_vat_amount,settlement_total_amount,created_at,original_transaction_id)
           values(%s,%s,%s,8800,'cancel','ledger',%s,'중식','taxable',8000,800,8800,'taxable',8000,800,8800,%s,%s)""",
        (s["employee"], s["company"], s["merchant"], uuid.uuid4().hex[:10], now, ids[0]))
    data = _usage(pg, s, month)
    summary = data["summary"]
    # 4 meals, 1 cancelled: 3 meals' worth, and it equals the amount the company is charged.
    assert (summary["spend_count"], summary["reversal_count"], summary["usage_amount"]) == (4, 1, 3 * 8800)
    assert summary["usage_amount"] == summary["company_charge_amount"]
    assert data["daily"][0]["usage_amount"] == 3 * 8800
    assert data["employees"][0]["usage_amount"] == 3 * 8800
