import { parseTcmbXml, TcmbRateProvider } from '../../src/infrastructure/fx/tcmb-rate-provider';
import { isRetryable, KyselyUnitOfWork } from '../../src/infrastructure/db/unit-of-work';
import { loadConfig } from '../../src/config';

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<Tarih_Date Tarih="02.12.2026" Date="12/02/2026" Bulten_No="2026/230">
  <Currency CrossOrder="0" Kod="USD" CurrencyCode="USD">
    <Unit>1</Unit><Isim>ABD DOLARI</Isim><CurrencyName>US DOLLAR</CurrencyName>
    <ForexBuying>42.1234</ForexBuying><ForexSelling>42.2000</ForexSelling>
  </Currency>
  <Currency CrossOrder="9" Kod="JPY" CurrencyCode="JPY">
    <Unit>100</Unit><Isim>JAPON YENI</Isim><CurrencyName>JAPENESE YEN</CurrencyName>
    <ForexBuying>27.1234</ForexBuying><ForexSelling>27.2</ForexSelling>
  </Currency>
  <Currency CrossOrder="20" Kod="XDR" CurrencyCode="XDR">
    <Unit>1</Unit><Isim>SDR</Isim><CurrencyName>SDR</CurrencyName>
    <ForexBuying></ForexBuying><ForexSelling></ForexSelling>
  </Currency>
</Tarih_Date>`;

describe('TCMB bulletin parser', () => {
  it('extracts date and per-unit rates, skipping empty quotes', () => {
    const result = parseTcmbXml(SAMPLE);
    expect(result.date).toBe('2026-12-02');
    expect(result.baseCurrency).toBe('TRY');
    expect(result.quotes).toEqual([
      { currency: 'USD', rate: '42.12340000' },
      { currency: 'JPY', rate: '0.27123400' },
    ]);
  });

  it('rejects an unknown document', () => {
    expect(() => parseTcmbXml('<html></html>')).toThrow(/Unrecognised/);
  });

  it('provider surfaces HTTP failures', async () => {
    const provider = new TcmbRateProvider(
      'http://x',
      (async () => new Response('', { status: 503 })) as typeof fetch,
    );
    await expect(provider.fetchLatest()).rejects.toThrow(/503/);
  });

  it('provider parses a successful response', async () => {
    const provider = new TcmbRateProvider(
      'http://x',
      (async () => new Response(SAMPLE)) as typeof fetch,
    );
    await expect(provider.fetchLatest()).resolves.toMatchObject({ date: '2026-12-02' });
  });
});

describe('retry policy', () => {
  it('retries serialization failures, deadlocks and idempotency-key races only', () => {
    expect(isRetryable({ code: '40001' })).toBe(true);
    expect(isRetryable({ code: '40P01' })).toBe(true);
    expect(isRetryable({ code: '23505', constraint: 'idempotency_keys_pkey' })).toBe(true);
    expect(isRetryable({ code: '23505', constraint: 'accounts_code_unique' })).toBe(false);
    expect(isRetryable(new Error('boom'))).toBe(false);
  });

  it('retries with backoff up to the limit, then rethrows', async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    // a fake Kysely whose transaction always fails with a serialization error
    const db = {
      transaction: () => ({
        setIsolationLevel: () => ({
          execute: async () => {
            attempts++;
            throw Object.assign(new Error('could not serialize'), { code: '40001' });
          },
        }),
      }),
    };
    const uow = new KyselyUnitOfWork(db as never, {
      maxRetries: 3,
      sleep: async (ms) => void sleeps.push(ms),
    });
    await expect(uow.run(async () => 1)).rejects.toThrow('could not serialize');
    expect(attempts).toBe(4);
    expect(sleeps).toHaveLength(3);
  });
});

describe('config', () => {
  it('applies defaults', () => {
    const config = loadConfig({ DATABASE_URL: 'postgres://u:p@h:5432/d' });
    expect(config.PORT).toBe(3000);
    expect(config.BASE_CURRENCY).toBe('TRY');
  });

  it('fails fast on invalid values', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: 'postgres://h/d', BASE_CURRENCY: 'lira' })).toThrow(
      /BASE_CURRENCY/,
    );
  });
});
