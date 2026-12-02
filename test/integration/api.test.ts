import request from 'supertest';
import { RateProvider } from '../../src/application/ports';
import { startTestEnv, TestEnv } from '../support/env';

const fakeProvider: RateProvider = {
  name: 'fake-tcmb',
  fetchLatest: async () => ({
    date: '2026-12-02',
    baseCurrency: 'TRY',
    quotes: [
      { currency: 'USD', rate: '42.00000000' },
      { currency: 'EUR', rate: '45.50000000' },
    ],
  }),
};

describe('Ledger HTTP API', () => {
  let env: TestEnv;
  let http: ReturnType<typeof request>;
  const server = () => env.app.getHttpServer();

  beforeAll(async () => {
    env = await startTestEnv({}, fakeProvider);
    http = request(server());
  });
  afterAll(() => env.stop());

  const createAccount = async (body: Record<string, unknown>) => {
    const res = await request(server()).post('/accounts').send(body).expect(201);
    return res.body as { id: string; version: number; code: string };
  };
  const post = (body: object, key?: string) => {
    const req = request(server()).post('/journal-entries');
    if (key) req.set('Idempotency-Key', key);
    return req.send(body);
  };
  const entry = (description: string, lines: [string, 'D' | 'C', string][]) => ({
    description,
    lines: lines.map(([accountId, direction, amount]) => ({ accountId, direction, amount })),
  });

  let cash: string, bank: string, revenue: string, usdCash: string, receivable: string;

  it('creates the chart of accounts and rejects duplicates / bad input', async () => {
    cash = (
      await createAccount({
        code: '1000',
        name: 'Cash',
        type: 'asset',
        currency: 'TRY',
        noOverdraft: true,
      })
    ).id;
    bank = (await createAccount({ code: '1010', name: 'Bank', type: 'asset', currency: 'TRY' })).id;
    revenue = (
      await createAccount({ code: '4000', name: 'Sales', type: 'revenue', currency: 'TRY' })
    ).id;
    receivable = (
      await createAccount({ code: '1200', name: 'Receivables', type: 'asset', currency: 'TRY' })
    ).id;
    usdCash = (
      await createAccount({ code: '1001', name: 'USD cash', type: 'asset', currency: 'USD' })
    ).id;

    const dup = await request(server())
      .post('/accounts')
      .send({ code: '1000', name: 'x', type: 'asset', currency: 'TRY' });
    expect(dup.status).toBe(409);
    const bad = await request(server())
      .post('/accounts')
      .send({ code: '!!', name: '', type: 'nope', currency: 'tl' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION');
    const list = await request(server()).get('/accounts').expect(200);
    expect(list.body.map((a: { code: string }) => a.code)).toEqual([
      '1000',
      '1001',
      '1010',
      '1200',
      '4000',
    ]);
  });

  it('posts a balanced entry and exposes the balance', async () => {
    const res = await post(
      entry('Cash sale', [
        [cash, 'D', '1000'],
        [revenue, 'C', '1000'],
      ]),
    ).expect(201);
    expect(res.body.lines).toHaveLength(2);
    expect(res.body.entryNumber).toBeGreaterThan(0);
    const bal = await request(server()).get(`/accounts/${cash}/balance`).expect(200);
    expect(bal.body).toMatchObject({ balance: '1000.0000', currency: 'TRY', normalSide: 'D' });
    const rev = await request(server()).get(`/accounts/${revenue}/balance`).expect(200);
    expect(rev.body.balance).toBe('1000.0000'); // credit-normal accounts grow with credits
  });

  it('rejects unbalanced entries with 422 before touching the database', async () => {
    const res = await post(
      entry('Broken', [
        [cash, 'D', '10'],
        [revenue, 'C', '9'],
      ]),
    ).expect(422);
    expect(res.body.error.code).toBe('UNBALANCED_ENTRY');
    expect(res.body.error.details).toMatchObject({ debit: '10.0000', credit: '9.0000' });
  });

  it('validates payloads and ids', async () => {
    await post({ description: 'x', lines: [] }).expect(400);
    await post(
      entry('x', [
        [cash, 'D', '1.12345'],
        [revenue, 'C', '1.12345'],
      ]),
    ).expect(400);
    await request(server()).get('/accounts/not-a-uuid').expect(400);
    await request(server()).get('/accounts/00000000-0000-4000-8000-000000000000').expect(404);
    await post(
      entry('x', [
        ['00000000-0000-4000-8000-000000000000', 'D', '1'],
        [revenue, 'C', '1'],
      ]),
    ).expect(404);
  });

  it('guards no-overdraft accounts', async () => {
    const res = await post(
      entry('Too much', [
        [bank, 'D', '5000'],
        [cash, 'C', '5000'],
      ]),
    ).expect(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    await post(
      entry('Deposit', [
        [bank, 'D', '400'],
        [cash, 'C', '400'],
      ]),
    ).expect(201);
    const bal = await request(server()).get(`/accounts/${cash}/balance`).expect(200);
    expect(bal.body.balance).toBe('600.0000');
  });

  describe('idempotency', () => {
    const body = () =>
      entry('Invoice 42 payment', [
        [receivable, 'D', '250'],
        [revenue, 'C', '250'],
      ]);

    it('replays the original entry for a repeated key', async () => {
      const first = await post(body(), 'key-1').expect(201);
      const second = await post(body(), 'key-1').expect(201);
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body.id).toBe(first.body.id);
      const bal = await request(server()).get(`/accounts/${receivable}/balance`).expect(200);
      expect(bal.body.balance).toBe('250.0000'); // posted once
    });

    it('rejects the same key with a different body', async () => {
      const res = await post(
        entry('Different', [
          [receivable, 'D', '1'],
          [revenue, 'C', '1'],
        ]),
        'key-1',
      ).expect(422);
      expect(res.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    });
  });

  describe('immutability and reversal', () => {
    it('reverses an entry with a mirror entry and blocks a second reversal', async () => {
      const original = await post(
        entry('Wrong account', [
          [bank, 'D', '75'],
          [revenue, 'C', '75'],
        ]),
      ).expect(201);
      const before = (await request(server()).get(`/accounts/${bank}/balance`)).body.balance;
      const rev = await request(server())
        .post(`/journal-entries/${original.body.id}/reverse`)
        .send({ reason: 'typo' })
        .expect(201);
      expect(rev.body.reversesEntryId).toBe(original.body.id);
      expect(rev.body.description).toContain('typo');
      expect(rev.body.lines.map((l: { direction: string }) => l.direction)).toEqual(['C', 'D']);
      const after = (await request(server()).get(`/accounts/${bank}/balance`)).body.balance;
      expect(Number(before) - Number(after)).toBe(75);

      const again = await request(server())
        .post(`/journal-entries/${original.body.id}/reverse`)
        .send({})
        .expect(409);
      expect(again.body.error.code).toBe('ALREADY_REVERSED');
      await request(server()).post(`/journal-entries/${rev.body.id}/reverse`).send({}).expect(400);
      // the original is untouched
      const fetched = await request(server())
        .get(`/journal-entries/${original.body.id}`)
        .expect(200);
      expect(fetched.body.lines).toHaveLength(2);
    });

    it('can reverse even if it would overdraw (corrections are always possible)', async () => {
      const dep = await post(
        entry('Deposit', [
          [cash, 'D', '50'],
          [revenue, 'C', '50'],
        ]),
      ).expect(201);
      const bal = (await request(server()).get(`/accounts/${cash}/balance`)).body.balance;
      await post(
        entry('Spend all', [
          [bank, 'D', bal],
          [cash, 'C', bal],
        ]),
      ).expect(201);
      await request(server()).post(`/journal-entries/${dep.body.id}/reverse`).send({}).expect(201);
    });
  });

  describe('multi-currency', () => {
    it('fails when no rate exists', async () => {
      const res = await post(
        entry('USD sale', [
          [usdCash, 'D', '100'],
          [revenue, 'C', '4200'],
        ]),
      ).expect(422);
      expect(res.body.error.code).toBe('RATE_NOT_FOUND');
    });

    it('imports TCMB rates and uses them to balance in base currency', async () => {
      const imported = await request(server()).post('/exchange-rates/import/tcmb').expect(200);
      expect(imported.body).toEqual({ date: '2026-12-02', imported: 2, source: 'fake-tcmb' });
      const res = await post({
        description: 'USD sale',
        postedAt: '2026-12-02T10:00:00Z',
        lines: [
          { accountId: usdCash, direction: 'D', amount: '100' },
          { accountId: revenue, direction: 'C', amount: '4200' },
        ],
      }).expect(201);
      expect(res.body.lines[0]).toMatchObject({
        currency: 'USD',
        baseAmount: '4200.0000',
        fxRate: '42.00000000',
      });
      const bal = await request(server()).get(`/accounts/${usdCash}/balance`).expect(200);
      expect(bal.body).toMatchObject({ balance: '100.0000', currency: 'USD' });
    });

    it('uses the latest rate on or before the posting date and accepts manual rates', async () => {
      await request(server())
        .post('/exchange-rates')
        .send({ currency: 'USD', rateDate: '2026-12-05', rate: '43' })
        .expect(201);
      const later = await post({
        description: 'Later sale',
        postedAt: '2026-12-06T10:00:00Z',
        lines: [
          { accountId: usdCash, direction: 'D', amount: '10' },
          { accountId: revenue, direction: 'C', amount: '430' },
        ],
      }).expect(201);
      expect(later.body.lines[0].fxRate).toBe('43.00000000');
      const rates = await request(server()).get('/exchange-rates?currency=USD').expect(200);
      expect(rates.body.map((r: { rateDate: string }) => r.rateDate)).toEqual([
        '2026-12-05',
        '2026-12-02',
      ]);
    });
  });

  describe('optimistic locking', () => {
    it('rejects an update made with a stale version', async () => {
      const acc = await createAccount({
        code: '5000',
        name: 'Rent',
        type: 'expense',
        currency: 'TRY',
      });
      const first = await request(server())
        .patch(`/accounts/${acc.id}`)
        .send({ version: 1, name: 'Office rent' })
        .expect(200);
      expect(first.body).toMatchObject({ version: 2, name: 'Office rent' });
      const stale = await request(server())
        .patch(`/accounts/${acc.id}`)
        .send({ version: 1, name: 'Other' })
        .expect(409);
      expect(stale.body.error).toMatchObject({ code: 'CONFLICT', details: { currentVersion: 2 } });
      await request(server()).patch(`/accounts/${acc.id}`).send({ version: 2 }).expect(400);
    });

    it('does not allow posting to deactivated accounts', async () => {
      const acc = await createAccount({
        code: '5100',
        name: 'Old',
        type: 'expense',
        currency: 'TRY',
      });
      await request(server())
        .patch(`/accounts/${acc.id}`)
        .send({ version: 1, isActive: false })
        .expect(200);
      const res = await post(
        entry('x', [
          [acc.id, 'D', '1'],
          [revenue, 'C', '1'],
        ]),
      ).expect(422);
      expect(res.body.error.code).toBe('ACCOUNT_INACTIVE');
    });
  });

  describe('statement (window function)', () => {
    it('returns a running balance and honours the date filter with the correct opening balance', async () => {
      const acc = await createAccount({
        code: '1900',
        name: 'Stmt',
        type: 'asset',
        currency: 'TRY',
      });
      const day = (d: string) => `2026-03-${d}T12:00:00Z`;
      const mk = (d: string, dir: 'D' | 'C', amt: string) =>
        post({
          description: `m${d}`,
          postedAt: day(d),
          lines: [
            { accountId: acc.id, direction: dir, amount: amt },
            { accountId: revenue, direction: dir === 'D' ? 'C' : 'D', amount: amt },
          ],
        }).expect(201);
      await mk('01', 'D', '100');
      await mk('02', 'D', '50');
      await mk('03', 'C', '30');
      await mk('04', 'D', '5');

      const all = await request(server()).get(`/accounts/${acc.id}/statement`).expect(200);
      expect(all.body.lines.map((l: { runningBalance: string }) => l.runningBalance)).toEqual([
        '100.0000',
        '150.0000',
        '120.0000',
        '125.0000',
      ]);
      const part = await request(server())
        .get(`/accounts/${acc.id}/statement?from=2026-03-03&to=2026-03-04T23:59:59Z`)
        .expect(200);
      expect(part.body.lines.map((l: { runningBalance: string }) => l.runningBalance)).toEqual([
        '120.0000',
        '125.0000',
      ]);
    });
  });

  describe('trial balance', () => {
    it('balances in base currency, live and from the materialized view', async () => {
      const live = await request(server()).get('/reports/trial-balance?live=true').expect(200);
      expect(live.body.source).toBe('live');
      expect(live.body.totals.balanced).toBe(true);
      expect(live.body.totals.baseDebit).toBe(live.body.totals.baseCredit);

      const stale = await request(server()).get('/reports/trial-balance').expect(200);
      expect(stale.body.source).toBe('materialized');
      expect(stale.body.rows.every((r: { debitTotal: string }) => r.debitTotal === '0.0000')).toBe(
        true,
      ); // before first refresh

      const refreshed = await request(server()).post('/reports/trial-balance/refresh').expect(200);
      expect(refreshed.body.refreshedAt).toBeTruthy();
      const fresh = await request(server()).get('/reports/trial-balance').expect(200);
      expect(fresh.body.totals).toEqual(live.body.totals);
      expect(fresh.body.rows.find((r: { code: string }) => r.code === '1000')).toMatchObject({
        currency: 'TRY',
      });
    });
  });

  it('serves health and OpenAPI docs', async () => {
    await request(server()).get('/health').expect(200, { status: 'ok' });
    const docs = await request(server()).get('/docs-json').expect(200);
    expect(Object.keys(docs.body.paths)).toEqual(
      expect.arrayContaining(['/journal-entries', '/accounts/{id}/statement']),
    );
    void http;
  });
});
