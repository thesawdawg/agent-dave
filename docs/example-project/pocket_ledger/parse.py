"""Parse money amounts from CSV cells."""
from decimal import Decimal, InvalidOperation


def parse_amount(text: str) -> Decimal:
    """Return the amount in ``text`` as a ``Decimal``.

    Accepts an optional leading ``$`` and an optional leading minus sign,
    for example ``"$12.50"`` or ``"-3"``. Raises ``ValueError`` for anything else.

    Money uses ``Decimal`` (never ``float``) so totals stay exact.
    """
    cleaned = text.strip().lstrip("$")
    try:
        return Decimal(cleaned)
    except InvalidOperation as error:
        raise ValueError(f"not an amount: {text!r}") from error
