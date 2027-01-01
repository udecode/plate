import { hasControlCharacter } from '../../internal/engine-kit';

/** Normalized relative POSIX file path inside a workspace vault. */
export type VaultPath = string;

/** Normalizes a relative vault path to NFC POSIX form or returns null if unsafe. */
export function normalizeVaultPath(raw: string): VaultPath | null {
  if (typeof raw !== 'string' || hasControlCharacter(raw)) return null;
  const path = raw.normalize('NFC');
  const hasDriveOrBackslash = /^[A-Za-z]:|\\/.test(path);
  // A slash at either end leaves an empty name.
  const isSafe = path
    .split('/')
    .every((name) => name && name !== '.' && name !== '..');
  return isSafe && !hasDriveOrBackslash ? path : null;
}

export function requireVaultPath(raw: string, op: string): VaultPath {
  const path = normalizeVaultPath(raw);
  if (path === null) throw new Error(`Invalid VaultPath "${raw}" in ${op}.`);
  return path;
}

/** Type guard checking whether a value is already a normalized `VaultPath`. */
export const isValidVaultPath = (value: unknown): value is VaultPath =>
  typeof value === 'string' && normalizeVaultPath(value) === value;
