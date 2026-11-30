"""Migration 0085 on PostgreSQL 16: ended contracts, vouchers already bought, deleting an unused company."""
import uuid

import pytest

from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures)
from tests.test_0080_subsidy_purchase_billing_postgres import _buy, _scene, _use
from tests.test_settlement_postgres import parties, settlement_db  # noqa: F401  (fixture)


def _refused(pg, match, call):
    pg.execute("savepoint s")
    with pytest.raises(Exception, match=match):
        call()
    pg.execute("rollback to savepoint s")


def _delete(pg, actor, merchant, company):
    return pg.execute("select public.merchant_delete_unused_company(%s,%s,%s)", (actor, merchant, company)).fetchone()[0]


def _fresh_company(pg, merchant, actor, name="잘못 등록한 업체"):
    company = pg.execute("insert into companies(name,biz_reg_no,status) values(%s,'214-86-50345','invited') returning id", (name,)).fetchone()[0]
    pg.execute("""insert into merchant_companies(merchant_id,company_id,status,created_by,unit_price,tax_type)
                  values(%s,%s,'active',%s,8000,'taxable')""", (merchant, company, actor))
    pg.execute("insert into company_merchants(company_id,merchant_id,is_active) values(%s,%s,true)", (company, merchant))
    pg.execute("insert into company_invite_codes(company_id,code,is_active) values(%s,%s,true)", (company, "GE-" + uuid.uuid4().hex[:10].upper()))
    pg.execute("insert into meal_policies(company_id,weekend_allowed) values(%s,true)", (company,))
    pg.execute("insert into invites(token,role,company_id,email,invited_by,expires_at) values(%s,'company_admin',%s,'a@example.test',%s,now()+interval '7 days')",
               (uuid.uuid4().hex, company, actor))
    return company


def test_a_voucher_already_bought_is_usable_after_the_contract_ends_but_not_without_any_contract(pg):
    s = _scene(pg)
    _buy(pg, s, count=2)
    pg.execute("update merchant_companies set status='paused', ended_at=now(), ended_by=%s where merchant_id=%s and company_id=%s",
               (s["actor"], s["merchant"], s["company"]))
    used = _use(pg, s)
    assert (used["duplicate"], used["remaining"]) == (False, 1)
    assert pg.execute("select public.consume_subsidized_vouchers_many(%s,%s,%s,%s,1)",
                      (s["employee"], s["company"], s["merchant"], str(uuid.uuid4()))).fetchone()[0]["remaining"] == 0
    _refused(pg, "NO_VOUCHER", lambda: _use(pg, s))
    # A link that stopped being a subsidy contract honours nothing.
    pg.execute("update merchant_companies set subsidy_enabled=false, company_subsidy_amount=0 where merchant_id=%s and company_id=%s", (s["merchant"], s["company"]))
    _refused(pg, "SUBSIDY_NOT_ACTIVE", lambda: _use(pg, s))


def test_an_ended_ledger_contract_pays_nothing(pg):
    s = _scene(pg, subsidy=False)
    pay = lambda: pg.execute("select public.process_meal_pay_many(%s,%s,%s,8000,%s,'중식','{}'::jsonb,%s,1)",
                             (s["employee"], s["company"], s["merchant"], uuid.uuid4().hex[:10], str(uuid.uuid4()))).fetchone()[0]
    assert pay()["duplicate"] is False
    pg.execute("update merchant_companies set status='paused', ended_at=now() where merchant_id=%s and company_id=%s", (s["merchant"], s["company"]))
    _refused(pg, "NOT_AFFILIATED|NOT_ACTIVE|CONTRACT", pay)
    assert pg.execute("select count(*) from meal_transactions where user_id=%s", (s["employee"],)).fetchone()[0] == 1


