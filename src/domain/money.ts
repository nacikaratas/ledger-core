import { DomainError } from './errors';

/** Money is stored as NUMERIC(20,4): four decimal places. */
const AMOUNT_SCALE = 4;
/** Exchange rates are stored as NUMERIC(20,8). */
const RATE_SCALE = 8;
const AMOUNT_FACTOR = 10n ** BigInt(AMOUNT_SCALE);
const RATE_FACTOR = 10n ** BigInt(RATE_SCALE);
const MAX_DIGITS = 20;

function parseScaled(input: string, scale: number, label: string): bigint {
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(input.trim());
  if (!match) throw new DomainError('VALIDATION', `${label} "${input}" is not a decimal number`);
  const [, sign, whole = '0', fraction = ''] = match;
  if (fraction.length > scale) {
    throw new DomainError(
      'VALIDATION',
      `${label} "${input}" has more than ${scale} decimal places`,
    );
  }
  const digits = whole + fraction.padEnd(scale, '0');
  if (digits.replace(/^0+/, '').length > MAX_DIGITS) {
    throw new DomainError('VALIDATION', `${label} "${input}" is too large`);
  }
  const value = BigInt(digits);
  return sign ? -value : value;
}

function formatScaled(units: bigint, scale: number): string {
  const negative = units < 0n;
  const abs = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const whole = abs.slice(0, abs.length - scale);
  const fraction = abs.slice(abs.length - scale);
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

/** Immutable fixed-point money amount (4 decimals). Never uses floating point. */
export class Amount {
  private constructor(readonly units: bigint) {}

  static zero(): Amount {
    return new Amount(0n);
  }

  static fromUnits(units: bigint): Amount {
    return new Amount(units);
  }

  static parse(input: string): Amount {
    return new Amount(parseScaled(input, AMOUNT_SCALE, 'Amount'));
  }

  add(other: Amount): Amount {
    return new Amount(this.units + other.units);
  }

  subtract(other: Amount): Amount {
    return new Amount(this.units - other.units);
  }

  negate(): Amount {
    return new Amount(-this.units);
  }

  isPositive(): boolean {
    return this.units > 0n;
  }

  isNegative(): boolean {
    return this.units < 0n;
  }

  equals(other: Amount): boolean {
    return this.units === other.units;
  }

  toString(): string {
    return formatScaled(this.units, AMOUNT_SCALE);
  }
}

/** Fixed-point exchange rate (8 decimals): 1 unit of foreign currency = `rate` base units. */
export class FxRate {
  private constructor(readonly units: bigint) {}

  static identity(): FxRate {
    return new FxRate(RATE_FACTOR);
  }

  static parse(input: string): FxRate {
    const units = parseScaled(input, RATE_SCALE, 'Rate');
    if (units <= 0n) throw new DomainError('VALIDATION', 'Rate must be positive');
    return new FxRate(units);
  }

  /** amount × rate, rounded half-up to 4 decimals (amounts here are always positive). */
  convert(amount: Amount): Amount {
    const product = amount.units * this.units;
    return Amount.fromUnits((product + RATE_FACTOR / 2n) / RATE_FACTOR);
  }

  /** Exact scaling by an integer (e.g. TCMB quotes JPY per 100 units), rounded half-up. */
  dividedBy(divisor: bigint): FxRate {
    if (divisor <= 0n) throw new DomainError('VALIDATION', 'Divisor must be positive');
    return new FxRate((this.units + divisor / 2n) / divisor);
  }

  toString(): string {
    return formatScaled(this.units, RATE_SCALE);
  }
}

export const AMOUNT_UNITS_PER_ONE = AMOUNT_FACTOR;
