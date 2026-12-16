"""0090 식권충전: the charge and its take-back on a real PostgreSQL (set TEST_DATABASE_URL), plus static checks."""
import os
from pathlib import Path

import pytest

from tests.test_legacy_bonus_voucher_migration import _reset_and_apply_through_0035

ROOT = Path(__file__).resolve().parents[3]
INFRA = ROOT / "infra" / "migrations"
SUPABASE = ROOT / "supabase" / "migrations"
NAME = "0090_manual_voucher_charge.sql"
SQL = (SUPABASE / NAME).read_text(encoding="utf-8")


def test_migration_is_additive_and_service_role_only():
    lowered = SQL.lower()
    for word in ("drop table", "drop column", "delete from", "truncate", "alter column", "drop function"):
        assert word not in lowered, word
    # The two constraints are widened in place from their live definition, never retyped.
    assert lowered.count("pg_get_constraintdef(oid)") == 2 and "position('manual_free' in def) = 0" in lowered
    for signature in ("merchant_manual_voucher_charge(uuid, uuid, uuid, uuid, int, text, int, text, text)",
                      "merchant_revoke_manual_voucher_charge(uuid, uuid, text, text)"):
        assert f"revoke all on function public.{signature} from public, anon, authenticated;" in lowered
        assert f"grant execute on function public.{signature} to service_role;" in lowered
    # The quantity check is the first statement, so the function can be probed without writing (quantity 0).
    body = SQL[SQL.index("create or replace function public.merchant_manual_voucher_charge("):]
    assert body[body.index("begin"):].lstrip("begin").lstrip().startswith("if p_quantity is null or p_quantity < 1 or p_quantity > 100 then")
    assert "consume_voucher" not in lowered.replace("(consume_voucher is untouched)", "")


def refused(conn, code, sql, args):
    import psycopg
    try:
        with conn.transaction():
            conn.execute(sql, args)
    except psycopg.Error as exc:
        assert code in str(exc), (code, str(exc)[:200])
        return
    raise AssertionError(f"not refused: {code}")


@pytest.fixture
def charge_db():
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("set TEST_DATABASE_URL for the PostgreSQL manual voucher charge test")
    psycopg = pytest.importorskip("psycopg")
    with psycopg.connect(url, autocommit=True) as conn:
        _reset_and_apply_through_0035(conn)
        for migration in sorted(INFRA.glob("*.sql")):
            if migration.name >= "0036_runtime_tax_snapshots.sql":
                conn.execute(migration.read_text(encoding="utf-8"))
        for migration in sorted(SUPABASE.glob("*.sql")):
            if migration.name < NAME:
                conn.execute(migration.read_text(encoding="utf-8"))
        conn.execute(SQL)
        conn.execute(SQL)                                    # safe to run twice
    return url


