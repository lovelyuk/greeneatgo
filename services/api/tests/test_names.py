import pytest

from app.services.names import masked_name


@pytest.mark.parametrize("name,shown", [
    ("박태우", "박*우"), ("김산", "김*"), ("남궁민수", "남**수"), (" 손미란 ", "손*란"), ("이", "이"), ("", None), ("  ", None), (None, None),
])
def test_masked_name(name, shown):
    assert masked_name(name) == shown
