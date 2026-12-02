# ADR-001 — Enforce double-entry in the database, not only in code

**Status:** accepted · **Date:** 2026-12-02

## Context
The core invariant of a ledger is *for every journal entry, total debits = total credits*. A bug, a second service, a manual SQL fix or a migration script can all bypass application code.

## Decision
The invariant is checked in two places:

1. **Domain** (`buildJournalEntry`): gives a precise `422 UNBALANCED_ENTRY` with the two totals before touching the database.
2. **PostgreSQL**: a `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` on `journal_lines` sums `base_amount` per entry at `COMMIT` and raises `check_violation` on mismatch. A second deferred trigger on `journal_entries` requires at least two lines.

Deferral matters: lines are inserted one by one, so the entry is legitimately unbalanced in the middle of the transaction. A plain `CHECK` cannot express a multi-row rule.

Additional database-level rules: `amount > 0`, `direction IN ('D','C')`, and a composite FK `(account_id, currency) → accounts(id, currency)` so a line can never carry a currency different from its account.

## Consequences
+ Impossible to commit unbalanced books by any route (tested with raw SQL in `database-integrity.test.ts`).
− The trigger runs once per inserted line and re-sums the entry (O(lines²) per entry). Entries are small (typically 2–10 lines) and capped at 200 by the API, so this is acceptable; a statement-level trigger with transition tables would be the optimisation if needed.
− Rule duplication (domain + SQL). Accepted: the domain copy is for good errors, the SQL copy is for safety.

## Alternatives considered
- Application-only validation — rejected, trivially bypassed.
- Storing a single row per transfer with `debit_account`/`credit_account` — cannot express split entries.
