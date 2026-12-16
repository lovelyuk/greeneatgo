"""0092 tax invoice per prepaid purchase on a real PostgreSQL (set TEST_DATABASE_URL), plus static checks."""
import os
import secrets
import uuid
from pathlib import Path

import pytest

from tests.test_legacy_bonus_voucher_migration import _reset_and_apply_through_0035

ROOT = Path(__file__).resolve().parents[3]
INFRA = ROOT / "infra" / "migrations"
SUPABASE = ROOT / "supabase" / "migrations"
NAME = "0092_prepurchase_tax_invoices.sql"
SQL = (SUPABASE / NAME).read_text(encoding="utf-8")


def test_migration_only_adds_and_leaves_settlement_invoices_alone():
    lowered = SQL.lower()
    for word in ("drop ", "delete from", "truncate", "alter column", "alter table public.tax_invoices", "alter table public.settlements",
                 "insert into public.tax_invoices", "update public.tax_invoices", "update public.settlements"):
        assert word not in lowered, word
    for signature in ("company_request_prepurchase_tax_invoice(uuid, uuid)",
                      "merchant_claim_prepurchase_tax_invoice_issue(uuid, uuid, uuid)",
                      "merchant_finalize_prepurchase_tax_invoice_issue(uuid, uuid, uuid, uuid, text, text, text)"):
        assert f"revoke all on function public.{signature} from public, anon, authenticated;" in lowered
        assert f"grant execute on function public.{signature} to service_role;" in lowered
    assert "revoke all on public.prepurchase_tax_invoices from public, anon, authenticated;" in lowered
    assert "grant select on public.prepurchase_tax_invoices to service_role;" in lowered      # rows change through the functions only
    assert "card_payment_no_tax_invoice" in lowered and "issue_attempt_conflict" in lowered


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
def invoice_db():
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("set TEST_DATABASE_URL for the PostgreSQL prepurchase tax invoice test")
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


