import { ColumnType, Generated } from 'kysely';

type Numeric = ColumnType<string, string | number, string | number>;
type Timestamp = ColumnType<Date, Date | string | undefined, never>;

export interface AccountsTable {
  id: Generated<string>;
  code: string;
  name: string;
  type: string;
  currency: string;
  parent_id: string | null;
  no_overdraft: boolean;
  is_active: boolean;
  version: Generated<number>;
  created_at: Timestamp;
}

export interface JournalEntriesTable {
  id: Generated<string>;
  entry_number: ColumnType<string, never, never>;
  description: string;
  posted_at: Date;
  base_currency: string;
  reverses_entry_id: string | null;
  created_at: Timestamp;
}

export interface JournalLinesTable {
  id: ColumnType<string, never, never>;
  entry_id: string;
  account_id: string;
  currency: string;
  direction: string;
  amount: Numeric;
  fx_rate: Numeric;
  base_amount: Numeric;
}

export interface ExchangeRatesTable {
  id: ColumnType<string, never, never>;
  currency: string;
  base_currency: string;
  rate_date: ColumnType<string, string, string>;
  rate: Numeric;
  source: string;
  created_at: Timestamp;
}

export interface IdempotencyKeysTable {
  key: string;
  request_hash: string;
  entry_id: string;
  created_at: Timestamp;
}

export interface ReportRefreshesTable {
  report: string;
  refreshed_at: Date;
}

export interface Database {
  accounts: AccountsTable;
  journal_entries: JournalEntriesTable;
  journal_lines: JournalLinesTable;
  exchange_rates: ExchangeRatesTable;
  idempotency_keys: IdempotencyKeysTable;
  report_refreshes: ReportRefreshesTable;
}
