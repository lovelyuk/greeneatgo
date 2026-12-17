"""Buying N units of one voucher product in a single order (quantity)."""
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.routers.voucher_products import _order_units, purchase, purchase_subsidized, quote_purchase
from app.schemas import (MAX_VOUCHER_PURCHASE_QUANTITY, LegacyCompatibleVoucherPurchaseRequest,
                         VoucherPurchaseRequest, VoucherQuoteRequest)

MERCHANT = {"id": "merchant-1", "name": "돈토"}
SINGLE = {"id": "product-123", "merchant_id": "merchant-1", "name": "8,000원 식권", "voucher_count": 1,
          "bonus_count": 0, "sale_price": "8000.00", "status": "active", "is_event": False,
          "tax_type": "taxable", "kiwoom_pay_method": "TOTAL"}
BUNDLE = {**SINGLE, "id": "product-456", "name": "10+1 묶음", "voucher_count": 10, "bonus_count": 1,
          "sale_price": "75000.00"}
CONTRACT = {"company_id": "company-1", "unit_price": 8000, "subsidy_enabled": True,
            "company_subsidy_amount": 1500, "restaurant_subsidy_amount": 0, "status": "active"}


def fixed_coupon(value="1000"):
    return {"id": "coupon-123", "merchant_id": "merchant-1", "name": "천원 할인", "discount_type": "fixed",
            "discount_value": Decimal(value), "valid_from": None, "valid_until": None, "is_active": True}


def percent_coupon():
    return {**fixed_coupon(), "discount_type": "percent", "discount_value": Decimal("10")}


def wire(repo, *, role="customer", product=SINGLE, contract=None, coupon=None, points=0):
    repo.auth_user_from_token.return_value = SimpleNamespace(id="auth", email="u@example.com")
    repo.get_profile.return_value = SimpleNamespace(
        id="user-1", role=role, status="active", company_id="company-1" if role == "employee" else None)

    def rest_get(table, params):
        return {
            "merchants": [MERCHANT],
            "voucher_products": [product],
            "merchant_companies": [contract] if contract else [],
            "merchant_coupons": [coupon] if coupon else [],
            "payment_orders": [],
            "app_users": [{"point_balance": points, "point_reserved": 0}],
        }[table]

    repo.client.rest_get.side_effect = rest_get


def settings_for(settings):
    settings.return_value.pilot_merchant_id = "merchant-1"
    settings.return_value.public_api_base_url = "https://api.example"


def test_order_units_scale_counts_and_price_and_name():
    assert _order_units(SINGLE, 1) == {"quantity": 1, "paid": 1, "bonus": 0, "total": 1,
                                       "list_amount": 8000, "product_name": "8,000원 식권"}
    bundle = _order_units(BUNDLE, 3)
    assert (bundle["paid"], bundle["bonus"], bundle["total"], bundle["list_amount"]) == (30, 3, 33, 225000)
    assert bundle["product_name"] == "10+1 묶음 3개"
    with pytest.raises(HTTPException) as caught:
        _order_units(SINGLE, MAX_VOUCHER_PURCHASE_QUANTITY + 1)
    assert caught.value.detail["code"] == "INVALID_QUANTITY"


@pytest.mark.parametrize("model", [VoucherPurchaseRequest, VoucherQuoteRequest, LegacyCompatibleVoucherPurchaseRequest])
def test_quantity_defaults_to_one_and_rejects_zero_negative_and_over_cap(model):
    assert model(product_id="product-123").quantity == 1
    assert model(product_id="product-123", quantity=MAX_VOUCHER_PURCHASE_QUANTITY).quantity == 30
    for bad in (0, -1, MAX_VOUCHER_PURCHASE_QUANTITY + 1):
        with pytest.raises(ValidationError):
            model(product_id="product-123", quantity=bad)


@patch("app.routers.voucher_products.get_settings")
@patch("app.routers.voucher_products.JoinRepository")
def test_purchase_without_quantity_is_unchanged(repo_class, settings):
    settings_for(settings)
    repo = repo_class.return_value
    wire(repo)
    repo.client.rest_post.return_value = [{"id": "db-order", "amount": 8000}]
    data = purchase(VoucherPurchaseRequest(product_id="product-123"), "token")["data"]
    values = repo.client.rest_post.call_args.args[1]
    assert (values["amount"], values["gross_amount"], values["voucher_count"]) == (8000, 8000, 1)
    assert values["product_name"] == "8,000원 식권"
    assert values["voucher_purchase_price"] == "8000.0000"
    assert data["quantity"] == 1 and data["total_count"] == 1


@patch("app.routers.voucher_products.get_settings")
@patch("app.routers.voucher_products.JoinRepository")
def test_purchase_three_singles_charges_three_and_keeps_fixed_coupon_per_order(repo_class, settings):
    settings_for(settings)
    repo = repo_class.return_value
    wire(repo, coupon=fixed_coupon())
    repo.client.rest_post.return_value = [{"id": "db-order", "amount": 23000}]
    data = purchase(VoucherPurchaseRequest(product_id="product-123", coupon_id="coupon-123", quantity=3), "token")["data"]
    values = repo.client.rest_post.call_args.args[1]
    # 8,000 x 3 = 24,000; a fixed coupon is one discount per order (not per voucher).
    assert values["gross_amount"] == 24000
    assert values["coupon_discount_amount"] == 1000
    assert values["amount"] == 23000
    assert (values["voucher_count"], values["paid_voucher_count"], values["bonus_voucher_count"]) == (3, 3, 0)
    # DB check: voucher_purchase_price = round(amount / paid_voucher_count, 4)
    assert values["voucher_purchase_price"] == str((Decimal(23000) / 3).quantize(Decimal("0.0001")))
    assert values["product_name"] == "8,000원 식권 3개"
    assert data["total_count"] == 3 and data["quantity"] == 3


