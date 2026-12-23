from datetime import date, datetime
from decimal import Decimal
import re
from typing import Annotated, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.services.vouchers import calculate_sale_price


class PhoneSendRequest(BaseModel):
    # Checked by the phone-auth router so invalid normalized numbers use this
    # API's documented HTTP 400/detail contract rather than Pydantic HTTP 422.
    phone: str
    purpose: str = Field(pattern=r"^(signup_login|change_phone)$")

    @field_validator("phone", mode="before")
    @classmethod
    def normalize_phone(cls, value: object) -> object:
        return re.sub(r"[^0-9]", "", value) if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


class PhoneVerifyRequest(BaseModel):
    phone: str
    code: str = Field(pattern=r"^[0-9]{6}$")
    purpose: str = Field(default="signup_login", pattern=r"^(signup_login|change_phone)$")

    @field_validator("phone", mode="before")
    @classmethod
    def normalize_phone(cls, value: object) -> object:
        return re.sub(r"[^0-9]", "", value) if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


class PhoneSignupRequest(BaseModel):
    verification_token: str = Field(min_length=20, max_length=200)
    display_name: str = Field(min_length=1, max_length=20)

    @field_validator("verification_token", "display_name", mode="before")
    @classmethod
    def trim_phone_signup(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


class PhoneChangeRequest(BaseModel):
    verification_token: str = Field(min_length=20, max_length=200)

    @field_validator("verification_token", mode="before")
    @classmethod
    def trim_verification_token(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


class GPSPoint(BaseModel):
    lat: float
    lng: float

class PayRequest(BaseModel):
    qr_token: str
    amount: int = Field(gt=0)
    gps: GPSPoint | None = None
    idempotency_key: str


class ConsumerRegisterRequest(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)
    phone: str = Field(pattern=r"^010\d{8}$")

    @field_validator("display_name", mode="before")
    @classmethod
    def trim_consumer_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("phone", mode="before")
    @classmethod
    def normalize_consumer_phone(cls, value: object) -> object:
        if isinstance(value, str):
            return re.sub(r"[\s-]", "", value.strip())
        return value

    model_config = {"extra": "forbid"}


class ProfileNameUpdateRequest(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)

    @field_validator("display_name", mode="before")
    @classmethod
    def trim_display_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


class AdminPreferencesUpdateRequest(BaseModel):
    admin_theme: str = Field(min_length=1, max_length=40)

    @field_validator("admin_theme")
    @classmethod
    def known_theme(cls, value: str) -> str:
        from app.admin_themes import ADMIN_THEMES

        if value not in ADMIN_THEMES:
            raise ValueError("지원하지 않는 테마예요")
        return value

    model_config = {"extra": "forbid"}


class CompanyBusinessProfileUpdateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    biz_reg_no: str = Field(min_length=1, max_length=40)
    # 종사업장번호: four digits, only for a branch office of the same business number.
    sub_biz_no: str | None = Field(default=None, pattern=r"^\d{4}$")
    representative_name: str | None = Field(default=None, max_length=80)
    business_type: str | None = Field(default=None, max_length=80)
    business_item: str | None = Field(default=None, max_length=120)
    address: str | None = Field(default=None, max_length=300)
    contact_name: str | None = Field(default=None, max_length=80)
    contact_phone: str | None = Field(default=None, max_length=40)
    tax_invoice_email: str | None = Field(default=None, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")

    @field_validator("name", "biz_reg_no", "sub_biz_no", "representative_name", "business_type", "business_item", "address", "contact_name", "contact_phone", "tax_invoice_email", mode="before")
    @classmethod
    def trim_company_profile_field(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip() or None
        return value

    model_config = {"extra": "forbid"}


class MerchantProfileUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    biz_reg_no: str | None = Field(default=None, max_length=40)
    representative_name: str | None = Field(default=None, max_length=80)
    address: str | None = Field(default=None, max_length=300)
    business_type: str | None = Field(default=None, max_length=120)
    business_item: str | None = Field(default=None, max_length=120)
    owner_phone: str | None = Field(default=None, max_length=40)
    tax_invoice_email: str | None = Field(default=None, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    bank_name: str | None = Field(default=None, max_length=80)
    account_number: str | None = Field(default=None, max_length=80)
    account_holder: str | None = Field(default=None, max_length=80)

    @field_validator("name", mode="before")
    @classmethod
    def trim_merchant_name(cls, value: object) -> object:
        if isinstance(value, str):
            value = value.strip()
            if not value:
                raise ValueError("식당 이름을 입력해 주세요")
        return value

    @field_validator("biz_reg_no", "representative_name", "address", "business_type", "business_item", "owner_phone", "tax_invoice_email", "bank_name", "account_number", "account_holder", mode="before")
    @classmethod
    def trim_merchant_profile_field(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip() or None
        return value

    @model_validator(mode="after")
    def require_changed_field(self):
        if not self.model_fields_set:
            raise ValueError("변경할 공급자 정보를 입력해 주세요")
        return self

    model_config = {"extra": "forbid"}


class DeviceTokenRegisterRequest(BaseModel):
    account_id: str = Field(min_length=8, max_length=80)
    fcm_token: str = Field(min_length=20, max_length=4096)
    platform: str = Field(pattern="^(android|ios)$")

    @field_validator("account_id", "fcm_token", mode="before")
    @classmethod
    def trim_values(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


class DeviceTokenDeleteRequest(BaseModel):
    fcm_token: str = Field(min_length=20, max_length=4096)

    @field_validator("fcm_token", mode="before")
    @classmethod
    def trim_token(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


class NotificationCreateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(min_length=1, max_length=1000)
    target_type: str = Field(pattern="^(all|voucher_only)$")
    idempotency_key: str = Field(min_length=16, max_length=100)
    expected_target_count: int = Field(ge=1)
    expected_device_count: int = Field(ge=1)

    @field_validator("title", "body", "idempotency_key", mode="before")
    @classmethod
    def trim_copy(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


class PaymentConfirmRequest(BaseModel):
    order_id: str = Field(min_length=6, max_length=64)
    amount: int = Field(gt=0)


class MerchantProductCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    price: int = Field(gt=0)
    category: str | None = Field(default=None, max_length=80)
    image_url: str | None = Field(default=None, max_length=500)
    is_active: bool = True
    sort_order: int = Field(default=0, ge=-100000, le=100000)
    tax_type: str = Field(default="unclassified", pattern="^(taxable|tax_free|unclassified)$")

    @field_validator("name", mode="before")
    @classmethod
    def trim_product_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


class MerchantProductUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    price: int | None = Field(default=None, gt=0)
    category: str | None = Field(default=None, max_length=80)
    image_url: str | None = Field(default=None, max_length=500)
    is_active: bool | None = None
    sort_order: int | None = Field(default=None, ge=-100000, le=100000)
    tax_type: str | None = Field(default=None, pattern="^(taxable|tax_free|unclassified)$")

    @field_validator("name", "price", "is_active", "sort_order", "tax_type", mode="before")
    @classmethod
    def reject_required_product_null(cls, value: object) -> object:
        if value is None:
            raise ValueError("필드는 null일 수 없어요")
        return value

    @field_validator("name", mode="before")
    @classmethod
    def trim_updated_product_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode="after")
    def require_product_change(self):
        if not self.model_fields_set:
            raise ValueError("변경할 상품 정보를 입력해 주세요")
        return self

    model_config = {"extra": "forbid"}


class VoucherProductCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    voucher_count: int = Field(gt=0, le=1000)
    bonus_count: int = Field(default=0, ge=0, le=1000)
    unit_price: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    discount_rate: Decimal = Field(default=Decimal("0"), ge=0, lt=100, max_digits=5, decimal_places=2)
    discount_amount_per_voucher: Decimal = Field(default=Decimal("0"), ge=0, max_digits=14, decimal_places=2)
    status: str = Field(default="active", pattern="^(active|sold_out)$")
    display_order: int = Field(default=0, ge=-100000, le=100000)
    kiwoom_pay_method: str = Field(default="TOTAL", pattern="^(TOTAL|BANK)$")
    image_url: str | None = Field(default=None, max_length=500)
    is_event: bool = False
    event_start_at: datetime | None = None
    event_end_at: datetime | None = None
    tax_type: str = Field(default="unclassified", pattern="^(taxable|tax_free|unclassified)$")

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode="after")
    def validate_event_period(self):
        if self.discount_rate > 0 and self.discount_amount_per_voucher > 0:
            raise ValueError("할인율과 장당 할인금액은 동시에 적용할 수 없어요")
        discounted_unit = self.unit_price * (Decimal("100") - self.discount_rate) / Decimal("100") - self.discount_amount_per_voucher
        if discounted_unit <= 0:
            raise ValueError("할인 후 장당 금액은 0원보다 커야 해요")
        try:
            calculate_sale_price(
                self.unit_price, self.voucher_count, self.discount_rate, self.discount_amount_per_voucher,
            )
        except ValueError as exc:
            raise ValueError("할인 후 판매가는 0원보다 크고 허용 금액 범위 안이어야 해요") from exc
        if not self.is_event:
            return self
        if self.event_start_at is None or self.event_end_at is None:
            raise ValueError("이벤트 시작일시와 종료일시는 모두 필수예요")
        if self.event_start_at.tzinfo is None or self.event_end_at.tzinfo is None:
            raise ValueError("이벤트 일시는 시간대 정보가 필요해요")
        if self.event_end_at <= self.event_start_at:
            raise ValueError("이벤트 종료일시는 시작일시보다 늦어야 해요")
        return self

    model_config = {"extra": "forbid"}


class VoucherProductUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    voucher_count: int | None = Field(default=None, gt=0, le=1000)
    bonus_count: int | None = Field(default=None, ge=0, le=1000)
    unit_price: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2)
    discount_rate: Decimal | None = Field(default=None, ge=0, lt=100, max_digits=5, decimal_places=2)
    discount_amount_per_voucher: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    status: str | None = Field(default=None, pattern="^(active|sold_out)$")
    display_order: int | None = Field(default=None, ge=-100000, le=100000)
    kiwoom_pay_method: str | None = Field(default=None, pattern="^(TOTAL|BANK)$")
    image_url: str | None = Field(default=None, max_length=500)
    is_event: bool | None = None
    event_start_at: datetime | None = None
    event_end_at: datetime | None = None
    tax_type: str | None = Field(default=None, pattern="^(taxable|tax_free|unclassified)$")

    @field_validator("name", "voucher_count", "bonus_count", "unit_price", "discount_rate", "discount_amount_per_voucher", "status", "display_order", "kiwoom_pay_method", "is_event", "tax_type", mode="before")
    @classmethod
    def reject_explicit_null(cls, value: object) -> object:
        if value is None:
            raise ValueError("필드는 null일 수 없어요")
        return value

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode="after")
    def require_voucher_product_change(self):
        if not self.model_fields_set:
            raise ValueError("변경할 식권 상품 정보를 입력해 주세요")
        return self

    model_config = {"extra": "forbid"}


class LegacyVoucherClassifyRequest(BaseModel):
    tax_type: str = Field(pattern="^(taxable|tax_free)$")
    reason: str = Field(min_length=3, max_length=1000)

    @field_validator("reason", mode="before")
    @classmethod
    def trim_reason(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    model_config = {"extra": "forbid"}


# How many of one voucher product a single app/web order may buy. A bundle
# product (10+1) counts as one unit, so 30 bundles = 330 vouchers at most.
MAX_VOUCHER_PURCHASE_QUANTITY = 30


class VoucherPurchaseRequest(BaseModel):
    product_id: str = Field(min_length=8, max_length=80)
    coupon_id: str | None = Field(default=None, min_length=8, max_length=80)
    user_coupon_id: str | None = Field(default=None, min_length=8, max_length=80)
    requested_point_amount: int | None = Field(default=None, ge=0, le=100000000)
    # Omitted by older clients: one unit of the product, exactly as before.
    quantity: int = Field(default=1, ge=1, le=MAX_VOUCHER_PURCHASE_QUANTITY)

    model_config = {"extra": "forbid"}


class VoucherQuoteRequest(BaseModel):
    product_id: str = Field(min_length=8, max_length=80)
    coupon_id: str | None = Field(default=None, min_length=8, max_length=80)
    user_coupon_id: str | None = Field(default=None, min_length=8, max_length=80)
    requested_point_amount: int | None = Field(default=None, ge=0, le=100000000)
    quantity: int = Field(default=1, ge=1, le=MAX_VOUCHER_PURCHASE_QUANTITY)

    model_config = {"extra": "forbid"}


class LegacyCompatibleVoucherPurchaseRequest(BaseModel):
    product_id: str | None = Field(default=None, min_length=8, max_length=80)
    coupon_id: str | None = Field(default=None, min_length=8, max_length=80)
    user_coupon_id: str | None = Field(default=None, min_length=8, max_length=80)
    requested_point_amount: int | None = Field(default=None, ge=0, le=100000000)
    quantity: int = Field(default=1, ge=1, le=MAX_VOUCHER_PURCHASE_QUANTITY)

    model_config = {"extra": "forbid"}


class RefundReceiveAccount(BaseModel):
    bank: str = Field(min_length=2, max_length=20)
    accountNumber: str = Field(min_length=5, max_length=40)
    holderName: str = Field(min_length=1, max_length=60)
    model_config = {"extra": "forbid"}


class MerchantRefundRequest(BaseModel):
    account_id: str = Field(min_length=8, max_length=80)
    order_id: str = Field(min_length=8, max_length=80)
    refund_account: RefundReceiveAccount | None = None
    model_config = {"extra": "forbid"}


class MemberQrRedeemRequest(BaseModel):
    code: str = Field(min_length=20, max_length=300)
    model_config = {"extra": "forbid"}


class KioskReceiptRedeemRequest(BaseModel):
    code: str = Field(min_length=24, max_length=200)
    model_config = {"extra": "forbid"}


class TransactionScanRequest(BaseModel):
    qr_data: str = Field(min_length=1, max_length=500)
    idempotency_key: str = Field(min_length=8, max_length=120)
    gps: GPSPoint | None = None
    # Ledger employees only: "personal" pays with the employee's own voucher
    # instead of the company ledger. Ignored for other accounts.
    pay_source: Literal["company", "personal"] | None = None
    # How many meals this one scan pays for (the diner picks it before scanning).
    quantity: int = Field(default=1, ge=1, le=10)

class ApiError(BaseModel):
    code: str
    message: str

class ApiResponse(BaseModel):
    ok: bool
    data: dict | None = None
    error: ApiError | None = None


class BulkInviteResponse(BaseModel):
    invite_id: str = Field(pattern=r"^[0-9a-fA-F-]{36}$")
    accept: bool


class JoinRequest(BaseModel):
    invite_code: str = Field(min_length=4, max_length=64)

    @field_validator("invite_code", mode="before")
    @classmethod
    def normalize_invite_code(cls, value: object) -> object:
        # Codes are issued upper-case; accept what people type (spaces, lower case).
        return value.strip().upper() if isinstance(value, str) else value
    display_name: str = Field(min_length=1, max_length=80)
    phone: str | None = Field(default=None, pattern=r"^010\d{8}$")
    department: str | None = Field(default=None, min_length=1, max_length=120)
    employee_no: str | None = Field(default=None, min_length=1, max_length=40)

    @field_validator("invite_code", "display_name", "department", "employee_no", mode="before")
    @classmethod
    def trim_join_text(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("phone", mode="before")
    @classmethod
    def normalize_join_phone(cls, value: object) -> object:
        if value is None:
            return None
        if isinstance(value, str):
            normalized = re.sub(r"[\s-]", "", value.strip())
            return normalized or None
        return value

    model_config = {"extra": "forbid"}


class JoinDecisionRequest(BaseModel):
    reason: str | None = Field(default=None, max_length=500)


class EmployeeLimitUpdateRequest(BaseModel):
    monthly_limit: int = Field(ge=0, le=10000000)


class EmployeePointChargeRequest(BaseModel):
    amount: int = Field(gt=0, le=100000000)
    model_config = {"extra": "forbid"}


class EmployeePointAdjustRequest(BaseModel):
    target_balance: int = Field(ge=0, le=100000000)
    model_config = {"extra": "forbid"}


class EmployeeProfileUpdateRequest(BaseModel):
    employee_no: str | None = Field(default=None, max_length=40)
    department: str | None = Field(default=None, max_length=120)
    display_name: str = Field(min_length=1, max_length=80)
    phone: str | None = Field(default=None, max_length=40)
    model_config = {"extra": "forbid"}

    @field_validator("employee_no", "department", "display_name", "phone", mode="before")
    @classmethod
    def normalize_profile_field(cls, value: object) -> object:
        if value is None:
            return None
        if isinstance(value, str):
            return value.strip() or None
        return value


class EmployeeBulkRow(BaseModel):
    row: int = Field(ge=2, le=1000000)
    department: str | None = Field(default=None, max_length=120)
    name: str = Field(max_length=80)
    employee_no: str | None = Field(default=None, max_length=40)
    phone: str = Field(max_length=40)
    auto_generated: bool = False

    model_config = {"extra": "forbid"}


class EmployeeInviteCreateRequest(BaseModel):
    """One employee added by hand (same rules as one row of the bulk file)."""
    name: str = Field(min_length=1, max_length=80)
    phone: str = Field(min_length=1, max_length=40)
    department: str | None = Field(default=None, max_length=120)
    employee_no: str | None = Field(default=None, max_length=40)

    model_config = {"extra": "forbid"}


class EmployeeBulkConfirmRequest(BaseModel):
    valid_rows: list[EmployeeBulkRow] = Field(min_length=1, max_length=500)

    model_config = {"extra": "forbid"}


_HHMM = r'^([01]\d|2[0-3]):[0-5]\d$'


class MealPolicyUpdateRequest(BaseModel):
    """Hours in which company-paid meals (ledger, prepurchase) may be used.

    Each meal window can be switched off (e.g. lunch only). Vouchers an employee
    bought with their own money are never restricted by this."""
    enabled: bool = False
    lunch_enabled: bool = True
    dinner_enabled: bool = True
    lunch_start: str = Field(default='11:00', pattern=_HHMM)
    lunch_end: str = Field(default='14:00', pattern=_HHMM)
    dinner_start: str = Field(default='17:30', pattern=_HHMM)
    dinner_end: str = Field(default='20:30', pattern=_HHMM)
    # Company-paid meals one employee may have per day; None = no limit.
    daily_count_limit: int | None = Field(default=None, ge=1, le=20)

    @model_validator(mode="after")
    def check_windows(self) -> "MealPolicyUpdateRequest":
        if not self.enabled:
            return self
        if not (self.lunch_enabled or self.dinner_enabled):
            raise ValueError("사용 시간대를 하나 이상 켜 주세요")
        for on, start, end, name in ((self.lunch_enabled, self.lunch_start, self.lunch_end, "중식"),
                                     (self.dinner_enabled, self.dinner_start, self.dinner_end, "석식")):
            if on and start >= end:
                raise ValueError(f"{name} 종료 시간은 시작 시간보다 늦어야 해요")
        return self



class DailyMenuUpsertRequest(BaseModel):
    service_date: date
    title: str = Field(default='오늘 뷔페 메뉴', min_length=1, max_length=80)
    menu_text: str = Field(min_length=1, max_length=1000)
    image_url: str | None = Field(default=None, max_length=500)
    # Every photo in order, at most five (0099). Omitted by older admin pages, which send image_url only.
    image_urls: list[Annotated[str, Field(min_length=1, max_length=500)]] | None = Field(default=None, max_length=5)
    is_active: bool = True


class ImageUploadRequest(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    content_type: str = Field(min_length=1, max_length=100)
    data_base64: str = Field(min_length=1, max_length=7_100_000)


class ImageDeleteRequest(BaseModel):
    image_url: str = Field(min_length=1, max_length=1000)


class PlatformMerchantCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    owner_phone: str | None = Field(default=None, max_length=40)
    category: str | None = Field(default=None, max_length=40)
    avg_price: int | None = Field(default=None, gt=0)


class InviteCreateRequest(BaseModel):
    phone: str = Field(min_length=5, max_length=40)


class InviteClaimRequest(BaseModel):
    # Deprecated compatibility field. Authenticated claims ignore it.
    auth_user_id: str | None = Field(default=None, min_length=8, max_length=80)
    display_name: str | None = Field(default=None, max_length=80)


class CompanyInviteSendRequest(BaseModel):
    # Corrects the company contact's mobile before the invitation is texted.
    phone: str | None = Field(default=None, max_length=40)


class AdminPhoneUpdateRequest(BaseModel):
    phone: str = Field(min_length=9, max_length=40)


class InviteAcceptRequest(BaseModel):
    password: str = Field(min_length=8, max_length=72)
    display_name: str | None = Field(default=None, max_length=80)
    # The operator's own mobile, kept for password recovery by SMS.
    phone: str | None = Field(default=None, max_length=40)
    # Only used when the invite itself carries no e-mail (manual merchant invites).
    email: str | None = Field(default=None, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class MerchantCompanyCreateAndLinkRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    contact_email: str = Field(min_length=3, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    contact_phone: str | None = Field(default=None, max_length=40)
    # Legacy clients may continue sending this name.
    owner_phone: str | None = Field(default=None, max_length=40)


class MerchantCompanyContactEmailUpdateRequest(BaseModel):
    contact_email: str = Field(min_length=3, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


class MerchantCompanyContactPhoneUpdateRequest(BaseModel):
    contact_phone: str = Field(min_length=9, max_length=40)


class SettlementPaymentConfirmRequest(BaseModel):
    paid_at: str = Field(min_length=8, max_length=40)


class SettlementCreateRequest(BaseModel):
    period_from: str = Field(min_length=10, max_length=10)
    period_to: str = Field(min_length=10, max_length=10)


class MerchantCompanyContractUpdateRequest(BaseModel):
    settlement_cycle: str = Field(pattern='^(month_end|day)$')
    settlement_day: int | None = Field(default=None, ge=1, le=31)
    unit_price: int | None = Field(default=None, ge=0)
    subsidy_enabled: bool | None = None
    company_subsidy_amount: int | None = Field(default=None, ge=0)
    restaurant_subsidy_amount: int | None = Field(default=None, ge=0)
    tax_type: str | None = Field(default=None, pattern='^(taxable|tax_free|unclassified)$')
    # Optional for compatibility with contract PATCH clients deployed before
    # prepaid merchant-company inventory existed.
    prepurchase_enabled: bool | None = None

    @model_validator(mode="after")
    def validate_subsidy_contract(self):
        if self.subsidy_enabled:
            unit_price = self.unit_price or 0
            company_amount = self.company_subsidy_amount or 0
            restaurant_amount = self.restaurant_subsidy_amount or 0
            if unit_price <= 0:
                raise ValueError("보조금 계약은 0원보다 큰 단가가 필요해요")
            if company_amount + restaurant_amount >= unit_price:
                raise ValueError("지원금 합계는 단가보다 작아야 해요")
        return self


class MerchantCompanyPrepurchaseChargeRequest(BaseModel):
    quantity: int = Field(gt=0, le=1_000_000)
    unit_price: int = Field(gt=0, le=10_000_000)
    idempotency_key: str = Field(min_length=1, max_length=200)
