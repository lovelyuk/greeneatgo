"""Platform admin working on one company's behalf (회사 정보, 사원 관리).

A platform admin picks a restaurant and one of its companies; the admin web then
sends `X-Acting-Company: <company id>` with every call. Only endpoints that opt in
(`acting=True`) honour it, so the header never widens anything else: settlements,
points, meal policy and join approvals stay with the company's own admin.
"""
from __future__ import annotations

import logging
import uuid
from contextvars import ContextVar
from dataclasses import replace

from starlette.types import ASGIApp, Receive, Scope, Send

from app.services.join_flow import JoinErrorCode, JoinFlowError

HEADER = b"x-acting-company"
_acting_company: ContextVar[str | None] = ContextVar("acting_company", default=None)
log = logging.getLogger(__name__)


class ActingCompanyMiddleware:
    """Copies the header into a context variable for the duration of one request."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        value = None
        for name, raw in scope.get("headers") or ():
            if name == HEADER:
                value = raw.decode("latin-1").strip() or None
                break
        marker = _acting_company.set(value)
        try:
            await self.app(scope, receive, send)
        finally:
            _acting_company.reset(marker)


def requested_company_id() -> str | None:
    """The company id from the header when it is a well-formed UUID, else None."""
    value = _acting_company.get()
    if not value:
        return None
    try:
        return str(uuid.UUID(value))
    except ValueError:
        return None


def header_present() -> bool:
    return bool(_acting_company.get())


def acting_actor(repo, actor, *, action: str):
    """`actor` as the company's admin, when a platform admin asked to act for a company.

    Returns None when this request is not an acting request. Raises when it is one but
    must be refused (not a platform admin, malformed id, company not found).
    """
    if not header_present():
        return None
    company_id = requested_company_id()
    if actor is None or actor.role != "platform_admin" or actor.status != "active":
        raise JoinFlowError(JoinErrorCode.FORBIDDEN, "플랫폼 관리자만 업체를 대신 관리할 수 있어요")
    if not company_id:
        raise JoinFlowError(JoinErrorCode.FORBIDDEN, "대신 관리할 업체를 다시 선택해 주세요")
    rows = repo.client.rest_get("companies", {"select": "id,name", "id": f"eq.{company_id}", "limit": "1"})
    if not rows:
        raise JoinFlowError(JoinErrorCode.FORBIDDEN, "대신 관리할 업체를 찾을 수 없어요")
    # Who did what for which company (names and contents are not logged).
    log.info("platform acting: admin=%s company=%s action=%s", actor.id, company_id, action)
    return replace(actor, company_id=company_id)
