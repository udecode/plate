import { isRecord } from '../../internal/engine-kit';
import { utf8Size } from '../canonical-json';
import {
  type MemoryProvenance,
  type MemoryScopeBinding,
  computeMemoryPayloadSha256,
  unixLines,
} from './entries';
import { type MemoryScreenResult, screenMemoryContent } from './screening';

/** Most bytes of one import. */
export const MAX_MEMORY_IMPORT_BYTES = 262_144;
const MAX_IMPORT_ITEMS = 100;

/** A memory from an import that waits for its owner. */
export type MemoryImportCandidate = Readonly<{
  content: string;
  index: number;
  payloadSha256: string;
  provenance: MemoryProvenance;
  screen: MemoryScreenResult;
  status: 'pending_confirm';
  tags: readonly string[];
}>;

type MemoryImportRejection = Readonly<{
  index: number;
  reason: string;
  ruleIds: readonly string[];
}>;

type RawMemory = Readonly<{
  content: string;
  label?: string;
  tags?: readonly string[];
}>;

function readJson(source: string): RawMemory[] | string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(source);
  } catch {
    return 'import-json-invalid';
  }
  const list = isRecord(parsed) ? parsed.memories : parsed;

  if (!Array.isArray(list)) return 'import-json-shape-invalid';

  return list.flatMap((entry): RawMemory[] => {
    if (typeof entry === 'string') return [{ content: entry }];
    if (!entry || typeof entry !== 'object') return [];
    const { content, fact, sourceLabel, tags, text } = entry;

    return [
      {
        content:
          [content, text, fact].find((field) => typeof field === 'string') ??
          '',
        label: typeof sourceLabel === 'string' ? sourceLabel : undefined,
        tags: Array.isArray(tags)
          ? tags.filter((tag) => typeof tag === 'string')
          : undefined,
      },
    ];
  });
}

const readMarkdown = (source: string): RawMemory[] =>
  unixLines(source)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => !line.startsWith('#'))
    .map((line) => line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
    .map((content) => ({ content }));

const rejectionOf = (screen: MemoryScreenResult): string => {
  if (screen.hasCloudSafeDeny) return 'cloudsafe-denied';
  if (screen.hasBlockedDirectives) return 'prompt-injection-blocked';

  return screen.hasSecretsOrPii
    ? 'secret-or-pii-blocked'
    : 'invalid-memory-content';
};

/** Reads and screens memories that a person brings along. None is active yet. */
export function parseImportedMemories(
  raw: string,
  format: 'auto' | 'json' | 'markdown' = 'auto',
  scopeBinding: MemoryScopeBinding = { projectId: null, scope: 'global' }
): Readonly<{
  items: readonly MemoryImportCandidate[];
  ok: boolean;
  reason?: string;
  rejected: readonly MemoryImportRejection[];
  truncated: boolean;
}> {
  const refuse = (reason: string) => ({
    items: [],
    ok: false,
    reason,
    rejected: [],
    truncated: false,
  });

  if (typeof raw !== 'string' || raw.includes('\0')) {
    return refuse('invalid-import-payload');
  }
  if (utf8Size(raw) > MAX_MEMORY_IMPORT_BYTES) {
    return refuse('import-payload-too-large');
  }
  const source = raw.trim();

  if (!source) return refuse('import-payload-empty');
  const isJson = format === 'auto' ? /^[[{]/.test(source) : format === 'json';
  const entries = isJson ? readJson(source) : readMarkdown(source);

  if (typeof entries === 'string') return refuse(entries);
  const items: MemoryImportCandidate[] = [];
  const rejected: MemoryImportRejection[] = [];

  for (const [index, entry] of entries.slice(0, MAX_IMPORT_ITEMS).entries()) {
    const screen = screenMemoryContent(entry);
    const { normalizedContent: content, normalizedTags: tags } = screen;

    if (!screen.ok) {
      rejected.push({
        index,
        reason: rejectionOf(screen),
        ruleIds: screen.findings.map(({ ruleId }) => ruleId),
      });
      continue;
    }
    items.push({
      content,
      index,
      payloadSha256: computeMemoryPayloadSha256({
        ...scopeBinding,
        content,
        pinned: false,
        tags,
      }),
      provenance: {
        channel: 'import_http',
        sourceKind: 'imported',
        sourceLabel: entry.label ?? 'import-memory',
        taint: 'untrusted_external',
      },
      screen,
      status: 'pending_confirm',
      tags,
    });
  }

  return {
    items,
    ok: true,
    rejected,
    truncated: entries.length > MAX_IMPORT_ITEMS,
  };
}
