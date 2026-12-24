"""Member names on screens other customers can see (the counter and its TV)."""
from __future__ import annotations


def masked_name(name: str | None) -> str | None:
    """박태우 -> 박*우, 김산 -> 김*, 남궁민수 -> 남**수. None when there is no name."""
    text = (name or "").strip()
    if len(text) <= 1:
        return text or None
    return text[0] + "*" * (len(text) - 2) + (text[-1] if len(text) > 2 else "*")
