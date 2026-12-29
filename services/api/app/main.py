from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.acting import ActingCompanyMiddleware
from app.checkout_maintenance import CheckoutMaintenanceMiddleware
from app.config import get_settings
from app.logging_filters import install_payment_notification_access_log_filter

from app.routers import admin, admin_dashboard, app_version, auth_pages, banners, boards, company_merchants, company_prepurchase, company_usage, consumer, coupons, health, invites, join, me, merchant_admin, password_reset, merchant_revenue, merchant_usage, merchant_app_theme, merchant_voucher_charge, merchant_voucher_refund, pay, payments, phone_auth, platform, prepurchase_refunds, company_memberships, prepurchase_tax_invoices, products, push_notifications, restaurants, settlements, transactions, voucher_products

settings = get_settings()
install_payment_notification_access_log_filter()

app = FastAPI(title="greeneatGo API", version="0.1.0")
# Register first: Starlette wraps later middleware outside it, so CORS also
# decorates maintenance responses and handles preflight before the ingress guard.
app.add_middleware(ActingCompanyMiddleware)
app.add_middleware(CheckoutMaintenanceMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_allowed_origins),
    # Only this project's Vercel deployments (previews call the production API),
    # not any *.vercel.app page (audit L1).
    allow_origin_regex=settings.cors_allowed_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # The counter asks permission (OPTIONS) before a scan; remember it for 2 hours
    # (the browser's maximum) instead of 10 minutes.
    max_age=7200,
)
app.include_router(health.router, prefix="/v1")
app.include_router(app_version.router, prefix="/v1")
app.include_router(auth_pages.router, prefix="/v1")
app.include_router(phone_auth.router, prefix="/v1")
app.include_router(pay.router, prefix="/v1")
app.include_router(products.router, prefix="/v1")
app.include_router(consumer.router, prefix="/v1")
app.include_router(payments.router, prefix="/v1")
app.include_router(payments.short_redirect_router)
app.include_router(voucher_products.router, prefix="/v1")
app.include_router(transactions.router, prefix="/v1")
app.include_router(push_notifications.router, prefix="/v1")
app.include_router(boards.router, prefix="/v1")
app.include_router(coupons.router, prefix="/v1")
app.include_router(banners.router, prefix="/v1")
app.include_router(me.router, prefix="/v1")
app.include_router(restaurants.router, prefix="/v1")
app.include_router(join.router, prefix="/v1")
app.include_router(admin.router, prefix="/v1")
app.include_router(company_merchants.router, prefix="/v1")
app.include_router(admin_dashboard.router, prefix="/v1")
app.include_router(company_usage.router, prefix="/v1")
app.include_router(company_prepurchase.router, prefix="/v1")
app.include_router(prepurchase_tax_invoices.company_router, prefix="/v1")
app.include_router(prepurchase_tax_invoices.merchant_router, prefix="/v1")
app.include_router(prepurchase_refunds.router, prefix="/v1")
app.include_router(company_memberships.router, prefix="/v1")
app.include_router(platform.router, prefix="/v1")
app.include_router(invites.router, prefix="/v1")
app.include_router(password_reset.router, prefix="/v1")
app.include_router(merchant_revenue.router, prefix="/v1")
app.include_router(merchant_usage.router, prefix="/v1")
app.include_router(merchant_voucher_charge.router, prefix="/v1")
app.include_router(merchant_voucher_refund.router, prefix="/v1")
app.include_router(merchant_app_theme.router, prefix="/v1")
app.include_router(merchant_admin.router, prefix="/v1")
app.include_router(settlements.company_router, prefix="/v1")
app.include_router(settlements.company_alias_router, prefix="/v1")
app.include_router(settlements.merchant_router, prefix="/v1")
app.include_router(settlements.generation_router, prefix="/v1")
