"""정산서 발송 문자: who gets it, what it says, and that a failed text never fails the send."""
from unittest.mock import patch

import pytest

from app.services.settlement_notice import settlement_notice_message
from app.services.sms import SmsDelivery, SmsDeliveryError
from tests.test_settlement_api import SETTLEMENT_ID, client_factory  # noqa: F401  (fixture)

URL = f"/v1/admin/merchant/settlements/{SETTLEMENT_ID}/send"
TARGET = "app.services.settlement_notice.send_text_sms"


def _detail(status="draft", phone="010-1234-5678"):
    return {"id": SETTLEMENT_ID, "settlement_status": status, "period_from": "2026-12-01", "period_to": "2026-12-31",
            "total_amount": 1100000, "supplier_information": {"name": "합성 식당"},
            "business_information": {"name": "합성\n회사", "contact_phone": phone}}


def test_the_company_contact_is_texted_once(client_factory):  # noqa: F811
    client, repo = client_factory("merchant_admin")
    repo.detail = _detail()
    with patch(TARGET, return_value=SmsDelivery("m1")) as sms:
        data = client.post(URL).json()["data"]
        assert data["sms_notice"] == {"status": "sent", "phone": "010****5678"}
        (mobile, text), _ = sms.call_args
        assert mobile == "01012345678"
        assert text.startswith("[밥대리] 합성 식당에서 합성 회사 정산서를 보냈어요.")
        assert "2026-12-01 ~ 2026-12-31" in text and "1,100,000원" in text and "청구 내역" in text
        # already sent: nothing changes and nobody is texted again
        repo.send = lambda actor, settlement_id: {"idempotent": True}
        assert client.post(URL).json()["data"]["sms_notice"] is None
        assert sms.call_count == 1


def test_a_revised_statement_says_so(client_factory):  # noqa: F811
    client, repo = client_factory("merchant_admin")
    repo.detail = _detail(status="revising")
    with patch(TARGET, return_value=SmsDelivery("m1")) as sms:
        client.post(URL)
    assert "수정한 정산서를 보냈어요" in sms.call_args.args[1]


@pytest.mark.parametrize("number,shown", [("0001", "합성 회사 (종사업장 0001) 정산서를"), (None, "합성 회사 정산서를"), ("", "합성 회사 정산서를")])
def test_a_branch_office_is_named_by_its_number(number, shown):
    detail = _detail()
    detail["business_information"]["sub_biz_no"] = number
    assert settlement_notice_message(detail, resent=False).startswith(f"[밥대리] 합성 식당에서 {shown} 보냈어요.")


@pytest.mark.parametrize("phone", [None, "", "02-123-4567"])
def test_no_mobile_number_is_reported_and_the_send_stands(client_factory, phone):  # noqa: F811
    client, repo = client_factory("merchant_admin")
    repo.detail = _detail(phone=phone)
    with patch(TARGET) as sms:
        response = client.post(URL)
    assert response.status_code == 200 and response.json()["data"]["sms_notice"]["status"] == "no_mobile"
    sms.assert_not_called()


@pytest.mark.parametrize("error", [SmsDeliveryError(), RuntimeError("boom")])
def test_a_failed_text_does_not_fail_the_send(client_factory, error):  # noqa: F811
    client, repo = client_factory("merchant_admin")
    repo.detail = _detail()
    with patch(TARGET, side_effect=error):
        response = client.post(URL)
    assert response.status_code == 200 and response.json()["data"]["sms_notice"]["status"] == "failed"
    assert any(call[0] == "send" for call in repo.calls)


def test_nobody_is_texted_when_the_send_is_refused(client_factory):  # noqa: F811
    client, repo = client_factory("merchant_admin")
    repo.demo = True      # not an ordinary settlement of this restaurant
    with patch(TARGET) as sms:
        assert client.post(URL).status_code == 404
    sms.assert_not_called()
