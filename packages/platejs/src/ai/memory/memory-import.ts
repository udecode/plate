import {
  type MemoryProvenance,
  type MemoryScopeBinding,
  UTF8_ENCODER,
  computeMemoryPayloadSha256,
} from './entries';
import { type MemoryScreenResult, screenMemoryContent } from './screening';

/** Maximum number of memory items accepted in one bulk import payload. */
export const MAX_MEMORY_IMPORT_ITEMS = 100;

/** Maximum UTF-8 byte size accepted for a bulk memory import payload. */
export const MAX_MEMORY_IMPORT_BYTES = 262_144;

/** Screened memory candidate ready for confirmation after bulk JSON or Markdown import. */
export type MemoryImportCandidate = Readonly<{
  content: string;
  index: number;
  payloadSha256: string;
  provenance: MemoryProvenance;
  screen: MemoryScreenResult;
  status: 'pending_confirm';
  tags: readonly string[];
}>;

/** Import entry rejected during bulk parsing with its failure reason and triggered rules. */
export type MemoryImportRejectedItem = Readonly<{
  index: number;
  reason: string;
  ruleIds: readonly string[];
}>;

/** Aggregate outcome of parsing and screening a bulk memory import payload. */
export type MemoryImportParseResult = Readonly<{
  items: readonly MemoryImportCandidate[];
  ok: boolean;
  reason?: string;
  rejected: readonly MemoryImportRejectedItem[];
  truncated: boolean;
}>;

/** Parses and screens JSON or Markdown memory exports into pending candidates and rejection reports. */
export function parseImportedMemories(
  raw: string,
  format: 'auto' | 'json' | 'markdown' = 'auto',
  scopeBinding: MemoryScopeBinding = Object.freeze({
    projectId: null,
    scope: 'global',
  })
): MemoryImportParseResult {
  if (typeof raw !== 'string' || raw.includes('\0')) {
    return Object.freeze({
      items: Object.freeze([]),
      ok: false,
      reason: 'invalid-import-payload',
      rejected: Object.freeze([]),
      truncated: false,
    });
  }

  const rawBytes = UTF8_ENCODER.encode(raw).length;
  if (rawBytes > MAX_MEMORY_IMPORT_BYTES) {
    return Object.freeze({
      items: Object.freeze([]),
      ok: false,
      reason: 'import-payload-too-large',
      rejected: Object.freeze([]),
      truncated: false,
    });
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return Object.freeze({
      items: Object.freeze([]),
      ok: false,
      reason: 'import-payload-empty',
      rejected: Object.freeze([]),
      truncated: false,
    });
  }

  const resolvedFormat =
    format === 'auto'
      ? trimmed.startsWith('[') || trimmed.startsWith('{')
        ? 'json'
        : 'markdown'
      : format;

  const rawEntries: Array<{
    content: string;
    label?: string;
    tags?: string[];
  }> = [];

  if (resolvedFormat === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return Object.freeze({
        items: Object.freeze([]),
        ok: false,
        reason: 'import-json-invalid',
        rejected: Object.freeze([]),
        truncated: false,
      });
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as Record<string, unknown>).memories)
        ? ((parsed as Record<string, unknown>).memories as unknown[])
        : null;
    if (!list) {
      return Object.freeze({
        items: Object.freeze([]),
        ok: false,
        reason: 'import-json-shape-invalid',
        rejected: Object.freeze([]),
        truncated: false,
      });
    }
    for (const entry of list) {
      if (typeof entry === 'string') {
        rawEntries.push({ content: entry });
      } else if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>;
        const text =
          typeof obj.content === 'string'
            ? obj.content
            : typeof obj.text === 'string'
              ? obj.text
              : typeof obj.fact === 'string'
                ? obj.fact
                : '';
        const tags = Array.isArray(obj.tags)
          ? obj.tags.filter((t): t is string => typeof t === 'string')
          : undefined;
        const label =
          typeof obj.sourceLabel === 'string' ? obj.sourceLabel : undefined;
        rawEntries.push({ content: text, label, tags });
      }
    }
  } else {
    const lines = trimmed
      .replaceAll('\r\n', '\n')
      .replaceAll('\r', '\n')
      .split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const stripped = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim();
      if (stripped) rawEntries.push({ content: stripped });
    }
  }

  const truncated = rawEntries.length > MAX_MEMORY_IMPORT_ITEMS;
  const bounded = rawEntries.slice(0, MAX_MEMORY_IMPORT_ITEMS);

  const items: MemoryImportCandidate[] = [];
  const rejected: MemoryImportRejectedItem[] = [];

  for (const [i, entry] of bounded.entries()) {
    const screen = screenMemoryContent({
      content: entry.content,
      label: entry.label,
      tags: entry.tags,
    });
    if (!screen.ok) {
      rejected.push(
        Object.freeze({
          index: i,
          reason: screen.hasCloudSafeDeny
            ? 'cloudsafe-denied'
            : screen.hasBlockedDirectives
              ? 'prompt-injection-blocked'
              : screen.hasSecretsOrPii
                ? 'secret-or-pii-blocked'
                : 'invalid-memory-content',
          ruleIds: Object.freeze(screen.findings.map((f) => f.ruleId)),
        })
      );
      continue;
    }

    const payloadSha256 = computeMemoryPayloadSha256({
      ...scopeBinding,
      content: screen.normalizedContent,
      pinned: false,
      tags: screen.normalizedTags,
    });

    items.push(
      Object.freeze({
        content: screen.normalizedContent,
        index: i,
        payloadSha256,
        provenance: Object.freeze({
          channel: 'import_http' as const,
          sourceKind: 'imported' as const,
          sourceLabel: entry.label ?? 'import-memory',
          taint: 'untrusted_external' as const,
        }),
        screen,
        status: 'pending_confirm' as const,
        tags: screen.normalizedTags,
      })
    );
  }

  return Object.freeze({
    items: Object.freeze(items),
    ok: true,
    rejected: Object.freeze(rejected),
    truncated,
  });
}
