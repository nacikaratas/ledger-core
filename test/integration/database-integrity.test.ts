import { sql } from 'kysely';
import { startTestEnv, TestEnv } from '../support/env';

/** Proves the rules hold even when someone bypasses the application and talks to SQL directly. */
describe('database-level integrity', () => {
  let env: TestEnv;
  let cash: string;
  let revenue: string;
  let usdAccount: string;

  beforeAll(async () => {
    env = await startTestEnv();
    const insert = (code: string, type: string, currency: string) =>
      env.db
        .insertInto('accounts')
        .values({
          code,
          name: code,
          type,
          currency,
          parent_id: null,
          no_overdraft: false,
          is_active: true,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
        .then((r) => r.id);
    cash = await insert('1000', 'asset', 'TRY');
    revenue = await insert('4000', 'revenue', 'TRY');
    usdAccount = await insert('1100', 'asset', 'USD');
  });
  afterAll(() => env.stop());

  const newEntry = (trx: typeof env.db) =>
    trx
      .insertInto('journal_entries')
      .values({
        description: 'raw',
        posted_at: new Date(),
        base_currency: 'TRY',
        reverses_entry_id: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
      .then((r) => r.id);

  const line = (
    entryId: string,
    accountId: string,
    direction: 'D' | 'C',
    amount: string,
    currency = 'TRY',
  ) => ({
    entry_id: entryId,
    account_id: accountId,
    currency,
    direction,
    amount,
    fx_rate: '1',
    base_amount: amount,
  });

  it('commits a balanced entry', async () => {
    await env.db.transaction().execute(async (trx) => {
      const id = await newEntry(trx);
      await trx
        .insertInto('journal_lines')
        .values([line(id, cash, 'D', '10'), line(id, revenue, 'C', '10')])
        .execute();
    });
  });

  it('rejects an unbalanced entry at COMMIT (deferred constraint trigger)', async () => {
    await expect(
      env.db.transaction().execute(async (trx) => {
        const id = await newEntry(trx);
        await trx
          .insertInto('journal_lines')
          .values([line(id, cash, 'D', '10'), line(id, revenue, 'C', '9.9999')])
          .execute();
      }),
    ).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('unbalanced') });
  });

  it('allows lines to be inserted one at a time inside a transaction (deferred check)', async () => {
    await env.db.transaction().execute(async (trx) => {
      const id = await newEntry(trx);
      await trx
        .insertInto('journal_lines')
        .values(line(id, cash, 'D', '5'))
        .execute(); // momentarily unbalanced
      await trx
        .insertInto('journal_lines')
        .values(line(id, revenue, 'C', '5'))
        .execute();
    });
  });

  it('rejects an entry without lines', async () => {
    await expect(env.db.transaction().execute((trx) => newEntry(trx))).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('rejects a single-line entry', async () => {
    await expect(
      env.db.transaction().execute(async (trx) => {
        const id = await newEntry(trx);
        await trx
          .insertInto('journal_lines')
          .values(line(id, cash, 'D', '5'))
          .execute();
      }),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('forbids UPDATE, DELETE and TRUNCATE on posted records', async () => {
    await expect(sql`UPDATE journal_lines SET amount = 1`.execute(env.db)).rejects.toMatchObject({
      code: '23001',
    });
    await expect(sql`DELETE FROM journal_lines`.execute(env.db)).rejects.toMatchObject({
      code: '23001',
    });
    await expect(
      sql`UPDATE journal_entries SET description = 'x'`.execute(env.db),
    ).rejects.toMatchObject({ code: '23001' });
    await expect(sql`DELETE FROM journal_entries`.execute(env.db)).rejects.toMatchObject({
      code: '23001',
    });
    await expect(
      sql`TRUNCATE journal_lines, journal_entries CASCADE`.execute(env.db),
    ).rejects.toMatchObject({ code: '23001' });
  });

  it('pins a line currency to its account currency (composite FK)', async () => {
    await expect(
      env.db.transaction().execute(async (trx) => {
        const id = await newEntry(trx);
        await trx
          .insertInto('journal_lines')
          .values([line(id, usdAccount, 'D', '5', 'TRY'), line(id, revenue, 'C', '5')])
          .execute();
      }),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects non-positive amounts and unknown directions', async () => {
    const attempt = (direction: string, amount: string) =>
      env.db.transaction().execute(async (trx) => {
        const id = await newEntry(trx);
        await trx
          .insertInto('journal_lines')
          .values({ ...line(id, cash, 'D', amount), direction })
          .execute();
      });
    await expect(attempt('D', '0')).rejects.toMatchObject({ code: '23514' });
    await expect(attempt('D', '-5')).rejects.toMatchObject({ code: '23514' });
    await expect(attempt('X', '5')).rejects.toMatchObject({ code: '23514' });
  });

  it('stores money as NUMERIC(20,4): sub-unit digits are rounded by the column, never floated', async () => {
    const { rows } = await sql<{
      data_type: string;
      numeric_precision: number;
      numeric_scale: number;
    }>`
      SELECT data_type, numeric_precision, numeric_scale FROM information_schema.columns
       WHERE table_name = 'journal_lines' AND column_name = 'amount'`.execute(env.db);
    expect(rows[0]).toEqual({ data_type: 'numeric', numeric_precision: 20, numeric_scale: 4 });
  });

  it('keeps account codes unique and validates formats', async () => {
    await expect(
      env.db
        .insertInto('accounts')
        .values({
          code: '1000',
          name: 'dup',
          type: 'asset',
          currency: 'TRY',
          parent_id: null,
          no_overdraft: false,
          is_active: true,
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      env.db
        .insertInto('accounts')
        .values({
          code: '9',
          name: 'bad',
          type: 'bogus',
          currency: 'TRY',
          parent_id: null,
          no_overdraft: false,
          is_active: true,
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
