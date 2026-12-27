/** Normalized relative POSIX file path inside a workspace vault. */
export type VaultPath = string;

export const UTF8_ENCODER = new TextEncoder();

const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Normalizes a relative vault path to NFC POSIX form or returns null if unsafe. */
export function normalizeVaultPath(raw: string): VaultPath | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (
    hasControlChar(raw) ||
    raw.includes('\\') ||
    raw.startsWith('/') ||
    raw.endsWith('/') ||
    WINDOWS_DRIVE_RE.test(raw)
  ) {
    return null;
  }
  const normalized = raw.normalize('NFC');
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return null;
    }
  }
  return normalized;
}

export function requireVaultPath(raw: string, op: string): VaultPath {
  const normalized = normalizeVaultPath(raw);
  if (normalized === null) {
    throw new Error(`Invalid VaultPath "${raw}" in ${op}.`);
  }
  return normalized;
}

/** Type guard checking whether a value is already a normalized `VaultPath`. */
export function isValidVaultPath(value: unknown): value is VaultPath {
  return typeof value === 'string' && normalizeVaultPath(value) === value;
}
