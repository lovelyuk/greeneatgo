"""0094 one company-admin login for several companies, on a real PostgreSQL (set TEST_DATABASE_URL), plus static checks."""
import os
from pathlib import Path

import pytest

from tests.test_legacy_bonus_voucher_migration import _reset_and_apply_through_0035

ROOT = Path(__file__).resolve().parents[3]
INFRA = ROOT / "infra" / "migrations"
SUPABASE = ROOT / "supabase" / "migrations"
NAME = "0094_company_admin_memberships.sql"
SQL = (SUPABASE / NAME).read_text(encoding="utf-8")


def test_migration_only_adds_and_is_closed_to_clients():
    lowered = SQL.lower()
    for word in ("drop table", "drop column", "truncate", "alter column", "drop function", "delete from"):
        assert word not in lowered, word
    assert "enable row level security" in lowered
    assert "revoke all on table public.company_admin_memberships from public, anon, authenticated;" in lowered
    for signature in ("company_admin_join_company(uuid, uuid)", "company_admin_switch_company(uuid, uuid)"):
        assert f"revoke all on function public.{signature} from public, anon, authenticated;" in lowered
        assert f"grant execute on function public.{signature} to service_role;" in lowered
    # The switch is the only statement that moves a login to another company, and it checks the list first.
    assert lowered.count("update public.app_users set company_id") == 1
    assert lowered.index("not_a_member") < lowered.index("update public.app_users set company_id")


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
def membership_db():
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("set TEST_DATABASE_URL for the PostgreSQL company membership test")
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


def test_join_by_invitation_and_switch_only_within_the_list(membership_db):
    import psycopg
    with psycopg.connect(membership_db) as conn:
        one = lambda sql, *a: conn.execute(sql, a).fetchone()
        co = [one("insert into companies(name,status) values (%s,'invited') returning id", f"합성상사 {n}")[0] for n in "ABC"]
        conn.execute("update companies set status='active' where id=%s", (co[0],))
        admin = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'총무','company_admin','active',%s) returning id", co[0])[0]
        other = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'남','company_admin','active',%s) returning id", co[2])[0]
        employee = one("insert into app_users(id,display_name,role,status,company_id) values (gen_random_uuid(),'직원','employee','active',%s) returning id", co[0])[0]
        invite = lambda company, role="company_admin", status="pending", days=7: one(
            "insert into invites(token,role,company_id,email,status,expires_at) values (gen_random_uuid()::text,%s,%s,'a@co.test',%s,now()+make_interval(days=>%s)) returning id", role, company, status, days)[0]
        JOIN, SWITCH = "select company_admin_join_company(%s,%s)", "select company_admin_switch_company(%s,%s)"
        company_of = lambda: one("select company_id from app_users where id=%s", admin)[0]
        members = lambda user=admin: {r[0] for r in conn.execute("select company_id from company_admin_memberships where user_id=%s", (user,)).fetchall()}

        # ---- nothing on the list yet: a switch to any other company is refused
        refused(conn, "COMPANY_REQUIRED", SWITCH, (admin, None))
        refused(conn, "NOT_A_MEMBER", SWITCH, (admin, co[1]))
        assert one(SWITCH, admin, co[0])[0] == {"company_id": str(co[0]), "changed": False}

        # ---- join by invitation
        refused(conn, "INVITE_NOT_FOUND", JOIN, (admin, None))
        refused(conn, "FORBIDDEN", JOIN, (employee, invite(co[1])))
        refused(conn, "INVITE_NOT_PENDING", JOIN, (admin, invite(co[1], status="accepted")))
        refused(conn, "INVITE_EXPIRED", JOIN, (admin, invite(co[1], days=-1)))
        good = invite(co[1])
        joined = one(JOIN, admin, good)[0]
        assert joined == {"company_id": str(co[1]), "current_company_id": str(co[0])}, joined
        assert members() == {co[0], co[1]} and company_of() == co[0]                     # joined, still working in the first one
        assert one("select status, accepted_at is not null from invites where id=%s", good) == ("accepted", True)
        assert one("select status from companies where id=%s", co[1])[0] == "active"
        refused(conn, "INVITE_NOT_PENDING", JOIN, (admin, good))                            # one invitation, one use

        # ---- switch there and back; never to a company that is not on the list
        assert one(SWITCH, admin, co[1])[0]["changed"] is True and company_of() == co[1]
        assert one(SWITCH, admin, co[0])[0]["changed"] is True and company_of() == co[0]
        refused(conn, "NOT_A_MEMBER", SWITCH, (admin, co[2]))
        refused(conn, "NOT_A_MEMBER", SWITCH, (other, co[0]))                               # another login gained nothing
        refused(conn, "FORBIDDEN", SWITCH, (employee, co[1]))
        assert members(other) == set() and company_of() == co[0]
        conn.rollback()
