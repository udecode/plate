import { isSafeObjectKey } from '../core';
import type { SensitivityLabel } from '../core/sensitivity';

/** Branded validated workspace document identifier. */
export type DocId = string & { readonly __docId: unique symbol };

const DOC_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/;
const MAX_FILTER_DEPTH = 32;

/** Returns true when `value` is a safe, non-empty workspace document identifier. */
export function isValidDocId(value: unknown): value is DocId {
  if (typeof value !== 'string') return false;
  if (value === '.' || value === '..' || value.includes('..')) return false;
  if (!DOC_ID_RE.test(value)) return false;
  return isSafeObjectKey(value);
}

/** Validates and returns a branded `DocId`, or `null` when invalid. */
export function parseDocId(value: unknown): DocId | null {
  return isValidDocId(value) ? value : null;
}

/** Edge classification in a workspace document graph. */
export type WorkspaceLinkKind = 'embed' | 'link' | 'relation';

/** Discriminated outgoing reference extracted from a document. */
export type WorkspaceLinkRef =
  | Readonly<{
      blockId?: string;
      kind: WorkspaceLinkKind;
      label?: string;
      resolved: true;
      root?: string;
      sourceBlockId?: string;
      targetId: DocId;
    }>
  | Readonly<{
      blockId?: string;
      kind: WorkspaceLinkKind;
      label?: string;
      resolved: false;
      root?: string;
      sourceBlockId?: string;
      unresolvedTarget: string;
    }>;

