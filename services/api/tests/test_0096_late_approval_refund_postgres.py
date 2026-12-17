"""0096 late approval auto refund on a disposable PostgreSQL 16 (TEST_DATABASE_URL). Synthetic only."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import psycopg
import pytest
from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures: every migration applied)
from tests.test_kiwoom_notification_postgres import complete, direct_order, parties
from tests.test_settlement_postgres import settlement_db  # noqa: F401  (fixture)

SQL = (Path(__file__).resolve().parents[3] / "supabase" / "migrations" / "0096_late_approval_auto_refund.sql").read_text(encoding="utf-8")
CLAIM = "select claim_late_approval_refund(%s,%s,%s,%s)"
RECORD = "select record_late_approval_refund_result(%s,%s,%s,%s,%s,%s,%s)"


@pytest.fixture
def la(pg):
    pg.execute(SQL)                      # safe to run twice (the module fixture already applied every migration)
    return pg


def setup(c):
    import uuid
    user, merchant, _ = parties(c)
    actor = c.execute("insert into app_users(id,display_name,role,status) values(gen_random_uuid(),'operator','platform_admin','active') returning id").fetchone()[0]
    order, _ = direct_order(c, user, merchant, str(uuid.uuid4()))
    return actor, order, user


def cancel(c, order, user):
    """The app's 「결제 취소」 (explicit checkout cancel intent, 0067)."""
    return c.execute("select abandon_owned_payment_order_intent(%s,%s,%s,%s,%s)", (order[1], user, 1100, None, True)).fetchone()[0]


def given_up_with_late_approval(c, trx="late-trx"):
    actor, order, user = setup(c)
    cancel(c, order, user)                                  # app 「결제 취소」: local abandonment, order canceled
    result = complete(c, order, trx, payment_method="CARD")
    assert result["reconciliation_required"] is True and result["fulfilled"] is False
    return actor, order, user, result["discrepancy_id"]


def claim(c, discrepancy, trigger="callback", actor=None, cpid="CPID"):
    return c.execute(CLAIM, (discrepancy, trigger, actor, cpid)).fetchone()[0]


def record(c, claimed, outcome, code=None):
    from psycopg.types.json import Jsonb
    return c.execute(RECORD, (claimed["id"], claimed["processing_token"], outcome,
                              Jsonb({"RESULTCODE": "0000"}) if outcome == "succeeded" else None,
                              code, "fixture" if code else None, None)).fetchone()[0]


def row(c, discrepancy):
    return c.execute("""select r.status, r.review_reason, r.attempt_count, r.processing_token is not null, r.completed_at is not null,
                               r.last_trigger, r.amount, r.payment_method, r.transaction_id
                        from payment_late_approval_refunds r
                        join payment_callback_discrepancies d on d.cpid=r.cpid and d.transaction_id=r.transaction_id
                        where d.id=%s""", (discrepancy,)).fetchone()


def test_given_up_order_is_claimed_once_and_recorded(la):
    c = la
    actor, order, user, discrepancy = given_up_with_late_approval(c)
    first = claim(c, discrepancy)
    assert first["acquired"] is True and first["amount"] == 1100 and first["payment_method"] == "CARD"
    assert first["transaction_id"] == "late-trx" and first["order_id"] == order[1]
    assert row(c, discrepancy)[:4] == ("provider_in_flight", None, 1, True)
    # callback resend and an admin click while in flight: nothing new to send
    assert claim(c, discrepancy)["acquired"] is False
    assert claim(c, discrepancy, "platform_admin", actor)["status"] == "provider_in_flight"
    # the resent callback with the identical payload maps to the same discrepancy row
    assert complete(c, order, "late-trx", payment_method="CARD")["discrepancy_id"] == discrepancy
    with pytest.raises(psycopg.errors.RaiseException, match="LATE_APPROVAL_REFUND_STATE_CONFLICT"):
        with c.transaction():
            c.execute(RECORD, (first["id"], "00000000-0000-4000-8000-000000000000", "succeeded", None, None, None, None))
    assert record(c, first, "succeeded")["status"] == "succeeded"
    status, _, attempts, token, completed, trigger, amount, method, trx = row(c, discrepancy)
    assert (status, attempts, token, completed, trigger, amount, method, trx) == ("succeeded", 1, False, True, "callback", 1100, "CARD", "late-trx")
    assert claim(c, discrepancy, "platform_admin", actor) == {"acquired": False, "id": first["id"], "status": "succeeded", "review_reason": None}
    # the order itself is untouched: still canceled, no voucher / refund request
    assert c.execute("select status from payment_orders where id=%s", (order[0],)).fetchone()[0] == "canceled"
    for table in ("vouchers", "refund_requests"):
        assert c.execute(f"select count(*) from {table} where order_id=%s", (order[0],)).fetchone()[0] == 0


