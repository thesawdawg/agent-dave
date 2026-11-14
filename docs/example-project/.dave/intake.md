# Improvement intake

Problems found while working that are not the current task. Logging an item does **not**
authorize fixing it: Sawyer picks what runs next. Each item has a type (bug, security,
performance, maintainability, docs, feature), impact and urgency, the files involved, and
evidence. Move an item to the board with `dave_task` `queue`, then `next`.

Open items are listed newest first. Entries are examples; see `../README.md`.

## 3. `parse_amount` rejects amounts with thousands separators

- **Type:** bug · **Impact:** high (the sample file cannot be processed) · **Urgency:** high
- **Files:** `pocket_ledger/parse.py`
- **Evidence:** `python3 -m pocket_ledger data/sample.csv` exits 1 with
  `ValueError: not an amount: '$1,200.50'`
- **Status:** open. This is the task used in `../dave-task-walkthrough.md`.

## 2. Rows with a blank category print with an empty label

- **Type:** bug · **Impact:** low (the total is right, the line is confusing) · **Urgency:** low
- **Files:** `pocket_ledger/report.py`, `pocket_ledger/__main__.py`
- **Evidence:** the `2026-10-07` row in `data/sample.csv` prints as a line starting with spaces:
  `                   9.99`
- **Status:** open. Needs a decision first: group under `(uncategorized)` or reject the row.

## 1. A missing CSV file ends in a traceback

- **Type:** maintainability · **Impact:** low · **Urgency:** low
- **Files:** `pocket_ledger/__main__.py`
- **Evidence:** `python3 -m pocket_ledger nope.csv` ends with `FileNotFoundError`
  instead of a one-line message and a nonzero exit code.
- **Status:** open.
