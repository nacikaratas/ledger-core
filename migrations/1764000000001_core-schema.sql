-- Up Migration
CREATE TABLE accounts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text        NOT NULL,
  name          text        NOT NULL,
  type          text        NOT NULL,
  currency      char(3)     NOT NULL,
  parent_id     uuid        REFERENCES accounts (id),
  no_overdraft  boolean     NOT NULL DEFAULT false,
  is_active     boolean     NOT NULL DEFAULT true,
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT accounts_code_unique UNIQUE (code),
  CONSTRAINT accounts_type_check CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  CONSTRAINT accounts_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT accounts_code_format CHECK (code ~ '^[0-9A-Za-z.\-]{1,32}$'),
  CONSTRAINT accounts_name_not_blank CHECK (length(btrim(name)) > 0),
  -- target of the composite FK that pins a journal line's currency to its account's currency
  CONSTRAINT accounts_id_currency_unique UNIQUE (id, currency)
);
CREATE INDEX accounts_parent_idx ON accounts (parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE journal_entries (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_number      bigint      GENERATED ALWAYS AS IDENTITY,
  description       text        NOT NULL,
  posted_at         timestamptz NOT NULL DEFAULT now(),
  base_currency     char(3)     NOT NULL,
  reverses_entry_id uuid        REFERENCES journal_entries (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT journal_entries_number_unique UNIQUE (entry_number),
  -- an entry can be reversed at most once
  CONSTRAINT journal_entries_reverses_unique UNIQUE (reverses_entry_id),
  CONSTRAINT journal_entries_description_not_blank CHECK (length(btrim(description)) > 0)
);
CREATE INDEX journal_entries_posted_at_idx ON journal_entries (posted_at);

CREATE TABLE journal_lines (
  id          bigint         GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id    uuid           NOT NULL REFERENCES journal_entries (id),
  account_id  uuid           NOT NULL,
  currency    char(3)        NOT NULL,
  direction   char(1)        NOT NULL,
  amount      numeric(20, 4) NOT NULL,
  fx_rate     numeric(20, 8) NOT NULL DEFAULT 1,
  base_amount numeric(20, 4) NOT NULL,
  CONSTRAINT journal_lines_direction_check CHECK (direction IN ('D', 'C')),
  CONSTRAINT journal_lines_amount_positive CHECK (amount > 0),
  CONSTRAINT journal_lines_base_amount_positive CHECK (base_amount > 0),
  CONSTRAINT journal_lines_fx_rate_positive CHECK (fx_rate > 0),
  CONSTRAINT journal_lines_account_currency_fk
    FOREIGN KEY (account_id, currency) REFERENCES accounts (id, currency)
);
-- statement + balance queries: all lines of one account in insertion order
CREATE INDEX journal_lines_account_idx ON journal_lines (account_id, id) INCLUDE (direction, amount);
CREATE INDEX journal_lines_entry_idx ON journal_lines (entry_id);

CREATE TABLE idempotency_keys (
  key          text        PRIMARY KEY,
  request_hash text        NOT NULL,
  entry_id     uuid        NOT NULL REFERENCES journal_entries (id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE idempotency_keys;
DROP TABLE journal_lines;
DROP TABLE journal_entries;
DROP TABLE accounts;
