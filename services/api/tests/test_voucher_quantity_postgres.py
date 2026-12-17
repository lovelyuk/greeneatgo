"""Quantity orders on PostgreSQL 16 with every migration applied.

The API builds the order row (amount = price x N, counts x N); the real DB
checks, fulfillment RPCs, subsidy billing trigger and refund claim must
accept it and issue/refund per voucher.
"""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from tests.test_0073_exposure_generator_postgres import db0073, pg  # noqa: F401  (fixtures)
from tests.test_settlement_postgres import parties, settlement_db  # noqa: F401  (fixture)

from app.routers.voucher_products import purchase, purchase_subsidized
from app.schemas import LegacyCompatibleVoucherPurchaseRequest, VoucherPurchaseRequest


def _order_values(fn, payload, *, role, product, contract=None):
    """Run the real endpoint with a fake repo and return the payment_orders row it would insert."""
    repo = MagicMock()
    repo.auth_user_from_token.return_value = SimpleNamespace(id="auth", email="u@example.com")
    repo.get_profile.return_value = SimpleNamespace(
        id=product["_user"], role=role, status="active", company_id=product.get("_company"))
    tables = {"merchants": [{"id": product["merchant_id"], "name": "m"}], "voucher_products": [product],
              "merchant_companies": [contract] if contract else [], "payment_orders": []}
    repo.client.rest_get.side_effect = lambda table, params: tables[table]
    repo.client.rest_post.side_effect = lambda table, values: [{**values, "id": "x"}]
    repo.client.rpc.side_effect = lambda name, params: (
        {"point_amount": 0, "card_amount": captured[0]["amount"]} if name == "reserve_subsidized_order_points" else {})
    captured = []
    original = repo.client.rest_post.side_effect

    def post(table, values):
        captured.append(values)
        return original(table, values)

    repo.client.rest_post.side_effect = post
    with patch("app.routers.voucher_products.JoinRepository", return_value=repo), \
            patch("app.routers.voucher_products.get_settings") as settings:
        settings.return_value.pilot_merchant_id = product["merchant_id"]
        settings.return_value.public_api_base_url = "https://api.example"
        fn(payload, "token")
    return captured[0]


def _insert(pg, values):
    cols = [k for k in values if k not in {"coupon_snapshot"}]
    pg.execute(f"insert into payment_orders({','.join(cols)}) values ({','.join(['%s'] * len(cols))})",
               [values[c] for c in cols])
    return pg.execute("select id from payment_orders where order_id=%s", (values["order_id"],)).fetchone()[0]


def _product(pg, merchant, *, paid, bonus, unit):
    row = pg.execute("""insert into voucher_products(merchant_id,name,voucher_count,bonus_count,unit_price,tax_type)
                        values (%s,'8,000원 식권',%s,%s,%s,'taxable') returning id,sale_price""",
                     (merchant, paid, bonus, unit)).fetchone()
    return {"id": str(row[0]), "merchant_id": str(merchant), "name": "8,000원 식권", "voucher_count": paid,
            "bonus_count": bonus, "sale_price": str(row[1]), "status": "active", "is_event": False,
            "tax_type": "taxable", "kiwoom_pay_method": "TOTAL"}


def test_personal_three_singles_issue_three_and_partial_refund_two(pg):
    _, _, merchant, *_ = parties(pg)
    buyer = pg.execute("insert into app_users(id,display_name,role,status) values (gen_random_uuid(),'b','customer','active') returning id").fetchone()[0]
    product = {**_product(pg, merchant, paid=1, bonus=0, unit=8000), "_user": str(buyer)}
    values = _order_values(purchase, VoucherPurchaseRequest(product_id=product["id"], quantity=3),
                           role="customer", product=product)
    assert (values["amount"], values["voucher_count"]) == (24000, 3)
    order = _insert(pg, values)
    pg.execute("select public.fulfill_voucher_order(%s,'trx-q','CARD','{}'::jsonb,now())", (order,))
    rows = pg.execute("select issue_index,purchase_price_won,status from vouchers where order_id=%s order by issue_index", (order,)).fetchall()
    assert rows == [(1, 8000, "unused"), (2, 8000, "unused"), (3, 8000, "unused")]
    pg.execute("update vouchers set status='used' where order_id=%s and issue_index=1", (order,))
    claim = pg.execute("select public.claim_purchase_order_refund(%s,%s,%s,%s,null)", (order, merchant, buyer, buyer)).fetchone()[0]
    assert (claim["refund_amount"], claim["refunded_voucher_count"], claim["forfeited_voucher_count"]) == (16000, 2, 0)


