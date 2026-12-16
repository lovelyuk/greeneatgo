"""0091 company prepaid-ticket checkout on a real PostgreSQL (set TEST_DATABASE_URL), plus static checks."""
import os
import secrets
import uuid
from pathlib import Path

import pytest

from tests.test_legacy_bonus_voucher_migration import _reset_and_apply_through_0035

ROOT = Path(__file__).resolve().parents[3]
INFRA = ROOT / "infra" / "migrations"
SUPABASE = ROOT / "supabase" / "migrations"
NAME = "0091_company_prepurchase_checkout.sql"
SQL = (SUPABASE / NAME).read_text(encoding="utf-8")


def test_migration_is_additive_and_patches_live_functions_at_one_anchor():
    lowered = SQL.lower()
    for word in ("drop table", "drop column", "delete from", "truncate", "alter column", "drop function"):
        assert word not in lowered, word
    # Constraints and the two payment functions are changed from their live definition, never retyped.
    assert lowered.count("pg_get_constraintdef(oid)") == 3 and lowered.count("pg_get_functiondef(p.oid)") == 2
    assert lowered.count("if hits <> 1 then raise exception") == 2
    assert "create or replace function public.admit_payment_checkout" not in lowered
    assert "create or replace function public.complete_kiwoom_payment_notification" not in lowered
    for signature in ("create_company_prepurchase_order(uuid, uuid, int, text, text, text)",
                      "fulfill_company_prepurchase_order(uuid, text, text, jsonb, timestamptz)"):
        assert f"revoke all on function public.{signature} from public, anon, authenticated;" in lowered
        assert f"grant execute on function public.{signature} to service_role;" in lowered
    assert "revoke all on public.company_prepurchase_orders from public, anon, authenticated;" in lowered
    # The price comes from the contract: the create function takes no amount or unit price.
    head = SQL[SQL.index("create or replace function public.create_company_prepurchase_order("):]
    head = head[:head.index(") returns jsonb")]
    assert "price" not in head and "amount" not in head
    # Probeable without writing: the quantity check is the first statement.
    body = SQL[SQL.index("create or replace function public.create_company_prepurchase_order("):]
    assert body[body.index("begin"):].split("begin", 1)[1].lstrip().startswith("if p_quantity is null or p_quantity < 1 or p_quantity > 1000 then")


def refused(conn, code, sql, args):
    import psycopg
    try:
        with conn.transaction():
            conn.execute(sql, args)
    except psycopg.Error as exc:
        assert code in str(exc), (code, str(exc)[:300])
        return
    raise AssertionError(f"not refused: {code}")


def keys():
    return f"GE-P-{uuid.uuid4().hex}", secrets.token_urlsafe(32)


@pytest.fixture
def checkout_db():
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("set TEST_DATABASE_URL for the PostgreSQL company prepurchase checkout test")
    psycopg = pytest.importorskip("psycopg")
    with psycopg.connect(url, autocommit=True) as conn:
        _reset_and_apply_through_0035(conn)
        for migration in sorted(INFRA.glob("*.sql")):
            if migration.name >= "0036_runtime_tax_snapshots.sql":
                conn.execute(migration.read_text(encoding="utf-8"))
        for migration in sorted(SUPABASE.glob("*.sql")):
            if migration.name < NAME:
                conn.execute(migration.read_text(encoding="utf-8"))
    return url


