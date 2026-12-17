"""Migration 0087 on PostgreSQL 16: who gets a link, throttling, one-time use, release on failure."""
import hashlib
import uuid
from pathlib import Path

import pytest

from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures)
from tests.test_settlement_postgres import parties, settlement_db  # noqa: F401  (fixture)

SQL = (Path(__file__).parents[3] / "supabase" / "migrations" / "0087_operator_password_reset.sql").read_text(encoding="utf-8")


def _h(n):
    return hashlib.sha256(str(n).encode()).hexdigest()


@pytest.fixture
def db(pg):
    pg.execute("alter table auth.users add column if not exists email text")
    pg.execute("alter table auth.users add column if not exists created_at timestamptz default now()")
    pg.execute(SQL)
    _, _, _, _, company_actor, _, merchant_actor, _ = parties(pg)
    pg.execute("insert into auth.users(id,email) values(%s,'Owner@Example.test') on conflict (id) do update set email=excluded.email", (merchant_actor,))
    pg.execute("insert into auth.users(id,email) values(%s,'company@example.test') on conflict (id) do update set email=excluded.email", (company_actor,))
    return pg, merchant_actor, company_actor


def _begin(pg, email, n, ttl=30):
    return pg.execute("select public.password_reset_begin(%s,%s,%s)", (email, _h(n), ttl)).fetchone()[0]


def _claim(pg, n):
    return pg.execute("select public.password_reset_claim(%s)", (_h(n),)).fetchone()[0]


def _finish(pg, n, done):
    return pg.execute("select public.password_reset_finish(%s,%s)", (_h(n), done)).fetchone()[0]


def test_operator_gets_a_link_whatever_the_letter_case_and_it_works_once(db):
    pg, merchant_actor, _ = db
    out = _begin(pg, "  owner@EXAMPLE.test ", 1)
    assert (out["status"], out["user_id"], out["email"]) == ("sent", str(merchant_actor), "Owner@Example.test")
    assert _claim(pg, 1) == {"status": "claimed", "user_id": str(merchant_actor)}
    assert _claim(pg, 1) == {"status": "invalid"}            # a second click while the first is in progress
    assert _finish(pg, 1, True) == {"updated": 1}
    assert _claim(pg, 1) == {"status": "invalid"}            # spent
    assert _claim(pg, "never-issued") == {"status": "invalid"}


def test_a_failed_change_gives_the_link_back(db):
    pg, merchant_actor, _ = db
    _begin(pg, "owner@example.test", 1)
    assert _claim(pg, 1)["status"] == "claimed"
    _finish(pg, 1, False)
    assert _claim(pg, 1)["status"] == "claimed"
    # A claim left open by a crashed request frees itself after two minutes.
    pg.execute("update password_reset_requests set claimed_at = now() - interval '3 minutes'")
    assert _claim(pg, 1)["status"] == "claimed"


def test_unknown_addresses_customers_and_inactive_accounts_get_nothing(db):
    pg, merchant_actor, _ = db
    assert _begin(pg, "nobody@example.test", 1) == {"status": "ignored"}
    assert _begin(pg, "", 2) == {"status": "ignored"}
    customer = uuid.uuid4()
    pg.execute("insert into auth.users(id,email) values(%s,'buyer@example.test')", (customer,))
    pg.execute("insert into app_users(id,display_name,role,status) values(%s,'구매자','customer','active')", (customer,))
    assert _begin(pg, "buyer@example.test", 3) == {"status": "ignored"}
    orphan = uuid.uuid4()                                   # auth user without a profile
    pg.execute("insert into auth.users(id,email) values(%s,'orphan@example.test')", (orphan,))
    assert _begin(pg, "orphan@example.test", 4) == {"status": "ignored"}
    pg.execute("update app_users set status='rejected' where id=%s", (merchant_actor,))
    assert _begin(pg, "owner@example.test", 5) == {"status": "ignored"}
    assert pg.execute("select count(*) from password_reset_requests").fetchone()[0] == 0


def test_an_account_disabled_after_the_mail_cannot_use_the_link(db):
    pg, merchant_actor, _ = db
    _begin(pg, "owner@example.test", 1)
    pg.execute("update app_users set status='rejected' where id=%s", (merchant_actor,))
    assert _claim(pg, 1) == {"status": "invalid"}


def test_throttle_one_a_minute_five_a_day_per_account_only(db):
    pg, _, _ = db
    assert _begin(pg, "owner@example.test", 1)["status"] == "sent"
    assert _begin(pg, "owner@example.test", 2) == {"status": "throttled"}
    assert _claim(pg, 2) == {"status": "invalid"} and _claim(pg, 1)["status"] == "claimed"   # the mailed link survives
    _finish(pg, 1, False)
    assert _begin(pg, "company@example.test", 3)["status"] == "sent"                       # another account is unaffected
    for n in range(10, 14):
        pg.execute("update password_reset_requests set created_at = created_at - interval '2 minutes' where user_id=(select id from auth.users where email='Owner@Example.test')")
        assert _begin(pg, "owner@example.test", n)["status"] == "sent"
    pg.execute("update password_reset_requests set created_at = created_at - interval '2 minutes'")
    assert _begin(pg, "owner@example.test", 20) == {"status": "throttled"}                 # the sixth within 24 hours
    assert _claim(pg, 13)["status"] == "claimed"                                            # the fifth link still works
    _finish(pg, 13, False)
    pg.execute("update password_reset_requests set created_at = created_at - interval '25 hours'")
    assert _begin(pg, "owner@example.test", 21)["status"] == "sent"                        # a day later it opens again


def test_a_new_link_replaces_the_old_one_and_links_expire(db):
    pg, _, _ = db
    _begin(pg, "owner@example.test", 1)
    pg.execute("update password_reset_requests set created_at = created_at - interval '2 minutes'")
    _begin(pg, "owner@example.test", 2)
    assert _claim(pg, 1) == {"status": "invalid"}
    pg.execute("update password_reset_requests set expires_at = now() - interval '1 second'")
    assert _claim(pg, 2) == {"status": "invalid"}


def test_bad_input_is_refused_and_only_the_service_role_may_call(db):
    pg, _, _ = db
    for call in (lambda: pg.execute("select public.password_reset_begin('owner@example.test','short',30)"),
                 lambda: _begin(pg, "owner@example.test", 1, ttl=1), lambda: _begin(pg, "owner@example.test", 1, ttl=9999)):
        pg.execute("savepoint s")
        with pytest.raises(Exception, match="INVALID_TOKEN|INVALID_TTL"):
            call()
        pg.execute("rollback to savepoint s")
    rows = pg.execute("""select p.proname, has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute'),
                                has_function_privilege('service_role', p.oid, 'execute')
                         from pg_proc p where p.proname in ('password_reset_begin','password_reset_claim','password_reset_finish') order by 1""").fetchall()
    assert [r[0] for r in rows] == ["password_reset_begin", "password_reset_claim", "password_reset_finish"]
    assert all(r[1:] == (False, False, True) for r in rows)
    assert pg.execute("select has_table_privilege('anon','public.password_reset_requests','select'), has_table_privilege('authenticated','public.password_reset_requests','select')").fetchone() == (False, False)
    assert pg.execute("select relrowsecurity from pg_class where relname='password_reset_requests'").fetchone()[0] is True
