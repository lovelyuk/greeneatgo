"""0093 refund of a provider-paid prepaid purchase on a real PostgreSQL (set TEST_DATABASE_URL), plus static checks."""
import os
import secrets
import uuid
from pathlib import Path

import pytest

from tests.test_legacy_bonus_voucher_migration import _reset_and_apply_through_0035

ROOT = Path(__file__).resolve().parents[3]
INFRA = ROOT / "infra" / "migrations"
SUPABASE = ROOT / "supabase" / "migrations"
NAME = "0093_company_prepurchase_refund.sql"
SQL = (SUPABASE / NAME).read_text(encoding="utf-8")


def test_migration_reuses_the_refund_machinery_and_only_adds():
    lowered = SQL.lower()
    for word in ("drop table", "drop column", "truncate", "alter column", "drop function"):
        assert word not in lowered, word
    # The existing provider steps are not redefined.
    for name in ("finalize_purchase_order_refund", "fail_purchase_order_refund", "claim_purchase_order_refund(",
                 "mark_purchase_order_refund_provider_attempt_started", "record_purchase_order_refund_provider_success"):
        assert f"function public.{name}" not in lowered, name
    # The trigger only ever fires for this order kind leaving refund_processing.
    assert "when (new.pay_type = 'prepurchase' and old.status = 'refund_processing' and new.status in ('refunded', 'done'))" in lowered
    assert lowered.count("delete from") == 1 and "delete from public.merchant_company_prepurchase_batches where id = v_batch" in lowered
    for signature in ("company_request_prepurchase_refund(uuid, text, text)", "company_withdraw_prepurchase_refund(uuid, text)",
                      "merchant_reject_prepurchase_refund(uuid, uuid, text, text)", "claim_company_prepurchase_refund(uuid, uuid, text)"):
        assert f"revoke all on function public.{signature} from public, anon, authenticated;" in lowered
        assert f"grant execute on function public.{signature} to service_role;" in lowered
    assert "grant execute on function public.sync_company_prepurchase_refund()" not in lowered


def refused(conn, code, sql, args):
    import psycopg
    try:
        with conn.transaction():
            conn.execute(sql, args)
    except psycopg.Error as exc:
        assert code in str(exc), (code, str(exc)[:300])
        return
    raise AssertionError(f"not refused: {code}")


@pytest.fixture
def refund_db():
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("set TEST_DATABASE_URL for the PostgreSQL prepurchase refund test")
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


