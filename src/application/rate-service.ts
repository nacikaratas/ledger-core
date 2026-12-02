import { assertCurrency } from '../domain/account';
import { DomainError } from '../domain/errors';
import { FxRate } from '../domain/money';
import { RateProvider, StoredRate, UnitOfWork } from './ports';

export class RateService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly provider: RateProvider,
    private readonly baseCurrency: string,
  ) {}

  async set(input: { currency: string; rateDate: string; rate: string }): Promise<StoredRate> {
    assertCurrency(input.currency);
    if (input.currency === this.baseCurrency) {
      throw new DomainError('VALIDATION', 'Cannot set a rate for the base currency itself');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.rateDate)) {
      throw new DomainError('VALIDATION', 'rateDate must be YYYY-MM-DD');
    }
    FxRate.parse(input.rate); // validates format and positivity
    const stored: StoredRate = {
      currency: input.currency,
      baseCurrency: this.baseCurrency,
      rateDate: input.rateDate,
      rate: input.rate,
      source: 'manual',
    };
    await this.uow.run((tx) => tx.rates.upsert(stored));
    return stored;
  }

  list(currency?: string): Promise<StoredRate[]> {
    return this.uow.run((tx) => tx.rates.list(currency));
  }

  async importLatest(): Promise<{ date: string; imported: number; source: string }> {
    const latest = await this.provider.fetchLatest();
    if (latest.baseCurrency !== this.baseCurrency) {
      throw new DomainError(
        'VALIDATION',
        `Provider quotes in ${latest.baseCurrency} but the ledger base currency is ${this.baseCurrency}`,
      );
    }
    await this.uow.run(async (tx) => {
      for (const quote of latest.quotes) {
        await tx.rates.upsert({
          currency: quote.currency,
          baseCurrency: latest.baseCurrency,
          rateDate: latest.date,
          rate: quote.rate,
          source: this.provider.name,
        });
      }
    });
    return { date: latest.date, imported: latest.quotes.length, source: this.provider.name };
  }
}
