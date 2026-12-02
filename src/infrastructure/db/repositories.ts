import { Kysely, Selectable, sql } from 'kysely';
import {
  AccountPatch,
  AccountRepository,
  EntryRepository,
  IdempotencyRepository,
  NewAccount,
  RateRepository,
  StoredRate,
} from '../../application/ports';
import { Account, AccountType, normalSide } from '../../domain/account';
import { JournalEntryDraft, JournalLine, PersistedJournalEntry } from '../../domain/journal-entry';
import { Amount, FxRate } from '../../domain/money';
import { AccountsTable, Database } from './schema';

function toAccount(row: Selectable<AccountsTable>): Account {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type as AccountType,
    currency: row.currency,
    parentId: row.parent_id,
    noOverdraft: row.no_overdraft,
    isActive: row.is_active,
    version: row.version,
    createdAt: row.created_at,
  };
}

export class KyselyAccountRepository implements AccountRepository {
  constructor(private readonly db: Kysely<Database>) {}

  async insert(account: NewAccount): Promise<Account> {
    const row = await this.db
      .insertInto('accounts')
      .values({
        code: account.code,
        name: account.name,
        type: account.type,
        currency: account.currency,
        parent_id: account.parentId,
        no_overdraft: account.noOverdraft,
        is_active: true,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toAccount(row);
  }

  async findById(id: string): Promise<Account | null> {
    const row = await this.db
      .selectFrom('accounts')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? toAccount(row) : null;
  }

  async findByIds(ids: string[]): Promise<Account[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.selectFrom('accounts').selectAll().where('id', 'in', ids).execute();
    return rows.map(toAccount);
  }

  async list(): Promise<Account[]> {
    const rows = await this.db.selectFrom('accounts').selectAll().orderBy('code').execute();
    return rows.map(toAccount);
  }

  async updateIfVersion(
    id: string,
    expectedVersion: number,
    patch: AccountPatch,
  ): Promise<Account | null> {
    const row = await this.db
      .updateTable('accounts')
      .set({
        ...(patch.name !== undefined && { name: patch.name.trim() }),
        ...(patch.isActive !== undefined && { is_active: patch.isActive }),
        ...(patch.noOverdraft !== undefined && { no_overdraft: patch.noOverdraft }),
        version: sql<number>`version + 1`,
      })
      .where('id', '=', id)
      .where('version', '=', expectedVersion)
      .returningAll()
      .executeTakeFirst();
    return row ? toAccount(row) : null;
  }

  async balanceOf(account: Account): Promise<Amount> {
    const normal = normalSide(account.type);
    const { rows } = await sql<{ balance: string }>`
      SELECT COALESCE(SUM(CASE WHEN direction = ${normal} THEN amount ELSE -amount END), 0) AS balance
        FROM journal_lines
       WHERE account_id = ${account.id}`.execute(this.db);
    return Amount.parse(rows[0]?.balance ?? '0');
  }
}

export class KyselyEntryRepository implements EntryRepository {
  constructor(private readonly db: Kysely<Database>) {}

  async insert(draft: JournalEntryDraft): Promise<PersistedJournalEntry> {
    const entry = await this.db
      .insertInto('journal_entries')
      .values({
        description: draft.description,
        posted_at: draft.postedAt,
        base_currency: draft.baseCurrency,
        reverses_entry_id: draft.reversesEntryId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.db
      .insertInto('journal_lines')
      .values(
        draft.lines.map((line) => ({
          entry_id: entry.id,
          account_id: line.accountId,
          currency: line.currency,
          direction: line.direction,
          amount: line.amount.toString(),
          fx_rate: line.fxRate.toString(),
          base_amount: line.baseAmount.toString(),
        })),
      )
      .execute();

    return {
      ...draft,
      id: entry.id,
      entryNumber: Number(entry.entry_number),
      createdAt: entry.created_at,
    };
  }

  async findById(id: string): Promise<PersistedJournalEntry | null> {
    const entry = await this.db
      .selectFrom('journal_entries')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!entry) return null;
    const lines = await this.db
      .selectFrom('journal_lines')
      .selectAll()
      .where('entry_id', '=', id)
      .orderBy('id')
      .execute();
    return {
      id: entry.id,
      entryNumber: Number(entry.entry_number),
      description: entry.description,
      postedAt: entry.posted_at,
      baseCurrency: entry.base_currency,
      reversesEntryId: entry.reverses_entry_id,
      createdAt: entry.created_at,
      lines: lines.map((line): JournalLine => ({
        accountId: line.account_id,
        direction: line.direction as 'D' | 'C',
        amount: Amount.parse(line.amount),
        currency: line.currency,
        fxRate: FxRate.parse(line.fx_rate),
        baseAmount: Amount.parse(line.base_amount),
      })),
    };
  }
}

export class KyselyRateRepository implements RateRepository {
  constructor(private readonly db: Kysely<Database>) {}

  async findRate(currency: string, baseCurrency: string, onDate: string): Promise<FxRate | null> {
    const row = await this.db
      .selectFrom('exchange_rates')
      .select('rate')
      .where('currency', '=', currency)
      .where('base_currency', '=', baseCurrency)
      .where('rate_date', '<=', onDate)
      .orderBy('rate_date', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row ? FxRate.parse(row.rate) : null;
  }

  async upsert(rate: StoredRate): Promise<void> {
    await this.db
      .insertInto('exchange_rates')
      .values({
        currency: rate.currency,
        base_currency: rate.baseCurrency,
        rate_date: rate.rateDate,
        rate: rate.rate,
        source: rate.source,
      })
      .onConflict((oc) =>
        oc.columns(['currency', 'base_currency', 'rate_date']).doUpdateSet({
          rate: rate.rate,
          source: rate.source,
        }),
      )
      .execute();
  }

  async list(currency?: string, limit = 200): Promise<StoredRate[]> {
    let query = this.db.selectFrom('exchange_rates').selectAll();
    if (currency) query = query.where('currency', '=', currency);
    const rows = await query
      .orderBy('rate_date', 'desc')
      .orderBy('currency')
      .limit(limit)
      .execute();
    return rows.map((row) => ({
      currency: row.currency,
      baseCurrency: row.base_currency,
      rateDate: row.rate_date,
      rate: row.rate,
      source: row.source,
    }));
  }
}

export class KyselyIdempotencyRepository implements IdempotencyRepository {
  constructor(private readonly db: Kysely<Database>) {}

  async find(key: string) {
    const row = await this.db
      .selectFrom('idempotency_keys')
      .select(['request_hash', 'entry_id'])
      .where('key', '=', key)
      .executeTakeFirst();
    return row ? { requestHash: row.request_hash, entryId: row.entry_id } : null;
  }

  async save(key: string, requestHash: string, entryId: string): Promise<void> {
    await this.db
      .insertInto('idempotency_keys')
      .values({ key, request_hash: requestHash, entry_id: entryId })
      .execute();
  }
}
