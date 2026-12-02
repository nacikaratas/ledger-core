import { normalSide } from '../../src/domain/account';
import { DomainError } from '../../src/domain/errors';
import {
  buildJournalEntry,
  LineInput,
  netEffect,
  reverseLines,
} from '../../src/domain/journal-entry';
import { Amount, FxRate } from '../../src/domain/money';

const line = (direction: 'D' | 'C', amount: string, fx = '1', account = 'a'): LineInput => ({
  accountId: account,
  direction,
  amount: Amount.parse(amount),
  currency: 'TRY',
  fxRate: FxRate.parse(fx),
});

const build = (lines: LineInput[], description = 'test') =>
  buildJournalEntry({ description, postedAt: new Date('2026-01-01'), baseCurrency: 'TRY', lines });

describe('buildJournalEntry', () => {
  it('accepts a balanced entry and computes base amounts', () => {
    const entry = build([line('D', '100'), line('C', '100', '1', 'b')]);
    expect(entry.lines.map((l) => l.baseAmount.toString())).toEqual(['100.0000', '100.0000']);
    expect(entry.reversesEntryId).toBeNull();
  });

  it('supports split entries (1 debit, 2 credits)', () => {
    expect(() =>
      build([line('D', '100'), line('C', '60', '1', 'b'), line('C', '40', '1', 'c')]),
    ).not.toThrow();
  });

  it('rejects an unbalanced entry with details', () => {
    try {
      build([line('D', '100'), line('C', '99.9999', '1', 'b')]);
      fail('expected an error');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe('UNBALANCED_ENTRY');
      expect((error as DomainError).details).toMatchObject({
        debit: '100.0000',
        credit: '99.9999',
      });
    }
  });

  it('balances in base currency for foreign-currency lines', () => {
    const usd = { ...line('D', '100', '34.5'), currency: 'USD' };
    expect(() => build([usd, line('C', '3450', '1', 'b')])).not.toThrow();
    expect(() => build([usd, line('C', '3449', '1', 'b')])).toThrow(DomainError);
  });

  it('requires at least two lines, a description and positive amounts', () => {
    expect(() => build([line('D', '1')])).toThrow(/at least 2/);
    expect(() => build([line('D', '1'), line('C', '1')], '   ')).toThrow(/Description/);
    expect(() => build([line('D', '0'), line('C', '0')])).toThrow(/greater than zero/);
  });

  it('trims the description', () => {
    expect(build([line('D', '1'), line('C', '1')], '  hi ').description).toBe('hi');
  });
});

describe('reverseLines', () => {
  it('flips every direction and keeps amounts and rates', () => {
    const entry = build([line('D', '100', '2'), line('C', '200', '1', 'b')]);
    const reversed = reverseLines(entry.lines);
    expect(reversed.map((l) => l.direction)).toEqual(['C', 'D']);
    expect(reversed[0]?.fxRate.toString()).toBe('2.00000000');
    expect(() =>
      buildJournalEntry({
        description: 'r',
        postedAt: new Date(),
        baseCurrency: 'TRY',
        lines: reversed,
      }),
    ).not.toThrow();
  });
});

describe('account sides', () => {
  it('assets and expenses are debit-normal, the rest credit-normal', () => {
    expect(normalSide('asset')).toBe('D');
    expect(normalSide('expense')).toBe('D');
    expect(normalSide('liability')).toBe('C');
    expect(normalSide('equity')).toBe('C');
    expect(normalSide('revenue')).toBe('C');
  });

  it('netEffect is positive on the normal side', () => {
    const lines = [
      { direction: 'D' as const, amount: Amount.parse('10') },
      { direction: 'C' as const, amount: Amount.parse('4') },
    ];
    expect(netEffect(lines, 'D').toString()).toBe('6.0000');
    expect(netEffect(lines, 'C').toString()).toBe('-6.0000');
  });
});
