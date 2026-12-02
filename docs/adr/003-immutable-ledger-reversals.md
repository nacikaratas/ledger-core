# ADR-003 — Immutable ledger: corrections are reversing entries

**Status:** accepted · **Date:** 2026-12-02

## Context
Auditors need to see *what was recorded and when*, including mistakes. Editing or deleting a posted entry destroys that history and invalidates reports already produced from it.

## Decision
- `UPDATE`, `DELETE` and `TRUNCATE` on `journal_entries` and `journal_lines` raise `restrict_violation` (SQLSTATE `23001`) via triggers — the API exposes no such endpoints, and the database enforces it for everyone else.
- A mistake is corrected by `POST /journal-entries/{id}/reverse`: a new entry with every line's direction flipped (same amounts and the *original* FX rates, so base amounts cancel exactly), linked through `reverses_entry_id`.
- `UNIQUE (reverses_entry_id)` allows at most one reversal per entry; reversing a reversal is rejected. The overdraft guard is intentionally skipped for reversals — a correction must always be possible.
- Money uses `NUMERIC(20,4)`; the application never touches floats (fixed-point `BigInt`).

## Consequences
+ Full audit trail; any past statement can be reproduced.
+ Reporting snapshots (materialized view) can only become stale, never wrong.
− Data entry mistakes add rows; storage grows. Acceptable for a ledger.
− Account metadata (name, active flag) *is* mutable — it is not financial data — and protected by optimistic locking (`version`).
