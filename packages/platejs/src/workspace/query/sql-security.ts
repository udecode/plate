import type { DocumentJSON } from '../../core';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../lens/sensitivity';
import {
  readDocumentSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from '../../lens/sensitivity-document';
import type { DocId, DocSummary } from '../types';
import {
  cloneValue,
  getPlainText,
  isSafeObjectKey,
} from '../value-utils.internal';
import type { SqliteRow, SqliteValue, WorkspaceQueryIngestDoc } from './types';

/** Extracts plain searchable text from a DocumentJSON's children and named roots. */
export function extractDocumentBodyText(doc: DocumentJSON): string {
  const chunks: string[] = [];
  if (Array.isArray(doc.children)) {
    const main = getPlainText(doc.children);
    if (main.length > 0) chunks.push(main);
  }
  if (doc.roots && typeof doc.roots === 'object') {
    for (const key of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(key) || !Object.hasOwn(doc.roots, key)) continue;
      const rootNodes = doc.roots[key];
      if (Array.isArray(rootNodes)) {
        const rootText = getPlainText(rootNodes);
        if (rootText.length > 0) chunks.push(rootText);
      }
    }
  }
  return chunks.join(' ').replace(/\s+/g, ' ').trim();
}

export function meetClearance(
  lattice: SensitivityLattice,
  storeClearance: SensitivityLabel | undefined,
  queryClearance: SensitivityLabel | undefined
): SensitivityLabel | undefined {
  if (!storeClearance && !queryClearance) return undefined;
  const safeNorm = (label: SensitivityLabel): SensitivityLabel => {
    try {
      return lattice.normalize(label);
    } catch {
      return lattice.bottom;
    }
  };
  if (!storeClearance) return safeNorm(queryClearance as SensitivityLabel);
  if (!queryClearance) return safeNorm(storeClearance);
  const a = safeNorm(storeClearance);
  const b = safeNorm(queryClearance);
  const minRank = Math.min(lattice.rankOf(a.level), lattice.rankOf(b.level));
  const level = lattice.levels[Math.max(0, minRank)];
  const aComps = new Set(a.compartments);
  const shared = (b.compartments ?? []).filter((c) => aComps.has(c));
  return lattice.normalize(
    shared.length > 0 ? { compartments: shared, level } : { level }
  );
}

export function resolveEffectiveSecurity(
  lattice: SensitivityLattice,
  storeClearance: SensitivityLabel | undefined,
  specLattice: SensitivityLattice | undefined,
  specClearance: SensitivityLabel | undefined
): {
  readonly clearance: SensitivityLabel | undefined;
  readonly effLattice: SensitivityLattice;
} {
  if (specLattice && specLattice.fingerprint !== lattice.fingerprint) {
    throw new Error(
      'Cannot override WorkspaceQueryStore sensitivityLattice with a different lattice'
    );
  }
  return {
    clearance: meetClearance(lattice, storeClearance, specClearance),
    effLattice: lattice,
  };
}

export function resolveIngestSensitivity(
  item: WorkspaceQueryIngestDoc,
  props: Readonly<Record<string, unknown>>,
  lattice: SensitivityLattice,
  labelProperty: string
): SensitivityLabel | undefined {
  let acc: SensitivityLabel | undefined;
  const absorb = (label: SensitivityLabel | undefined) => {
    if (!label) return;
    acc = acc ? lattice.join(acc, label) : label;
  };
  const absorbProp = (obj: Readonly<Record<string, unknown>>) => {
    absorb(readExplicitSensitivityLabelFailClosed(obj, lattice, labelProperty));
  };
  if (item.sensitivity !== undefined) {
    absorbProp({ [labelProperty]: item.sensitivity });
  }
  absorbProp(props);
  if (item.summary?.sensitivity !== undefined) {
    absorbProp({ [labelProperty]: item.summary.sensitivity });
  }
  if (item.document) {
    const readSensitivity = readDocumentSensitivity as unknown as (
      doc: DocumentJSON,
      options: Readonly<{
        labelProperty: string;
        lattice: typeof lattice;
      }>
    ) => ReturnType<typeof readDocumentSensitivity>;
    const summary = readSensitivity(item.document, {
      labelProperty,
      lattice,
    });
    if (!lattice.equals(summary.maxLabel, lattice.bottom)) {
      absorb(summary.maxLabel);
    }
  }
  return acc;
}

export function parseStoredSensitivity(
  raw: SqliteValue | undefined,
  lattice: SensitivityLattice
): {
  readonly corrupted: boolean;
  readonly sensitivity: SensitivityLabel | undefined;
} {
  if (raw === null || raw === undefined || raw === '') {
    return { corrupted: false, sensitivity: undefined };
  }
  if (typeof raw !== 'string') {
    return { corrupted: true, sensitivity: undefined };
  }
  try {
    return {
      corrupted: false,
      sensitivity: lattice.normalize(JSON.parse(raw)),
    };
  } catch {
    return { corrupted: true, sensitivity: undefined };
  }
}

export function parseJsonObject(
  raw: SqliteValue | undefined
): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed JSON and fall back to empty object.
  }
  return {};
}

function parseJsonStringArray(raw: SqliteValue | undefined): readonly string[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : [];
  } catch {
    return [];
  }
}

export function rowToDocSummary(
  row: SqliteRow,
  lattice: SensitivityLattice
): {
  readonly corrupted: boolean;
  readonly sensitivity: SensitivityLabel | undefined;
  readonly summary: DocSummary;
} {
  const id = String(row.doc_id ?? '') as DocId;
  const { corrupted, sensitivity } = parseStoredSensitivity(
    row.sensitivity_json,
    lattice
  );
  const summary: DocSummary = {
    aliases: parseJsonStringArray(row.aliases_json),
    ...(typeof row.body_text === 'string' && row.body_text.length > 0
      ? { bodyText: row.body_text }
      : {}),
    docId: id,
    id,
    properties: cloneValue(parseJsonObject(row.properties_json)),
    ...(sensitivity ? { sensitivity } : {}),
    tags: parseJsonStringArray(row.tags_json),
    title: typeof row.title === 'string' ? row.title : '',
    updatedAt: typeof row.updated_at === 'number' ? row.updated_at : 0,
    version: typeof row.version === 'number' ? row.version : 0,
  };
  return { corrupted, sensitivity, summary };
}

export function isRowCleared(
  row: {
    readonly corrupted: boolean;
    readonly sensitivity: SensitivityLabel | undefined;
  },
  clearance: SensitivityLabel | undefined,
  lattice: SensitivityLattice
): boolean {
  if (!clearance) return true;
  if (row.corrupted) return false;
  if (!row.sensitivity) return true;
  try {
    return lattice.dominates(clearance, row.sensitivity);
  } catch {
    return false;
  }
}
