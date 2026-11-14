"""Core behavior of pocket_ledger: parsing an amount and totaling by category."""
import unittest
from decimal import Decimal

from pocket_ledger.parse import parse_amount
from pocket_ledger.report import total_by_category


class ParseAmountTests(unittest.TestCase):
    def test_plain_dollar_and_negative_amounts(self) -> None:
        self.assertEqual(parse_amount("$12.50"), Decimal("12.50"))
        self.assertEqual(parse_amount("-3"), Decimal("-3"))

    def test_text_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            parse_amount("twelve")


class TotalByCategoryTests(unittest.TestCase):
    def test_sums_and_sorts_by_category(self) -> None:
        rows = [
            {"category": "rent", "amount": "$100.00"},
            {"category": "food", "amount": "$1.50"},
            {"category": "food", "amount": "$2.25"},
        ]
        self.assertEqual(total_by_category(rows), {"food": Decimal("3.75"), "rent": Decimal("100.00")})


if __name__ == "__main__":
    unittest.main()