def test_an_unused_company_is_deleted_with_its_setup_rows(pg):
    _, _, merchant, _, _, _, actor, _ = parties(pg)
    company = _fresh_company(pg, merchant, actor)
    out = _delete(pg, actor, merchant, company)
    assert (out["deleted"], out["name"]) == (True, "잘못 등록한 업체")
    for table in ("companies",):
        assert pg.execute("select count(*) from companies where id=%s", (company,)).fetchone()[0] == 0
    for table in ("merchant_companies", "company_merchants", "company_invite_codes", "meal_policies", "invites"):
        assert pg.execute(f"select count(*) from {table} where company_id=%s", (company,)).fetchone()[0] == 0, table
    _refused(pg, "COMPANY_NOT_LINKED", lambda: _delete(pg, actor, merchant, company))


@pytest.mark.parametrize("kind", ["employee", "meal", "staged", "settlement"])
def test_a_company_with_any_record_is_not_deleted_and_nothing_is_removed(pg, kind):
    _, _, merchant, _, _, _, actor, _ = parties(pg)
    company = _fresh_company(pg, merchant, actor)
    if kind == "staged":
        pg.execute("insert into employee_bulk_invites(company_id,display_name,phone,employee_no) values(%s,'대기','01011112222','E1')", (company,))
    elif kind == "settlement":
        pg.execute("""insert into settlements(company_id,merchant_id,period_ym,tx_count,total_amount,supply_amount,vat_amount,period_from,period_to,
                      settlement_tax_type,settlement_status,tax_invoice_status,status) values(%s,%s,'2031-01',1,1100,1000,100,'2031-01-01','2031-01-31','taxable','draft','not_requested','draft')""",
                   (company, merchant))
    else:
        employee = pg.execute("insert into app_users(id,company_id,display_name,role,status) values(gen_random_uuid(),%s,'직원','employee','active') returning id", (company,)).fetchone()[0]
        if kind == "meal":
            pg.execute("update companies set status='active' where id=%s", (company,))
            pg.execute("select public.process_meal_pay_many(%s,%s,%s,8000,'TX1','중식','{}'::jsonb,%s,1)", (employee, company, merchant, str(uuid.uuid4())))
    _refused(pg, "COMPANY_HAS_RECORDS", lambda: _delete(pg, actor, merchant, company))
    # Rolled back as a whole: the setup rows are all still there.
    for table in ("merchant_companies", "company_merchants", "company_invite_codes", "meal_policies", "invites"):
        assert pg.execute(f"select count(*) from {table} where company_id=%s", (company,)).fetchone()[0] == 1, table
    assert pg.execute("select count(*) from companies where id=%s", (company,)).fetchone()[0] == 1


def test_only_this_restaurants_admin_may_delete_and_never_a_company_shared_with_another_restaurant(pg):
    _, _, merchant, other_merchant, company_actor, _, actor, other_actor = parties(pg)
    company = _fresh_company(pg, merchant, actor)
    _refused(pg, "FORBIDDEN", lambda: _delete(pg, other_actor, merchant, company))       # another restaurant's admin
    _refused(pg, "FORBIDDEN", lambda: _delete(pg, company_actor, merchant, company))     # a company admin
    _refused(pg, "COMPANY_NOT_LINKED", lambda: _delete(pg, other_actor, other_merchant, company))
    _refused(pg, "INVALID_COMPANY", lambda: _delete(pg, actor, merchant, None))
    pg.execute("insert into merchant_companies(merchant_id,company_id,status,created_by) values(%s,%s,'active',%s)", (other_merchant, company, other_actor))
    _refused(pg, "COMPANY_HAS_RECORDS", lambda: _delete(pg, actor, merchant, company))
    assert pg.execute("select count(*) from merchant_companies where company_id=%s", (company,)).fetchone()[0] == 2


def test_function_is_service_role_only_and_columns_exist(pg):
    assert pg.execute("""select has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute'),
                                has_function_privilege('service_role', p.oid, 'execute')
                         from pg_proc p where p.proname='merchant_delete_unused_company'""").fetchone() == (False, False, True)
    assert pg.execute("""select count(*) from information_schema.columns where table_name='merchant_companies'
                         and column_name in ('ended_at','ended_by')""").fetchone()[0] == 2
