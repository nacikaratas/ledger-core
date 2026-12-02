import { Amount, FxRate } from '../../src/domain/money';
import { DomainError } from '../../src/domain/errors';

describe('Amount', () => {
  it('parses and prints with exactly 4 decimals', () => {
    expect(Amount.parse('12').toString()).toBe('12.0000');
    expect(Amount.parse('0.5').toString()).toBe('0.5000');
    expect(Amount.parse('1234567.8912').toString()).toBe('1234567.8912');
  });

  it('adds without floating point error', () => {
    const sum = Amount.parse('0.1').add(Amount.parse('0.2'));
    expect(sum.toString()).toBe('0.3000');
  });

  it('handles negatives and subtraction', () => {
    const result = Amount.parse('1').subtract(Amount.parse('2.5'));
    expect(result.toString()).toBe('-1.5000');
    expect(result.isNegative()).toBe(true);
    expect(result.negate().isPositive()).toBe(true);
  });

  it.each(['abc', '1.23456', '', '1,5', '--1', '1e3'])('rejects %p', (input) => {
    expect(() => Amount.parse(input)).toThrow(DomainError);
  });

  it('rejects numbers wider than NUMERIC(20,4)', () => {
    expect(() => Amount.parse('1'.repeat(17))).toThrow(DomainError);
    expect(() => Amount.parse('1'.repeat(16))).not.toThrow();
  });

  it('compares by value', () => {
    expect(Amount.parse('1.0').equals(Amount.parse('1.0000'))).toBe(true);
    expect(Amount.zero().isPositive()).toBe(false);
  });
});

describe('FxRate', () => {
  it('converts with half-up rounding to 4 decimals', () => {
    // 100.0000 × 34.12345678 = 3412.345678 → 3412.3457
    expect(FxRate.parse('34.12345678').convert(Amount.parse('100')).toString()).toBe('3412.3457');
    // 0.0001 × 0.5 = 0.00005 → rounds half up to 0.0001
    expect(FxRate.parse('0.5').convert(Amount.parse('0.0001')).toString()).toBe('0.0001');
  });

  it('identity leaves the amount unchanged', () => {
    expect(FxRate.identity().convert(Amount.parse('99.9999')).toString()).toBe('99.9999');
  });

  it('rejects zero or negative rates', () => {
    expect(() => FxRate.parse('0')).toThrow(DomainError);
    expect(() => FxRate.parse('-1')).toThrow(DomainError);
  });

  it('divides exactly by an integer unit', () => {
    expect(FxRate.parse('22.1234').dividedBy(100n).toString()).toBe('0.22123400');
    expect(() => FxRate.parse('1').dividedBy(0n)).toThrow(DomainError);
  });
});
