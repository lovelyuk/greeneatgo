import unittest
from datetime import date, timedelta
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from app.repositories.supabase_http import SupabaseHttpError
from app.routers.admin import get_daily_menu, today_kst, upsert_daily_menu
from app.routers.products import get_public_daily_menu
from app.schemas import DailyMenuUpsertRequest
from app.services import daily_menu

A, B, C = "https://img.example/a.jpg", "https://img.example/b.jpg", "https://img.example/c.jpg"
NO_COLUMN = SupabaseHttpError(400, '{"code":"42703","message":"column merchant_daily_menus.image_urls does not exist"}')
NO_COLUMN_WRITE = SupabaseHttpError(400, '{"code":"PGRST204","message":"Could not find the \'image_urls\' column of \'merchant_daily_menus\' in the schema cache"}')


def _payload(**kw):
    return DailyMenuUpsertRequest(service_date=date.fromisoformat(today_kst()) + timedelta(days=1), title="뷔페", menu_text="제육볶음", **kw)


class PhotoListTests(unittest.TestCase):
    def test_rows_always_carry_a_list_and_the_first_photo(self):
        self.assertEqual(daily_menu.with_photos({"image_url": A, "image_urls": [B, C]})["image_urls"], [B, C])
        self.assertEqual(daily_menu.with_photos({"image_url": A, "image_urls": [B, C]})["image_url"], B)
        # Saved before several photos existed, or read before 0099: the one photo is the list.
        self.assertEqual(daily_menu.with_photos({"image_url": A, "image_urls": []})["image_urls"], [A])
        self.assertEqual(daily_menu.with_photos({"image_url": A})["image_urls"], [A])
        self.assertEqual(daily_menu.with_photos({"image_url": None}), {"image_url": None, "image_urls": []})

    def test_clean_urls_drops_blanks_and_repeats_and_keeps_order(self):
        self.assertEqual(daily_menu.clean_urls([B, " ", A, B, None, C]), [B, A, C])
        self.assertEqual(len(daily_menu.clean_urls([f"https://img.example/{i}.jpg" for i in range(9)])), 5)

    def test_more_than_five_photos_are_refused(self):
        with self.assertRaises(ValidationError):
            _payload(image_urls=[f"https://img.example/{i}.jpg" for i in range(6)])
        self.assertEqual(len(_payload(image_urls=[f"https://img.example/{i}.jpg" for i in range(5)]).image_urls), 5)


@patch("app.routers.admin._admin_merchant", return_value={"id": "merchant-1"})
@patch("app.routers.admin._active_admin", return_value={"id": "admin-1"})
@patch("app.routers.admin.JoinRepository")
class SaveTests(unittest.TestCase):
    def _client(self, repo_class, existing=()):
        client = repo_class.return_value.client
        client.rest_delete.return_value = []
        client.rest_get.return_value = list(existing)
        client.rest_post.side_effect = lambda table, row: [{"id": "new", **row}]
        client.rest_patch.side_effect = lambda table, where, row: [{"id": "old", **row}]
        return client

    def test_several_photos_are_saved_in_order_and_the_first_is_mirrored(self, repo_class, *_):
        client = self._client(repo_class)
        result = upsert_daily_menu(_payload(image_urls=[B, A, C]), "token")["data"]
        written = client.rest_post.call_args.args[1]
        self.assertEqual((written["image_urls"], written["image_url"]), ([B, A, C], B))
        self.assertEqual((result["image_urls"], result["image_url"]), ([B, A, C], B))

    def test_an_older_admin_page_that_sends_one_photo_still_saves_it(self, repo_class, *_):
        client = self._client(repo_class, existing=[{"id": "old"}])
        upsert_daily_menu(_payload(image_url=A), "token")
        written = client.rest_patch.call_args.args[2]
        self.assertEqual((written["image_urls"], written["image_url"]), ([A], A))

    def test_removing_every_photo_clears_both_columns(self, repo_class, *_):
        client = self._client(repo_class, existing=[{"id": "old"}])
        upsert_daily_menu(_payload(image_urls=[], image_url=A), "token")       # the list wins over the single field
        written = client.rest_patch.call_args.args[2]
        self.assertEqual((written["image_urls"], written["image_url"]), ([], None))

    def test_before_0099_one_photo_still_saves_and_several_ask_for_the_migration(self, repo_class, *_):
        client = self._client(repo_class)
        client.rest_post.side_effect = [NO_COLUMN_WRITE, [{"id": "new", "image_url": A}]]
        result = upsert_daily_menu(_payload(image_urls=[A]), "token")["data"]
        self.assertNotIn("image_urls", client.rest_post.call_args.args[1])
        self.assertEqual(result["image_urls"], [A])

        client = self._client(repo_class)
        client.rest_post.reset_mock()
        client.rest_post.side_effect = NO_COLUMN_WRITE
        with self.assertRaises(HTTPException) as e:
            upsert_daily_menu(_payload(image_urls=[A, B]), "token")
        self.assertEqual((e.exception.status_code, e.exception.detail["code"]), (400, "MIGRATION_REQUIRED"))
        self.assertIn("0099", e.exception.detail["message"])
        self.assertEqual(client.rest_post.call_count, 1)                        # nothing half-saved

    def test_admin_read_before_0099_falls_back_to_the_one_photo(self, repo_class, *_):
        client = repo_class.return_value.client
        client.rest_delete.return_value = []
        client.rest_get.side_effect = [NO_COLUMN, [{"id": "today", "service_date": today_kst(), "image_url": A}]]
        data = get_daily_menu("token")["data"]
        self.assertEqual(data["today_menu"]["image_urls"], [A])
        self.assertFalse(data["migration_required"])
        self.assertNotIn("image_urls", client.rest_get.call_args_list[1].args[1]["select"])


class PublicReadTests(unittest.TestCase):
    @patch("app.routers.products.SupabaseHttpClient")
    def test_the_app_gets_every_photo_and_the_first_one_where_old_versions_look(self, client_class):
        client = client_class.return_value
        client.rest_get.side_effect = [[{"id": "merchant-1"}], [{"id": "today", "image_url": A, "image_urls": [A, B, C]}]]
        menu = get_public_daily_menu("QR-DONTO")["data"]["today_menu"]
        self.assertEqual((menu["image_url"], menu["image_urls"]), (A, [A, B, C]))
        self.assertIn("image_urls", client.rest_get.call_args_list[1].args[1]["select"])

    @patch("app.routers.products.SupabaseHttpClient")
    def test_before_0099_the_app_still_gets_the_one_photo(self, client_class):
        client = client_class.return_value
        client.rest_get.side_effect = [[{"id": "merchant-1"}], NO_COLUMN, [{"id": "today", "image_url": A}]]
        data = get_public_daily_menu("QR-DONTO")["data"]
        self.assertEqual((data["today_menu"]["image_urls"], data["migration_required"]), ([A], False))


if __name__ == "__main__":
    unittest.main()
