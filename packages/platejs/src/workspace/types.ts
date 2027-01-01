import type { DocumentJSON } from '../core';
import type { SensitivityLabel } from '../lens/sensitivity';
import { isSafeObjectKey } from './value-utils.internal';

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

/** Canonical `doc://` URL string identifying a workspace document or block. */
export type DocUrl = `doc://${string}`;

/** Parsed components of a `doc://` URL including document ID, root, and block ID. */
export interface ParsedDocUrl {
  readonly blockId?: string;
  readonly id: DocId;
  readonly root?: string;
}

/** Formats a document ID or parsed target into a canonical `doc://` URL. */
export function formatDocUrl(target: DocId | ParsedDocUrl | string): DocUrl {
  if (typeof target === 'string') {
    if (target.startsWith('doc://')) {
      return target as DocUrl;
    }
    return `doc://${encodeURIComponent(target)}`;
  }
  let url = `doc://${target.id}`;
  if (target.root !== undefined) {
    url += `?root=${encodeURIComponent(target.root)}`;
  }
  if (target.blockId !== undefined) {
    url += `#${encodeURIComponent(target.blockId)}`;
  }
  return url as DocUrl;
}

/** Parses a `doc://` URL into its validated document ID, root, and block ID. */
export function parseDocUrl(url: string): ParsedDocUrl | null {
  if (typeof url !== 'string' || !url.startsWith('doc://')) return null;
  const rest = url.slice('doc://'.length);
  if (rest.length === 0) return null;
  let beforeHash = rest;
  let blockId: string | undefined;
  const hashIdx = rest.indexOf('#');
  if (hashIdx !== -1) {
    beforeHash = rest.slice(0, hashIdx);
    const rawBlock = rest.slice(hashIdx + 1);
    if (!rawBlock) return null;
    try {
      blockId = decodeURIComponent(rawBlock);
    } catch {
      return null;
    }
  }
  let rawId = beforeHash;
  let root: string | undefined;
  const qIdx = beforeHash.indexOf('?');
  if (qIdx !== -1) {
    rawId = beforeHash.slice(0, qIdx);
    const rawQuery = beforeHash.slice(qIdx + 1);
    if (!rawQuery.startsWith('root=')) return null;
    try {
      root = decodeURIComponent(rawQuery.slice('root='.length));
    } catch {
      return null;
    }
  }
  let decodedId = rawId;
  try {
    decodedId = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  if (!isValidDocId(decodedId)) return null;
  return Object.freeze({
    id: decodedId,
    ...(root !== undefined ? { root } : {}),
    ...(blockId !== undefined ? { blockId } : {}),
  });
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

/** Partial summary overrides supplied when creating or importing a workspace document. */
export interface DocSummaryInput {
  readonly aliases?: readonly string[];
  readonly bodyText?: string;
  readonly collection?: string;
  readonly docId?: DocId;
  readonly id?: DocId;
  readonly links?: readonly WorkspaceLinkRef[];
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly tags?: readonly string[];
  readonly title?: string;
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

/** Per-document change entry inside an atomic `workspace-submit` wire frame. */
export type WorkspaceSubmitDocEntry = Readonly<{
  baseVersion: number;
  change: Readonly<Record<string, unknown>>;
  docId: DocId;
}>;

/** Document creation entry inside an atomic `workspace-submit` wire frame. */
export type WorkspaceSubmitCreateEntry = Readonly<{
  docId?: DocId;
  initialValue?: DocumentJSON;
  summary?: DocSummaryInput;
}>;

/** Independent server settlement receipt for a `workspace-submit` frame. */
export type WorkspaceSubmitReceipt =
  | Readonly<{
      created: Readonly<Record<string, DocId>>;
      docVersions: Readonly<Record<string, number>>;
      grantGeneration: number;
      status: 'accepted' | 'duplicate' | 'satisfied';
      txid: string;
    }>
  | Readonly<{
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
      status: 'refused';
      txid: string;
    }>;

/** Active client connection handle sending workspace wire messages until closed. */
export interface WorkspaceTransportConnection {
  readonly close: () => void;
  readonly send: (message: WorkspaceWireClientMessage) => void;
}

/** Inbound message and close callbacks supplied when connecting a `WorkspaceTransport`. */
export interface WorkspaceTransportHandlers {
  readonly onClose: (reason?: string) => void;
  readonly onMessage: (message: WorkspaceWireServerMessage) => void;
}

/** Transport interface connecting a workspace client to a remote or local server. */
export interface WorkspaceTransport {
  readonly close?: () => void;
  readonly connect: (
    handlers: WorkspaceTransportHandlers
  ) => WorkspaceTransportConnection;
  readonly fetchDoc?: (docId: DocId) => Promise<DocumentJSON | null>;
}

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
  if (
    depth > MAX_FILTER_DEPTH ||
    !filter ||
    typeof filter !== 'object' ||
    Array.isArray(filter)
  ) {
    return false;
  }
  if (filter.op === 'and') {
    return (
      Array.isArray(filter.filters) &&
      filter.filters.every((f) =>
        evaluateShapeFilterDepth(summary, f, depth + 1)
      )
    );
  }
  if (filter.op === 'or') {
    return (
      Array.isArray(filter.filters) &&
      filter.filters.some((f) =>
        evaluateShapeFilterDepth(summary, f, depth + 1)
      )
    );
  }
  if (filter.op === 'not') {
    return (
      Boolean(filter.filter && typeof filter.filter === 'object') &&
      !evaluateShapeFilterDepth(summary, filter.filter, depth + 1)
    );
  }
  if (!('field' in filter) || typeof filter.field !== 'string') return false;
  const val = readSummaryField(summary, filter.field);
  switch (filter.op) {
    case 'exists': {
      const present =
        filter.field === 'tags' || filter.field === 'aliases'
          ? Array.isArray(val) && val.length > 0
          : val !== undefined && val !== null;
      return filter.value === false ? !present : present;
    }
    case 'eq':
    case 'neq': {
      const matches =
        filter.value === null || filter.value === undefined
          ? val === null || val === undefined
          : !(
              typeof filter.value === 'number' && !Number.isFinite(filter.value)
            ) && val === filter.value;
      return filter.op === 'eq' ? matches : !matches;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (
        !isComparableScalar(filter.value) ||
        !isComparableScalar(val) ||
        typeof val !== typeof filter.value
      ) {
        return false;
      }
      if (filter.op === 'gt') return val > filter.value;
      if (filter.op === 'gte') return val >= filter.value;
      return filter.op === 'lt' ? val < filter.value : val <= filter.value;
    }
    case 'in': {
      return (
        Array.isArray(filter.values) &&
        filter.values.some((c) =>
          c === null || c === undefined
            ? val === null || val === undefined
            : !(typeof c === 'number' && !Number.isFinite(c)) && val === c
        )
      );
    }
    case 'contains': {
      if (filter.value === null || filter.value === undefined) return false;
      if (Array.isArray(val)) return val.includes(filter.value);
      return (
        typeof val === 'string' &&
        typeof filter.value === 'string' &&
        val.includes(filter.value)
      );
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
