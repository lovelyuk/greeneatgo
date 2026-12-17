"""Migration 0097 on PostgreSQL 16: a reset code by SMS goes only to the number on file, wrong codes run out."""
import hashlib
import uuid
from pathlib import Path

import pytest

from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures)
from tests.test_settlement_postgres import parties, settlement_db  # noqa: F401  (fixture)

MIGRATIONS = Path(__file__).parents[3] / "supabase" / "migrations"
SQL_0087 = (MIGRATIONS / "0087_operator_password_reset.sql").read_text(encoding="utf-8")
SQL = (MIGRATIONS / "0097_operator_sms_recovery.sql").read_text(encoding="utf-8")
PHONE = "01012345678"


def _h(n):
    return hashlib.sha256(str(n).encode()).hexdigest()


@pytest.fixture
def db(pg):
    pg.execute("alter table auth.users add column if not exists email text")
    pg.execute("alter table auth.users add column if not exists created_at timestamptz default now()")
    pg.execute(SQL_0087)
    pg.execute(SQL)
    pg.execute(SQL)                                         # safe to run twice
    _, _, _, _, company_actor, _, merchant_actor, _ = parties(pg)
    pg.execute("insert into auth.users(id,email) values(%s,'Owner@Example.test') on conflict (id) do update set email=excluded.email", (merchant_actor,))
    pg.execute("insert into auth.users(id,email) values(%s,'company@example.test') on conflict (id) do update set email=excluded.email", (company_actor,))
    pg.execute("update app_users set admin_phone=%s where id=%s", (PHONE, merchant_actor))
    return pg, merchant_actor, company_actor


def _begin(pg, email, phone, code, ttl=10):
    request_id = uuid.uuid4()
    out = pg.execute("select public.password_reset_sms_begin(%s,%s,%s,%s,%s)", (email, phone, request_id, _h(code), ttl)).fetchone()[0]
    return request_id, out


def _claim(pg, request_id, code):
    return pg.execute("select public.password_reset_sms_claim(%s,%s)", (request_id, _h(code))).fetchone()[0]


def test_the_code_goes_to_the_number_on_file_and_works_once(db):
    pg, merchant_actor, _ = db
    rid, out = _begin(pg, " owner@EXAMPLE.test ", "010-1234-5678", 111111)
    assert out == {"status": "sent", "user_id": str(merchant_actor), "phone": PHONE}
    assert _claim(pg, rid, 111111) == {"status": "claimed", "user_id": str(merchant_actor)}
    assert _claim(pg, rid, 111111) == {"status": "invalid"}          # already being used
    assert pg.execute("select public.password_reset_finish(%s,true)", (_h(111111),)).fetchone()[0] == {"updated": 1}
    assert _claim(pg, rid, 111111) == {"status": "invalid"}          # spent
    assert _claim(pg, uuid.uuid4(), 111111) == {"status": "invalid"}  # never issued


def test_wrong_number_no_number_and_non_operators_get_nothing(db):
    pg, merchant_actor, company_actor = db
    before = pg.execute("select count(*) from password_reset_requests").fetchone()[0]
    assert _begin(pg, "owner@example.test", "01099998888", 1)[1] == {"status": "ignored"}
    assert _begin(pg, "company@example.test", PHONE, 1)[1] == {"status": "ignored"}      # no number on file
    assert _begin(pg, "nobody@example.test", PHONE, 1)[1] == {"status": "ignored"}
    pg.execute("update app_users set status='rejected' where id=%s", (merchant_actor,))
    assert _begin(pg, "owner@example.test", PHONE, 1)[1] == {"status": "ignored"}
    assert pg.execute("select count(*) from password_reset_requests").fetchone()[0] == before


def test_five_wrong_codes_end_the_request_even_for_the_right_code(db):
    pg, _, _ = db
    rid, _ = _begin(pg, "owner@example.test", PHONE, 222222)
    for wrong in range(5):
        assert _claim(pg, rid, wrong) == {"status": "invalid"}
    assert pg.execute("select attempts from password_reset_requests where id=%s", (rid,)).fetchone()[0] == 5
    assert _claim(pg, rid, 222222) == {"status": "invalid"}


def test_throttle_counts_links_and_codes_together_and_a_new_code_ends_the_old_one(db):
    pg, merchant_actor, _ = db
    first, out = _begin(pg, "owner@example.test", PHONE, 1)
    assert out["status"] == "sent"
    assert _begin(pg, "owner@example.test", PHONE, 2)[1] == {"status": "throttled"}      # within a minute
    assert pg.execute("select public.password_reset_begin('owner@example.test',%s,30)", (_h("link"),)).fetchone()[0] == {"status": "throttled"}
    pg.execute("update password_reset_requests set created_at = now() - interval '2 minutes' where user_id=%s", (merchant_actor,))
    second, out = _begin(pg, "owner@example.test", PHONE, 3)
    assert out["status"] == "sent"
    assert _claim(pg, first, 1) == {"status": "invalid"}             # replaced by the newer code
    assert _claim(pg, second, 3)["status"] == "claimed"


def test_an_expired_code_and_a_mailed_link_row_are_refused_and_bad_input_raises(db):
    pg, merchant_actor, _ = db
    rid, _ = _begin(pg, "owner@example.test", PHONE, 4)
    pg.execute("update password_reset_requests set expires_at = now() - interval '1 second' where id=%s", (rid,))
    assert _claim(pg, rid, 4) == {"status": "invalid"}
    link = pg.execute("insert into password_reset_requests(user_id,token_hash,expires_at) values(%s,%s,now()+interval '10 minutes') returning id",
                      (merchant_actor, _h("mail"))).fetchone()[0]
    assert _claim(pg, link, "mail") == {"status": "invalid"}         # a link row is never opened by the code path
    import psycopg
    for sql, args in (("select public.password_reset_sms_begin('a@b.c',%s,%s,'nothex',10)", (PHONE, uuid.uuid4())),
                      ("select public.password_reset_sms_begin('a@b.c',%s,%s,%s,90)", (PHONE, uuid.uuid4(), _h(1))),
                      ("select public.password_reset_sms_claim(%s,'nothex')", (uuid.uuid4(),))):
        with pytest.raises(psycopg.Error), pg.transaction():
            pg.execute(sql, args)
    with pytest.raises(psycopg.Error), pg.transaction():
        pg.execute("update app_users set admin_phone='0212345678' where id=%s", (merchant_actor,))
