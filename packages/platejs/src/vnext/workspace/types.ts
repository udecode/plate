import { isSafeObjectKey } from '../core';
import type { SensitivityLabel } from '../core/sensitivity';

/** Branded validated workspace document identifier. */
export type DocId = string & { readonly __docId: unique symbol };

const MAX_DOC_ID_LENGTH = 128;

/** Returns true when `value` is a safe, non-empty workspace document identifier. */
export function isValidDocId(value: unknown): value is DocId {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_DOC_ID_LENGTH) return false;
  if (value.trim() !== value) return false;
  if (!isSafeObjectKey(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** Validates and returns a branded `DocId`, or `null` when invalid. */
export function parseDocId(value: unknown): DocId | null {
  return isValidDocId(value) ? value : null;
}

/** Projected metadata summary for a document in a workspace index or Shape stream. */
export interface DocSummary {
  readonly aliases?: readonly string[];
  readonly bodyText?: string;
  readonly docId?: DocId;
  readonly id: DocId;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly sensitivity?: SensitivityLabel;
  readonly tags?: readonly string[];
  readonly title: string;
  readonly updatedAt?: number;
  readonly version?: number;
}

/** Declarative filter AST shared across Shape streams and SQLite query stores. */
export type ShapeFilter =
  | Readonly<{
      field: string;
      op: 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: unknown;
    }>
  | Readonly<{ field: string; op: 'in'; values: readonly unknown[] }>
  | Readonly<{ field: string; op: 'contains'; value: unknown }>
  | Readonly<{ field: string; op: 'exists'; value?: boolean }>
  | Readonly<{ filters: readonly ShapeFilter[]; op: 'and' | 'or' }>
  | Readonly<{ filter: ShapeFilter; op: 'not' }>;

/** Declarative Shape subscription specification. */
export interface ShapeSpec {
  readonly kind?: 'docs' | 'records';
  readonly limit?: number;
  readonly where?: ShapeFilter;
}

/** Opaque resumable cursor bound to a Shape handle, offset, and grant projection class. */
export interface ShapeCursor {
  readonly grantGeneration?: number;
  readonly handle: string;
  readonly offset: number;
  readonly projectionKey?: string;
}

/** Ordered delta operation emitted in a Shape sync response or live stream. */
export type WorkspaceShapeOp =
  | Readonly<{
      docId: DocId;
      id: DocId;
      op: 'upsert';
      seq: number;
      summary: DocSummary;
    }>
  | Readonly<{
      docId: DocId;
      id: DocId;
      op: 'delete';
      seq: number;
    }>;

/** Wire message sent from a workspace client over a multiplexed WebSocket. */
export type WorkspaceWireClientMessage =
  | Readonly<{
      cursor?: ShapeCursor | null;
      requestId?: string;
      shape: ShapeSpec;
      type: 'shape-sync';
    }>
  | Readonly<{
      cursor?: ShapeCursor | null;
      shape: ShapeSpec;
      subscriptionId: string;
      type: 'shape-subscribe';
    }>
  | Readonly<{
      subscriptionId: string;
      type: 'shape-unsubscribe';
    }>
  | Readonly<{
      docId: DocId;
      requestId?: string;
      type: 'doc-open';
    }>
  | Readonly<{
      docId: DocId;
      type: 'doc-close';
    }>
  | Readonly<{
      payload: unknown;
      requestId?: string;
      type: 'workspace-submit';
    }>
  | Readonly<{
      ts?: number;
      type: 'ping';
    }>;

/** Wire message sent from a workspace sync server to a connected client. */
export type WorkspaceWireServerMessage =
  | Readonly<{
      control: 'up-to-date';
      cursor: ShapeCursor;
      docs: readonly DocSummary[];
      grantGeneration: number;
      ops: readonly WorkspaceShapeOp[];
      requestId?: string;
      subscriptionId?: string;
      type: 'shape-delta';
    }>
  | Readonly<{
      control: 'must-refetch';
      grantGeneration: number;
      handle: string;
      reason: 'acl-changed' | 'compacted' | 'shape-changed';
      requestId?: string;
      subscriptionId?: string;
      type: 'shape-reset';
    }>
  | Readonly<{
      code: string;
      message: string;
      requestId?: string;
      type: 'error';
    }>
  | Readonly<{
      ts?: number;
      type: 'pong';
    }>;

/** Reads a dot-separated field path from a DocSummary (`id`, `title`, `properties.*`, etc.). */
export function readSummaryField(summary: DocSummary, field: string): unknown {
  if (field === 'id' || field === 'docId') return summary.id;
  if (field === 'title') return summary.title;
  if (field === 'updatedAt') return summary.updatedAt;
  if (field === 'version') return summary.version;
  if (field === 'tags') return summary.tags;
  if (field === 'aliases') return summary.aliases;
  if (field === 'bodyText') return summary.bodyText;
  if (field.startsWith('properties.')) {
    const parts = field.slice('properties.'.length).split('.');
    let cur: unknown = summary.properties;
    for (const part of parts) {
      if (
        !isSafeObjectKey(part) ||
        cur === null ||
        typeof cur !== 'object' ||
        Array.isArray(cur)
      ) {
        return undefined;
      }
      const rec = cur as Record<string, unknown>;
      if (!Object.hasOwn(rec, part)) return undefined;
      cur = rec[part];
    }
    return cur;
  }
  return undefined;
}

/** Evaluates a ShapeFilter against a DocSummary in memory (matches SQL compiler semantics). */
export function evaluateShapeFilter(
  summary: DocSummary,
  filter: ShapeFilter | undefined
): boolean {
  if (!filter) return true;
  switch (filter.op) {
    case 'and': {
      return filter.filters.every((f) => evaluateShapeFilter(summary, f));
    }
    case 'or': {
      return filter.filters.some((f) => evaluateShapeFilter(summary, f));
    }
    case 'not': {
      return !evaluateShapeFilter(summary, filter.filter);
    }
    case 'exists': {
      const val = readSummaryField(summary, filter.field);
      const present = val !== undefined && val !== null;
      return filter.value === false ? !present : present;
    }
    case 'eq': {
      return readSummaryField(summary, filter.field) === filter.value;
    }
    case 'neq': {
      return readSummaryField(summary, filter.field) !== filter.value;
    }
    case 'gt': {
      const val = readSummaryField(summary, filter.field);
      return (
        typeof val === typeof filter.value &&
        (typeof val === 'number' || typeof val === 'string') &&
        val > (filter.value as number | string)
      );
    }
    case 'gte': {
      const val = readSummaryField(summary, filter.field);
      return (
        typeof val === typeof filter.value &&
        (typeof val === 'number' || typeof val === 'string') &&
        val >= (filter.value as number | string)
      );
    }
    case 'lt': {
      const val = readSummaryField(summary, filter.field);
      return (
        typeof val === typeof filter.value &&
        (typeof val === 'number' || typeof val === 'string') &&
        val < (filter.value as number | string)
      );
    }
    case 'lte': {
      const val = readSummaryField(summary, filter.field);
      return (
        typeof val === typeof filter.value &&
        (typeof val === 'number' || typeof val === 'string') &&
        val <= (filter.value as number | string)
      );
    }
    case 'in': {
      const val = readSummaryField(summary, filter.field);
      return filter.values.includes(val);
    }
    case 'contains': {
      const val = readSummaryField(summary, filter.field);
      if (Array.isArray(val)) return val.includes(filter.value);
      if (typeof val === 'string' && typeof filter.value === 'string') {
        return val.includes(filter.value);
      }
      return false;
    }
    default: {
      return false;
    }
  }
}
