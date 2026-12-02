/**
 * Produces docs/screenshots/* and docs/explain-*.txt from a running stack (docker compose up).
 * Steps: seed via API -> bulk-load volume with SQL -> screenshot Swagger + rendered API output.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { Client } from 'pg';

const API = process.env.API_URL ?? 'http://localhost:3000';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5432/ledger';
const OUT = path.resolve(__dirname, '../docs/screenshots');
const BULK_ENTRIES = 60_000;
const BULK_ACCOUNTS = 100;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function card(title: string, subtitle: string, body: string): string {
  return `<html><body style="margin:0;background:#0d1117;font-family:ui-monospace,Consolas,monospace;color:#c9d1d9">
  <div style="padding:20px 26px;width:1100px">
    <div style="font:600 18px system-ui;color:#58a6ff">${esc(title)}</div>
    <div style="font:13px system-ui;color:#8b949e;margin:4px 0 14px">${esc(subtitle)}</div>
    <pre style="margin:0;font-size:13px;line-height:1.5;white-space:pre-wrap">${body}</pre></div></body></html>`;
}

async function getJson<T>(p: string): Promise<T> {
  const r = await fetch(`${API}${p}`);
  return (await r.json()) as T;
}

function table(rows: string[][], widths: number[], right: number[] = []): string {
  return rows
    .map((row) =>
      row
        .map((cell, i) =>
          right.includes(i) ? cell.padStart(widths[i] as number) : cell.padEnd(widths[i] as number),
        )
        .join('  '),
    )
    .join('\n');
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const { seedDemo } = await import('./seed');
  const ids = await seedDemo().catch(async () => {
    // already seeded: look the accounts up
    const accounts = await getJson<{ id: string; code: string }[]>('/accounts');
    return Object.fromEntries(accounts.map((a) => [a.code, a.id]));
  });

  const pg = new Client({ connectionString: DATABASE_URL });
  await pg.connect();
  const { rows: existing } = await pg.query(
    "SELECT count(*)::int AS n FROM journal_entries WHERE description LIKE 'bulk %'",
  );
  if (existing[0].n === 0) {
    console.log(`Bulk-loading ${BULK_ENTRIES} entries over ${BULK_ACCOUNTS} accounts...`);
    await pg.query(
      `INSERT INTO accounts (code, name, type, currency)
       SELECT 'B' || lpad(g::text, 3, '0'), 'Bulk customer ' || g, 'asset', 'TRY' FROM generate_series(1, $1::int) g`,
      [BULK_ACCOUNTS],
    );
    await pg.query(
      `WITH bulk AS (SELECT id, row_number() OVER (ORDER BY code) AS n FROM accounts WHERE code LIKE 'B%'),
            e AS (
         INSERT INTO journal_entries (description, posted_at, base_currency)
         SELECT 'bulk ' || g, timestamptz '2025-01-01' + (g * interval '13 minutes'), 'TRY'
           FROM generate_series(1, $2::int) g
         RETURNING id, entry_number)
       INSERT INTO journal_lines (entry_id, account_id, currency, direction, amount, fx_rate, base_amount)
       SELECT e.id, CASE d.direction WHEN 'D' THEN b.id ELSE $3::uuid END, 'TRY', d.direction, m.amt, 1, m.amt
         FROM e
         JOIN bulk b ON b.n = (e.entry_number % $1::int) + 1
        CROSS JOIN LATERAL (SELECT ((e.entry_number * 7919) % 90000 + 100) / 100.0 AS amt) m
        CROSS JOIN (VALUES ('D'), ('C')) AS d(direction)`,
      [BULK_ACCOUNTS, BULK_ENTRIES, ids['4000']],
    );
    await pg.query('ANALYZE');
    await pg.query('REFRESH MATERIALIZED VIEW CONCURRENTLY trial_balance_mv');
  }

  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1180, height: 800 },
    deviceScaleFactor: 2,
  });

  // 1) Swagger UI
  await page.goto(`${API}/docs`);
  await page.waitForSelector('.opblock-tag');
  await page
    .locator('#operations-Journal-JournalController_post')
    .first()
    .click()
    .catch(() => undefined);
  await page.screenshot({ path: path.join(OUT, '01-swagger-ui.png'), fullPage: false });

  const render = async (file: string, html: string) => {
    await page.setContent(html);
    const box = await page.locator('div').first().boundingBox();
    await page.screenshot({
      path: path.join(OUT, file),
      clip: { x: 0, y: 0, width: 1150, height: Math.ceil((box?.height ?? 700) + 20) },
    });
  };

  // 2) Trial balance (materialized view)
  type TB = {
    source: string;
    refreshedAt: string;
    totals: { baseDebit: string; baseCredit: string; balanced: boolean };
    rows: {
      code: string;
      name: string;
      currency: string;
      debitTotal: string;
      creditTotal: string;
      baseDebitTotal: string;
      baseCreditTotal: string;
    }[];
  };
  const tb = await getJson<TB>('/reports/trial-balance');
  const tbRows = [
    ['CODE', 'ACCOUNT', 'CCY', 'DEBIT', 'CREDIT', 'DEBIT (TRY)', 'CREDIT (TRY)'],
    ...tb.rows
      .filter((r) => !r.code.startsWith('B'))
      .map((r) => [
        r.code,
        r.name,
        r.currency,
        r.debitTotal,
        r.creditTotal,
        r.baseDebitTotal,
        r.baseCreditTotal,
      ]),
  ];
  const tbText =
    table(tbRows, [6, 22, 4, 16, 16, 16, 16], [3, 4, 5, 6]) +
    `\n${'-'.repeat(106)}\n${'TOTAL (TRY)'.padEnd(34)}${' '.repeat(36)}${tb.totals.baseDebit.padStart(16)}  ${tb.totals.baseCredit.padStart(16)}\nbalanced: ${tb.totals.balanced}`;
  await render(
    '02-trial-balance.png',
    card(
      'GET /reports/trial-balance',
      `Served from a materialized view (REFRESH ... CONCURRENTLY) - refreshed ${tb.refreshedAt}`,
      esc(tbText),
    ),
  );

  // 3) Statement with running balance
  type ST = {
    lines: {
      entryNumber: number;
      postedAt: string;
      description: string;
      direction: string;
      amount: string;
      runningBalance: string;
    }[];
  };
  const st = await getJson<ST>(`/accounts/${ids['1010']}/statement?from=2026-11-01&to=2026-12-31`);
  const stRows = [
    ['#', 'DATE', 'DESCRIPTION', 'DR/CR', 'AMOUNT', 'RUNNING BALANCE'],
    ...st.lines.map((l) => [
      String(l.entryNumber),
      l.postedAt.slice(0, 10),
      l.description.slice(0, 40),
      l.direction,
      l.amount,
      l.runningBalance,
    ]),
  ];
  await render(
    '03-account-statement.png',
    card(
      'GET /accounts/{id}/statement',
      'Bank account 1010 - running balance via SUM() OVER (ORDER BY posted_at, line_id)',
      esc(table(stRows, [7, 10, 40, 5, 14, 16], [4, 5])),
    ),
  );

  // 4) Safety rails: raw SQL attempts against the database
  const attempts: string[] = [];
  const attempt = async (label: string, sql: string) => {
    try {
      await pg.query(sql);
      attempts.push(`$ ${label}\n  -> UNEXPECTEDLY SUCCEEDED`);
    } catch (e) {
      attempts.push(
        `$ ${label}\n  -> ERROR ${(e as { code: string }).code}: ${(e as Error).message}`,
      );
    }
  };
  await attempt(
    'UPDATE journal_lines SET amount = 1 WHERE id = 1;',
    'UPDATE journal_lines SET amount = 1 WHERE id = 1',
  );
  await attempt('DELETE FROM journal_entries;', 'DELETE FROM journal_entries');
  await attempt('TRUNCATE journal_lines CASCADE;', 'TRUNCATE journal_lines CASCADE');
  await pg.query('BEGIN');
  await pg.query(
    "INSERT INTO journal_entries (id, description, base_currency) VALUES ('11111111-1111-4111-8111-111111111111', 'sneaky', 'TRY')",
  );
  await pg.query(
    `INSERT INTO journal_lines (entry_id, account_id, currency, direction, amount, base_amount) VALUES ('11111111-1111-4111-8111-111111111111', '${ids['1000']}', 'TRY', 'D', 100, 100), ('11111111-1111-4111-8111-111111111111', '${ids['4000']}', 'TRY', 'C', 99, 99)`,
  );
  try {
    await pg.query('COMMIT');
    attempts.push('UNBALANCED COMMIT SUCCEEDED?!');
  } catch (e) {
    attempts.push(
      `$ BEGIN; INSERT entry; INSERT D 100 / C 99; COMMIT;\n  -> ERROR ${(e as { code: string }).code}: ${(e as Error).message}`,
    );
    await pg.query('ROLLBACK').catch(() => undefined);
  }
  await render(
    '04-database-guardrails.png',
    card(
      'Database guardrails',
      'Direct SQL bypassing the API is still rejected: immutable ledger + deferred balance trigger',
      esc(attempts.join('\n\n')),
    ),
  );

  // 5) EXPLAIN ANALYZE of the statement query (one of 100 busy accounts, ~600 lines)
  const bulkAccountId = (await pg.query("SELECT id FROM accounts WHERE code = 'B007'")).rows[0]
    .id as string;
  const plan = await pg.query(
    `EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF, SUMMARY ON)
     SELECT * FROM (
       SELECT l.id AS line_id, e.entry_number, e.posted_at, l.direction, l.amount,
              SUM(CASE WHEN l.direction = 'D' THEN l.amount ELSE -l.amount END) OVER (ORDER BY e.posted_at, l.id) AS running_balance
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE l.account_id = $1) s
      WHERE s.posted_at >= '2026-11-01' ORDER BY s.posted_at, s.line_id`,
    [bulkAccountId],
  );
  const planText = plan.rows.map((r: Record<string, string>) => r['QUERY PLAN']).join('\n');
  fs.writeFileSync(path.resolve(__dirname, '../docs/explain-statement.txt'), planText + '\n');
  await render(
    '05-explain-analyze.png',
    card(
      'EXPLAIN (ANALYZE, BUFFERS) - account statement',
      `~${BULK_ENTRIES * 2} lines in the ledger; account B007 has ~600 lines, located through journal_lines_account_idx`,
      esc(planText),
    ),
  );

  await browser.close();
  await pg.end();
  console.log('Screenshots written to', OUT);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
