"""The customer-app look a restaurant chooses (merchants.app_theme, 0098)."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.repositories.supabase_http import SupabaseHttpError
from app.routers import merchant_app_theme
from app.services.join_flow import JoinFlowError

AUTH = {"Authorization": "Bearer fixture"}
MISSING = SupabaseHttpError(400, '{"code":"PGRST204","message":"Could not find the \'app_theme\' column of \'merchants\' in the schema cache"}')


@pytest.fixture
def harness():
    app = FastAPI()
    app.include_router(merchant_app_theme.router, prefix="/v1")
    with patch("app.routers.merchant_app_theme.JoinRepository") as repo_class, patch(
        "app.routers.merchant_app_theme._merchant_admin", return_value=(SimpleNamespace(id="admin"), "m1"),
    ) as guard:
        repo = repo_class.return_value
        state = {"app_theme": None}
        repo.client.rest_get.side_effect = lambda table, params: [{"id": "m1", **state}]

        def patch_row(table, query, values):
            state.update(values)
            return [{"id": "m1", **state}]

        repo.client.rest_patch.side_effect = patch_row
        yield TestClient(app), repo, state, guard


def test_a_restaurant_that_never_chose_is_on_the_default_look_and_gets_the_five_looks_in_picker_order(harness):
    client, _, _, _ = harness
    data = client.get("/v1/admin/merchant/app-theme", headers=AUTH).json()["data"]
    assert data["app_theme"] == "sunny"
    assert data["default_app_theme"] == "sunny"
    assert [option["id"] for option in data["options"]] == ["sunny", "green", "ticket", "lemon", "dark"]
    assert data["migration_required"] is False


def test_saving_a_look_writes_only_that_column_of_the_admins_own_restaurant(harness):
    client, repo, state, _ = harness
    response = client.put("/v1/admin/merchant/app-theme", headers=AUTH, json={"app_theme": "ticket"})
    assert response.status_code == 200 and response.json()["data"]["app_theme"] == "ticket"
    table, query, values = repo.client.rest_patch.call_args.args
    assert (table, query, values) == ("merchants", {"id": "eq.m1"}, {"app_theme": "ticket"})
    assert client.get("/v1/admin/merchant/app-theme", headers=AUTH).json()["data"]["app_theme"] == "ticket"
    # There is no "none" to go back to: a look is always one of the five.
    assert client.put("/v1/admin/merchant/app-theme", headers=AUTH, json={"app_theme": None}).status_code == 422
    assert client.put("/v1/admin/merchant/app-theme", headers=AUTH, json={}).status_code == 422
    assert state["app_theme"] == "ticket"


def test_an_unknown_look_is_refused_before_anything_is_written(harness):
    client, repo, _, _ = harness
    assert client.put("/v1/admin/merchant/app-theme", headers=AUTH, json={"app_theme": "neon"}).status_code == 422
    repo.client.rest_patch.assert_not_called()


def test_only_a_restaurant_admin_gets_in(harness):
    client, repo, _, guard = harness
    guard.side_effect = JoinFlowError("FORBIDDEN", "식당 관리자만 사용할 수 있어요")  # type: ignore[arg-type]
    assert client.get("/v1/admin/merchant/app-theme", headers=AUTH).status_code == 403
    assert client.put("/v1/admin/merchant/app-theme", headers=AUTH, json={"app_theme": "green"}).status_code == 403
    repo.client.rest_patch.assert_not_called()


def test_before_0098_the_screen_still_opens_and_saving_says_what_is_missing(harness):
    client, repo, _, _ = harness
    repo.client.rest_get.side_effect = MISSING
    repo.client.rest_patch.side_effect = MISSING
    data = client.get("/v1/admin/merchant/app-theme", headers=AUTH).json()["data"]
    assert (data["app_theme"], data["migration_required"]) == ("sunny", True)
    response = client.put("/v1/admin/merchant/app-theme", headers=AUTH, json={"app_theme": "green"})
    assert response.status_code == 400 and response.json()["detail"]["code"] == "MIGRATION_REQUIRED"


def test_read_app_themes_never_fails_a_list(harness):
    _, repo, _, _ = harness
    repo.client.rest_get.side_effect = lambda table, params: [{"id": "m1", "app_theme": "lemon"}, {"id": "m2", "app_theme": "neon"}, {"id": "m3", "app_theme": None}]
    assert merchant_app_theme.read_app_themes(repo, ["m1", "m2", "m3"]) == {"m1": "lemon", "m2": None, "m3": None}
    repo.client.rest_get.side_effect = MISSING
    assert merchant_app_theme.read_app_themes(repo, ["m1"]) == {}
    repo.client.rest_get.reset_mock()
    assert merchant_app_theme.read_app_themes(repo, []) == {}
    repo.client.rest_get.assert_not_called()
