/**
 * Seeds a demo company through the public HTTP API, so it doubles as a usage example.
 * Usage: API_URL=http://localhost:3000 npm run seed
 */
const API = process.env.API_URL ?? 'http://localhost:3000';

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await response.json()) as T;
  if (!response.ok)
    throw new Error(`${method} ${path} -> ${response.status} ${JSON.stringify(json)}`);
  return json;
}

export interface DemoAccounts {
  [code: string]: string;
}

export async function seedDemo(): Promise<DemoAccounts> {
  const defs = [
    ['1000', 'Cash', 'asset', 'TRY', true],
    ['1010', 'Bank - Is Bankasi', 'asset', 'TRY', true],
    ['1020', 'Bank - USD account', 'asset', 'USD', false],
    ['1200', 'Trade receivables', 'asset', 'TRY', false],
    ['2000', 'Trade payables', 'liability', 'TRY', false],
    ['3000', 'Owner equity', 'equity', 'TRY', false],
    ['4000', 'Sales revenue', 'revenue', 'TRY', false],
    ['5000', 'Rent expense', 'expense', 'TRY', false],
    ['5100', 'Salaries expense', 'expense', 'TRY', false],
  ] as const;
  const ids: DemoAccounts = {};
  for (const [code, name, type, currency, noOverdraft] of defs) {
    const created = await call<{ id: string }>('POST', '/accounts', {
      code,
      name,
      type,
      currency,
      noOverdraft,
    });
    ids[code] = created.id;
  }
  const id = (code: string) => ids[code] as string;
  await call('POST', '/exchange-rates', {
    currency: 'USD',
    rateDate: '2026-11-01',
    rate: '41.2500',
  });
  await call('POST', '/exchange-rates', {
    currency: 'USD',
    rateDate: '2026-11-20',
    rate: '42.1000',
  });

  const entry = (
    description: string,
    postedAt: string,
    lines: [string, 'D' | 'C', string][],
    key?: string,
  ) =>
    call<{ id: string }>(
      'POST',
      '/journal-entries',
      {
        description,
        postedAt,
        lines: lines.map(([a, direction, amount]) => ({ accountId: id(a), direction, amount })),
      },
      key ? { 'Idempotency-Key': key } : {},
    );

  await entry(
    'Initial capital injection',
    '2026-11-01T09:00:00Z',
    [
      ['1010', 'D', '250000'],
      ['3000', 'C', '250000'],
    ],
    'seed-capital',
  );
  await entry('Invoice #1001 - Acme Ltd', '2026-11-03T10:00:00Z', [
    ['1200', 'D', '48000'],
    ['4000', 'C', '48000'],
  ]);
  await entry('Cash sale', '2026-11-04T12:30:00Z', [
    ['1000', 'D', '3200.50'],
    ['4000', 'C', '3200.50'],
  ]);
  await entry('Office rent - November', '2026-11-05T09:00:00Z', [
    ['5000', 'D', '18000'],
    ['1010', 'C', '18000'],
  ]);
  await entry('Acme payment received', '2026-11-12T14:00:00Z', [
    ['1010', 'D', '30000'],
    ['1200', 'C', '30000'],
  ]);
  await entry('Salaries - November', '2026-11-28T09:00:00Z', [
    ['5100', 'D', '95000'],
    ['1010', 'C', '95000'],
  ]);
  await entry('Export sale (USD 1,500 @ 42.10)', '2026-11-21T11:00:00Z', [
    ['1020', 'D', '1500'],
    ['4000', 'C', '63150'],
  ]);
  const wrong = await entry('Rent paid from the wrong account', '2026-11-29T10:00:00Z', [
    ['5000', 'D', '500'],
    ['1000', 'C', '500'],
  ]);
  await call('POST', `/journal-entries/${wrong.id}/reverse`, { reason: 'wrong account' });
  await entry('Rent paid from bank (correct)', '2026-11-29T10:05:00Z', [
    ['5000', 'D', '500'],
    ['1010', 'C', '500'],
  ]);
  await call('POST', '/reports/trial-balance/refresh');
  return ids;
}

if (require.main === module) {
  seedDemo()
    .then((ids) => console.log('Seeded demo accounts:', ids))
    .catch((e: unknown) => {
      console.error(e);
      process.exit(1);
    });
}
