import { Amount } from '../domain/money';
import { LedgerQueries, TrialBalanceRow } from './ports';

export interface TrialBalanceReport {
  source: 'materialized' | 'live';
  refreshedAt: Date | null;
  baseCurrency: string;
  rows: (TrialBalanceRow & { balance: string })[];
  totals: { baseDebit: string; baseCredit: string; balanced: boolean };
}

export class ReportService {
  constructor(
    private readonly queries: LedgerQueries,
    private readonly baseCurrency: string,
  ) {}

  async trialBalance(live: boolean): Promise<TrialBalanceReport> {
    const snapshot = await this.queries.trialBalance(live);
    let debit = Amount.zero();
    let credit = Amount.zero();
    const rows = snapshot.rows.map((row) => {
      debit = debit.add(Amount.parse(row.baseDebitTotal));
      credit = credit.add(Amount.parse(row.baseCreditTotal));
      const net = Amount.parse(row.debitTotal).subtract(Amount.parse(row.creditTotal));
      return { ...row, balance: net.toString() };
    });
    return {
      source: live ? 'live' : 'materialized',
      refreshedAt: snapshot.refreshedAt,
      baseCurrency: this.baseCurrency,
      rows,
      totals: {
        baseDebit: debit.toString(),
        baseCredit: credit.toString(),
        balanced: debit.equals(credit),
      },
    };
  }

  refreshTrialBalance(): Promise<Date> {
    return this.queries.refreshTrialBalance();
  }
}
