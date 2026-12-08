import { authoredDocumentCapabilityPoint } from '../core/authored-document-capability';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import {
  getCompiledEditorSchema,
  getPluginContributions,
} from '../core/plugin-registry';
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
import { isSafeObjectKey } from './css-safety';
import type {
  InterchangeAuthoredProjector,
  InterchangeWarningDiagnostic,
} from './types';

/** Canonical node property key for authored review marks. */
export const INTERCHANGE_AUTHORED_KEY = 'authored';

/** Canonical record sets owned by authored review. */
export const INTERCHANGE_AUTHORED_RECORD_SETS: ReadonlySet<string> = new Set([
  'authored-contexts',
  'authored-events',
  'authored-landed',
  'authored-meta',
  'authored-reserves',
  'authored-verdicts',
]);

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

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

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
    if (!isSafeObjectKey(key)) return false;
    if (!isValidJsonValue(item, depth + 1)) return false;
  }

  return true;
};

/**
 * Recursively check whether any node in `nodes` (or `roots`) holds non-empty
 * pending `authored` review marks.
 */
export const nodesHaveAuthoredMarks = (
  nodes: readonly Descendant[],
  roots?: Readonly<Record<string, readonly Descendant[]>>
): boolean => {
  const visit = (list: readonly Descendant[]): boolean => {
    for (const node of list) {
      const record = node as Readonly<Record<string, unknown>>;
      const raw = Object.hasOwn(record, INTERCHANGE_AUTHORED_KEY)
        ? record[INTERCHANGE_AUTHORED_KEY]
        : undefined;

      if (Array.isArray(raw) && raw.length > 0) return true;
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

/** Strip `authored` marks recursively from a document node tree. */
export const stripAuthoredMarksFromNodes = (
  nodes: readonly Descendant[]
): Readonly<{ nodes: readonly Descendant[]; strippedCount: number }> => {
  let strippedCount = 0;

  const visit = (list: readonly Descendant[]): readonly Descendant[] =>
    Object.freeze(
      list.map((node): Descendant => {
        const record = node as Readonly<Record<string, unknown>>;
        const hasAuthored = Object.hasOwn(record, INTERCHANGE_AUTHORED_KEY);

        if (hasAuthored) {
          const val = record[INTERCHANGE_AUTHORED_KEY];

          if (Array.isArray(val) && val.length > 0) {
            strippedCount += val.length;
          }
        }

        if (TextApi.isText(node)) {
          if (!hasAuthored) return node;
          const copy: Record<string, unknown> = {};

          for (const [key, value] of Object.entries(record)) {
            if (key === INTERCHANGE_AUTHORED_KEY) continue;
            copy[key] = value;
          }

          return Object.freeze(copy) as Descendant;
        }

        const nextChildren = visit(node.children);

        if (!hasAuthored && nextChildren === node.children) return node;
        const copy: Record<string, unknown> = {};

        for (const [key, value] of Object.entries(record)) {
          if (key === INTERCHANGE_AUTHORED_KEY) continue;
          copy[key] = key === 'children' ? nextChildren : value;
        }

        return Object.freeze(copy) as Descendant;
      })
    );

  return Object.freeze({
    nodes: visit(nodes),
    strippedCount,
  });
};

/**
 * Filter a document record map to strictly validated `authored-*` review
 * record sets (rejecting prototype keys and non-authored sets).
 */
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
      !INTERCHANGE_AUTHORED_RECORD_SETS.has(setName)
    ) {
      invalidKeys.push(setName);
      continue;
    }
    if (!isPlainObject(setValue)) {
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
    if (key === 'children') continue;
    if (!isValidJsonValue(value, depth + 1)) return false;
  }

  for (const child of node.children) {
    if (!isPlainObject(child)) return false;
    if (typeof child.text === 'string') {
      if (!isValidJsonValue(child, depth + 1)) return false;
      continue;
    }
    if (!isSafeReserveElement(child, depth + 1)) return false;
  }

  return true;
};

/**
 * Validate a serialized array of `#24` `AuthoredMember` entries, ensuring
 * safe keys, valid member kinds, paired-move token syntax, and structurally
 * valid nested `ReserveMember.node` subtrees.
 */
export const validateAuthoredMembers = (
  raw: unknown
): readonly EditorJsonValue[] | null => {
  if (!Array.isArray(raw)) return null;

  const validated: EditorJsonValue[] = [];

  for (const item of raw) {
    if (!isPlainObject(item)) return null;
    if (
      typeof item.kind !== 'string' ||
      !VALID_AUTHORED_MEMBER_KINDS.has(item.kind)
    ) {
      return null;
    }
    if (!isValidJsonValue(item)) return null;

    if (item.kind === 'insert' || item.kind === 'delete') {
      if (typeof item.author !== 'string' || item.author.length === 0) {
        return null;
      }
      if (typeof item.change !== 'string' || item.change.length === 0) {
        return null;
      }
      if (
        item.move !== undefined &&
        (typeof item.move !== 'string' || item.move.length === 0)
      ) {
        return null;
      }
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

/**
 * Verify that paired `move` tokens across upcasted nodes have matching
 * `delete` (`moveFrom`) and `insert` (`moveTo`) endpoints, reporting a
 * warning if a partial slice or damaged transport severed a move pair.
 */
export const verifyPairedMoveClosure = (
  nodes: readonly Descendant[],
  diagnostics: InterchangeWarningDiagnostic[]
): void => {
  const moveDeletes = new Set<string>();
  const moveInserts = new Set<string>();

  const visit = (list: readonly Descendant[]) => {
    for (const node of list) {
      const record = node as Readonly<Record<string, unknown>>;
      const raw = Object.hasOwn(record, INTERCHANGE_AUTHORED_KEY)
        ? record[INTERCHANGE_AUTHORED_KEY]
        : undefined;

      if (Array.isArray(raw)) {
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
        Object.freeze({
          action: 'preserved',
          code: 'interchange-authored-invalid',
          impact: 'lossy',
          kind: 'authored',
          message: `Authored move token "${token}" has a delete (moveFrom) endpoint without a matching insert (moveTo) endpoint.`,
          severity: 'warning',
        })
      );
    }
  }
  for (const token of moveInserts) {
    if (!moveDeletes.has(token)) {
      diagnostics.push(
        Object.freeze({
          action: 'preserved',
          code: 'interchange-authored-invalid',
          impact: 'lossy',
          kind: 'authored',
          message: `Authored move token "${token}" has an insert (moveTo) endpoint without a matching delete (moveFrom) endpoint.`,
          severity: 'warning',
        })
      );
    }
  }
};

/**
 * Project a document to `'accepted'` or `'proposed'` using either a live
 * editor's `authoredDocumentCapabilityPoint` or an explicit `projectAuthored`
 * callback without adding a hard dependency on the authored review module.
 */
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
        mapLocation: (root: string, range: Range) => {
          const map = locationMapper(root);

          return map.range(range);
        },
        ok: true,
      });
    }
  }

  return Object.freeze({
    message: `Cannot project pending authored marks to "${projection}" without an authored-enabled editor or projectAuthored callback.`,
    ok: false,
  });
};
