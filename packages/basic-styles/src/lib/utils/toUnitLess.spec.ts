import { toUnitLess } from './toUnitLess';

describe('toUnitLess', () => {
  it('returns 0 for invalid values', () => {
    expect(toUnitLess('')).toBe('0');
    expect(toUnitLess('auto')).toBe('0');
  });

  it('keeps numeric values unitless', () => {
    expect(toUnitLess('24')).toBe('24');
    expect(toUnitLess('24px')).toBe('24');
  });

  it('converts rem values using a 16px base', () => {
    expect(toUnitLess('2rem')).toBe('32');
  });

  it('keeps the fractional part of decimal values', () => {
    expect(toUnitLess('10.5px')).toBe('10.5');
    expect(toUnitLess('1.5rem')).toBe('24');
    expect(toUnitLess('.875rem')).toBe('14');
  });
});