def test_charge_use_and_take_back(charge_db):
    import psycopg
    with psycopg.connect(charge_db) as conn:
        one = lambda sql, *a: conn.execute(sql, a).fetchone()
        merchant = one("insert into merchants(name,qr_token,view_token) values ('합성식당','qr-x','view-x') returning id")[0]
        other = one("insert into merchants(name,qr_token,view_token) values ('다른식당','qr-y','view-y') returning id")[0]
        admin = one("insert into app_users(id,display_name,role,status,merchant_id) values (gen_random_uuid(),'사장','merchant_admin','active',%s) returning id", merchant)[0]
        stranger = one("insert into app_users(id,display_name,role,status,merchant_id) values (gen_random_uuid(),'남','merchant_admin','active',%s) returning id", other)[0]
        member = one("insert into app_users(id,display_name,role,status,phone) values (gen_random_uuid(),'손님','customer','active','01012345678') returning id")[0]
        product = one("insert into voucher_products(merchant_id,name,voucher_count,bonus_count,unit_price,tax_type) values (%s,'1장',1,0,8000,'taxable') returning id", merchant)[0]
        foreign = one("insert into voucher_products(merchant_id,name,voucher_count,bonus_count,unit_price,tax_type) values (%s,'1장',1,0,8000,'taxable') returning id", other)[0]
        CHARGE = "select merchant_manual_voucher_charge(%s,%s,%s,%s,%s,%s,%s,%s,%s)"

        # refusals before anything is written
        refused(conn, "INVALID_QUANTITY", CHARGE, (admin, merchant, member, product, 0, "paid", 8000, None, "k0"))
        refused(conn, "INVALID_QUANTITY", CHARGE, (admin, merchant, member, product, 101, "paid", 8000, None, "k0"))
        refused(conn, "INVALID_CHARGE_KIND", CHARGE, (admin, merchant, member, product, 1, "gift", 8000, None, "k0"))
        refused(conn, "INVALID_UNIT_PRICE", CHARGE, (admin, merchant, member, product, 1, "paid", 0, None, "k0"))
        refused(conn, "FORBIDDEN", CHARGE, (stranger, merchant, member, product, 1, "paid", 8000, None, "k0"))
        refused(conn, "FORBIDDEN", CHARGE, (member, merchant, member, product, 1, "paid", 8000, None, "k0"))
        refused(conn, "PRODUCT_NOT_FOUND", CHARGE, (admin, merchant, member, foreign, 1, "paid", 8000, None, "k0"))
        refused(conn, "MEMBER_NOT_FOUND", CHARGE, (admin, merchant, admin, product, 1, "paid", 8000, None, "k0"))
        assert one("select count(*) from payment_orders")[0] == 0

        # paid charge: 3 vouchers at 8,000
        paid = one(CHARGE, admin, merchant, member, product, 3, "paid", 8000, " 계좌이체 ", "k1")[0]
        assert (paid["quantity"], paid["amount"], paid["balance"], paid["duplicate"]) == (3, 24000, 3, False), paid
        again = one(CHARGE, admin, merchant, member, product, 3, "paid", 8000, "계좌이체", "k1")[0]
        assert again["duplicate"] is True and again["order_id"] == paid["order_id"] and again["balance"] == 3
        refused(conn, "IDEMPOTENCY_CONFLICT", CHARGE, (admin, merchant, member, product, 4, "paid", 8000, None, "k1"))
        row = one("select status,pay_type,payment_method,amount,gross_amount,voucher_count,paid_voucher_count,bonus_voucher_count,voucher_purchase_price,"
                  "provider_payment_key,tax_type,provider_response->'manual'->>'memo',provider_response->'manual'->>'charged_by',fulfilled_at is not null,approved_at is not null "
                  "from payment_orders where order_id=%s", paid["order_id"])
        assert row[:11] == ("done", "voucher", "MANUAL_PAID", 24000, 24000, 3, 3, 0, 8000, None, "taxable"), row
        assert row[11] == "계좌이체" and row[12] == str(admin) and row[13] and row[14], row
        assert conn.execute("select purchase_price_won,status,tax_type,issue_index from vouchers order by issue_index").fetchall() == [(8000, "unused", "taxable", 1), (8000, "unused", "taxable", 2), (8000, "unused", "taxable", 3)]
        assert one("select voucher_balance(%s)", member)[0] == 3

        # free charge: 2 vouchers at 0
        free = one(CHARGE, admin, merchant, member, product, 2, "free", 5000, None, "k2")[0]      # a price sent with 'free' is ignored
        assert (free["quantity"], free["amount"], free["balance"]) == (2, 0, 5), free
        row = one("select payment_method,amount,gross_amount,voucher_purchase_price,product_name from payment_orders where order_id=%s", free["order_id"])
        assert row == ("MANUAL_FREE", 0, 0, 0, "식권 무료 지급"), row
        # the relaxed constraints still refuse an ordinary voucher order with amount 0
        refused(conn, "payment_orders_", "update payment_orders set payment_method='NAVERPAY' where order_id=%s", (free["order_id"],))

        # using them: oldest first, each meal worth its voucher's price
        # (one transaction = one now(): make the paid charge visibly older, as it is in real use)
        conn.execute("update vouchers v set purchased_at = purchased_at - interval '1 minute' from payment_orders o where o.id=v.order_id and o.order_id=%s", (paid["order_id"],))
        meal = one("select consume_voucher(%s,%s,%s)", member, merchant, "meal-1")[0]
        assert (meal["amount"], meal["remaining"]) == (8000, 4), meal
        for key in ("meal-2", "meal-3"):
            one("select consume_voucher(%s,%s,%s)", member, merchant, key)
        zero = one("select consume_voucher(%s,%s,%s)", member, merchant, "meal-4")[0]
        assert (zero["amount"], zero["supply_amount"], zero["vat_amount"], zero["remaining"]) == (0, 0, 0, 1), zero

        # taking back: refused once any voucher of the charge was used; whole charge otherwise
        REVOKE = "select merchant_revoke_manual_voucher_charge(%s,%s,%s,%s)"
        refused(conn, "MANUAL_CHARGE_ALREADY_USED", REVOKE, (admin, merchant, paid["order_id"], "잘못 넣음"))
        refused(conn, "MANUAL_CHARGE_ALREADY_USED", REVOKE, (admin, merchant, free["order_id"], "잘못 넣음"))
        fresh = one(CHARGE, admin, merchant, member, product, 4, "paid", 7500, None, "k3")[0]
        assert fresh["balance"] == 5
        refused(conn, "REASON_REQUIRED", REVOKE, (admin, merchant, fresh["order_id"], " "))
        refused(conn, "FORBIDDEN", REVOKE, (stranger, merchant, fresh["order_id"], "잘못 넣음"))
        refused(conn, "MANUAL_CHARGE_NOT_FOUND", REVOKE, (stranger, other, fresh["order_id"], "잘못 넣음"))
        back = one(REVOKE, admin, merchant, fresh["order_id"], "번호를 잘못 입력")[0]
        assert (back["revoked"], back["duplicate"], back["balance"]) == (True, False, 1), back
        assert one(REVOKE, admin, merchant, fresh["order_id"], "번호를 잘못 입력")[0]["duplicate"] is True
        row = one("select status, provider_response->'manual_revoked'->>'reason', provider_response->'manual'->>'kind' from payment_orders where order_id=%s", fresh["order_id"])
        assert row == ("canceled", "번호를 잘못 입력", "paid"), row
        assert one("select count(*) from vouchers v join payment_orders o on o.id=v.order_id where o.order_id=%s and v.status='refunded'", fresh["order_id"])[0] == 4
        assert one("select voucher_balance(%s)", member)[0] == 1
        # an ordinary (provider) order cannot be taken back through this function
        plain = one("insert into payment_orders(order_id,checkout_token,user_id,merchant_id,merchant_name,product_name,amount,status,pay_type,voucher_product_id,voucher_count,"
                    "voucher_purchase_price,fulfilled_at,paid_voucher_count,bonus_voucher_count,provider_payment_key,payment_method,gross_amount,requested_point_amount) "
                    "values ('GE-P-1','t-plain',%s,%s,'m','p',8000,'done','voucher',%s,1,8000,now(),1,0,'trx-1','NAVERPAY',8000,0) returning order_id", member, merchant, product)[0]
        refused(conn, "MANUAL_CHARGE_NOT_FOUND", REVOKE, (admin, merchant, plain, "잘못 넣음"))
        # the last voucher is still usable, then none is left
        last = one("select consume_voucher(%s,%s,%s)", member, merchant, "meal-5")[0]
        assert (last["amount"], last["remaining"]) == (0, 0), last
        refused(conn, "NO_VOUCHER", "select consume_voucher(%s,%s,%s)", (member, merchant, "meal-6"))
        grants = conn.execute("select grantee from information_schema.routine_privileges where routine_name like 'merchant_%%manual_voucher_charge' and grantee in ('anon','authenticated','PUBLIC')").fetchall()
        assert grants == [], grants
        conn.rollback()
