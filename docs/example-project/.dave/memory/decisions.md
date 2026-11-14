# Project memory: decisions

Durable decisions and preferences for pocket-ledger. Every entry shows its **level**
(`project` here; global preferences need Sawyer's permission and live elsewhere), its source and its date.
Correct or retire an entry by editing it and adding a `retired:` line; do not silently delete.

These entries are examples. See `../../README.md`.

## 2026-11-14 · level: project · source: Sawyer, example

**Money is `Decimal`, never `float`.** Totals must be exact to the cent.
Applies to every module that handles an amount.

## 2026-11-14 · level: project · source: Sawyer, example

**Standard library only: `unittest`, no pytest, no dependencies.** The project is meant to run
anywhere with Python 3.10+ and no install step. Ask before adding a dependency.

## 2026-11-14 · level: project · source: Sawyer, example

**Amounts use US formatting** (`$1,200.50`). European formats such as `1.200,50` stay rejected
with `ValueError` until someone asks for them.
