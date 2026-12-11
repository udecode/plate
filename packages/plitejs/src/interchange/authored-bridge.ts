import { authoredDocumentCapabilityPoint } from '../core/authored-document-capability';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import {
  getCompiledEditorSchema,
  getPluginContributions,
} from '../core/plugin-registry';
import { AUTHORED_INTERNAL_RECORD_SETS } from '../core/record-policy';
import {
  type Descendant,
  type Editor,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type EditorJsonValue,
  ElementApi,
  type Range,
  TextApi,
} from '../index';
import { isPlainObject, isSafeObjectKey } from './css-safety';
import { warnDiag } from './sanitize';
import type {
  InterchangeAuthoredProjector,
  InterchangeWarningDiagnostic,
} from './types';

export const INTERCHANGE_AUTHORED_KEY = 'authored';

const VALID_AUTHORED_MEMBER_KINDS: ReadonlySet<string> = new Set([
  'as',
  'delete',
  'end',
  'format',
  'held',
  'in',
  'insert',
  'join',
  'joined',
  'reserve',
  'split',
  'unwrap',
  'wrap',
]);

const isValidJsonValue = (
  value: unknown,
  depth = 0
): value is EditorJsonValue => {
  if (depth > 64) return false;
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.every((item) => isValidJsonValue(item, depth + 1));
  }
  if (!isPlainObject(value)) return false;

  for (const [key, item] of Object.entries(value)) {
    if (!isSafeObjectKey(key) || !isValidJsonValue(item, depth + 1)) {
      return false;
    }
  }

  return true;
};

export const readAuthoredMark = (
  record: Readonly<Record<string, unknown>>
): readonly unknown[] | undefined => {
  if (!Object.hasOwn(record, INTERCHANGE_AUTHORED_KEY)) return undefined;
  const raw = record[INTERCHANGE_AUTHORED_KEY];

  return Array.isArray(raw) && raw.length > 0 ? raw : undefined;
};

export const nodesHaveAuthoredMarks = (
  nodes: readonly Descendant[],
  roots?: Readonly<Record<string, readonly Descendant[]>>
): boolean => {
  const visit = (list: readonly Descendant[]): boolean => {
    for (const node of list) {
      if (readAuthoredMark(node)) {
        return true;
      }
      if (ElementApi.isElement(node) && visit(node.children)) return true;
    }

    return false;
  };

  if (visit(nodes)) return true;
  if (roots) {
    for (const rootNodes of Object.values(roots)) {
      if (visit(rootNodes)) return true;
    }
  }

  return false;
};

export const stripAuthoredMarksFromNodes = (
  nodes: readonly Descendant[]
): Readonly<{ nodes: readonly Descendant[]; strippedCount: number }> => {
  let strippedCount = 0;

  const stripRecord = (
    record: Readonly<Record<string, unknown>>,
    nextChildren?: readonly Descendant[]
  ): Descendant => {
    const copy: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(record)) {
      if (key === INTERCHANGE_AUTHORED_KEY) continue;
      copy[key] =
        key === 'children' && nextChildren !== undefined ? nextChildren : value;
    }

    return Object.freeze(copy) as Descendant;
  };

  const visit = (list: readonly Descendant[]): readonly Descendant[] =>
    Object.freeze(
      list.map((node): Descendant => {
        const record = node as Readonly<Record<string, unknown>>;
        const hasAuthored = Object.hasOwn(record, INTERCHANGE_AUTHORED_KEY);
        const mark = readAuthoredMark(record);

        if (mark) strippedCount += mark.length;

        if (TextApi.isText(node)) {
          return hasAuthored ? stripRecord(record) : node;
        }

        const nextChildren = visit(node.children);

        return !hasAuthored && nextChildren === node.children
          ? node
          : stripRecord(record, nextChildren);
      })
    );

  return Object.freeze({ nodes: visit(nodes), strippedCount });
};

export const filterAndValidateAuthoredRecords = (
  records: EditorDocumentRecords | undefined
): Readonly<{
  invalidKeys: readonly string[];
  records: EditorDocumentRecords | undefined;
}> => {
  if (!records) {
    return Object.freeze({
      invalidKeys: Object.freeze([]),
      records: undefined,
    });
  }
  if (!isPlainObject(records)) {
    return Object.freeze({
      invalidKeys: Object.freeze(['<root>']),
      records: undefined,
    });
  }

  const out: Record<string, Record<string, EditorJsonValue>> = {};
  const invalidKeys: string[] = [];
  let hasAny = false;

  for (const [setName, setValue] of Object.entries(records)) {
    if (
      !isSafeObjectKey(setName) ||
      !AUTHORED_INTERNAL_RECORD_SETS.has(setName) ||
      !isPlainObject(setValue)
    ) {
      invalidKeys.push(setName);
      continue;
    }

    const cleanSet: Record<string, EditorJsonValue> = {};

    for (const [entryKey, entryValue] of Object.entries(setValue)) {
      if (!isSafeObjectKey(entryKey) || !isValidJsonValue(entryValue)) {
        invalidKeys.push(`${setName}.${entryKey}`);
        continue;
      }
      cleanSet[entryKey] = entryValue;
    }

    out[setName] = Object.freeze(cleanSet);
    hasAny = true;
  }

  return Object.freeze({
    invalidKeys: Object.freeze(invalidKeys),
    records: hasAny
      ? (Object.freeze(out) as unknown as EditorDocumentRecords)
      : undefined,
  });
};

