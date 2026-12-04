import { jsonEqual } from '../core/change/json';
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

/** Validates a `ShapeFilter` AST against depth, node-count, and field-path bounds. */
export const assertValidShapeFilter = (filter: ShapeFilter): void => {
  let visited = 0;

  const visit = (node: ShapeFilter, depth: number): void => {
    visited += 1;
    if (depth > MAX_FILTER_DEPTH) {
      throw new WorkspaceError(
        'invalid-shape',
        `ShapeFilter exceeds maximum nesting depth of ${MAX_FILTER_DEPTH}.`
      );
    }
    if (visited > MAX_FILTER_NODES) {
      throw new WorkspaceError(
        'invalid-shape',
        `ShapeFilter exceeds maximum node count of ${MAX_FILTER_NODES}.`
      );
    }
    if (typeof node !== 'object' || node === null || Array.isArray(node)) {
      throw new WorkspaceError(
        'invalid-shape',
        'ShapeFilter node must be an object.'
      );
    }

    const assertAllowedKeys = (
      allowed: ReadonlySet<string>,
      opName: string
    ) => {
      for (const key of Object.keys(node)) {
        if (!allowed.has(key)) {
          throw new WorkspaceError(
            'invalid-shape',
            `Unknown option "${key}" on ShapeFilter "${opName}".`
          );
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

        assertAllowedKeys(new Set(['field', 'op', 'value']), opName);
        validateFieldPath(node.field);
        if (!('value' in node) || node.value === undefined) {
          throw new WorkspaceError(
            'invalid-shape',
            `ShapeFilter "${opName}" requires a defined value.`
          );
        }

        return;
      }
      case 'exists': {
        assertAllowedKeys(new Set(['field', 'op', 'value']), 'exists');
        validateFieldPath(node.field);
        if (node.value !== undefined && typeof node.value !== 'boolean') {
          throw new WorkspaceError(
            'invalid-shape',
            'ShapeFilter "exists" value must be a boolean when provided.'
          );
        }

        return;
      }
      case 'in': {
        assertAllowedKeys(new Set(['field', 'op', 'values']), 'in');
        validateFieldPath(node.field);
        if (!Array.isArray(node.values)) {
          throw new WorkspaceError(
            'invalid-shape',
            'ShapeFilter "in" operator requires an array of values.'
          );
        }

        return;
      }
      case 'linksTo': {
        assertAllowedKeys(new Set(['kind', 'op', 'targetId']), 'linksTo');
        if (!isValidDocId(node.targetId)) {
          throw new WorkspaceError(
            'invalid-shape',
            `ShapeFilter "linksTo" requires a valid DocId, got "${String(node.targetId)}".`
          );
        }
        if (
          node.kind !== undefined &&
          node.kind !== 'embed' &&
          node.kind !== 'link' &&
          node.kind !== 'relation'
        ) {
          throw new WorkspaceError(
            'invalid-shape',
            `ShapeFilter "linksTo" has invalid link kind "${String(node.kind)}".`
          );
        }

        return;
      }
      case 'and':
      case 'or': {
        assertAllowedKeys(new Set(['filters', 'op']), node.op);
        if (!Array.isArray(node.filters)) {
          throw new WorkspaceError(
            'invalid-shape',
            `ShapeFilter "${node.op}" requires a filters array.`
          );
        }
        for (const child of node.filters) {
          visit(child, depth + 1);
        }

        return;
      }
      case 'not': {
        assertAllowedKeys(new Set(['filter', 'op']), 'not');
        visit(node.filter, depth + 1);

        return;
      }
      default: {
        throw new WorkspaceError(
          'invalid-shape',
          `Unknown ShapeFilter operator "${String((node as { op?: unknown }).op)}".`
        );
      }
    }
  };

  visit(filter, 1);
};

type FieldLookupResult =
  | Readonly<{ present: false }>
  | Readonly<{ present: true; value: EditorJsonValue }>;

const readSummaryField = (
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

const compareOrdered = (
  left: EditorJsonValue,
  right: EditorJsonValue
): number | null => {
  if (typeof left === 'number' && typeof right === 'number') {
    if (Number.isNaN(left) || Number.isNaN(right)) return null;

    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return left < right ? -1 : left > right ? 1 : 0;
  }

  return null;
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

      return found.present && jsonEqual(found.value, filter.value);
    }
    case 'neq': {
      const found = readSummaryField(summary, filter.field);

      return found.present && !jsonEqual(found.value, filter.value);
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
        jsonEqual(found.value, candidate)
      );
    }
    case 'contains': {
      const found = readSummaryField(summary, filter.field);

      if (!found.present) return false;
      if (typeof found.value === 'string' && typeof filter.value === 'string') {
        return found.value.includes(filter.value);
      }
      if (Array.isArray(found.value)) {
        return found.value.some((item) => jsonEqual(item, filter.value));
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
