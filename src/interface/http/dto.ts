import { Account } from '../../domain/account';
import { PersistedJournalEntry } from '../../domain/journal-entry';

export const accountDto = (a: Account) => ({
  id: a.id,
  code: a.code,
  name: a.name,
  type: a.type,
  currency: a.currency,
  parentId: a.parentId,
  noOverdraft: a.noOverdraft,
  isActive: a.isActive,
  version: a.version,
  createdAt: a.createdAt.toISOString(),
});

export const entryDto = (e: PersistedJournalEntry) => ({
  id: e.id,
  entryNumber: e.entryNumber,
  description: e.description,
  postedAt: e.postedAt.toISOString(),
  baseCurrency: e.baseCurrency,
  reversesEntryId: e.reversesEntryId,
  createdAt: e.createdAt.toISOString(),
  lines: e.lines.map((l) => ({
    accountId: l.accountId,
    direction: l.direction,
    amount: l.amount.toString(),
    currency: l.currency,
    fxRate: l.fxRate.toString(),
    baseAmount: l.baseAmount.toString(),
  })),
});
