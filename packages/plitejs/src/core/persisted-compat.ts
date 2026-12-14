import type {
  Descendant,
  EditorDocumentValue,
  EditorSchemaIdentity,
} from '../interfaces';
import { readNamedRootChildren } from '../internal/root-location';
import { isRecord, jsonEqual } from './change/json';
import {
  canonicalRecordJson,
  collectRecordStore,
  collectValueRecords,
  getAttachedValueRecords,
  getRecordIds,
  getRecordSetVersion,
  hasValueRecords,
  readRecord,
  type RecordStore,
} from './record-store';
import { createSchemaMismatchError } from './schema-compiler/canonical';
import { uniquePropertiesOf } from './schema-compiler/derived-queries';
import type { CompiledEditorSchema } from './schema-compiler/types';

export type CompatibleSchemaMismatch = Readonly<{
  current: EditorSchemaIdentity;
  source: EditorSchemaIdentity;
}>;

const collectAuthoredEntries = (node: unknown): readonly unknown[] => {
  if (!isRecord(node) || !Array.isArray(node.authored)) return [];

  return node.authored;
};

const isElementNode = (
  node: unknown
): node is Readonly<{ children: readonly Descendant[] }> =>
  isRecord(node) && Array.isArray(node.children);

const hasLostAuthoredNodes = (
  before: readonly Descendant[],
  after: readonly Descendant[]
): boolean => {
  if (before === after) return false;
  if (before.length !== after.length) return true;

  for (let index = 0; index < before.length; index += 1) {
    const left = before[index];
    const right = after[index];

    if (left === right) continue;
    const beforeAuthored = collectAuthoredEntries(left);

    if (beforeAuthored.length > 0) {
      const afterAuthored = collectAuthoredEntries(right);

      for (const entry of beforeAuthored) {
        if (!afterAuthored.some((candidate) => jsonEqual(entry, candidate))) {
          return true;
        }
      }
    }
    if (isElementNode(left) && isElementNode(right)) {
      if (hasLostAuthoredNodes(left.children, right.children)) return true;
    } else if (isElementNode(left) !== isElementNode(right)) {
      return true;
    }
  }

  return false;
};

const hasLostAuthoredEntries = (
  before: EditorDocumentValue,
  after: EditorDocumentValue
): boolean => {
  if (before === after) return false;
  if (hasLostAuthoredNodes(before.children, after.children)) return true;

  const beforeRoots = before.roots;
  const afterRoots = after.roots;

  if (!beforeRoots) return false;

  for (const [root, nodes] of Object.entries(beforeRoots)) {
    const nextNodes = readNamedRootChildren(afterRoots, root);

    if (!nextNodes || hasLostAuthoredNodes(nodes, nextNodes)) return true;
  }

  return false;
};

/**
 * Verifies every input record entry survived record collection under the
 * target schema's `recordSets` rules (including `namedBy` filtering).
 *
 * @internal
 */
export const assertNoDroppedInputRecords = (
  input: Readonly<{ records?: unknown }>,
  collected: RecordStore,
  mismatch: CompatibleSchemaMismatch
): void => {
  const attached = getAttachedValueRecords(input);

  if (attached !== undefined) {
    for (const set of Object.keys(attached)) {
      const version = getRecordSetVersion(collected, set);

      for (const id of getRecordIds(attached, set)) {
        if (!version || readRecord(version, id) === undefined) {
          throw createSchemaMismatchError(mismatch.source, mismatch.current);
        }
      }
    }

    return;
  }

  if (!isRecord(input.records)) return;

  for (const [set, entries] of Object.entries(input.records)) {
    if (!isRecord(entries)) continue;
    const version = getRecordSetVersion(collected, set);

    for (const id of Object.keys(entries)) {
      if (!version || readRecord(version, id) === undefined) {
        throw createSchemaMismatchError(mismatch.source, mismatch.current);
      }
    }
  }
};

const hasDuplicateUniqueValues = (
  document: EditorDocumentValue,
  schema: CompiledEditorSchema
): boolean => {
  const properties = uniquePropertiesOf(schema);

  if (properties.size === 0) return false;
  const keys = [...properties.keys()];
  const held = new Map<string, Set<string>>(
    keys.map((key) => [key, new Set<string>()])
  );
  const visitNodes = (nodes: readonly Descendant[]): boolean => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      for (const key of keys) {
        const raw = (node as Readonly<Record<string, unknown>>)[key];

        if (raw === undefined) continue;
        const encoded =
          typeof raw === 'string'
            ? `\u0000${raw}`
            : `\u0001${canonicalRecordJson(raw)}`;
        const values = held.get(key);

        if (values?.has(encoded)) return true;
        values?.add(encoded);
      }
      if (node.children.length > 0 && visitNodes(node.children)) return true;
    }

    return false;
  };

  if (visitNodes(document.children)) return true;
  if (document.roots) {
    for (const root of Object.keys(document.roots).sort()) {
      const nodes = readNamedRootChildren(document.roots, root);

      if (nodes && visitNodes(nodes)) return true;
    }
  }

  return false;
};

/**
 * Verifies a same-version different-fingerprint persisted envelope neither
 * triggers unique-value rewrites nor loses authored members or collected
 * records during post-fit admission.
 *
 * @internal
 */
export const assertCompatiblePostFitAdmission = (
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  compiled: CompiledEditorSchema | null,
  mismatch: CompatibleSchemaMismatch,
  collectedRecords?: RecordStore,
  inputRecords?: unknown
): void => {
  if (compiled) {
    if (hasDuplicateUniqueValues(before, compiled)) {
      throw createSchemaMismatchError(mismatch.source, mismatch.current);
    }

    if (inputRecords !== undefined) {
      if (isRecord(inputRecords)) {
        const collected =
          collectedRecords ??
          collectRecordStore(inputRecords, compiled.recordSets);

        assertNoDroppedInputRecords(
          { records: inputRecords },
          collected,
          mismatch
        );
      }
    } else if (hasValueRecords(before)) {
      const collected =
        collectedRecords ?? collectValueRecords(before, compiled.recordSets);

      assertNoDroppedInputRecords(before, collected, mismatch);
    }
  }
  if (hasLostAuthoredEntries(before, after)) {
    throw createSchemaMismatchError(mismatch.source, mismatch.current);
  }
};
