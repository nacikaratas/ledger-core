-- Up Migration
CREATE TABLE exchange_rates (
  id            bigint         GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  currency      char(3)        NOT NULL,           -- the foreign currency being priced
  base_currency char(3)        NOT NULL,           -- what it is priced in (e.g. TRY)
  rate_date     date           NOT NULL,
  rate          numeric(20, 8) NOT NULL,           -- 1 unit of `currency` = `rate` units of base
  source        text           NOT NULL DEFAULT 'manual',
  created_at    timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT exchange_rates_rate_positive CHECK (rate > 0),
  CONSTRAINT exchange_rates_distinct CHECK (currency <> base_currency),
  CONSTRAINT exchange_rates_unique_per_day UNIQUE (currency, base_currency, rate_date)
);
-- "latest rate on or before D" is an index-only backward scan
CREATE INDEX exchange_rates_lookup_idx
  ON exchange_rates (currency, base_currency, rate_date DESC) INCLUDE (rate);

CREATE MATERIALIZED VIEW trial_balance_mv AS
SELECT a.id        AS account_id,
       a.code,
       a.name,
       a.type,
       a.currency,
       COALESCE(SUM(l.amount)      FILTER (WHERE l.direction = 'D'), 0)::numeric(20, 4) AS debit_total,
       COALESCE(SUM(l.amount)      FILTER (WHERE l.direction = 'C'), 0)::numeric(20, 4) AS credit_total,
       COALESCE(SUM(l.base_amount) FILTER (WHERE l.direction = 'D'), 0)::numeric(20, 4) AS base_debit_total,
       COALESCE(SUM(l.base_amount) FILTER (WHERE l.direction = 'C'), 0)::numeric(20, 4) AS base_credit_total
  FROM accounts a
  LEFT JOIN journal_lines l ON l.account_id = a.id
 GROUP BY a.id;
-- required for REFRESH MATERIALIZED VIEW CONCURRENTLY (readers are never blocked)
CREATE UNIQUE INDEX trial_balance_mv_account_idx ON trial_balance_mv (account_id);

CREATE TABLE report_refreshes (
  report       text        PRIMARY KEY,
  refreshed_at timestamptz NOT NULL,
  base_currency char(3)
);
INSERT INTO report_refreshes (report, refreshed_at) VALUES ('trial_balance', now());

-- Down Migration
DROP TABLE report_refreshes;
DROP MATERIALIZED VIEW trial_balance_mv;
DROP TABLE exchange_rates;
