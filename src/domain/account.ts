import { DomainError } from './errors';

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export type Direction = 'D' | 'C';

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  currency: string;
  parentId: string | null;
  noOverdraft: boolean;
  isActive: boolean;
  version: number;
  createdAt: Date;
}

/** Assets and expenses grow with debits; the other types grow with credits. */
export function normalSide(type: AccountType): Direction {
  return type === 'asset' || type === 'expense' ? 'D' : 'C';
}

const CURRENCY_PATTERN = /^[A-Z]{3}$/;

export function assertCurrency(code: string): void {
  if (!CURRENCY_PATTERN.test(code)) {
    throw new DomainError('VALIDATION', `"${code}" is not a valid ISO 4217 currency code`);
  }
}