/** Projected metadata summary for a document in a workspace index or Shape stream. */
export interface DocSummary {
  readonly aliases: readonly string[];
  readonly bodyText?: string;
  readonly collection?: string;
  readonly docId?: DocId;
  readonly id: DocId;
  readonly links?: readonly WorkspaceLinkRef[];
  readonly properties: Readonly<Record<string, unknown>>;
  readonly sensitivity?: SensitivityLabel;
  readonly summaryRevision?: number;
  readonly tags: readonly string[];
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

/** Opaque resumable cursor bound to a Shape handle, server epoch, offset, and grant projection class. */
export interface ShapeCursor {
  readonly epoch?: string;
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
      shape?: ShapeSpec;
      spec?: ShapeSpec;
      type: 'shape-sync';
    }>
  | Readonly<{
      cursor?: ShapeCursor | null;
      shape?: ShapeSpec;
      spec?: ShapeSpec;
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
      creates?: ReadonlyArray<
        Readonly<{
          docId?: DocId;
          initialValue?: unknown;
          summary?: Partial<DocSummary>;
        }>
      >;
      deletes?: readonly DocId[];
      docs: ReadonlyArray<
        Readonly<{
          baseVersion: number;
          change: Readonly<Record<string, unknown>>;
          docId: DocId;
        }>
      >;
      grantGeneration?: number;
      payload?: unknown;
      requestId?: string;
      txid?: string;
      type: 'workspace-submit';
      writes?: ReadonlyArray<
        | Readonly<{
            docId: DocId;
            document?: unknown;
            op: 'put';
            properties?: Readonly<Record<string, unknown>>;
            title?: string;
          }>
        | Readonly<{
            docId: DocId;
            op: 'delete';
          }>
      >;
    }>
  | Readonly<{
      ts?: number;
      type: 'ping';
    }>;

/** Independent server settlement receipt for a `workspace-submit` frame. */
type WorkspaceWireSubmitReceipt =
  | Readonly<{
      accepted?: readonly DocId[];
      created: Readonly<Record<string, DocId>>;
      docVersions: Readonly<Record<string, number>>;
      grantGeneration: number;
      status: 'accepted' | 'duplicate' | 'satisfied';
      txid: string;
    }>
  | Readonly<{
      accepted?: readonly DocId[];
      docId?: DocId;
      grantGeneration: number;
      message: string;
      reason:
        | 'conflict'
        | 'doc-exists'
        | 'stale-base'
        | 'unauthorized'
        | 'validation-failed'
        | 'write-denied';
      rejected?: ReadonlyArray<Readonly<{ docId: DocId; reason: string }>>;
      status: 'refused';
      txid: string;
    }>;

/** Wire snapshot message carrying a workspace document's summary, payload, and version. */
export type WorkspaceDocSnapshotMessage = Readonly<{
  access?: string;
  docId: DocId;
  document?: unknown;
  projected?: boolean;
  requestId?: string;
  summary: DocSummary;
  type: 'doc-snapshot';
  version: number;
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
      grantGeneration: number;
      handle: string;
      kind: 'up-to-date';
      offset: number;
      subscriptionId?: string;
      type: 'shape-control';
    }>
  | Readonly<{
      grantGeneration: number;
      handle: string;
      kind: 'must-refetch';
      reason: 'acl-changed' | 'compacted' | 'shape-changed';
      subscriptionId?: string;
      type: 'shape-control';
    }>
  | Readonly<{
      ops: readonly WorkspaceShapeOp[];
      subscriptionId?: string;
      type: 'shape-data';
    }>
  | WorkspaceDocSnapshotMessage
  | Readonly<{
      docId: DocId;
      reason: string;
      type: 'doc-revoked';
    }>
  | Readonly<{
      ok: boolean;
      receipt: WorkspaceWireSubmitReceipt;
      requestId?: string;
      type: 'workspace-receipt';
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

function isComparableScalar(v: unknown): v is number | string {
  return (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string';
}

function evaluateShapeFilterDepth(
  summary: DocSummary,
  filter: ShapeFilter | undefined,
  depth: number
): boolean {
  if (filter === undefined) return true;
  if (depth > MAX_FILTER_DEPTH) return false;
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
    return false;
  }
  switch (filter.op) {
    case 'and': {
      if (!Array.isArray(filter.filters)) return false;
      return filter.filters.every((f) =>
        evaluateShapeFilterDepth(summary, f, depth + 1)
      );
    }
    case 'or': {
      if (!Array.isArray(filter.filters)) return false;
      return filter.filters.some((f) =>
        evaluateShapeFilterDepth(summary, f, depth + 1)
      );
    }
    case 'not': {
      if (!filter.filter || typeof filter.filter !== 'object') return false;
      return !evaluateShapeFilterDepth(summary, filter.filter, depth + 1);
    }
    case 'exists': {
      if (typeof filter.field !== 'string') return false;
      const val = readSummaryField(summary, filter.field);
      const present =
        filter.field === 'tags' || filter.field === 'aliases'
          ? Array.isArray(val) && val.length > 0
          : val !== undefined && val !== null;
      return filter.value === false ? !present : present;
    }
    case 'eq': {
      if (typeof filter.field !== 'string') return false;
      const val = readSummaryField(summary, filter.field);
      if (filter.value === null || filter.value === undefined) {
        return val === null || val === undefined;
      }
      if (typeof filter.value === 'number' && !Number.isFinite(filter.value)) {
        return false;
      }
      return val === filter.value;
    }
    case 'neq': {
      if (typeof filter.field !== 'string') return false;
      const val = readSummaryField(summary, filter.field);
      if (filter.value === null || filter.value === undefined) {
        return val !== null && val !== undefined;
      }
      if (typeof filter.value === 'number' && !Number.isFinite(filter.value)) {
        return true;
      }
      return val !== filter.value;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof filter.field !== 'string') return false;
      if (!isComparableScalar(filter.value)) return false;
      const val = readSummaryField(summary, filter.field);
      if (!isComparableScalar(val) || typeof val !== typeof filter.value) {
        return false;
      }
      if (filter.op === 'gt') return val > filter.value;
      if (filter.op === 'gte') return val >= filter.value;
      if (filter.op === 'lt') return val < filter.value;
      return val <= filter.value;
    }
    case 'in': {
      if (typeof filter.field !== 'string' || !Array.isArray(filter.values)) {
        return false;
      }
      const val = readSummaryField(summary, filter.field);
      for (const candidate of filter.values) {
        if (candidate === null || candidate === undefined) {
          if (val === null || val === undefined) return true;
        } else if (
          !(typeof candidate === 'number' && !Number.isFinite(candidate)) &&
          val === candidate
        ) {
          return true;
        }
      }
      return false;
    }
    case 'contains': {
      if (typeof filter.field !== 'string') return false;
      if (filter.value === null || filter.value === undefined) return false;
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

/** Evaluates a ShapeFilter against a DocSummary in memory (matches SQL compiler semantics). */
export function evaluateShapeFilter(
  summary: DocSummary,
  filter: ShapeFilter | undefined
): boolean {
  return evaluateShapeFilterDepth(summary, filter, 0);
}
