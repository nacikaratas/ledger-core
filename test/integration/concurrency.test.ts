import { sql } from 'kysely';
import request from 'supertest';
import { startTestEnv, TestEnv } from '../support/env';

/**
 * The headline guarantee: under heavy concurrency the books stay correct.
 * SERIALIZABLE isolation + retry makes the "check balance, then post" rule race-free.
 */
describe('concurrency', () => {
  let env: TestEnv;
  let http: ReturnType<typeof request>;

  beforeAll(async () => {
    env = await startTestEnv({ SERIALIZABLE_MAX_RETRIES: '60', DB_POOL_SIZE: '20' });
    await env.app.listen(0);
    http = request(env.app.getHttpServer());
  });
  afterAll(() => env.stop());

  const account = async (code: string, noOverdraft = false) =>
    (
      await http
        .post('/accounts')
        .send({ code, name: code, type: 'asset', currency: 'TRY', noOverdraft })
        .expect(201)
    ).body.id as string;

  const transfer = (from: string, to: string, amount: string, key?: string) => {
    const req = http.post('/journal-entries');
    if (key) req.set('Idempotency-Key', key);
    return req.send({
      description: 'transfer',
      lines: [
        { accountId: to, direction: 'D', amount },
        { accountId: from, direction: 'C', amount },
      ],
    });
  };

  const balance = async (id: string) =>
    (await http.get(`/accounts/${id}/balance`)).body.balance as string;

  async function assertBooksBalance() {
    const { rows } = await sql<{ d: string; c: string; n: string }>`
      SELECT COALESCE(SUM(base_amount) FILTER (WHERE direction = 'D'), 0) AS d,
             COALESCE(SUM(base_amount) FILTER (WHERE direction = 'C'), 0) AS c,
             COUNT(DISTINCT entry_id) AS n
        FROM journal_lines`.execute(env.db);
    expect(rows[0]?.d).toBe(rows[0]?.c);
  }

  it('100 concurrent transfers from an account with funds for only 50 never overdraw it', async () => {
    const source = await account('SRC', true);
    const sink = await account('SNK');
    const funding = await account('EQT');
    await http
      .post('/journal-entries')
      .send({
        description: 'seed',
        lines: [
          { accountId: source, direction: 'D', amount: '500' },
          { accountId: funding, direction: 'C', amount: '500' },
        ],
      })
      .expect(201);

    const started = Date.now();
    const results = await Promise.all(
      Array.from({ length: 100 }, () => transfer(source, sink, '10')),
    );
    const elapsed = Date.now() - started;

    const statuses = results.map((r) => r.status);
    const ok = statuses.filter((s) => s === 201).length;
    const rejected = statuses.filter((s) => s === 422).length;
    console.log(
      `100 concurrent transfers: ${ok} posted, ${rejected} rejected (insufficient funds) in ${elapsed} ms`,
    );

    expect(statuses.filter((s) => s !== 201 && s !== 422)).toEqual([]); // no 5xx / retry exhaustion
    expect(ok).toBe(50);
    expect(rejected).toBe(50);
    expect(await balance(source)).toBe('0.0000');
    expect(await balance(sink)).toBe('500.0000');
    await assertBooksBalance();
  });

  it('100 concurrent random transfers between 5 accounts conserve money and keep the books balanced', async () => {
    const ids = await Promise.all(['A1', 'A2', 'A3', 'A4', 'A5'].map((c) => account(c)));
    const funding = await account('EQ2');
    for (const id of ids) {
      await http
        .post('/journal-entries')
        .send({
          description: 'seed',
          lines: [
            { accountId: id, direction: 'D', amount: '1000' },
            { accountId: funding, direction: 'C', amount: '1000' },
          ],
        })
        .expect(201);
    }

    const pairs = Array.from({ length: 100 }, (_, i) => {
      const from = ids[i % 5] as string;
      const to = ids[(i * 3 + 1) % 5 === i % 5 ? (i + 2) % 5 : (i * 3 + 1) % 5] as string;
      return { from, to, amount: ((i % 9) + 1).toString() };
    });
    const results = await Promise.all(pairs.map((p) => transfer(p.from, p.to, p.amount)));
    expect(results.every((r) => r.status === 201)).toBe(true);

    const expected = new Map(ids.map((id) => [id, 1000]));
    for (const p of pairs) {
      expected.set(p.from, (expected.get(p.from) as number) - Number(p.amount));
      expected.set(p.to, (expected.get(p.to) as number) + Number(p.amount));
    }
    for (const id of ids) expect(Number(await balance(id))).toBe(expected.get(id));
    const total = (await Promise.all(ids.map(balance))).reduce((s, b) => s + Number(b), 0);
    expect(total).toBe(5000);
    await assertBooksBalance();
  });

  it('25 parallel requests with the same Idempotency-Key create exactly one entry', async () => {
    const a = await account('IDA');
    const b = await account('IDB');
    const results = await Promise.all(
      Array.from({ length: 25 }, () => transfer(a, b, '7', 'same-key')),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await balance(b)).toBe('7.0000');
  });
});
