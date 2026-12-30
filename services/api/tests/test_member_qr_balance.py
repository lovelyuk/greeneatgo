"""The number an open QR screen polls, and what one /me costs."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app.repositories.supabase_http import SupabaseHttpError
from app.routers import me, transactions


class Client:
    def __init__(self, tables=None, balance=0, error=None):
        self.tables, self.balance, self.error, self.calls = tables or {}, balance, error, []

    def rest_get(self, table, params):
        self.calls.append((table, params))
        if self.error:
            raise self.error
        return self.tables.get(table, [])

    def rpc(self, name, args):
        self.calls.append((name, args))
        return self.balance


def ask(kind, client):
    repo = SimpleNamespace(client=client, auth_user_from_token=lambda _t: SimpleNamespace(id="u1", email=None))
    with patch.object(transactions, "JoinRepository", return_value=repo):
        return transactions.member_qr_balance(kind=kind, token="t")["data"]["balance"]


@pytest.mark.parametrize("kind,company", [("personal", "is.null"), ("subsidized", "not.is.null")])
def test_vouchers_are_counted_with_one_read_for_the_caller_only(kind, company):
    client = Client({"vouchers": [{"id": 1}, {"id": 2}]})
    assert ask(kind, client) == 2
    assert len(client.calls) == 1
    params = client.calls[0][1]
    assert (params["user_id"], params["status"], params["company_id"]) == ("eq.u1", "eq.unused", company)


def test_a_personal_member_uses_the_same_count_as_me():
    client = Client(balance=7)
    assert ask("voucher", client) == 7
    assert client.calls == [("voucher_balance", {"p_user_id": "u1"})]


def test_ledger_goes_down_with_a_meal_and_ignores_what_is_not_company_money():
    rows = [
        {"amount": 8000, "kind": "spend", "pay_type": "ledger", "flags": {}},
        {"amount": 8000, "kind": "spend", "pay_type": "ledger", "flags": {}},
        {"amount": 8000, "kind": "cancel", "pay_type": "ledger", "flags": {}},
        {"amount": 6500, "kind": "spend", "pay_type": "voucher", "flags": {}},
    ]
    client = Client({"normal_meal_transactions": rows})
    assert ask("ledger", client) == -8000
    assert len(client.calls) == 1


def test_a_database_failure_is_an_error_not_a_zero():
    with pytest.raises(HTTPException) as caught:
        ask("subsidized", Client(error=SupabaseHttpError(500, "down")))
    assert caught.value.status_code == 502


def test_me_reads_the_account_row_once_and_the_vouchers_once():
    client = Client({"vouchers": [{"id": 1, "company_id": None}, {"id": 2, "company_id": "c"}, {"id": 3, "company_id": "c"}]})
    profile = SimpleNamespace(monthly_limit=150000, point_balance=300)
    usage = me._employee_usage(SimpleNamespace(client=client), "u1", profile)
    assert (usage["personal_voucher_balance"], usage["subsidized_voucher_balance"]) == (1, 2)
    assert (usage["monthly_limit"], usage["point_balance"]) == (150000, 300)
    assert [table for table, _ in client.calls] == ["normal_meal_transactions", "vouchers", "point_transactions"]
