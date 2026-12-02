# ADR-002 — SERIALIZABLE isolation with retry instead of row locks

**Status:** accepted · **Date:** 2026-12-02

## Context
Accounts flagged `no_overdraft` must never go negative. The rule is *read the balance, then insert a line* — a classic **write skew**: two concurrent transactions each see 100, each withdraw 60, and the account ends at −20. Under `READ COMMITTED` and `REPEATABLE READ` this happens because neither transaction writes a row the other read.

## Decision
Every use case runs in a **`SERIALIZABLE`** transaction (`KyselyUnitOfWork`). PostgreSQL's SSI detects the read/write dependency cycle and aborts one transaction with SQLSTATE `40001`. The unit of work retries the *whole* transaction (re-reading fresh data, so the overdraft check is re-evaluated) with exponential backoff and full jitter (`min(80 ms, 4·2ⁿ ms)`), up to `SERIALIZABLE_MAX_RETRIES` (default 10). Also retried: `40P01` (deadlock) and a unique violation on `idempotency_keys_pkey` (two requests racing with the same key: the loser retries and replays the winner's result). When retries are exhausted the API answers `503` + `Retry-After`.

## Consequences
+ The business rule is written once, as plain sequential code — no manual lock ordering.
+ Proven by test: 100 parallel transfers with funds for 50 → exactly 50 succeed, balance 0, no 5xx (≈2.7 s locally with a pool of 20; every transaction that loses is retried).
− Hot accounts cause many aborts/retries; throughput on a single hot account is effectively serial. Mitigation: pool size, backoff, and the option to shard hot accounts.
− All code inside the unit of work must be safe to re-run (no external side effects). Side effects will move to an outbox (Day 03).

## Alternatives considered
- `SELECT ... FOR UPDATE` on the account row: simple and fast on hot rows, but requires every code path to remember to lock, and consistent lock ordering across multi-account entries to avoid deadlocks.
- A running-balance column updated in the same transaction: fast reads, but turns every account into a write hotspot and duplicates information that the lines already hold.
