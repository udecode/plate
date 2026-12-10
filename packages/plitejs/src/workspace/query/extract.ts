import { isRecord } from '../../core/change/json';
import { isInternalRecordSet } from '../../core/change/v4/types';
import { persistentMapEntries } from '../../core/persistent-map';
import { AUTHORED_INTERNAL_RECORD_SETS } from '../../core/record-policy';
import { getValueRecords } from '../../core/record-store';
import { sha256HexSync } from '../../core/sha256';
import type { EditorDocumentValue } from '../../interfaces/editor';
import { ElementApi } from '../../interfaces/element';
import type { Descendant } from '../../interfaces/node';
import { TextApi } from '../../interfaces/text';
import { compareCodePoints } from '../shape-filter';
import type { DocSummary } from '../types';
import { WorkspaceQueryError } from './errors';

const collectNodeText = (node: Descendant, chunks: string[]): void => {
  if (TextApi.isText(node)) {
    if (node.text.length > 0) {
      chunks.push(node.text);
    }

    return;
  }
  if (!ElementApi.isElement(node)) return;

  const beforeLen = chunks.length;

  for (const child of node.children) {
    collectNodeText(child, chunks);
  }
  if (chunks.length > beforeLen) {
    chunks.push('\n');
  }
};

/**
 * Extracts plain searchable text from a document's primary `.children` and named `.roots`
 * without touching `.records` (avoiding lazy record materialization on large bases).
 */
export const extractDocumentBodyText = (
  document: EditorDocumentValue
): string => {
  const chunks: string[] = [];

  for (const child of document.children) {
    collectNodeText(child, chunks);
  }
  if (document.roots) {
    for (const rootKey of Object.keys(document.roots).sort()) {
      if (!Object.hasOwn(document.roots, rootKey)) continue;
      const rootChildren = document.roots[rootKey];

      if (!Array.isArray(rootChildren)) continue;
      for (const child of rootChildren) {
        collectNodeText(child, chunks);
      }
    }
  }

  return chunks
    .join('')
    .replaceAll(/\n{2,}/g, '\n')
    .trim();
};

const hasNonFiniteNumber = (val: unknown, seen: Set<object>): boolean => {
  if (typeof val === 'number') return !Number.isFinite(val);
  if (val === null || typeof val !== 'object') return false;
  if (seen.has(val)) return false;
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      return val.some((item) => hasNonFiniteNumber(item, seen));
    }
    for (const key of Object.keys(val)) {
      if (hasNonFiniteNumber((val as Record<string, unknown>)[key], seen)) {
        return true;
      }
    }

    return false;
  } finally {
    seen.delete(val);
  }
};

/**
 * Normalizes a JSON value (`-0 -> 0`, rejecting non-finite numbers) and encodes it
 * as canonical sorted-key JSON text matching SQLite JSON1 comparisons.
 */
export const canonicalizeJsonText = (value: unknown): string => {
  const seen = new Set<object>();

  const encode = (val: unknown): string => {
    if (val === null) return 'null';
    if (typeof val === 'boolean') return val ? 'true' : 'false';
    if (typeof val === 'string') return JSON.stringify(val);
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `Non-finite number (${String(val)}) is not valid JSON.`
        );
      }

      return JSON.stringify(Object.is(val, -0) ? 0 : val);
    }
    if (Array.isArray(val)) {
      if (seen.has(val)) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'Circular JSON value is not supported.'
        );
      }
      seen.add(val);
      try {
        return `[${val.map((item) => encode(item)).join(',')}]`;
      } finally {
        seen.delete(val);
      }
    }
    if (isRecord(val)) {
      if (seen.has(val)) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'Circular JSON value is not supported.'
        );
      }
      seen.add(val);
      try {
        const parts: string[] = [];

        for (const key of Object.keys(val).sort(compareCodePoints)) {
          const entry = val[key];

          if (entry !== undefined) {
            parts.push(`${JSON.stringify(key)}:${encode(entry)}`);
          }
        }

        return `{${parts.join(',')}}`;
      } finally {
        seen.delete(val);
      }
    }

    throw new WorkspaceQueryError(
      'invalid-query',
      `Unsupported non-JSON value type "${typeof val}".`
    );
  };

  return encode(value);
};

/**
 * Canonicalizes a filter operand JSON value, returning `null` if it contains any non-finite
 * number (`NaN`/`Infinity`) which can never equal any valid stored JSON value.
 */
export const tryCanonicalizeFilterJson = (value: unknown): string | null => {
  if (hasNonFiniteNumber(value, new Set())) return null;

  return canonicalizeJsonText(value);
};

/**
 * Extracts all public document-scoped `#1` records as canonical JSON text strings,
 * excluding internal engine record sets (`shared-state`, `record-meta`, `authored-*`).
 */
export const extractPublicDocumentRecords = (
  document: EditorDocumentValue
): Readonly<Record<string, Readonly<Record<string, string>>>> => {
  const store = getValueRecords(document);
  const out: Record<string, Readonly<Record<string, string>>> = Object.create(
    null
  );

  for (const setName of Object.keys(store).sort()) {
    if (
      isInternalRecordSet(setName) ||
      AUTHORED_INTERNAL_RECORD_SETS.has(setName)
    ) {
      continue;
    }
    const tree = store[setName];

    if (!tree) continue;
    const setRows: Record<string, string> = Object.create(null);
    let count = 0;

    for (const [id, stored] of persistentMapEntries(tree)) {
      setRows[id] = stored.text;
      count += 1;
    }
    if (count > 0) {
      out[setName] = Object.freeze(setRows);
    }
  }

  return Object.freeze(out);
};

/** Computes a deterministic content hash covering summary, body text, and public records. */
export const computeDocContentHash = (
  summaryJson: string,
  bodyText: string,
  recordsFingerprint = ''
): string =>
  sha256HexSync(`${summaryJson}\0${bodyText}\0${recordsFingerprint}`);

/** Computes a deterministic fingerprint over a document's canonical public record map. */
export const computeRecordsFingerprint = (
  records: Readonly<Record<string, Readonly<Record<string, string>>>>
): string => {
  const parts: string[] = [];

  for (const setName of Object.keys(records).sort()) {
    const entries = records[setName];

    if (!entries) continue;
    for (const recordId of Object.keys(entries).sort()) {
      const val = entries[recordId];

      if (val !== undefined) {
        parts.push(`${setName}\u001F${recordId}\u001F${val}`);
      }
    }
  }

  return parts.length === 0 ? '' : sha256HexSync(parts.join('\u001E'));
};

/** Returns true if a record set name is eligible for derived query indexing. */
export const isPublicQueryRecordSet = (setName: string): boolean =>
  setName.length > 0 &&
  !isInternalRecordSet(setName) &&
  !AUTHORED_INTERNAL_RECORD_SETS.has(setName);

/** Normalizes an incoming `DocSummary` JSON payload for storage. */
export const serializeSummaryJson = (summary: DocSummary): string =>
  canonicalizeJsonText(summary);
