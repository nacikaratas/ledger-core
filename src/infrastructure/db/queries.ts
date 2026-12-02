import { Kysely, sql } from 'kysely';
import {
  LedgerQueries,
  StatementRow,
  TrialBalanceRow,
  TrialBalanceSnapshot,
} from '../../application/ports';
import { Account, normalSide } from '../../domain/account';
import { Database } from './schema';

interface TrialBalanceDbRow {
  account_id: string;
  code: string;
  name: string;
  type: string;
  currency: string;
  debit_total: string;
  credit_total: string;
  base_debit_total: string;
  base_credit_total: string;
}

const toTrialBalanceRow = (r: TrialBalanceDbRow): TrialBalanceRow => ({
  accountId: r.account_id,
  code: r.code,
  name: r.name,
  type: r.type as TrialBalanceRow['type'],
  currency: r.currency,
  debitTotal: r.debit_total,
  creditTotal: r.credit_total,
  baseDebitTotal: r.base_debit_total,
  baseCreditTotal: r.base_credit_total,
});

export class KyselyLedgerQueries implements LedgerQueries {
  constructor(private readonly db: Kysely<Database>) {}

  /**
   * Account statement with a running balance. The window function runs over *all* of the
   * account's lines (so the opening balance is correct); the date filter is applied afterwards.
   */
  async statement(account: Account, range: { from?: Date; to?: Date }): Promise<StatementRow[]> {
    const normal = normalSide(account.type);
    const from = range.from?.toISOString() ?? null;
    const to = range.to?.toISOString() ?? null;
    const { rows } = await sql<{
      line_id: string;
      entry_id: string;
      entry_number: string;
      posted_at: Date;
      description: string;
      direction: 'D' | 'C';
      amount: string;
      running_balance: string;
    }>`
      SELECT * FROM (
        SELECT l.id AS line_id, e.id AS entry_id, e.entry_number, e.posted_at, e.description,
               l.direction, l.amount,
               SUM(CASE WHEN l.direction = ${normal} THEN l.amount ELSE -l.amount END)
                 OVER (ORDER BY e.posted_at, l.id) AS running_balance
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.account_id = ${account.id}
      ) s
       WHERE (${from}::timestamptz IS NULL OR s.posted_at >= ${from}::timestamptz)
         AND (${to}::timestamptz   IS NULL OR s.posted_at <= ${to}::timestamptz)
       ORDER BY s.posted_at, s.line_id`.execute(this.db);
    return rows.map((r) => ({
      lineId: r.line_id,
      entryId: r.entry_id,
      entryNumber: Number(r.entry_number),
      postedAt: r.posted_at,
      description: r.description,
      direction: r.direction,
      amount: r.amount,
      runningBalance: r.running_balance,
    }));
  }

  async trialBalance(live: boolean): Promise<TrialBalanceSnapshot> {
    if (live) {
      const { rows } = await sql<TrialBalanceDbRow>`
        SELECT a.id AS account_id, a.code, a.name, a.type, a.currency,
               COALESCE(SUM(l.amount)      FILTER (WHERE l.direction = 'D'), 0)::numeric(20,4) AS debit_total,
               COALESCE(SUM(l.amount)      FILTER (WHERE l.direction = 'C'), 0)::numeric(20,4) AS credit_total,
               COALESCE(SUM(l.base_amount) FILTER (WHERE l.direction = 'D'), 0)::numeric(20,4) AS base_debit_total,
               COALESCE(SUM(l.base_amount) FILTER (WHERE l.direction = 'C'), 0)::numeric(20,4) AS base_credit_total
          FROM accounts a LEFT JOIN journal_lines l ON l.account_id = a.id
         GROUP BY a.id ORDER BY a.code`.execute(this.db);
      return { rows: rows.map(toTrialBalanceRow), refreshedAt: null };
    }
    const { rows } = await sql<TrialBalanceDbRow>`
      SELECT * FROM trial_balance_mv ORDER BY code`.execute(this.db);
    const refreshed = await this.db
      .selectFrom('report_refreshes')
      .select('refreshed_at')
      .where('report', '=', 'trial_balance')
      .executeTakeFirst();
    return { rows: rows.map(toTrialBalanceRow), refreshedAt: refreshed?.refreshed_at ?? null };
  }

  async refreshTrialBalance(): Promise<Date> {
    // CONCURRENTLY keeps the old snapshot readable while the new one is built.
    await sql`REFRESH MATERIALIZED VIEW CONCURRENTLY trial_balance_mv`.execute(this.db);
    const row = await sql<{ refreshed_at: Date }>`
      INSERT INTO report_refreshes (report, refreshed_at) VALUES ('trial_balance', now())
      ON CONFLICT (report) DO UPDATE SET refreshed_at = EXCLUDED.refreshed_at
      RETURNING refreshed_at`.execute(this.db);
    return (row.rows[0] as { refreshed_at: Date }).refreshed_at;
  }
}
