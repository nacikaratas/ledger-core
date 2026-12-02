import { Direction } from './account';
import { DomainError } from './errors';
import { Amount, FxRate } from './money';

export interface LineInput {
  accountId: string;
  direction: Direction;
  amount: Amount;
  currency: string;
  /** Rate to the base currency; identity when the line is already in base currency. */
  fxRate: FxRate;
}

export interface JournalLine extends LineInput {
  baseAmount: Amount;
}

export interface JournalEntryDraft {
  description: string;
  postedAt: Date;
  baseCurrency: string;
  lines: JournalLine[];
  reversesEntryId: string | null;
}

export interface PersistedJournalEntry extends JournalEntryDraft {
  id: string;
  entryNumber: number;
  createdAt: Date;
}

const MIN_LINES = 2;

/**
 * Builds a balanced journal entry or throws. The same rule is enforced again by a deferred
 * constraint trigger in PostgreSQL — this check gives a precise error before touching the DB.
 */
export function buildJournalEntry(input: {
  description: string;
  postedAt: Date;
  baseCurrency: string;
  lines: LineInput[];
  reversesEntryId?: string | null;
}): JournalEntryDraft {
  const description = input.description.trim();
  if (description.length === 0) throw new DomainError('VALIDATION', 'Description is required');
  if (input.lines.length < MIN_LINES) {
    throw new DomainError('VALIDATION', `A journal entry needs at least ${MIN_LINES} lines`);
  }

  const lines: JournalLine[] = input.lines.map((line) => {
    if (!line.amount.isPositive()) {
      throw new DomainError('VALIDATION', 'Line amounts must be greater than zero');
    }
    return { ...line, baseAmount: line.fxRate.convert(line.amount) };
  });

  const debit = sumBase(lines, 'D');
  const credit = sumBase(lines, 'C');
  if (!debit.equals(credit)) {
    throw new DomainError(
      'UNBALANCED_ENTRY',
      `Entry is unbalanced: debit ${debit.toString()} <> credit ${credit.toString()} ${input.baseCurrency}`,
      { debit: debit.toString(), credit: credit.toString(), baseCurrency: input.baseCurrency },
    );
  }

  return {
    description,
    postedAt: input.postedAt,
    baseCurrency: input.baseCurrency,
    lines,
    reversesEntryId: input.reversesEntryId ?? null,
  };
}

function sumBase(lines: JournalLine[], direction: Direction): Amount {
  return lines
    .filter((line) => line.direction === direction)
    .reduce((sum, line) => sum.add(line.baseAmount), Amount.zero());
}

/** Mirror image of an entry's lines: every debit becomes a credit and vice versa. */
export function reverseLines(lines: JournalLine[]): LineInput[] {
  return lines.map((line) => ({
    accountId: line.accountId,
    direction: line.direction === 'D' ? 'C' : 'D',
    amount: line.amount,
    currency: line.currency,
    fxRate: line.fxRate,
  }));
}

/** Net effect of lines on one account, signed so that "growth on the normal side" is positive. */
export function netEffect(
  lines: { direction: Direction; amount: Amount }[],
  normal: Direction,
): Amount {
  return lines.reduce(
    (sum, line) => (line.direction === normal ? sum.add(line.amount) : sum.subtract(line.amount)),
    Amount.zero(),
  );
}
