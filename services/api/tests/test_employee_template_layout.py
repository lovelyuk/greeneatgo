"""The bulk-registration template endpoint offers two layouts."""
import io
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook

from app.routers.admin import employee_bulk_template


def _header(response):
    sheet = load_workbook(io.BytesIO(response.body)).active
    return [cell.value for cell in sheet[1]], response.headers["content-disposition"]


@patch("app.routers.admin._company_admin", return_value=SimpleNamespace(company_id="c1"))
@patch("app.routers.admin.JoinRepository")
def test_basic_and_team_layouts(_repo, _admin):
    assert _header(employee_bulk_template(token="t")) == (["부서", "이름", "사번", "전화번호"], "attachment; filename=employee_bulk_template.xlsx")
    assert _header(employee_bulk_template(layout="team", token="t")) == (
        ["부서", "팀", "이름", "사번", "전화번호"], "attachment; filename=employee_bulk_template_team.xlsx")
    with pytest.raises(HTTPException) as caught:
        employee_bulk_template(layout="other", token="t")
    assert (caught.value.status_code, caught.value.detail["code"]) == (422, "INVALID_TEMPLATE_LAYOUT")
