import type { EditorJsonValue } from '../interfaces/json';
import { WorkspaceError } from './errors';
import type { DocSummary, ShapeFilter } from './types';
import { isValidDocId } from './url';

const MAX_FILTER_DEPTH = 8;
const MAX_FILTER_NODES = 64;
const FORBIDDEN_FIELD_SEGMENTS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);
const TOP_LEVEL_FIELDS = new Set([
  'aliases',
  'collection',
  'id',
  'tags',
  'title',
]);

const validateFieldPath = (field: unknown): void => {
  if (typeof field !== 'string' || field.length === 0 || field.length > 256) {
    throw new WorkspaceError(
      'invalid-shape',
      `Invalid ShapeFilter field path: "${String(field)}".`
    );
  }
  if (TOP_LEVEL_FIELDS.has(field)) return;
  if (!field.startsWith('properties.')) {
    throw new WorkspaceError(
      'invalid-shape',
      `ShapeFilter field "${field}" must be a summary field (${[...TOP_LEVEL_FIELDS].join(', ')}) or start with "properties.".`
    );
  }

  const segments = field.slice('properties.'.length).split('.');

  if (segments.length === 0) {
    throw new WorkspaceError(
      'invalid-shape',
      `ShapeFilter field "${field}" is missing a property key.`
    );
  }
  for (const segment of segments) {
    if (segment.length === 0 || FORBIDDEN_FIELD_SEGMENTS.has(segment)) {
      throw new WorkspaceError(
        'invalid-shape',
        `ShapeFilter field "${field}" contains forbidden segment "${segment}".`
      );
    }
  }
};

const assertValidFilterJsonValue = (
  value: unknown,
  op: string,
  createError: (message: string) => Error,
  seen = new Set<object>()
): void => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw createError(`Filter "${op}" value must be a finite number.`);
    }

    return;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      throw createError(
        `Filter "${op}" value cannot contain circular references.`
      );
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        for (const item of value) {
          assertValidFilterJsonValue(item, op, createError, seen);
        }
      } else {
        for (const entry of Object.values(value as Record<string, unknown>)) {
          if (entry !== undefined) {
            assertValidFilterJsonValue(entry, op, createError, seen);
          }
        }
      }
    } finally {
      seen.delete(value);
    }

    return;
  }
  throw createError(`Filter "${op}" value must be a JSON value.`);
};

const COMPARE_KEYS = new Set(['field', 'op', 'value']);
const IN_KEYS = new Set(['field', 'op', 'values']);
const LINKS_TO_KEYS = new Set(['kind', 'op', 'targetId']);
const GROUP_KEYS = new Set(['filters', 'op']);
const NOT_KEYS = new Set(['filter', 'op']);

