import { Account, AccountType, Direction } from '../domain/account';
import { PersistedJournalEntry, JournalEntryDraft } from '../domain/journal-entry';
import { Amount, FxRate } from '../domain/money';

export interface NewAccount {
  code: string;
  name: string;
  type: AccountType;
  currency: string;
  parentId: string | null;
  noOverdraft: boolean;
}

export interface AccountPatch {
  name?: string;
  isActive?: boolean;
  noOverdraft?: boolean;
}

export interface AccountRepository {
  insert(account: NewAccount): Promise<Account>;
  findById(id: string): Promise<Account | null>;
  findByIds(ids: string[]): Promise<Account[]>;
  list(): Promise<Account[]>;
  /** Optimistic locking: returns null when `expectedVersion` is stale. */
  updateIfVersion(
    id: string,
    expectedVersion: number,
    patch: AccountPatch,
  ): Promise<Account | null>;
  /** Balance on the account's normal side, in the account's own currency. */
  balanceOf(account: Account): Promise<Amount>;
}

export interface EntryRepository {
  insert(draft: JournalEntryDraft): Promise<PersistedJournalEntry>;
  findById(id: string): Promise<PersistedJournalEntry | null>;
}

export interface RateRepository {
  /** Latest rate dated on or before `onDate`. */
  findRate(currency: string, baseCurrency: string, onDate: string): Promise<FxRate | null>;
  upsert(rate: StoredRate): Promise<void>;
  list(currency?: string, limit?: number): Promise<StoredRate[]>;
}

export interface StoredRate {
  currency: string;
  baseCurrency: string;
  rateDate: string;
  rate: string;
  source: string;
}

export interface IdempotencyRepository {
  find(key: string): Promise<{ requestHash: string; entryId: string } | null>;
  save(key: string, requestHash: string, entryId: string): Promise<void>;
}

export interface LedgerTx {
  accounts: AccountRepository;
  entries: EntryRepository;
  rates: RateRepository;
  idempotency: IdempotencyRepository;
}

/** Runs `work` in one SERIALIZABLE transaction and transparently retries serialization failures. */
export interface UnitOfWork {
  run<T>(work: (tx: LedgerTx) => Promise<T>): Promise<T>;
}

export interface StatementRow {
  lineId: string;
  entryId: string;
  entryNumber: number;
  postedAt: Date;
  description: string;
  direction: Direction;
  amount: string;
  runningBalance: string;
}

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  currency: string;
  debitTotal: string;
  creditTotal: string;
  baseDebitTotal: string;
  baseCreditTotal: string;
}

export interface TrialBalanceSnapshot {
  rows: TrialBalanceRow[];
  refreshedAt: Date | null;
}

/** Read side (queries that need SQL features such as window functions and materialized views). */
export interface LedgerQueries {
  statement(account: Account, range: { from?: Date; to?: Date }): Promise<StatementRow[]>;
  trialBalance(live: boolean): Promise<TrialBalanceSnapshot>;
  refreshTrialBalance(): Promise<Date>;
}

export interface RateQuote {
  currency: string;
  /** Units of base currency per 1 unit of `currency`. */
  rate: string;
}

export interface RateProvider {
  readonly name: string;
  fetchLatest(): Promise<{ date: string; baseCurrency: string; quotes: RateQuote[] }>;
}