def test_request_issue_attempts_and_refusals(invoice_db):
    import psycopg
    with psycopg.connect(invoice_db) as conn:
        one = lambda sql, *a: conn.execute(sql, a).fetchone()
        merchant = one("""insert into merchants(name,qr_token,view_token,biz_reg_no,representative_name,address,business_type,business_item,tax_invoice_email,owner_phone)
            values ('합성식당','qr-x','view-x','1234567891','대표','서울','음식점업','한식','tax@food.test','0212345678') returning id""")[0]
        other = one("insert into merchants(name,qr_token,view_token) values ('다른식당','qr-y','view-y') returning id")[0]
        company = one("insert into companies(name) values ('선구매상사') returning id")[0]
        stranger_co = one("insert into companies(name) values ('남의회사') returning id")[0]
        owner = one("insert into app_users(id,display_name,role,status,merchant_id) values (gen_random_uuid(),'사장','merchant_admin','active',%s) returning id", merchant)[0]
        other_owner = one("insert into app_users(id,display_name,role,status,merchant_id) values (gen_random_uuid(),'남사장','merchant_admin','active',%s) returning id", other)[0]
        admin = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'총무','company_admin','active',%s) returning id", company)[0]
        stranger = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'남','company_admin','active',%s) returning id", stranger_co)[0]
        conn.execute("insert into merchant_companies(merchant_id,company_id,status,unit_price,tax_type,prepurchase_enabled) values (%s,%s,'active',7500,'taxable',true)", (merchant, company))
        # purchased late on the 30th in UTC = the 1st of the next month in Korea
        registered = one("select (charge_merchant_company_prepurchase(%s,%s,%s,%s,%s,%s)->>'id')::uuid", merchant, company, owner, 100, 7500, "manual-1")[0]
        conn.execute("update merchant_company_prepurchase_batches set purchased_at='2026-11-30T16:30:00+00:00' where id=%s", (registered,))
        REQ = "select company_request_prepurchase_tax_invoice(%s,%s)"
        CLAIM = "select merchant_claim_prepurchase_tax_invoice_issue(%s,%s,%s)"
        FIN = "select merchant_finalize_prepurchase_tax_invoice_issue(%s,%s,%s,%s,%s,%s,%s)"

        refused(conn, "PREPURCHASE_BATCH_NOT_FOUND", REQ, (admin, None))
        refused(conn, "FORBIDDEN", REQ, (owner, registered))
        refused(conn, "PREPURCHASE_BATCH_NOT_FOUND", REQ, (stranger, registered))            # another company's purchase
        refused(conn, "BUSINESS_PROFILE_INCOMPLETE", REQ, (admin, registered))               # the company has no business details yet
        conn.execute("""update companies set biz_reg_no='2208162517', representative_name='김대표', address='서울 금천구', business_type='서비스',
            business_item='소프트웨어', tax_invoice_email='tax@co.test', contact_name='총무', contact_phone='01000000000' where id=%s""", (company,))
        assert one("select count(*) from prepurchase_tax_invoices")[0] == 0

        made = one(REQ, admin, registered)[0]
        assert made["status"] == "requested" and made["idempotent"] is False
        again = one(REQ, admin, registered)[0]
        assert again["id"] == made["id"] and again["idempotent"] is True
        inv = one("select tax_type,write_date::text,supply_amount,vat_amount,total_amount,invoicer_mgt_key,supplier_snapshot->>'registration_number',recipient_snapshot->>'name',status,requested_by from prepurchase_tax_invoices where id=%s", made["id"])
        assert inv[:5] == ("taxable", "2026-12-01", 681818, 68182, 750000), inv          # Korean date; VAT = total - round(total / 1.1)
        assert inv[5].startswith("GE") and len(inv[5]) <= 24 and inv[6:] == ("1234567891", "선구매상사", "requested", admin), inv

        # a card-paid purchase cannot ask; a bank-paid one can
        def paid(method, n):
            order_id, token = f"GE-P-{uuid.uuid4().hex}", secrets.token_urlsafe(32)
            one("select create_company_prepurchase_order(%s,%s,%s,%s,%s,%s)", admin, merchant, n, "BANK" if method == "BANK" else "TOTAL", order_id, token)
            oid = one("select id from payment_orders where order_id=%s", order_id)[0]
            one("select complete_kiwoom_payment_notification(%s,%s,%s,%s,%s,%s,%s::jsonb,%s::inet)", oid, order_id, "CPID0001", n * 7500, method, "TRX-" + order_id[-6:], "{}", "1.2.3.4")
            return one("select batch_id from company_prepurchase_orders where order_id=%s", oid)[0]
        by_card, by_bank = paid("CARD", 2), paid("BANK", 3)
        refused(conn, "CARD_PAYMENT_NO_TAX_INVOICE", REQ, (admin, by_card))
        bank_inv = one(REQ, admin, by_bank)[0]["id"]
        assert one("select total_amount,vat_amount from prepurchase_tax_invoices where id=%s", bank_inv) == (22500, 2045)

        # issuing: one attempt at a time, only by this restaurant
        refused(conn, "FORBIDDEN", CLAIM, (admin, merchant, made["id"]))
        refused(conn, "FORBIDDEN", CLAIM, (other_owner, merchant, made["id"]))
        refused(conn, "TAX_INVOICE_NOT_FOUND", CLAIM, (other_owner, other, made["id"]))
        refused(conn, "TAX_INVOICE_NOT_FOUND", CLAIM, (owner, merchant, None))
        claim = one(CLAIM, owner, merchant, made["id"])[0]
        assert claim["action"] == "issue" and claim["tax_invoice"]["invoicer_mgt_key"] == inv[5] and claim["tax_invoice"]["total_amount"] == 750000
        refused(conn, "ISSUE_ATTEMPT_CONFLICT", CLAIM, (owner, merchant, made["id"]))                      # an attempt in flight is left alone
        conn.execute("update prepurchase_tax_invoices set issue_lease_expires_at = now() - interval '1 second' where id=%s", (made["id"],))
        second = one(CLAIM, owner, merchant, made["id"])[0]
        assert second["action"] == "reconcile" and second["attempt_token"] == claim["attempt_token"]     # nothing is sent twice
        refused(conn, "ISSUE_ATTEMPT_CONFLICT", FIN, (owner, merchant, made["id"], str(uuid.uuid4()), "success", None, None))
        refused(conn, "INVALID_ISSUE_OUTCOME", FIN, (owner, merchant, made["id"], claim["attempt_token"], "done", None, None))
        # the provider outcome is unknown: it stays 'issuing'
        assert one(FIN, owner, merchant, made["id"], claim["attempt_token"], "reconciliation_required", None, None)[0]["status"] == "issuing"
        # the provider has no such document: open again
        assert one(FIN, owner, merchant, made["id"], claim["attempt_token"], "not_sent", None, None)[0]["status"] == "requested"
        # rejected, then retried and issued
        claim = one(CLAIM, owner, merchant, made["id"])[0]
        assert one(FIN, owner, merchant, made["id"], claim["attempt_token"], "rejected", "POPBILL_ISSUE_REJECTED", "팝빌 거절 [-11001021] 사업자번호")[0]["status"] == "failed"
        assert one("select failure_message from prepurchase_tax_invoices where id=%s", made["id"])[0].startswith("팝빌 거절")
        claim = one(CLAIM, owner, merchant, made["id"])[0]
        assert claim["action"] == "issue" and claim["tax_invoice"]["failure_message"] is None
        assert one(FIN, owner, merchant, made["id"], claim["attempt_token"], "success", None, None)[0]["status"] == "issued"
        row = one("select status,issued_by,issued_at is not null,issue_attempt_token from prepurchase_tax_invoices where id=%s", made["id"])
        assert row == ("issued", owner, True, None), row
        assert one(CLAIM, owner, merchant, made["id"])[0]["action"] == "already_issued"
        refused(conn, "ISSUE_ATTEMPT_CONFLICT", FIN, (owner, merchant, made["id"], claim["attempt_token"], "success", None, None))
        # the purchase itself and the settlement tables are untouched
        assert one("select count(*) from tax_invoices")[0] == 0
        assert one("select remaining_quantity from merchant_company_prepurchase_batches where id=%s", registered)[0] == 100
        conn.rollback()
