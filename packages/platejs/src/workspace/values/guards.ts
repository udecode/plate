export function isPrototypeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

export function isTruthyPolicyValue(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return (
      lower === 'true' || lower === 'yes' || lower === 'on' || lower === '1'
    );
  }
  return false;
}

export function isFalsyPolicyValue(value: unknown): boolean {
  if (value === false || value === 0) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return (
      lower === 'false' || lower === 'no' || lower === 'off' || lower === '0'
    );
  }
  return false;
}