@patch("app.routers.voucher_products.get_settings")
@patch("app.routers.voucher_products.JoinRepository")
def test_purchase_bundles_multiplies_paid_and_bonus(repo_class, settings):
    settings_for(settings)
    repo = repo_class.return_value
    wire(repo, product=BUNDLE, coupon=percent_coupon())
    repo.client.rest_post.return_value = [{"id": "db-order", "amount": 135000}]
    purchase(VoucherPurchaseRequest(product_id="product-456", coupon_id="coupon-123", quantity=2), "token")
    values = repo.client.rest_post.call_args.args[1]
    assert values["gross_amount"] == 150000
    assert values["coupon_discount_amount"] == 15000  # percent naturally scales with the total
    assert (values["voucher_count"], values["paid_voucher_count"], values["bonus_voucher_count"]) == (22, 20, 2)
    assert values["voucher_purchase_price"] == "6750.0000"


@patch("app.routers.voucher_products.get_settings")
@patch("app.routers.voucher_products.JoinRepository")
def test_subsidized_three_vouchers_scale_subsidy_by_paid_count(repo_class, settings):
    settings_for(settings)
    repo = repo_class.return_value
    wire(repo, role="employee", contract=CONTRACT)
    repo.client.rest_post.return_value = [{"id": "db-order", "amount": 19500}]
    repo.client.rpc.side_effect = [{}, {"point_amount": 0, "card_amount": 19500}]
    data = purchase_subsidized(LegacyCompatibleVoucherPurchaseRequest(product_id="product-123", quantity=3), "bearer")["data"]
    values = repo.client.rest_post.call_args.args[1]
    # (8,000 - 1,500 company) x 3 = 19,500 employee burden; company 1,500 x 3 = 4,500 billed per voucher.
    assert values["gross_amount"] == values["total_employee_burden"] == values["amount"] == 19500
    assert values["company_subsidy_amount"] == 1500  # stays per voucher (DB trigger bills each voucher)
    assert (values["voucher_count"], values["paid_voucher_count"]) == (3, 3)
    assert values["voucher_purchase_price"] == "6500.0000"
    assert data["total_company_subsidy_amount"] == 4500
    assert data["employee_pay_amount"] == 19500 and data["card_amount"] == 19500
    assert data["quantity"] == 3 and data["total_count"] == 3


@patch("app.routers.voucher_products.get_settings")
@patch("app.routers.voucher_products.JoinRepository")
def test_subsidized_legacy_empty_body_still_buys_one(repo_class, settings):
    settings_for(settings)
    repo = repo_class.return_value
    wire(repo, role="employee", contract={**CONTRACT, "restaurant_subsidy_amount": 0})
    repo.client.rest_post.return_value = [{"id": "db-order", "amount": 6500}]
    repo.client.rpc.side_effect = [{}, {"point_amount": 0, "card_amount": 6500}]
    data = purchase_subsidized(None, "bearer")["data"]
    assert data["total_count"] == 1 and data["quantity"] == 1
    assert repo.client.rest_post.call_args.args[1]["total_employee_burden"] == 6500


@patch("app.routers.voucher_products.get_settings")
@patch("app.routers.voucher_products.JoinRepository")
def test_quote_reports_quantity_counts_and_totals(repo_class, settings):
    settings_for(settings)
    repo = repo_class.return_value
    wire(repo, coupon=fixed_coupon())
    data = quote_purchase(VoucherQuoteRequest(product_id="product-123", coupon_id="coupon-123", quantity=3), "token")["data"]
    assert (data["gross_amount"], data["coupon_discount_amount"], data["amount"]) == (24000, 1000, 23000)
    assert (data["quantity"], data["total_count"], data["list_amount"]) == (3, 3, 24000)

    wire(repo, role="employee", contract=CONTRACT, points=5000)
    data = quote_purchase(VoucherQuoteRequest(product_id="product-123", quantity=3, requested_point_amount=5000), "token")["data"]
    assert data["purchase_mode"] == "subsidized"
    assert (data["list_amount"], data["gross_amount"], data["point_amount"], data["amount"]) == (24000, 19500, 5000, 14500)
    assert data["total_company_subsidy_amount"] == 4500


@patch("app.routers.voucher_products.get_settings")
@patch("app.routers.voucher_products.JoinRepository")
def test_quote_without_quantity_matches_previous_response(repo_class, settings):
    settings_for(settings)
    repo = repo_class.return_value
    wire(repo, product=BUNDLE)
    data = quote_purchase(VoucherQuoteRequest(product_id="product-456"), "token")["data"]
    assert (data["gross_amount"], data["amount"], data["total_count"], data["quantity"]) == (75000, 75000, 11, 1)
