import type { DocumentJSON } from '../../core';
import { cloneJson, isRecord } from '../../internal/engine-kit';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../lens/sensitivity';
import {
  readDocumentSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from '../../lens/sensitivity-document';
import type { DocId, DocSummary } from '../types';
import { getPlainText, isSafeObjectKey } from '../value-utils.internal';
import type { QueryStore } from './docs';
import type {
  DocQuerySpec,
  SqliteRow,
  SqliteValue,
  WorkspaceQueryIngestDoc,
} from './types';

/** Extracts plain searchable text from a DocumentJSON's children and named roots. */
export function extractDocumentBodyText(doc: DocumentJSON): string {
  const roots = Object.entries(doc.roots ?? {})
    .filter(([name]) => isSafeObjectKey(name))
    .map(([, nodes]) => nodes);
  return [doc.children, ...roots]
    .map((nodes) => (Array.isArray(nodes) ? getPlainText(nodes) : ''))
    .join(' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

/** What both clearances allow. One that the lattice doesn't know allows the least. */
function meetClearance(
  lattice: SensitivityLattice,
  storeClearance: SensitivityLabel | undefined,
  queryClearance: SensitivityLabel | undefined
): SensitivityLabel | undefined {
  const normalize = (label: SensitivityLabel): SensitivityLabel => {
    try {
      return lattice.normalize(label);
    } catch {
      return lattice.bottom;
    }
  };
  const [a, b] = [storeClearance, queryClearance].flatMap((label) =>
    label ? [normalize(label)] : []
  );
  if (!a || !b) return a;
  const { level } = lattice.rankOf(a.level) <= lattice.rankOf(b.level) ? a : b;
  const compartments = (a.compartments ?? []).filter((name) =>
    b.compartments?.includes(name)
  );
  return lattice.normalize({ compartments, level });
}

/** The clearance of one read. A caller can lower what the store allows, and can't swap its lattice. */
export function resolveClearance(
  { clearance, lattice }: Pick<QueryStore, 'clearance' | 'lattice'>,
  spec: Pick<DocQuerySpec, 'clearance' | 'sensitivityLattice'> = {}
): SensitivityLabel | undefined {
  const other = spec.sensitivityLattice;
  if (other && other.fingerprint !== lattice.fingerprint) {
    throw new Error(
      'Cannot override WorkspaceQueryStore sensitivityLattice with a different lattice'
    );
  }
  return meetClearance(lattice, clearance, spec.clearance);
}

export const joinLabels = (
  lattice: SensitivityLattice,
  a: SensitivityLabel | undefined,
  b: SensitivityLabel | undefined
): SensitivityLabel | undefined => (a && b ? lattice.join(a, b) : (a ?? b));

/** Joins every label that a document brings along. */
export function readIngestLabel(
  { document, properties, sensitivity, summary }: WorkspaceQueryIngestDoc,
  lattice: SensitivityLattice,
  labelProperty: string
): SensitivityLabel | undefined {
  const labels = [
    { [labelProperty]: sensitivity },
    properties ?? summary?.properties,
    { [labelProperty]: summary?.sensitivity },
  ].map((holder) =>
    readExplicitSensitivityLabelFailClosed(holder, lattice, labelProperty)
  );
  if (document) {
    const options = { labelProperty, lattice };
    const { maxLabel } = readDocumentSensitivity(document, options);
    if (!lattice.equals(maxLabel, lattice.bottom)) labels.push(maxLabel);
  }
  return labels.reduce((all, label) => joinLabels(lattice, all, label));
}

export interface StoredLabel {
  /** Nobody can tell what the label was, so no clearance is enough. */
  readonly corrupted: boolean;
  readonly sensitivity?: SensitivityLabel;
}

export function readStoredLabel(
  raw: SqliteValue | undefined,
  lattice: SensitivityLattice
): StoredLabel {
  if ((raw ?? '') === '') return { corrupted: false };
  try {
    const sensitivity = lattice.normalize(JSON.parse(raw as string));
    return { corrupted: false, sensitivity };
  } catch {
    return { corrupted: true };
  }
}

/** The label of a row joined with that of its document, or null when the caller may not see that row. */
export function readVisibleLabel(
  row: SqliteRow,
  clearance: SensitivityLabel | undefined,
  lattice: SensitivityLattice
): Readonly<{ sensitivity?: SensitivityLabel }> | null {
  const own = readStoredLabel(row.sensitivity_json, lattice);
  const parent = readStoredLabel(row.doc_sensitivity_json, lattice);
  const sensitivity = joinLabels(lattice, own.sensitivity, parent.sensitivity);
  const isVisible =
    !clearance ||
    (!own.corrupted &&
      !parent.corrupted &&
      (!sensitivity || lattice.dominates(clearance, sensitivity)));
  if (!isVisible) return null;
  return sensitivity ? { sensitivity } : {};
}

/** A cell that isn't JSON reads as an empty one. */
function parseJson(raw: SqliteValue | undefined): unknown {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

export function parseJsonObject(
  raw: SqliteValue | undefined
): Record<string, unknown> {
  const value = parseJson(raw);
  return isRecord(value) ? value : {};
}

function parseJsonStrings(raw: SqliteValue | undefined): readonly string[] {
  const value = parseJson(raw);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** The summary of a row, or null when the caller may not see that row. */
export function readVisibleSummary(
  row: SqliteRow,
  clearance: SensitivityLabel | undefined,
  lattice: SensitivityLattice
): DocSummary | null {
  const label = readVisibleLabel(row, clearance, lattice);
  if (!label) return null;
  const id = String(row.doc_id ?? '') as DocId;
  const { body_text: bodyText, title, updated_at: at, version } = row;
  return {
    aliases: parseJsonStrings(row.aliases_json),
    ...(typeof bodyText === 'string' && bodyText ? { bodyText } : {}),
    docId: id,
    id,
    properties: cloneJson(parseJsonObject(row.properties_json)),
    ...label,
    tags: parseJsonStrings(row.tags_json),
    title: typeof title === 'string' ? title : '',
    updatedAt: typeof at === 'number' ? at : 0,
    version: typeof version === 'number' ? version : 0,
  };
}
