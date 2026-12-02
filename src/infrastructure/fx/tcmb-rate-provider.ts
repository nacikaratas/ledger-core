import { XMLParser } from 'fast-xml-parser';
import { RateProvider } from '../../application/ports';
import { DomainError } from '../../domain/errors';
import { FxRate } from '../../domain/money';

interface TcmbCurrency {
  '@_CurrencyCode': string;
  Unit: number | string;
  ForexBuying: number | string | '';
}

/** Parses the daily bulletin published by the Central Bank of the Republic of Türkiye. */
export function parseTcmbXml(xml: string): Awaited<ReturnType<RateProvider['fetchLatest']>> {
  const parser = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false, // keep "32.1234" as text, never as a float
    parseAttributeValue: false,
  });
  const doc = parser.parse(xml) as {
    Tarih_Date?: { '@_Date'?: string; Currency?: TcmbCurrency | TcmbCurrency[] };
  };
  const root = doc.Tarih_Date;
  const rawDate = root?.['@_Date'];
  const dateMatch = rawDate ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(rawDate) : null;
  if (!root || !dateMatch) throw new DomainError('VALIDATION', 'Unrecognised TCMB bulletin format');
  const [, month, day, year] = dateMatch;

  const currencies = ([] as TcmbCurrency[]).concat(root.Currency ?? []);
  const quotes = currencies
    .filter((c) => String(c.ForexBuying ?? '').trim() !== '')
    .map((c) => ({
      currency: c['@_CurrencyCode'],
      rate: FxRate.parse(String(c.ForexBuying))
        .dividedBy(BigInt(String(c.Unit)))
        .toString(),
    }));
  return { date: `${year}-${month}-${day}`, baseCurrency: 'TRY', quotes };
}

export class TcmbRateProvider implements RateProvider {
  readonly name = 'tcmb';

  constructor(
    private readonly url: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async fetchLatest() {
    const response = await this.fetchFn(this.url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`TCMB responded with HTTP ${response.status}`);
    return parseTcmbXml(await response.text());
  }
}
