"""Total amounts by category."""
from collections import defaultdict
from decimal import Decimal
from typing import Iterable, Mapping

from .parse import parse_amount


def total_by_category(rows: Iterable[Mapping[str, str]]) -> dict[str, Decimal]:
    """Sum each row's ``amount`` under its ``category``; result is sorted by category."""
    totals: defaultdict[str, Decimal] = defaultdict(Decimal)
    for row in rows:
        totals[row["category"]] += parse_amount(row["amount"])
    return dict(sorted(totals.items()))
