import type { DocumentJSON } from '../core';
import { isRecord } from '../internal/engine-kit';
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

/** Reads a dotted path of a plain value. Undefined when a name on the way is not its own key or could reach a prototype. */
export function readPath(root: unknown, path: string): unknown {
  let value = root;
  for (const name of path.split('.')) {
    const isOwn =
      isRecord(value) && isSafeObjectKey(name) && Object.hasOwn(value, name);
    if (!isOwn) return undefined;
    value = (value as Record<string, unknown>)[name];
  }
  return value;
}

/** Reads a dot-separated field path from a DocSummary (`id`, `title`, `properties.*`, etc.). */
export function readSummaryField(summary: DocSummary, field: string): unknown {
  switch (field) {
    case 'id':
    case 'docId': {
      return summary.id;
    }
    case 'aliases':
    case 'bodyText':
    case 'tags':
    case 'title':
    case 'updatedAt':
    case 'version': {
      return summary[field];
    }
    default: {
      return field.startsWith('properties.')
        ? readPath(summary.properties, field.slice('properties.'.length))
        : undefined;
    }
  }
}

/** Compares two texts or two numbers. Anything else has no order. */
function compareField(
  op: 'gt' | 'gte' | 'lt' | 'lte',
  field: unknown,
  value: unknown
): boolean {
  const hasOrder = typeof field === 'string' || Number.isFinite(field);
  if (!hasOrder || typeof field !== typeof value) return false;
  const left = field as string;
  const right = value as string;
  if (op === 'gt') return left > right;
  if (op === 'gte') return left >= right;
  return op === 'lt' ? left < right : left <= right;
}

/** A value that JSON can hold. Without one, a comparison has nothing to compare with. */
const isOperand = (value: unknown): boolean =>
  value !== undefined && (typeof value !== 'number' || Number.isFinite(value));
const COMPARISONS = new Set<unknown>([
  'contains',
  'eq',
  'gt',
  'gte',
  'lt',
  'lte',
  'neq',
]);

/** Whether a filter says something in all of its parts. Otherwise it finds nothing, because a `not` around a broken part would find everything. */
export function isCompleteFilter(
  filter: unknown,
  depth = 0
): filter is ShapeFilter {
  if (depth > MAX_FILTER_DEPTH || !isRecord(filter)) return false;
  const { field, filters, op, values } = filter;
  const isComplete = (child: unknown) => isCompleteFilter(child, depth + 1);
  if (op === 'and' || op === 'or') {
    return (
      Array.isArray(filters) && filters.length > 0 && filters.every(isComplete)
    );
  }
  if (op === 'not') return isComplete(filter.filter);
  if (typeof field !== 'string') return false;
  if (op === 'in') return Array.isArray(values) && values.every(isOperand);
  return op === 'exists' || (COMPARISONS.has(op) && isOperand(filter.value));
}

/** SQLite ignores the case of these letters only. */
const foldCase = (text: string) =>
  text.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
const equalsField = (field: unknown, value: unknown): boolean =>
  (field ?? null) === value;

function matchesFilter(
  filter: ShapeFilter,
  read: (field: string) => unknown
): boolean {
  const matches = (child: ShapeFilter) => matchesFilter(child, read);
  switch (filter.op) {
    case 'and': {
      return filter.filters.every(matches);
    }
    case 'or': {
      return filter.filters.some(matches);
    }
    case 'not': {
      return !matches(filter.filter);
    }
    default:
  }
  const field = read(filter.field);
  switch (filter.op) {
    case 'exists': {
      const isList = filter.field === 'tags' || filter.field === 'aliases';
      const isEmpty = isList && Array.isArray(field) && field.length === 0;
      const isThere = !isEmpty && field !== undefined && field !== null;
      return isThere !== (filter.value === false);
    }
    case 'eq': {
      return equalsField(field, filter.value);
    }
    case 'neq': {
      return !equalsField(field, filter.value);
    }
    case 'in': {
      return filter.values.some((value) => equalsField(field, value));
    }
    case 'contains': {
      const { value } = filter;
      if (value === null) return false;
      if (Array.isArray(field)) return field.includes(value);
      return (
        typeof field === 'string' &&
        typeof value === 'string' &&
        foldCase(field).includes(foldCase(value))
      );
    }
    default: {
      return compareField(filter.op, field, filter.value);
    }
  }
}

/** Evaluates a filter over the fields that `read` gives, as the SQL of a query store does. */
export const evaluateFilter = (
  filter: ShapeFilter | undefined,
  read: (field: string) => unknown
): boolean =>
  filter === undefined ||
  (isCompleteFilter(filter) && matchesFilter(filter, read));

/** Evaluates a ShapeFilter against a DocSummary in memory (matches SQL compiler semantics). */
export function evaluateShapeFilter(
  summary: DocSummary,
  filter: ShapeFilter | undefined
): boolean {
  return evaluateFilter(filter, (field) => readSummaryField(summary, field));
}
