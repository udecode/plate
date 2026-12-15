import { type DocumentValue, getPlainText, isSafeObjectKey } from '../core';
import type { SensitivityLabel } from '../core/sensitivity';

/** Branded validated workspace document identifier. */
export type DocId = string & { readonly __docId: unique symbol };

const DOC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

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

/** Partial summary input produced by a document projection callback. */
export type DocSummaryInput = Partial<DocSummary>;

/** Projection specification extracting a `DocSummary` from a `DocumentValue`. */
export interface DocProjectionSpec {
  readonly project: (doc: DocumentValue, docId: DocId) => DocSummaryInput;
}

/** Creates the default Plate document-to-summary projection for workspace servers. */
export function createPlateDocProjection(): DocProjectionSpec {
  return {
    project: (doc, docId) => {
      const meta = doc.meta ?? {};
      const bodyText = getPlainText(doc.children);
      let title = typeof meta.title === 'string' ? meta.title : '';
      if (!title) {
        const firstLine = bodyText.split('\n')[0]?.trim() ?? '';
        title = firstLine.slice(0, 120);
      }
      const properties: Record<string, unknown> = {};
      for (const key of Object.keys(meta)) {
        if (!isSafeObjectKey(key)) continue;
        properties[key] = meta[key];
      }
      const aliases = Array.isArray(meta.aliases)
        ? meta.aliases.filter((v): v is string => typeof v === 'string')
        : undefined;
      const tags = Array.isArray(meta.tags)
        ? meta.tags.filter((v): v is string => typeof v === 'string')
        : undefined;
      return {
        ...(aliases ? { aliases } : {}),
        bodyText,
        docId,
        id: docId,
        properties,
        ...(tags ? { tags } : {}),
        title,
      };
    },
  };
}

/** Create entry inside a structured `workspace-submit` payload. */
export interface WorkspaceSubmitCreateEntry {
  readonly docId?: DocId;
  readonly document?: DocumentValue;
  readonly initialValue?: DocumentValue;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly title?: string;
}

/** Update entry inside a structured `workspace-submit` payload. */
export interface WorkspaceSubmitDocEntry {
  readonly baseVersion?: number;
  readonly docId: DocId;
  readonly document?: DocumentValue;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly title?: string;
  readonly value?: DocumentValue;
}

/** Receipt returned inside `workspace-receipt` server wire frames. */
export interface WorkspaceSubmitReceipt {
  readonly accepted: readonly DocId[];
  readonly grantGeneration: number;
  readonly reason?: string;
  readonly rejected?: ReadonlyArray<Readonly<{ docId: DocId; reason: string }>>;
  readonly status?: 'committed' | 'refused';
  readonly txid?: string;
}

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
      creates?: readonly WorkspaceSubmitCreateEntry[];
      deletes?: readonly DocId[];
      docs?: readonly WorkspaceSubmitDocEntry[];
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
      ops: readonly WorkspaceShapeOp[];
      subscriptionId: string;
      type: 'shape-data';
    }>
  | Readonly<{
      grantGeneration: number;
      handle: string;
      kind: 'up-to-date';
      offset: number;
      subscriptionId: string;
      type: 'shape-control';
    }>
  | Readonly<{
      grantGeneration: number;
      handle: string;
      kind: 'must-refetch';
      reason: 'acl-changed' | 'compacted' | 'shape-changed';
      subscriptionId: string;
      type: 'shape-control';
    }>
  | Readonly<{
      access?: 'edit' | 'none' | 'read' | 'suggest';
      docId: DocId;
      document?: unknown;
      projected?: boolean;
      requestId?: string;
      summary: DocSummary;
      type: 'doc-snapshot';
      version: number;
    }>
  | Readonly<{
      docId: DocId;
      reason: string;
      type: 'doc-revoked';
    }>
  | Readonly<{
      ok: boolean;
      receipt: WorkspaceSubmitReceipt;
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