export const assertValidFilterAst = (
  filter: unknown,
  options: Readonly<{
    allowLinksTo?: boolean;
    createError: (message: string) => Error;
    label: string;
    validateField: (field: string) => void;
  }>
): void => {
  const { allowLinksTo = false, createError, label, validateField } = options;
  let visited = 0;

  const visit = (rawNode: unknown, depth: number): void => {
    visited += 1;
    if (depth > MAX_FILTER_DEPTH) {
      throw createError(
        `${label} exceeds maximum nesting depth of ${MAX_FILTER_DEPTH}.`
      );
    }
    if (visited > MAX_FILTER_NODES) {
      throw createError(
        `${label} exceeds maximum node count of ${MAX_FILTER_NODES}.`
      );
    }
    if (
      typeof rawNode !== 'object' ||
      rawNode === null ||
      Array.isArray(rawNode)
    ) {
      throw createError(`${label} node must be an object.`);
    }

    const node = rawNode as Record<string, unknown>;
    const assertAllowedKeys = (
      allowed: ReadonlySet<string>,
      opName: string
    ) => {
      for (const key of Object.keys(node)) {
        if (!allowed.has(key)) {
          throw createError(`Unknown option "${key}" on ${label} "${opName}".`);
        }
      }
    };

    switch (node.op) {
      case 'eq':
      case 'neq':
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
      case 'contains': {
        const opName = node.op;

        assertAllowedKeys(COMPARE_KEYS, opName);
        validateField(node.field as string);
        if (!Object.hasOwn(node, 'value') || node.value === undefined) {
          throw createError(`${label} "${opName}" requires a defined value.`);
        }
        assertValidFilterJsonValue(node.value, opName, createError);

        return;
      }
      case 'exists': {
        assertAllowedKeys(COMPARE_KEYS, 'exists');
        validateField(node.field as string);
        if (node.value !== undefined && typeof node.value !== 'boolean') {
          throw createError(
            `${label} "exists" value must be a boolean when provided.`
          );
        }

        return;
      }
      case 'in': {
        assertAllowedKeys(IN_KEYS, 'in');
        validateField(node.field as string);
        if (!Array.isArray(node.values)) {
          throw createError(
            `${label} "in" operator requires an array of values.`
          );
        }
        for (const item of node.values) {
          assertValidFilterJsonValue(item, 'in', createError);
        }

        return;
      }
      case 'linksTo': {
        if (!allowLinksTo) {
          throw createError(`Unknown ${label} operator "linksTo".`);
        }
        assertAllowedKeys(LINKS_TO_KEYS, 'linksTo');
        if (!isValidDocId(node.targetId)) {
          throw createError(
            `${label} "linksTo" requires a valid DocId, got "${String(node.targetId)}".`
          );
        }
        if (
          node.kind !== undefined &&
          node.kind !== 'embed' &&
          node.kind !== 'link' &&
          node.kind !== 'relation'
        ) {
          throw createError(
            `${label} "linksTo" has invalid link kind "${typeof node.kind === 'string' ? node.kind : JSON.stringify(node.kind)}".`
          );
        }

        return;
      }
      case 'and':
      case 'or': {
        assertAllowedKeys(GROUP_KEYS, node.op);
        if (!Array.isArray(node.filters)) {
          throw createError(`${label} "${node.op}" requires a filters array.`);
        }
        for (const child of node.filters) {
          visit(child, depth + 1);
        }

        return;
      }
      case 'not': {
        assertAllowedKeys(NOT_KEYS, 'not');
        visit(node.filter, depth + 1);

        return;
      }
      default: {
        throw createError(`Unknown ${label} operator "${String(node.op)}".`);
      }
    }
  };

  visit(filter, 1);
};

/** Validates a `ShapeFilter` AST against depth, node-count, and field-path bounds. */
export const assertValidShapeFilter = (filter: ShapeFilter): void => {
  assertValidFilterAst(filter, {
    allowLinksTo: true,
    createError: (message) => new WorkspaceError('invalid-shape', message),
    label: 'ShapeFilter',
    validateField: validateFieldPath,
  });
};

type FieldLookupResult =
  | Readonly<{ present: false }>
  | Readonly<{ present: true; value: EditorJsonValue }>;

export const readSummaryField = (
  summary: DocSummary,
  field: string
): FieldLookupResult => {
  switch (field) {
    case 'id': {
      return { present: true, value: summary.id };
    }
    case 'title': {
      return { present: true, value: summary.title };
    }
    case 'collection': {
      return summary.collection === undefined
        ? { present: false }
        : { present: true, value: summary.collection };
    }
    case 'tags': {
      return {
        present: true,
        value: summary.tags as unknown as EditorJsonValue,
      };
    }
    case 'aliases': {
      return {
        present: true,
        value: summary.aliases as unknown as EditorJsonValue,
      };
    }
    default: {
      if (!field.startsWith('properties.')) return { present: false };
      const segments = field.slice('properties.'.length).split('.');
      let current: unknown = summary.properties;

      for (const segment of segments) {
        if (
          FORBIDDEN_FIELD_SEGMENTS.has(segment) ||
          typeof current !== 'object' ||
          current === null ||
          Array.isArray(current) ||
          !Object.hasOwn(current, segment)
        ) {
          return { present: false };
        }
        current = (current as Record<string, unknown>)[segment];
      }

      if (current === undefined) return { present: false };

      return { present: true, value: current as EditorJsonValue };
    }
  }
};

/**
 * Compares two strings in Unicode code-point order (matching UTF-8 `COLLATE BINARY`
 * in SQLite and Postgres `C` collation across BMP and supplementary-plane characters).
 */