def test_refused_refund_is_retried_only_by_an_admin(la):
    c = la
    actor, _, _, discrepancy = given_up_with_late_approval(c)
    first = claim(c, discrepancy)
    record(c, first, "failed", "KIWOOMPAY_CANCEL_READY_REJECTED")
    assert row(c, discrepancy)[0] == "failed"
    assert claim(c, discrepancy)["acquired"] is False            # a resent callback never retries
    with pytest.raises(psycopg.errors.RaiseException, match="LATE_APPROVAL_ACTOR_REQUIRED"):
        with c.transaction():
            claim(c, discrepancy, "platform_admin", None)
    again = claim(c, discrepancy, "platform_admin", actor)
    assert again["acquired"] is True and again["attempt_count"] == 2 and again["processing_token"] != first["processing_token"]
    record(c, again, "reconciliation_required", "KIWOOMPAY_CANCEL_OUTCOME_UNKNOWN")
    assert claim(c, discrepancy, "platform_admin", actor)["status"] == "reconciliation_required"   # unknown outcome: never resent


def test_orders_that_are_not_clearly_given_up_are_only_marked_for_review(la):
    c = la
    _, order, _ = setup(c)
    c.execute("update payment_orders set status='canceled' where id=%s", (order[0],))   # no stop/closure/expiry evidence
    discrepancy = complete(c, order, "unproven-trx")["discrepancy_id"]
    result = claim(c, discrepancy)
    assert result["acquired"] is False and result["status"] == "review_required" and result["review_reason"] == "ORDER_STOP_UNPROVEN"
    assert row(c, discrepancy)[:4] == ("review_required", "ORDER_STOP_UNPROVEN", 0, False)
    # a wrong merchant id (CPID) is never refunded with our key
    _, _, _, other = given_up_with_late_approval(c, "cpid-trx")
    assert claim(c, other, cpid="OTHER")["review_reason"] == "CPID_MISMATCH"
    # a second approval on a paid (done) order is not a late approval at all
    _, paid, _ = setup(c)
    complete(c, paid, "first-trx")
    second = complete(c, paid, "second-trx")["discrepancy_id"]
    assert claim(c, second) == {"acquired": False, "status": "not_late_approval"}
    with pytest.raises(psycopg.errors.RaiseException, match="LATE_APPROVAL_NOT_FOUND"):
        with c.transaction():
            claim(c, "00000000-0000-4000-8000-000000000000")


def test_service_role_only(la):
    c = la
    one = lambda sql, *a: c.execute(sql, a).fetchone()[0]
    for signature in ("claim_late_approval_refund(uuid,text,uuid,text)",
                      "record_late_approval_refund_result(uuid,uuid,text,jsonb,text,text,jsonb)"):
        assert one("select has_function_privilege('service_role', %s, 'execute')", signature) is True
        for role in ("anon", "authenticated"):
            assert one("select has_function_privilege(%s, %s, 'execute')", role, signature) is False
    assert one("select relrowsecurity from pg_class where oid='public.payment_late_approval_refunds'::regclass") is True
    assert one("select has_table_privilege('service_role','public.payment_late_approval_refunds','select')") is True
    for privilege in ("insert", "update", "delete"):
        assert one("select has_table_privilege('service_role','public.payment_late_approval_refunds',%s)", privilege) is False
    for role in ("anon", "authenticated"):
        assert one("select has_table_privilege(%s,'public.payment_late_approval_refunds','select')", role) is False


def test_concurrent_claims_send_at_most_one_cancel(db0073):
    notification_db = db0073
    with psycopg.connect(notification_db, autocommit=True) as c:
        c.execute(SQL)
        _, _, _, discrepancy = given_up_with_late_approval(c, "race-trx")
    gate = Barrier(4)

    def run(index):
        with psycopg.connect(notification_db, autocommit=True) as conn:
            gate.wait()
            return claim(conn, discrepancy, "callback" if index % 2 else "platform_admin",
                         None if index % 2 else conn.execute("select id from app_users where role='platform_admin' limit 1").fetchone()[0])

    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(run, range(4)))
    assert sum(1 for result in results if result["acquired"]) == 1
    with psycopg.connect(notification_db) as c:
        assert c.execute("select count(*), max(attempt_count) from payment_late_approval_refunds where transaction_id='race-trx'").fetchone() == (1, 1)