def test_order_approval_credit_and_what_stays_refused(checkout_db):
    import psycopg
    with psycopg.connect(checkout_db) as conn:
        one = lambda sql, *a: conn.execute(sql, a).fetchone()
        before_admit = one("select pg_get_functiondef('public.admit_payment_checkout(uuid)'::regprocedure)")[0]
        before_done = one("select pg_get_functiondef(p.oid) from pg_proc p where p.proname='complete_kiwoom_payment_notification_original'")[0]
        conn.execute(SQL)
        after_admit = one("select pg_get_functiondef('public.admit_payment_checkout(uuid)'::regprocedure)")[0]
        after_done = one("select pg_get_functiondef(p.oid) from pg_proc p where p.proname='complete_kiwoom_payment_notification_original'")[0]
        conn.execute(SQL)                                    # safe to run twice
        assert one("select pg_get_functiondef('public.admit_payment_checkout(uuid)'::regprocedure)")[0] == after_admit
        assert one("select pg_get_functiondef(p.oid) from pg_proc p where p.proname='complete_kiwoom_payment_notification_original'")[0] == after_done
        # exactly the intended lines changed
        diff = lambda a, b: [(x, y) for x, y in zip(a.splitlines(), b.splitlines()) if x != y]
        assert len(after_admit.splitlines()) == len(before_admit.splitlines()) and len(diff(before_admit, after_admit)) == 1, diff(before_admit, after_admit)
        added = [line for line in after_done.splitlines() if line not in before_done.splitlines()]
        assert len(after_done.splitlines()) == len(before_done.splitlines()) + 2 and len(added) == 2, added
        assert [line for line in before_done.splitlines() if line not in after_done.splitlines()] == []
        # print("patched lines:", diff(before_admit, after_admit)[0][1].strip()[:90], "|", [a.strip()[:70] for a in added])

        merchant = one("insert into merchants(name,qr_token,view_token) values ('합성식당','qr-x','view-x') returning id")[0]
        other = one("insert into merchants(name,qr_token,view_token) values ('다른식당','qr-y','view-y') returning id")[0]
        company = one("insert into companies(name) values ('선구매상사') returning id")[0]
        postpaid = one("insert into companies(name) values ('후불상사') returning id")[0]
        owner = one("insert into app_users(id,display_name,role,status,merchant_id) values (gen_random_uuid(),'사장','merchant_admin','active',%s) returning id", merchant)[0]
        admin = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'총무','company_admin','active',%s) returning id", company)[0]
        staff = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'직원','employee','active',%s) returning id", company)[0]
        other_admin = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'남','company_admin','active',%s) returning id", postpaid)[0]
        conn.execute("insert into merchant_companies(merchant_id,company_id,status,unit_price,tax_type,prepurchase_enabled) values (%s,%s,'active',7500,'taxable',true)", (merchant, company))
        conn.execute("insert into merchant_companies(merchant_id,company_id,status,unit_price,tax_type) values (%s,%s,'active',7500,'taxable')", (merchant, postpaid))
        CREATE = "select create_company_prepurchase_order(%s,%s,%s,%s,%s,%s)"

        refused(conn, "INVALID_QUANTITY", CREATE, (admin, merchant, 0, "TOTAL", *keys()))
        refused(conn, "INVALID_QUANTITY", CREATE, (admin, merchant, 1001, "TOTAL", *keys()))
        refused(conn, "INVALID_PAYMENT_METHOD", CREATE, (admin, merchant, 10, "CARD", *keys()))
        refused(conn, "INVALID_ORDER_KEYS", CREATE, (admin, merchant, 10, "TOTAL", "GE-V-1", secrets.token_urlsafe(32)))
        refused(conn, "FORBIDDEN", CREATE, (staff, merchant, 10, "TOTAL", *keys()))
        refused(conn, "FORBIDDEN", CREATE, (owner, merchant, 10, "TOTAL", *keys()))
        refused(conn, "PREPURCHASE_CONTRACT_NOT_FOUND", CREATE, (other_admin, merchant, 10, "TOTAL", *keys()))   # postpaid contract
        refused(conn, "PREPURCHASE_CONTRACT_NOT_FOUND", CREATE, (admin, other, 10, "TOTAL", *keys()))            # no contract
        assert one("select count(*) from payment_orders")[0] == 0

        order_id, token = keys()
        made = one(CREATE, admin, merchant, 20, "TOTAL", order_id, token)[0]
        assert (made["amount"], made["quantity"], made["unit_price"]) == (150000, 20, 7500), made
        o = one("select id,status,pay_type,company_id,tax_type,amount,requested_payment_method,product_name,user_id from payment_orders where order_id=%s", order_id)
        assert o[1:7] == ("ready", "prepurchase", company, "taxable", 150000, "TOTAL") and o[7] == "선구매 식권 20식" and o[8] == admin, o
        assert one("select count(*) from merchant_company_prepurchase_batches")[0] == 0         # nothing credited before approval

        # the checkout admits it once
        assert one("select admit_payment_checkout(%s)", o[0])[0]["admitted"] is True
        refused(conn, "CHECKOUT_NOT_ADMISSIBLE", "select admit_payment_checkout(%s)", (o[0],))
        DONE = "select complete_kiwoom_payment_notification(%s,%s,%s,%s,%s,%s,%s::jsonb,%s::inet)"
        refused(conn, "NOTIFICATION_IDENTITY_MISMATCH", DONE, (o[0], order_id, "CPID0001", 149999, "CARD", "TRX-1", "{}", "1.2.3.4"))
        done = one(DONE, o[0], order_id, "CPID0001", 150000, "CARD", "TRX-1", '{"CARDNAME":"신한"}', "1.2.3.4")[0]
        assert done["status"] == "done" and done["quantity"] == 20 and done["duplicate"] is False, done
        row = one("select status,payment_method,provider_payment_key,fulfilled_at is not null,approved_at is not null from payment_orders where id=%s", o[0])
        assert row == ("done", "CARD", "TRX-1", True, True), row
        batch = one("select id,purchase_quantity,unit_price,total_amount,remaining_quantity,actor_id,idempotency_key from merchant_company_prepurchase_batches where company_id=%s", company)
        assert batch[1:6] == (20, 7500, 150000, 20, admin) and batch[6] == "pg-order:" + order_id, batch
        assert one("select batch_id from company_prepurchase_orders where order_id=%s", o[0])[0] == batch[0]
        # the same notification again changes nothing
        again = one(DONE, o[0], order_id, "CPID0001", 150000, "CARD", "TRX-1", '{"CARDNAME":"신한"}', "1.2.3.4")[0]
        assert again["duplicate"] is True and one("select count(*) from merchant_company_prepurchase_batches")[0] == 1
        # a second approval with another transaction is recorded as a discrepancy, never a second batch
        second = one(DONE, o[0], order_id, "CPID0001", 150000, "CARD", "TRX-2", "{}", "1.2.3.4")[0]
        assert second.get("reconciliation_required") is True and one("select count(*) from merchant_company_prepurchase_batches")[0] == 1

        # the restaurant's inventory function sees the batch; the old manual registration still works next to it
        assert one("select charge_merchant_company_prepurchase(%s,%s,%s,%s,%s,%s)", merchant, company, owner, 5, 7000, "manual-1")[0]["total_remaining"] == 25
        # a bank order: approval by another method is refused, by BANK it is credited
        order2, token2 = keys()
        one(CREATE, admin, merchant, 2, "BANK", order2, token2)
        o2 = one("select id from payment_orders where order_id=%s", order2)[0]
        refused(conn, "PAYMENT_METHOD_MISMATCH", DONE, (o2, order2, "CPID0001", 15000, "CARD", "TRX-3", "{}", "1.2.3.4"))
        assert one(DONE, o2, order2, "CPID0001", 15000, "BANK", "TRX-4", "{}", "1.2.3.4")[0]["status"] == "done"
        assert one("select sum(remaining_quantity) from merchant_company_prepurchase_batches where company_id=%s", company)[0] == 27
        # the provider refund path does not take this kind
        refused(conn, "ORDER_NOT_REFUNDABLE", "select claim_purchase_order_refund(%s,%s,%s,%s)", (o[0], merchant, admin, owner))
        # a paused or ended contract takes no new order, but a paid order is still credited
        order3, token3 = keys()
        one(CREATE, admin, merchant, 1, "TOTAL", order3, token3)
        conn.execute("update merchant_companies set status='paused' where merchant_id=%s and company_id=%s", (merchant, company))
        refused(conn, "PREPURCHASE_CONTRACT_NOT_FOUND", CREATE, (admin, merchant, 1, "TOTAL", *keys()))
        o3 = one("select id from payment_orders where order_id=%s", order3)[0]
        assert one(DONE, o3, order3, "CPID0001", 7500, "CARD", "TRX-5", "{}", "1.2.3.4")[0]["status"] == "done"
        assert one("select sum(remaining_quantity) from merchant_company_prepurchase_batches where company_id=%s", company)[0] == 28
        # no price on the contract
        conn.execute("update merchant_companies set status='active', unit_price=null where merchant_id=%s and company_id=%s", (merchant, company))
        refused(conn, "PREPURCHASE_PRICE_NOT_SET", CREATE, (admin, merchant, 1, "TOTAL", *keys()))

        # an ordinary voucher order still goes through the patched functions
        member = one("insert into app_users(id,display_name,role,status,phone) values (gen_random_uuid(),'손님','customer','active','01012345678') returning id")[0]
        product = one("insert into voucher_products(merchant_id,name,voucher_count,bonus_count,unit_price,tax_type) values (%s,'1장',1,0,8000,'taxable') returning id", merchant)[0]
        v = one("""insert into payment_orders(order_id,checkout_token,user_id,merchant_id,merchant_name,product_name,amount,gross_amount,status,pay_type,
            voucher_product_id,voucher_count,paid_voucher_count,bonus_voucher_count,voucher_purchase_price)
            values ('GE-V-rehearsal','tok-rehearsal-0123456789012345678901',%s,%s,'합성식당','1장',8000,8000,'ready','voucher',%s,1,1,0,8000) returning id""", member, merchant, product)[0]
        assert one("select admit_payment_checkout(%s)", v)[0]["admitted"] is True
        assert one(DONE, v, "GE-V-rehearsal", "CPID0001", 8000, "CARD", "TRX-9", "{}", "1.2.3.4")[0]["status"] == "done"
        assert one("select count(*) from vouchers where order_id=%s and status='unused'", v)[0] == 1
        conn.rollback()
