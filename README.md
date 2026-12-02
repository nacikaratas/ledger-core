# ledger-core

[![CI](https://github.com/nacikaratas/ledger-core/actions/workflows/ci.yml/badge.svg)](https://github.com/nacikaratas/ledger-core/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![NestJS](https://img.shields.io/badge/NestJS-11-e0234e)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-336791)
![License](https://img.shields.io/badge/license-MIT-green)

**A double-entry accounting ledger API where the database itself refuses to hold unbalanced or altered books.**
Debits = credits is enforced by a deferred constraint trigger, posted records are immutable (corrections are reversing entries), and a test proves the balances survive 100 concurrent transfers.

> Day 01 of the *15 Days / 15 Projects* series: the finance & ERP backbone of a fictional company, "Ledgerline".

| Swagger UI | Trial balance (materialized view) |
|---|---|
| ![Swagger](docs/screenshots/01-swagger-ui.png) | ![Trial balance](docs/screenshots/02-trial-balance.png) |
| **Account statement (window function)** | **Database guardrails (raw SQL is rejected too)** |
| ![Statement](docs/screenshots/03-account-statement.png) | ![Guardrails](docs/screenshots/04-database-guardrails.png) |

`EXPLAIN (ANALYZE, BUFFERS)` of the statement query: [docs/screenshots/05-explain-analyze.png](docs/screenshots/05-explain-analyze.png) · details in [docs/database.md](docs/database.md).

## Features

- **Chart of accounts** (asset / liability / equity / revenue / expense) with optional hierarchy, a `no_overdraft` guard and soft deactivation.
- **Journal entries** with N lines; sum of debits must equal sum of credits in base currency — checked in the domain *and* by a `DEFERRABLE INITIALLY DEFERRED` constraint trigger at `COMMIT`.
- **Immutable records**: `UPDATE` / `DELETE` / `TRUNCATE` on entries and lines are blocked by triggers. Corrections = `POST /journal-entries/:id/reverse` (an entry can be reversed only once, enforced by a `UNIQUE` constraint).
- **Idempotency-Key** header: a retried request returns the original entry (`Idempotent-Replayed: true`); same key + different body → `422`. Racing duplicates are resolved by the primary key + retry.
- **Multi-currency**: each line is pinned to its account's currency by a composite foreign key; rates live in `exchange_rates`; **TCMB (Central Bank of Türkiye) daily importer**; manual rates; "latest rate on or before the posting date".
- **Money correctness**: `NUMERIC(20,4)` in the database, fixed-point `BigInt` arithmetic in the code (no floats anywhere), half-up rounding for conversions.
- **Concurrency**: `SERIALIZABLE` transactions with automatic retry (exponential backoff + jitter) make the "check balance, then post" rule race-free.
- **Optimistic locking** on accounts (`version` column, stale update → `409`).
- **Reports**: balance, account statement with running balance (`SUM() OVER`), trial balance from a materialized view (`REFRESH ... CONCURRENTLY`) or live.
- Typed config (zod, fail-fast), central error mapping (domain + PostgreSQL error codes), OpenAPI at `/docs`.

## Architecture

```mermaid
flowchart LR
  subgraph interface [interface / HTTP]
    C[Controllers + zod pipes]
    F[Exception filter]
  end
  subgraph application [application]
    J[JournalService]
    A[AccountService]
    R[ReportService]
    X[RateService]
    P{{Ports}}
  end
  subgraph domain [domain - framework free]
    M[Amount / FxRate]
    E[buildJournalEntry<br/>reverseLines]
  end
  subgraph infra [infrastructure]
    U[KyselyUnitOfWork<br/>SERIALIZABLE + retry]
    Q[Kysely repositories / queries]
    T[TCMB adapter]
  end
  DB[(PostgreSQL 16<br/>constraints, triggers,<br/>materialized view)]
  C --> J & A & R & X
  J & A & R & X --> P
  J --> E --> M
  P -.implemented by.-> U & Q & T
  U & Q --> DB
```

Dependencies point inwards: `domain` imports nothing, `application` depends on `domain` and on *ports* (interfaces), `infrastructure` implements the ports, and only `app.module.ts` (the composition root) wires them together.

## Tech stack

NestJS 11 · TypeScript (strict) · PostgreSQL 16 · Kysely (type-safe SQL) · node-pg-migrate (plain SQL migrations) · zod · Jest + Testcontainers · ESLint + Prettier · Docker Compose · GitHub Actions.

## Quick start

```bash
docker compose up --build          # API on http://localhost:3000, Swagger on /docs
npm ci && npm run seed             # optional: demo company via the public API
```

Local development (needs Node 20+ and a PostgreSQL):

```bash
cp .env.example .env               # export DATABASE_URL=...
npm run migrate && npm run dev
```

## API examples

```bash
# 1. create accounts
curl -X POST localhost:3000/accounts -H 'content-type: application/json' \
  -d '{"code":"1000","name":"Cash","type":"asset","currency":"TRY","noOverdraft":true}'

# 2. post a balanced entry (safe to retry thanks to the key)
curl -X POST localhost:3000/journal-entries -H 'content-type: application/json' \
  -H 'Idempotency-Key: invoice-1001-payment' \
  -d '{"description":"Customer payment","lines":[
        {"accountId":"<cash-id>","direction":"D","amount":"1500.00"},
        {"accountId":"<receivables-id>","direction":"C","amount":"1500.00"}]}'

# 3. correct a mistake the accounting way
curl -X POST localhost:3000/journal-entries/<entry-id>/reverse -d '{"reason":"wrong account"}' \
  -H 'content-type: application/json'

# 4. reports
curl localhost:3000/accounts/<id>/statement?from=2026-11-01
curl -X POST localhost:3000/reports/trial-balance/refresh
curl localhost:3000/reports/trial-balance            # materialized view
curl "localhost:3000/reports/trial-balance?live=true" # computed now

# 5. exchange rates
curl -X POST localhost:3000/exchange-rates/import/tcmb
```

Errors share one shape: `{"error": {"code": "UNBALANCED_ENTRY", "message": "...", "details": {...}}}`.

## Tests

```bash
npm run test:unit      # 32 unit tests, domain coverage ≥ 80 % (enforced)
npm test               # + 30 integration tests against a real PostgreSQL 16 (Testcontainers; needs Docker)
```

| Suite | What it proves |
|---|---|
| `unit/money`, `unit/journal-entry` | fixed-point math, rounding, balance invariant, reversal |
| `unit/infrastructure` | TCMB XML parsing, retry policy, config validation |
| `integration/database-integrity` | unbalanced commits, empty/1-line entries, UPDATE/DELETE/TRUNCATE and currency mismatches are rejected **by SQL alone** |
| `integration/api` | idempotency, reversal, overdraft guard, multi-currency, optimistic locking, statement running balance, trial balance |
| `integration/concurrency` | **100 parallel transfers from an account that can afford only 50 → exactly 50 succeed, balance ends at 0**; 100 random transfers conserve money; 25 parallel requests with one Idempotency-Key create one entry |

## Project structure

```
src/
  domain/          Amount, FxRate, Account, buildJournalEntry (pure TypeScript)
  application/     use cases + ports (JournalService, AccountService, ...)
  infrastructure/  Kysely repositories, SERIALIZABLE unit of work, migrations runner, TCMB adapter
  interface/http/  controllers, zod schemas, DTOs, exception filter
  app.module.ts    composition root
migrations/        versioned SQL (schema, integrity triggers, fx + materialized view)
test/              unit/ + integration/ (Testcontainers)
scripts/           seed.ts, screenshots.ts, migrate.ts
docs/              database.md, adr/, screenshots/
```

## Engineering decisions

- [ADR-001 — Enforce double-entry in the database, not only in code](docs/adr/001-enforce-balance-in-database.md)
- [ADR-002 — SERIALIZABLE isolation with retry instead of row locks](docs/adr/002-serializable-with-retry.md)
- [ADR-003 — Immutable ledger: corrections are reversing entries](docs/adr/003-immutable-ledger-reversals.md)
- [Database design, indexes and EXPLAIN output](docs/database.md)

## Roadmap

- Period closing (lock a month) and a fiscal-year rollover entry
- Scheduled TCMB import and rate history charts
- Account hierarchy roll-ups in the trial balance
- Cursor pagination for statements, CSV/PDF export
- Outbox events for downstream services (see Day 03 `payflow`)

## Live demo

No hosted demo (zero-budget policy). To deploy for free: create a Neon (PostgreSQL) project → copy its connection string → deploy this repo's `Dockerfile` on Render/Koyeb as a web service with `DATABASE_URL` set to it; migrations run automatically at container start.

## License

MIT

---

## 🇹🇷 Türkçe Özet

**ledger-core**, çift taraflı muhasebe (double-entry) defteri API'sidir. Borç = alacak kuralı yalnızca kodda değil, **PostgreSQL'de ertelenmiş (deferred) constraint trigger** ile de garanti edilir; kayıtlar değiştirilemez (düzeltme = ters kayıt), `Idempotency-Key` ile tekrar gönderilen istekler güvenlidir, çoklu para birimi ve TCMB kur içe aktarıcısı vardır. Para tutarları `NUMERIC(20,4)` ve kayan nokta kullanmayan sabit noktalı `BigInt` ile tutulur. `SERIALIZABLE` izolasyon + otomatik yeniden deneme sayesinde 100 eşzamanlı transferde bakiye bozulmaz (testle kanıtlı). Hızlı başlangıç: `docker compose up --build`, Swagger: `http://localhost:3000/docs`.
