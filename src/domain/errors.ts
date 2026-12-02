export type DomainErrorCode =
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'UNBALANCED_ENTRY'
  | 'INSUFFICIENT_FUNDS'
  | 'CURRENCY_MISMATCH'
  | 'RATE_NOT_FOUND'
  | 'CONFLICT'
  | 'IDEMPOTENCY_MISMATCH'
  | 'ACCOUNT_INACTIVE'
  | 'ALREADY_REVERSED';

/** Base class for every business-rule violation. The HTTP layer maps `code` to a status. */
export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
