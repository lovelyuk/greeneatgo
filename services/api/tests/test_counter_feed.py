import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi import HTTPException

from app.repositories.supabase_http import SupabaseHttpError
from app.routers.transactions import counter_feed as counter_feed_route
from app.services import counter_feed

T1, T2, T3 = "2026-12-22T03:30:41.100000+00:00", "2026-12-22T03:31:08.200000+00:00", "2026-12-22T03:32:15.300000+00:00"


def _row(i, user, at, pay="voucher", kind="spend", flags=None):
    return {"id": f"tx-{i}", "user_id": user, "kind": kind, "pay_type": pay, "flags": flags or {}, "created_at": at}


class _Client:
    def __init__(self, meals, receipts=(), users=None, receipts_error=None):
        self.meals, self.receipts, self.users, self.receipts_error, self.calls = list(meals), list(receipts), users or {}, receipts_error, []

    def rest_get(self, table, params):
        self.calls.append((table, params))
        if table == "meal_transactions":
            return self.meals
        if table == "kiosk_receipt_redemptions":
            if self.receipts_error:
                raise self.receipts_error
            return self.receipts
        if table == "app_users":
            wanted = params["id"][4:-1].split(",")
            return [{"id": u, "display_name": self.users.get(u)} for u in wanted if u in self.users]
        raise AssertionError(table)


class CounterFeedTests(unittest.TestCase):
    def test_the_day_starts_at_midnight_in_korea(self):
        self.assertEqual(counter_feed.day_start_utc(datetime(2026, 12, 22, 3, 0, tzinfo=timezone.utc)), "2026-12-21T15:00:00+00:00")
        # 00:30 in Korea is still the previous day in UTC.
        self.assertEqual(counter_feed.day_start_utc(datetime(2026, 12, 21, 15, 30, tzinfo=timezone.utc)), "2026-12-21T15:00:00+00:00")
        self.assertEqual(counter_feed.day_start_utc(datetime(2026, 12, 21, 14, 59, tzinfo=timezone.utc)), "2026-12-20T15:00:00+00:00")

    def test_one_scan_is_one_entry_even_when_it_paid_for_several_meals(self):
        client = _Client([_row(3, "u-b", T2), _row(2, "u-b", T2), _row(4, "u-b", T2), _row(1, "u-a", T1, pay="ledger")],
                         users={"u-a": "김구매", "u-b": "이손님"})
        data = counter_feed.load(client, "m-1")
        self.assertEqual([(i["name"], i["quantity"], i["kind"]) for i in data["items"]], [("이손님", 3, "voucher"), ("김구매", 1, "ledger")])
        self.assertEqual(data["items"][0]["id"], "tx-2")                       # stable whatever the row order
        self.assertEqual((data["today_count"], data["today_meals"]), (2, 4))

    def test_purchase_charges_and_refunds_are_not_uses(self):
        client = _Client([
            _row(1, "u-a", T1, pay="subsidized", flags={"subsidized": True, "subsidy_charge": True, "order_id": "o"}),   # billed when bought
            _row(2, "u-a", T2, pay="subsidized", flags={"subsidized": True, "charged_at_purchase": True}),              # the meal itself
            _row(3, "u-a", T3, pay="subsidized", kind="refund"),
        ], users={"u-a": "박직원"})
        data = counter_feed.load(client, "m-1")
        self.assertEqual([i["id"] for i in data["items"]], ["tx-2"])
        self.assertEqual(data["today_count"], 1)

    def test_kiosk_paper_tickets_are_listed_with_the_others_newest_first(self):
        client = _Client([_row(1, "u-a", T1), _row(2, "u-a", T3)], receipts=[{"id": "r-1", "receipt_id": "6b24a71c73875101f78bc93f", "redeemed_at": T2}], users={"u-a": "김구매"})
        data = counter_feed.load(client, "m-1")
        self.assertEqual([(i["id"], i["kind"], i["name"]) for i in data["items"]],
                         [("tx-2", "voucher", "김구매"), ("kiosk-r-1", "kiosk", "영수증 식권"), ("tx-1", "voucher", "김구매")])
        self.assertEqual(data["items"][1]["receipt_tail"], "8bc93f")
        self.assertNotIn("receipt_tail", data["items"][0])

    def test_only_this_restaurant_and_only_today_are_asked_for(self):
        client = _Client([])
        counter_feed.load(client, "m-1", now=datetime(2026, 12, 22, 3, 0, tzinfo=timezone.utc))
        table, params = client.calls[0]
        self.assertEqual((table, params["merchant_id"], params["kind"], params["created_at"]), ("meal_transactions", "eq.m-1", "eq.spend", "gte.2026-12-21T15:00:00+00:00"))
        self.assertEqual(client.calls[1][1]["merchant_id"], "eq.m-1")
        self.assertEqual(len(client.calls), 2)                                  # nobody to name: no account lookup

    def test_the_list_is_short_but_the_count_is_the_whole_day(self):
        rows = [_row(i, f"u-{i}", f"2026-12-22T03:{i:02d}:00+00:00") for i in range(30)]
        data = counter_feed.load(_Client(rows), "m-1")
        self.assertEqual((len(data["items"]), data["today_count"]), (12, 30))
        self.assertEqual(data["items"][0]["id"], "tx-29")
        self.assertEqual(data["items"][0]["name"], "회원")                       # an account without a name

    def test_a_missing_kiosk_table_is_tolerated_and_any_other_failure_is_not(self):
        missing = SupabaseHttpError(404, '{"code":"PGRST205","message":"Could not find the table"}')
        self.assertEqual(counter_feed.load(_Client([_row(1, "u", T1)], receipts_error=missing), "m-1")["today_count"], 1)
        with self.assertRaises(SupabaseHttpError):
            counter_feed.load(_Client([], receipts_error=SupabaseHttpError(500, "boom")), "m-1")


@patch("app.routers.transactions.JoinRepository")
class CounterFeedRouteTests(unittest.TestCase):
    def test_a_restaurant_admin_gets_the_feed_of_their_own_restaurant(self, repo_class):
        client = _Client([_row(1, "u-a", T1)], users={"u-a": "김구매"})
        repo_class.return_value.client = client
        with patch("app.routers.merchant_admin._merchant_admin", return_value=({"id": "admin"}, "m-9")):
            data = counter_feed_route("token")["data"]
        self.assertEqual(data["items"][0]["name"], "김구매")
        self.assertEqual(client.calls[0][1]["merchant_id"], "eq.m-9")

    def test_anyone_else_is_refused_and_nothing_is_read(self, repo_class):
        from app.routers.merchant_admin import JoinFlowError
        client = _Client([])
        repo_class.return_value.client = client
        with patch("app.routers.merchant_admin._merchant_admin", side_effect=JoinFlowError("FORBIDDEN", "no")):
            with self.assertRaises(HTTPException) as e:
                counter_feed_route("token")
        self.assertEqual((e.exception.status_code, e.exception.detail["code"]), (403, "FORBIDDEN"))
        self.assertEqual(client.calls, [])

    def test_an_expired_login_reads_as_unauthenticated(self, repo_class):
        repo_class.return_value.client = _Client([])
        with patch("app.routers.merchant_admin._merchant_admin", side_effect=SupabaseHttpError(401, "jwt expired")):
            with self.assertRaises(HTTPException) as e:
                counter_feed_route("token")
        self.assertEqual((e.exception.status_code, e.exception.detail["code"]), (401, "UNAUTHENTICATED"))


if __name__ == "__main__":
    unittest.main()
