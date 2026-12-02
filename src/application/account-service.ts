import { Account, AccountType, assertCurrency, ACCOUNT_TYPES } from '../domain/account';
import { DomainError } from '../domain/errors';
import { Amount } from '../domain/money';
import { AccountPatch, LedgerQueries, StatementRow, UnitOfWork } from './ports';

export interface CreateAccountCommand {
  code: string;
  name: string;
  type: AccountType;
  currency: string;
  parentId?: string | null;
  noOverdraft?: boolean;
}

export interface AccountBalance {
  accountId: string;
  currency: string;
  balance: string;
  normalSide: 'D' | 'C';
}

export class AccountService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly queries: LedgerQueries,
  ) {}

  create(command: CreateAccountCommand): Promise<Account> {
    if (!ACCOUNT_TYPES.includes(command.type)) {
      throw new DomainError('VALIDATION', `Unknown account type "${command.type}"`);
    }
    assertCurrency(command.currency);
    return this.uow.run(async (tx) => {
      if (command.parentId && !(await tx.accounts.findById(command.parentId))) {
        throw new DomainError('NOT_FOUND', `Parent account ${command.parentId} not found`);
      }
      return tx.accounts.insert({
        code: command.code,
        name: command.name.trim(),
        type: command.type,
        currency: command.currency,
        parentId: command.parentId ?? null,
        noOverdraft: command.noOverdraft ?? false,
      });
    });
  }

  list(): Promise<Account[]> {
    return this.uow.run((tx) => tx.accounts.list());
  }

  get(id: string): Promise<Account> {
    return this.uow.run((tx) => this.require(tx.accounts.findById(id), id));
  }

  /** Optimistic locking: the caller states which version it saw; a stale version is a conflict. */
  update(id: string, expectedVersion: number, patch: AccountPatch): Promise<Account> {
    return this.uow.run(async (tx) => {
      const updated = await tx.accounts.updateIfVersion(id, expectedVersion, patch);
      if (updated) return updated;
      const current = await tx.accounts.findById(id);
      if (!current) throw new DomainError('NOT_FOUND', `Account ${id} not found`);
      throw new DomainError(
        'CONFLICT',
        `Account was modified by someone else (current version ${current.version}, you sent ${expectedVersion})`,
        { currentVersion: current.version },
      );
    });
  }

  async balance(id: string): Promise<AccountBalance> {
    return this.uow.run(async (tx) => {
      const account = await this.require(tx.accounts.findById(id), id);
      const balance: Amount = await tx.accounts.balanceOf(account);
      return {
        accountId: account.id,
        currency: account.currency,
        balance: balance.toString(),
        normalSide: ['asset', 'expense'].includes(account.type) ? 'D' : 'C',
      };
    });
  }

  async statement(
    id: string,
    range: { from?: Date; to?: Date },
  ): Promise<{
    account: Account;
    rows: StatementRow[];
  }> {
    const account = await this.get(id);
    return { account, rows: await this.queries.statement(account, range) };
  }

  private async require(pending: Promise<Account | null>, id: string): Promise<Account> {
    const account = await pending;
    if (!account) throw new DomainError('NOT_FOUND', `Account ${id} not found`);
    return account;
  }
}