export const compareCodePoints = (left: string, right: string): number => {
  if (left === right) return 0;

  let i = 0;
  let j = 0;

  while (i < left.length && j < right.length) {
    const a = left.codePointAt(i);
    const b = right.codePointAt(j);

    if (a === undefined || b === undefined) break;
    if (a !== b) return a < b ? -1 : 1;
    i += a > 0xff_ff ? 2 : 1;
    j += b > 0xff_ff ? 2 : 1;
  }

  return i < left.length ? 1 : j < right.length ? -1 : 0;
};

export const compareOrdered = (
  left: EditorJsonValue,
  right: EditorJsonValue
): number | null => {
  if (typeof left === 'number' && typeof right === 'number') {
    if (!Number.isFinite(left) || !Number.isFinite(right)) return null;

    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return compareCodePoints(left, right);
  }

  return null;
};

export const jsonDeepEqual = (left: unknown, right: unknown): boolean => {
  if (typeof left === 'number' && typeof right === 'number') {
    return left === right;
  }
  if (Object.is(left, right)) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  ) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!jsonDeepEqual(left[i], right[i])) return false;
    }

    return true;
  }
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (
      !Object.hasOwn(rightObj, key) ||
      !jsonDeepEqual(leftObj[key], rightObj[key])
    ) {
      return false;
    }
  }

  return true;
};

/**
 * Evaluates a neutral `ShapeFilter` predicate over an authorized `DocSummary`.
 * Missing/redacted fields evaluate deterministically as absent, and ordered
 * comparisons (`gt`/`gte`/`lt`/`lte`) require matching string or finite number types.
 */
export const evaluateShapeFilter = (
  summary: DocSummary,
  filter: ShapeFilter
): boolean => {
  switch (filter.op) {
    case 'eq': {
      const found = readSummaryField(summary, filter.field);

      return found.present && jsonDeepEqual(found.value, filter.value);
    }
    case 'neq': {
      const found = readSummaryField(summary, filter.field);

      return found.present && !jsonDeepEqual(found.value, filter.value);
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const found = readSummaryField(summary, filter.field);

      if (!found.present) return false;
      const cmp = compareOrdered(found.value, filter.value);

      if (cmp === null) return false;
      if (filter.op === 'gt') return cmp > 0;
      if (filter.op === 'gte') return cmp >= 0;
      if (filter.op === 'lt') return cmp < 0;

      return cmp <= 0;
    }
    case 'in': {
      const found = readSummaryField(summary, filter.field);

      if (!found.present) return false;

      return filter.values.some((candidate) =>
        jsonDeepEqual(found.value, candidate)
      );
    }
    case 'contains': {
      const found = readSummaryField(summary, filter.field);

      if (!found.present) return false;
      if (typeof found.value === 'string' && typeof filter.value === 'string') {
        return found.value.includes(filter.value);
      }
      if (Array.isArray(found.value)) {
        return found.value.some((item) => jsonDeepEqual(item, filter.value));
      }

      return false;
    }
    case 'exists': {
      const found = readSummaryField(summary, filter.field);
      const wantPresent = filter.value ?? true;

      return found.present === wantPresent;
    }
    case 'linksTo': {
      return summary.links.some(
        (link) =>
          link.resolved &&
          link.targetId === filter.targetId &&
          (filter.kind === undefined || link.kind === filter.kind)
      );
    }
    case 'and': {
      return filter.filters.every((child) =>
        evaluateShapeFilter(summary, child)
      );
    }
    case 'or': {
      return filter.filters.some((child) =>
        evaluateShapeFilter(summary, child)
      );
    }
    case 'not': {
      return !evaluateShapeFilter(summary, filter.filter);
    }
    default: {
      return false;
    }
  }
};

/** Canonical deterministic JSON key for a `ShapeSpec` (used to bind server cursors). */
export const canonicalShapeKey = (where: ShapeFilter | undefined): string => {
  if (!where) return 'all';

  const canonicalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (typeof value === 'object' && value !== null) {
      const out: Record<string, unknown> = {};

      for (const key of Object.keys(value).sort()) {
        const entry = (value as Record<string, unknown>)[key];

        if (entry !== undefined) {
          out[key] = canonicalize(entry);
        }
      }

      return out;
    }

    return value;
  };

  return JSON.stringify(canonicalize(where));
};
