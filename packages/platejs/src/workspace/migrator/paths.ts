import { stripControlChars } from './policy';

const WINDOWS_RESERVED_NAMES = new Set([
  'aux',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'con',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
  'nul',
  'prn',
]);

const RESERVED_CONTROL_SEGMENTS = new Set([
  '.git',
  '.obsidian',
  '.trash',
  '.workspace',
  '__macosx',
  'logseq',
]);

/** Evaluates sanitize migrated segment in the workspace migrator and CloudSafe import engine. */
export function sanitizeMigratedSegment(
  raw: string,
  fallback = 'untitled'
): string {
  const nfc = raw.normalize('NFC');
  let cleaned = stripControlChars(nfc)
    .replaceAll(/[<>:"/\\|?*#]/g, '-')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');

  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') {
    cleaned = fallback;
  }

  const dotIdx = cleaned.lastIndexOf('.');
  const stem = dotIdx > 0 ? cleaned.slice(0, dotIdx) : cleaned;
  const ext = dotIdx > 0 ? cleaned.slice(dotIdx) : '';
  const lowerStem = stem.toLowerCase();

  if (
    WINDOWS_RESERVED_NAMES.has(lowerStem) ||
    RESERVED_CONTROL_SEGMENTS.has(cleaned.toLowerCase())
  ) {
    cleaned = `doc-${stem}${ext}`;
  }

  if (cleaned.length > 120) {
    cleaned = `${stem.slice(0, 100)}${ext}`;
  }
  return cleaned;
}

/** Evaluates sanitize migrated vault path in the workspace migrator and CloudSafe import engine. */
export function sanitizeMigratedVaultPath(
  rawPath: string,
  options?: Readonly<{
    defaultExt?: string;
    prefixDir?: string;
  }>
): string {
  const normalized = rawPath.normalize('NFC').replaceAll('\\', '/');
  const rawSegments = normalized
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..');

  const safeSegments: string[] = [];
  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i];
    if (RESERVED_CONTROL_SEGMENTS.has(seg.toLowerCase())) continue;
    safeSegments.push(
      sanitizeMigratedSegment(
        seg,
        i === rawSegments.length - 1 ? 'untitled' : 'folder'
      )
    );
  }

  if (safeSegments.length === 0) {
    safeSegments.push('untitled');
  }

  if (options?.defaultExt) {
    const lastIdx = safeSegments.length - 1;
    const last = safeSegments[lastIdx];
    if (!last.toLowerCase().endsWith(options.defaultExt.toLowerCase())) {
      const dotIdx = last.lastIndexOf('.');
      const stem = dotIdx > 0 ? last.slice(0, dotIdx) : last;
      safeSegments[lastIdx] = `${stem}${options.defaultExt}`;
    }
  }

  if (options?.prefixDir) {
    const prefix = sanitizeMigratedSegment(options.prefixDir, 'docs');
    if (safeSegments[0]?.toLowerCase() !== prefix.toLowerCase()) {
      return `${prefix}/${safeSegments.join('/')}`;
    }
  }

  return safeSegments.join('/');
}

export function allocateUniqueVaultPath(
  desiredPath: string,
  usedLowerPaths: Set<string>
): Readonly<{ collided: boolean; path: string }> {
  const lower = desiredPath.toLowerCase();
  if (!usedLowerPaths.has(lower)) {
    usedLowerPaths.add(lower);
    return { collided: false, path: desiredPath };
  }
  const slashIdx = desiredPath.lastIndexOf('/');
  const dir = slashIdx !== -1 ? desiredPath.slice(0, slashIdx + 1) : '';
  const file = slashIdx !== -1 ? desiredPath.slice(slashIdx + 1) : desiredPath;
  const dotIdx = file.lastIndexOf('.');
  const stem = dotIdx > 0 ? file.slice(0, dotIdx) : file;
  const ext = dotIdx > 0 ? file.slice(dotIdx) : '';

  let suffix = 2;
  while (true) {
    const candidate = `${dir}${stem}-${suffix}${ext}`;
    const candidateLower = candidate.toLowerCase();
    if (!usedLowerPaths.has(candidateLower)) {
      usedLowerPaths.add(candidateLower);
      return { collided: true, path: candidate };
    }
    suffix += 1;
  }
}

export function normalizeLookupKey(raw: string): string {
  return raw
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\.(md|markdown|html|htm|docx)$/i, '')
    .replaceAll(/[_\s]+/g, ' ');
}

export function escapeWikilinkAlias(raw: string): string {
  return raw.replaceAll('|', '\\|').replaceAll('#', '\\#').trim();
}