def test_request_approve_fail_retry_and_what_cannot_be_refunded(refund_db):
    import psycopg
    with psycopg.connect(refund_db) as conn:
        one = lambda sql, *a: conn.execute(sql, a).fetchone()
        merchant = one("""insert into merchants(name,qr_token,view_token,biz_reg_no,representative_name,address,business_type,business_item,tax_invoice_email,owner_phone)
            values ('합성식당','qr-x','view-x','1234567891','대표','서울','음식점업','한식','tax@food.test','0212345678') returning id""")[0]
        other = one("insert into merchants(name,qr_token,view_token) values ('다른식당','qr-y','view-y') returning id")[0]
        company = one("""insert into companies(name,biz_reg_no,representative_name,address,business_type,business_item,tax_invoice_email,contact_name,contact_phone)
            values ('선구매상사','2208162517','김대표','서울','서비스','소프트웨어','tax@co.test','총무','01000000000') returning id""")[0]
        stranger_co = one("insert into companies(name) values ('남의회사') returning id")[0]
        owner = one("insert into app_users(id,display_name,role,status,merchant_id) values (gen_random_uuid(),'사장','merchant_admin','active',%s) returning id", merchant)[0]
        other_owner = one("insert into app_users(id,display_name,role,status,merchant_id) values (gen_random_uuid(),'남사장','merchant_admin','active',%s) returning id", other)[0]
        admin = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'총무','company_admin','active',%s) returning id", company)[0]
        stranger = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'남','company_admin','active',%s) returning id", stranger_co)[0]
        employee = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'직원','employee','active',%s) returning id", company)[0]
        conn.execute("insert into merchant_companies(merchant_id,company_id,status,unit_price,tax_type,prepurchase_enabled) values (%s,%s,'active',7500,'taxable',true)", (merchant, company))

        def buy(n, method="CARD"):
            order_id, token = f"GE-P-{uuid.uuid4().hex}", secrets.token_urlsafe(32)
            one("select create_company_prepurchase_order(%s,%s,%s,%s,%s,%s)", admin, merchant, n, "BANK" if method == "BANK" else "TOTAL", order_id, token)
            oid = one("select id from payment_orders where order_id=%s", order_id)[0]
            one("select complete_kiwoom_payment_notification(%s,%s,%s,%s,%s,%s,%s::jsonb,%s::inet)", oid, order_id, "CPID0001", n * 7500, method, "TRX-" + order_id[-8:], "{}", "1.2.3.4")
            return order_id, oid, one("select batch_id from company_prepurchase_orders where order_id=%s", oid)[0]

        remaining = lambda: one("select coalesce(sum(remaining_quantity),0) from merchant_company_prepurchase_batches where company_id=%s", company)[0]
        REQ = "select company_request_prepurchase_refund(%s,%s,%s)"
        CLAIM = "select claim_company_prepurchase_refund(%s,%s,%s)"
        order1, oid1, batch1 = buy(10)
        assert remaining() == 10

        # ---- request
        refused(conn, "REASON_REQUIRED", REQ, (admin, order1, " "))
        refused(conn, "FORBIDDEN", REQ, (owner, order1, "잘못 구매"))
        refused(conn, "ORDER_NOT_FOUND", REQ, (stranger, order1, "잘못 구매"))
        refused(conn, "ORDER_NOT_FOUND", REQ, (admin, "GE-V-other", "잘못 구매"))
        refused(conn, "REFUND_NOT_REQUESTED", CLAIM, (owner, merchant, order1))           # nothing to approve yet
        assert one(REQ, admin, order1, "수량을 잘못 입력")[0]["idempotent"] is False
        assert one(REQ, admin, order1, "다시")[0]["idempotent"] is True
        assert one("select refund_reason from company_prepurchase_orders where order_id=%s", oid1)[0] == "수량을 잘못 입력"
        assert remaining() == 10                                                           # still usable until approved
        # no tax invoice while a refund is asked for
        refused(conn, "REFUND_REQUESTED", "select company_request_prepurchase_tax_invoice(%s,%s)", (admin, batch1))
        # withdraw, ask again
        assert one("select company_withdraw_prepurchase_refund(%s,%s)", admin, order1)[0]["withdrawn"] is True
        refused(conn, "REFUND_NOT_REQUESTED", CLAIM, (owner, merchant, order1))
        one(REQ, admin, order1, "수량을 잘못 입력")
        # reject
        refused(conn, "FORBIDDEN", "select merchant_reject_prepurchase_refund(%s,%s,%s,%s)", (other_owner, merchant, order1, "안 됩니다"))
        refused(conn, "REASON_REQUIRED", "select merchant_reject_prepurchase_refund(%s,%s,%s,%s)", (owner, merchant, order1, ""))
        assert one("select merchant_reject_prepurchase_refund(%s,%s,%s,%s)", owner, merchant, order1, "이미 식사 준비")[0]["rejected"] is True
        assert one("select refund_requested_at, refund_rejected_reason from company_prepurchase_orders where order_id=%s", oid1) == (None, "이미 식사 준비")
        refused(conn, "REFUND_NOT_REQUESTED", "select merchant_reject_prepurchase_refund(%s,%s,%s,%s)", (owner, merchant, order1, "또 거절"))
        one(REQ, admin, order1, "재요청")
        assert one("select refund_rejected_reason from company_prepurchase_orders where order_id=%s", oid1)[0] is None

        # ---- approve: claim holds the tickets, then the existing provider steps
        refused(conn, "FORBIDDEN", CLAIM, (admin, merchant, order1))
        refused(conn, "FORBIDDEN", CLAIM, (other_owner, merchant, order1))
        refused(conn, "ORDER_NOT_FOUND", CLAIM, (other_owner, other, order1))
        claim = one(CLAIM, owner, merchant, order1)[0]
        assert claim["acquired"] is True and claim["refund_amount"] == 75000 and claim["payment_method"] == "CARD" and claim["provider_payment_key"].startswith("TRX-"), claim
        assert remaining() == 0 and one("select status from payment_orders where id=%s", oid1)[0] == "refund_processing"
        again = one(CLAIM, owner, merchant, order1)[0]
        assert again["acquired"] is False and again["error_code"] == "REFUND_IN_PROGRESS"          # a second press does not start a second refund
        refused(conn, "REFUND_IN_PROGRESS", "select company_withdraw_prepurchase_refund(%s,%s)", (admin, order1))
        rid, tok = claim["refund_request_id"], claim["processing_token"]
        assert one("select mark_purchase_order_refund_provider_attempt_started(%s,%s,%s)", rid, merchant, tok)[0]["status"] == "provider_in_flight"
        assert one(CLAIM, owner, merchant, order1)[0]["error_code"] == "REFUND_PROVIDER_ATTEMPT_IN_FLIGHT"
        # the provider refuses: tickets come back, the request stays open
        one("select fail_purchase_order_refund(%s,%s,%s,%s,%s)", rid, merchant, tok, "9029", "취소가능 금액 부족")
        assert one("select status from payment_orders where id=%s", oid1)[0] == "done" and remaining() == 10
        assert one("select refund_hold_at, refund_requested_at is not null from company_prepurchase_orders where order_id=%s", oid1) == (None, True)
        # second try succeeds
        claim = one(CLAIM, owner, merchant, order1)[0]
        rid, tok = claim["refund_request_id"], claim["processing_token"]
        assert claim["acquired"] is True and remaining() == 0
        one("select mark_purchase_order_refund_provider_attempt_started(%s,%s,%s)", rid, merchant, tok)
        one("select record_purchase_order_refund_provider_success(%s,%s,%s,%s::jsonb)", rid, merchant, tok, '{"RESULTCODE":"0000"}')
        done = one("select finalize_purchase_order_refund(%s,%s,%s::jsonb)", rid, merchant, '{"RESULTCODE":"0000"}')[0]
        assert done["status"] == "completed" and done["refund_amount"] == 75000
        assert one("select status from payment_orders where id=%s", oid1)[0] == "refunded"
        assert one("select count(*) from merchant_company_prepurchase_batches where id=%s", batch1)[0] == 0      # the tickets are gone
        row = one("select batch_id, refunded_at is not null, refund_hold_at, quantity from company_prepurchase_orders where order_id=%s", oid1)
        assert row == (None, True, None, 10), row
        assert one("select finalize_purchase_order_refund(%s,%s,%s::jsonb)", rid, merchant, "{}")[0]["status"] == "completed"   # idempotent
        after = one(CLAIM, owner, merchant, order1)[0]
        assert after["provider_succeeded"] is True and after["acquired"] is False
        refused(conn, "ORDER_NOT_REFUNDABLE", REQ, (admin, order1, "또 환불"))

        # ---- what cannot be refunded
        order2, oid2, batch2 = buy(3)
        conn.execute("update merchant_company_prepurchase_batches set remaining_quantity=2 where id=%s", (batch2,))
        refused(conn, "PREPURCHASE_ALREADY_USED", REQ, (admin, order2, "남은 것만"))
        order3, oid3, batch3 = buy(4, "BANK")
        one("select company_request_prepurchase_tax_invoice(%s,%s)", admin, batch3)
        refused(conn, "TAX_INVOICE_EXISTS", REQ, (admin, order3, "환불"))
        # used between the request and the approval
        order4, oid4, batch4 = buy(5)
        one(REQ, admin, order4, "환불")
        conn.execute("update merchant_company_prepurchase_batches set remaining_quantity=4 where id=%s", (batch4,))
        refused(conn, "PREPURCHASE_ALREADY_USED", CLAIM, (owner, merchant, order4))
        assert one("select status from payment_orders where id=%s", oid4)[0] == "done"
        # the restaurant's own registration is not a provider payment
        manual = one("select (charge_merchant_company_prepurchase(%s,%s,%s,%s,%s,%s)->>'id')", merchant, company, owner, 7, 7000, "manual-1")[0]
        assert one("select count(*) from company_prepurchase_orders where batch_id=%s", manual)[0] == 0
        # an ordinary order's refund path is untouched by the trigger
        assert one("select tgname from pg_trigger where tgname='trg_company_prepurchase_refund_sync'")[0]
        conn.rollback()
