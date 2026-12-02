import { createHash } from 'node:crypto';
import { Account, normalSide } from '../domain/account';
import { DomainError } from '../domain/errors';
import {
  buildJournalEntry,
  JournalEntryDraft,
  LineInput,
  netEffect,
  PersistedJournalEntry,
  reverseLines,
} from '../domain/journal-entry';
import { Amount, FxRate } from '../domain/money';
import { LedgerTx, UnitOfWork } from './ports';

export interface PostEntryCommand {
  description: string;
  postedAt?: Date;
  lines: { accountId: string; direction: 'D' | 'C'; amount: string; fxRate?: string }[];
  idempotencyKey?: string;
}

export interface PostEntryResult {
  entry: PersistedJournalEntry;
  replayed: boolean;
}

export class JournalService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly baseCurrency: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  post(command: PostEntryCommand): Promise<PostEntryResult> {
    const requestHash = hashCommand(command);
    return this.uow.run(async (tx) => {
      if (command.idempotencyKey) {
        const replay = await this.findReplay(tx, command.idempotencyKey, requestHash);
        if (replay) return { entry: replay, replayed: true };
      }

      const postedAt = command.postedAt ?? this.now();
      const accounts = await this.loadAccounts(
        tx,
        command.lines.map((l) => l.accountId),
      );
      const lines: LineInput[] = [];
      for (const line of command.lines) {
        const account = accounts.get(line.accountId) as Account;
        lines.push({
          accountId: account.id,
          direction: line.direction,
          amount: Amount.parse(line.amount),
          currency: account.currency,
          fxRate: line.fxRate
            ? FxRate.parse(line.fxRate)
            : await this.resolveRate(tx, account.currency, postedAt),
        });
      }
      const draft = buildJournalEntry({
        description: command.description,
        postedAt,
        baseCurrency: this.baseCurrency,
        lines,
      });
      return this.persist(tx, draft, accounts, command.idempotencyKey, requestHash, true);
    });
  }

  /** Corrections are new entries: the original stays untouched, a mirror entry cancels it. */
  reverse(entryId: string, reason?: string, idempotencyKey?: string): Promise<PostEntryResult> {
    const requestHash = hashCommand({ reverse: entryId, reason });
    return this.uow.run(async (tx) => {
      if (idempotencyKey) {
        const replay = await this.findReplay(tx, idempotencyKey, requestHash);
        if (replay) return { entry: replay, replayed: true };
      }
      const original = await tx.entries.findById(entryId);
      if (!original) throw new DomainError('NOT_FOUND', `Journal entry ${entryId} not found`);
      if (original.reversesEntryId) {
        throw new DomainError('VALIDATION', 'A reversal entry cannot itself be reversed');
      }
      const accounts = await this.loadAccounts(
        tx,
        original.lines.map((l) => l.accountId),
        false,
      );
      const draft = buildJournalEntry({
        description: reason?.trim()
          ? `Reversal of #${original.entryNumber}: ${reason.trim()}`
          : `Reversal of #${original.entryNumber}: ${original.description}`,
        postedAt: this.now(),
        baseCurrency: original.baseCurrency,
        lines: reverseLines(original.lines),
        reversesEntryId: original.id,
      });
      // A reversal must always be possible, so the overdraft guard is skipped for it.
      return this.persist(tx, draft, accounts, idempotencyKey, requestHash, false);
    });
  }

  get(entryId: string): Promise<PersistedJournalEntry> {
    return this.uow.run(async (tx) => {
      const entry = await tx.entries.findById(entryId);
      if (!entry) throw new DomainError('NOT_FOUND', `Journal entry ${entryId} not found`);
      return entry;
    });
  }

  private async persist(
    tx: LedgerTx,
    draft: JournalEntryDraft,
    accounts: Map<string, Account>,
    idempotencyKey: string | undefined,
    requestHash: string,
    enforceOverdraft: boolean,
  ): Promise<PostEntryResult> {
    if (enforceOverdraft) await this.assertNoOverdraft(tx, draft, accounts);
    let entry: PersistedJournalEntry;
    try {
      entry = await tx.entries.insert(draft);
    } catch (error) {
      if (isUniqueViolation(error, 'journal_entries_reverses_unique')) {
        throw new DomainError('ALREADY_REVERSED', 'This entry has already been reversed');
      }
      throw error;
    }
    if (idempotencyKey) await tx.idempotency.save(idempotencyKey, requestHash, entry.id);
    return { entry, replayed: false };
  }

  private async findReplay(tx: LedgerTx, key: string, requestHash: string) {
    const stored = await tx.idempotency.find(key);
    if (!stored) return null;
    if (stored.requestHash !== requestHash) {
      throw new DomainError(
        'IDEMPOTENCY_MISMATCH',
        'Idempotency-Key was already used with a different request body',
      );
    }
    const entry = await tx.entries.findById(stored.entryId);
    return entry ?? null;
  }

  private async loadAccounts(tx: LedgerTx, ids: string[], requireActive = true) {
    const unique = [...new Set(ids)];
    const found = await tx.accounts.findByIds(unique);
    const byId = new Map(found.map((a) => [a.id, a]));
    for (const id of unique) {
      const account = byId.get(id);
      if (!account) throw new DomainError('NOT_FOUND', `Account ${id} not found`);
      if (requireActive && !account.isActive) {
        throw new DomainError('ACCOUNT_INACTIVE', `Account ${account.code} is inactive`);
      }
    }
    return byId;
  }

  private async resolveRate(tx: LedgerTx, currency: string, postedAt: Date): Promise<FxRate> {
    if (currency === this.baseCurrency) return FxRate.identity();
    const day = postedAt.toISOString().slice(0, 10);
    const rate = await tx.rates.findRate(currency, this.baseCurrency, day);
    if (!rate) {
      throw new DomainError(
        'RATE_NOT_FOUND',
        `No ${currency}/${this.baseCurrency} rate on or before ${day}`,
      );
    }
    return rate;
  }

  /**
   * Check-then-write on a balance is a classic write-skew; SERIALIZABLE isolation (plus retry in
   * the UnitOfWork) is what makes this guard safe under concurrency.
   */
  private async assertNoOverdraft(
    tx: LedgerTx,
    draft: JournalEntryDraft,
    accounts: Map<string, Account>,
  ): Promise<void> {
    for (const account of accounts.values()) {
      if (!account.noOverdraft) continue;
      const delta = netEffect(
        draft.lines.filter((l) => l.accountId === account.id),
        normalSide(account.type),
      );
      if (!delta.isNegative()) continue;
      const balance = await tx.accounts.balanceOf(account);
      if (balance.add(delta).isNegative()) {
        throw new DomainError(
          'INSUFFICIENT_FUNDS',
          `Account ${account.code} has ${balance.toString()} ${account.currency}, cannot post ${delta.negate().toString()}`,
          { accountId: account.id, balance: balance.toString() },
        );
      }
    }
  }
}

function hashCommand(command: unknown): string {
  const canonical = JSON.stringify(command, (key, value: unknown) =>
    key === 'idempotencyKey' ? undefined : value,
  );
  return createHash('sha256').update(canonical).digest('hex');
}

export function isUniqueViolation(error: unknown, constraint: string): boolean {
  const e = error as { code?: string; constraint?: string };
  return e?.code === '23505' && e.constraint === constraint;
}