def test_personal_two_bundles_issue_paid_then_bonus(pg):
    _, _, merchant, *_ = parties(pg)
    buyer = pg.execute("insert into app_users(id,display_name,role,status) values (gen_random_uuid(),'b','customer','active') returning id").fetchone()[0]
    product = {**_product(pg, merchant, paid=10, bonus=1, unit=8000), "_user": str(buyer)}
    values = _order_values(purchase, VoucherPurchaseRequest(product_id=product["id"], quantity=2),
                           role="customer", product=product)
    order = _insert(pg, values)
    pg.execute("select public.fulfill_voucher_order(%s,'trx-b','CARD','{}'::jsonb,now())", (order,))
    paid, bonus = pg.execute("""select count(*) filter (where purchase_price_won>0), count(*) filter (where purchase_price_won=0)
                                from vouchers where order_id=%s""", (order,)).fetchone()
    assert (paid, bonus) == (20, 2)
    claim = pg.execute("select public.claim_purchase_order_refund(%s,%s,%s,%s,null)", (order, merchant, buyer, buyer)).fetchone()[0]
    assert (claim["refund_amount"], claim["refunded_voucher_count"], claim["forfeited_voucher_count"]) == (160000, 20, 2)


def test_subsidized_three_bills_company_per_voucher(pg):
    company, _, merchant, _, _, _, actor, _ = parties(pg)
    pg.execute("update companies set status='active' where id=%s", (company,))
    pg.execute("""insert into merchant_companies(merchant_id,company_id,status,created_by,subsidy_enabled,
                                                 unit_price,company_subsidy_amount,restaurant_subsidy_amount)
                  values(%s,%s,'active',%s,true,8000,1500,0)""", (merchant, company, actor))
    employee = pg.execute("""insert into app_users(id,company_id,display_name,role,status,monthly_limit)
                             values(gen_random_uuid(),%s,'e','employee','active',200000) returning id""", (company,)).fetchone()[0]
    product = {**_product(pg, merchant, paid=1, bonus=0, unit=8000), "_user": str(employee), "_company": str(company)}
    contract = {"company_id": str(company), "unit_price": 8000, "subsidy_enabled": True,
                "company_subsidy_amount": 1500, "restaurant_subsidy_amount": 0, "status": "active"}
    values = _order_values(purchase_subsidized,
                           LegacyCompatibleVoucherPurchaseRequest(product_id=product["id"], quantity=3),
                           role="employee", product=product, contract=contract)
    assert (values["total_employee_burden"], values["company_subsidy_amount"], values["voucher_count"]) == (19500, 1500, 3)
    order = _insert(pg, values)
    pg.execute("update payment_orders set checkout_started_at=now() where id=%s", (order,))
    pg.execute("select public.fulfill_subsidized_order(%s,%s,'CARD','{}'::jsonb,now())", (order, f"trx-{uuid.uuid4().hex[:8]}"))
    rows = pg.execute("""select purchase_price_won,company_subsidy_amount from vouchers where order_id=%s order by issue_index""",
                      (order,)).fetchall()
    assert rows == [(6500, 1500)] * 3
    billed = pg.execute("""select coalesce(sum(settlement_total_amount),0) from meal_transactions
                           where voucher_id in (select id from vouchers where order_id=%s)
                             and coalesce(flags,'{}'::jsonb) ? 'subsidy_charge'""", (order,)).fetchone()[0]
    assert billed == 4500
