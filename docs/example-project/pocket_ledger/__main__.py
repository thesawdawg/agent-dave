"""Command line: ``python3 -m pocket_ledger data/sample.csv``."""
import argparse
import csv
from pathlib import Path
from typing import Sequence

from .report import total_by_category


def main(argv: Sequence[str] | None = None) -> int:
    """Print one line per category and return the process exit code."""
    parser = argparse.ArgumentParser(prog="pocket_ledger", description="Total expenses by category.")
    parser.add_argument("csv_file", type=Path, help="CSV with date, category and amount columns")
    args = parser.parse_args(argv)
    with args.csv_file.open(newline="", encoding="utf-8") as handle:
        totals = total_by_category(csv.DictReader(handle))
    for category, total in totals.items():
        print(f"{category:<12} {total:>10}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