const isSafeReserveElement = (node: unknown, depth = 0): boolean => {
  if (depth > 32 || !isPlainObject(node)) return false;
  if (!Array.isArray(node.children)) return false;
  if (typeof node.type !== 'string' || node.type.length === 0) return false;

  for (const [key, value] of Object.entries(node)) {
    if (!isSafeObjectKey(key)) return false;
    if (key !== 'children' && !isValidJsonValue(value, depth + 1)) return false;
  }

  return node.children.every((child) => {
    if (!isPlainObject(child)) return false;
    if (typeof child.text === 'string') {
      return isValidJsonValue(child, depth + 1);
    }

    return isSafeReserveElement(child, depth + 1);
  });
};

export const validateAuthoredMembers = (
  raw: unknown
): readonly EditorJsonValue[] | null => {
  if (!Array.isArray(raw)) return null;

  const validated: EditorJsonValue[] = [];

  for (const item of raw) {
    if (
      !isPlainObject(item) ||
      typeof item.kind !== 'string' ||
      !VALID_AUTHORED_MEMBER_KINDS.has(item.kind) ||
      !isValidJsonValue(item)
    ) {
      return null;
    }

    if (
      (item.kind === 'insert' || item.kind === 'delete') &&
      (typeof item.author !== 'string' ||
        item.author.length === 0 ||
        typeof item.change !== 'string' ||
        item.change.length === 0 ||
        (item.move !== undefined &&
          (typeof item.move !== 'string' || item.move.length === 0)))
    ) {
      return null;
    }

    if (
      item.kind === 'format' &&
      (typeof item.key !== 'string' || !isSafeObjectKey(item.key))
    ) {
      return null;
    }

    if (
      item.kind === 'reserve' &&
      item.node !== undefined &&
      !isSafeReserveElement(item.node)
    ) {
      return null;
    }

    validated.push(item);
  }

  return Object.freeze(validated);
};

export const verifyPairedMoveClosure = (
  nodes: readonly Descendant[],
  diagnostics: InterchangeWarningDiagnostic[]
): void => {
  const moveDeletes = new Set<string>();
  const moveInserts = new Set<string>();

  const visit = (list: readonly Descendant[]) => {
    for (const node of list) {
      const raw = readAuthoredMark(node);

      if (raw) {
        for (const member of raw) {
          if (!isPlainObject(member) || typeof member.move !== 'string') {
            continue;
          }
          if (member.kind === 'delete') moveDeletes.add(member.move);
          if (member.kind === 'insert') moveInserts.add(member.move);
        }
      }
      if (ElementApi.isElement(node)) visit(node.children);
    }
  };

  visit(nodes);

  for (const token of moveDeletes) {
    if (!moveInserts.has(token)) {
      diagnostics.push(
        warnDiag(
          'preserved',
          'interchange-authored-invalid',
          'lossy',
          'authored',
          `Authored move token "${token}" has a delete (moveFrom) endpoint without a matching insert (moveTo) endpoint.`
        )
      );
    }
  }
  for (const token of moveInserts) {
    if (!moveDeletes.has(token)) {
      diagnostics.push(
        warnDiag(
          'preserved',
          'interchange-authored-invalid',
          'lossy',
          'authored',
          `Authored move token "${token}" has an insert (moveTo) endpoint without a matching delete (moveFrom) endpoint.`
        )
      );
    }
  }
};

export const projectAuthoredForInterchange = (
  document: EditorDocumentValue,
  projection: 'accepted' | 'proposed',
  options: Readonly<{
    editor?: Editor;
    projectAuthored?: InterchangeAuthoredProjector;
  }>
):
  | Readonly<{
      document: EditorDocumentValue;
      mapLocation?: (root: string, range: Range) => Range | null;
      ok: true;
    }>
  | Readonly<{ message: string; ok: false }> => {
  if (options.projectAuthored) {
    return options.projectAuthored(document, projection);
  }

  if (options.editor) {
    const owner = getEditorRuntimeOwner(options.editor);
    const capability = getPluginContributions(
      owner,
      authoredDocumentCapabilityPoint
    )[0];

    if (capability) {
      const schema = getCompiledEditorSchema(owner);
      const projected = capability.project(document, projection, schema);

      if ('reason' in projected) {
        return Object.freeze({
          message: `Authored projection "${projection}" refused (${String(projected.reason)}).`,
          ok: false,
        });
      }
      if (!projected.ok) {
        return Object.freeze({
          message:
            projected.diagnostics[0]?.message ??
            `Authored projection "${projection}" failed.`,
          ok: false,
        });
      }

      const locationMapper = capability.projectLocationMap(
        document,
        projected.document,
        projection,
        schema
      );

      return Object.freeze({
        document: projected.document,
        mapLocation: (root: string, range: Range) =>
          locationMapper(root).range(range),
        ok: true,
      });
    }
  }

  return Object.freeze({
    message: `Cannot project pending authored marks to "${projection}" without an authored-enabled editor or projectAuthored callback.`,
    ok: false,
  });
};
