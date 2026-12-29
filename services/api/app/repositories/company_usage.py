from __future__ import annotations

from typing import Any

from app.repositories.join_repository import JoinRepository
from app.services.join_flow import JoinErrorCode, JoinFlowError, UserProfile


class CompanyUsageRepository:
    """Service-role aggregate access with token-derived company ownership."""

    def __init__(self, join_repo: JoinRepository | None = None):
        self.join_repo = join_repo or JoinRepository()
        self.client = self.join_repo.client

    def actor(self, token: str) -> UserProfile:
        auth = self.join_repo.auth_user_from_token(token)
        actor = self.join_repo.get_profile(auth.id, email=auth.email)
        if (
            actor is None
            or actor.status != "active"
            or actor.role != "company_admin"
            or not actor.company_id
        ):
            raise JoinFlowError(JoinErrorCode.FORBIDDEN, "회사관리자만 이용 내역을 조회할 수 있어요")
        return actor

    def subsidy_rows(self, company_id: str, start_iso: str, end_iso: str) -> list[dict[str, Any]]:
        """Every subsidized row of the month, on the date the settlement bills it."""
        rows: list[dict[str, Any]] = []
        while True:
            page = self.client.rest_get("meal_transactions", {
                "select": "id,user_id,kind,company_subsidy_amount,settlement_total_amount,is_demo,flags,created_at",
                "company_id": f"eq.{company_id}", "pay_type": "eq.subsidized", "kind": "in.(spend,refund,cancel)",
                "and": f"(created_at.gte.{start_iso},created_at.lt.{end_iso})",
                "order": "created_at.asc,id.asc", "limit": "1000", "offset": str(len(rows)),
            })
            rows.extend(page)
            if len(page) < 1000:
                return rows

    def people(self, user_ids: list[str]) -> dict[str, dict[str, Any]]:
        found: dict[str, dict[str, Any]] = {}
        for index in range(0, len(user_ids), 100):
            for row in self.client.rest_get("app_users", {
                "select": "id,display_name,employee_no,department,company_id",
                "id": f"in.({','.join(user_ids[index:index + 100])})",
            }):
                found[str(row["id"])] = row
        return found

    def monthly_usage(self, actor_id: str, company_id: str, period_ym: str) -> dict[str, Any]:
        return self.client.rpc(
            "company_monthly_usage",
            {
                "p_actor_id": actor_id,
                "p_company_id": company_id,
                "p_period_ym": period_ym,
            },
        )
