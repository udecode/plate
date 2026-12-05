import type {
  SyncAccess,
  SyncDelegatedActor,
} from '../../core/authored-runtime';
import {
  type DocumentChange,
  type DocumentChangeJson,
  getV4Steps,
  rebaseDocumentChange,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import { hasRootNames } from '../../core/change/lazy-root';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
} from '../../core/change/tokens';
import { extractV4Between } from '../../core/change/v4/extract';
import type { GridSchemaSpec } from '../../core/change/v4/grid';
import {
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4Step,
} from '../../core/change/v4/types';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { canonicalCompiledRecordSet } from '../../core/record-schema';
import { getValueRecords, recordStoreToJson } from '../../core/record-store';
import { getCompiledPropertyMergeStrategy } from '../../core/schema-compiler';
import type { AnyEditor } from '../../interfaces/editor';

export const SYNC_PROTOCOL = 2;

/** Maximum length in UTF-16 units accepted for an auth token in `hello` or `reauth`. */
export const SYNC_MAX_TOKEN_LENGTH = 4096;

/** WebSocket subprotocol identifier negotiated on sync room upgrades. */
export const SYNC_WEBSOCKET_PROTOCOL = 'editor-sync.1';

/** Static text heartbeat frames supported by sync hosts and Durable Objects. */
export const SYNC_PING = 'ping';
export const SYNC_PONG = 'pong';

/** WebSocket close codes emitted by sync servers and hosts. */
export const SYNC_CLOSE = {
  epoch: 4409,
  error: 1011,
  refused: 4429,
  slow: 1013,
  timeout: 4408,
  unauthorized: 4401,
} as const;

/** Raised whenever either end changes how it rebases or judges a batch. */
export const SYNC_RULES = 12;

/** Both ends rebase with these settings, the accepted change first. */
export const SYNC_REBASE = {
  crossedMoves: 'first-wins',
  keepEqualInserts: true,
} as const;

/**
 * About half the 8 MB a Durable Object's SQLite row holds, so an entry fits
 * beside its other columns.
 */
export const SYNC_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

export const SYNC_MAX_BEFORE_WELCOME_BYTES = 16 * 1024;

/** Largest UTF-8 byte size allowed for one serialized server room event frame. */
export const SYNC_MAX_EVENT_BYTES = 16 * 1024;

const MAX_NESTING = 256;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN_BRACE = 0x7b;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACE = 0x7d;
const CLOSE_BRACKET = 0x5d;

const encoder = new TextEncoder();

const closingQuote = (text: string, open: number) => {
  let at = text.indexOf('"', open + 1);

  while (at !== -1) {
    let slashes = 0;

    while (text.charCodeAt(at - 1 - slashes) === BACKSLASH) slashes += 1;
    if (slashes % 2 === 0) return at;
    at = text.indexOf('"', at + 1);
  }

  return text.length;
};

const nestingFits = (text: string) => {
  let depth = 0;

  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);

    if (unit === QUOTE) index = closingQuote(text, index);
    else if (unit === OPEN_BRACE || unit === OPEN_BRACKET) {
      depth += 1;
      if (depth > MAX_NESTING) return false;
    } else if (unit === CLOSE_BRACE || unit === CLOSE_BRACKET) depth -= 1;
  }

  return true;
};

export const measureMessage = (text: string, maxBytes: number) => {
  if (text.length > maxBytes) return null;

  const { read, written } = encoder.encodeInto(
    text,
    // UTF-8 never takes more than 3 bytes per UTF-16 unit.
    new Uint8Array(Math.min(maxBytes, text.length * 3))
  );

  return read === text.length && nestingFits(text) ? written : null;
};

/** Reserved synthetic writer ID used for non-origin entries on lens-projected streams. */
export const SYNC_LENS_WRITER = 'server:lens';

export type SyncEntry = Readonly<{
  change: DocumentChangeJson;
  seq: number;
  txId?: string;
  version: number;
  writer: string;
}>;

export type SyncHello = Readonly<{
  /** Optional SHA-256 hex digest of the client's seeded document for drift verification. */
  digest?: string;
  /** Null for a tab that has never joined this room. */
  epoch: string | null;
  protocol: number;
  room: string;
  schema: string;
  /** Optional auth token carried inside protocol v2 `hello` frames. */
  token?: string;
  type: 'hello';
  /** The last room version the tab holds, or null when it holds none. */
  version: number | null;
}>;

export type SyncReauth = Readonly<{
  token: string;
  type: 'reauth';
}>;

export type SyncSubmit = Readonly<{
  actor?: string;
  base: number;
  change: DocumentChangeJson;
  digest: string;
  exactHead?: true;
  expectedEpoch?: string;
  projectionToken?: string;
  seq: number;
  txId?: string;
  type: 'submit';
  writer: string;
}>;

export type SyncClientMessage = SyncHello | SyncReauth | SyncSubmit;

/** Reason code returned when a sync server refuses a room join request. */
export type SyncJoinRefusal =
  | 'protocol'
  | 'room'
  | 'schema'
  | 'size'
  | 'unauthorized';

/** Reason code returned when a sync server refuses a submitted batch. */
export type SyncSubmitRefusal =
  | 'ahead'
  | 'digest'
  | 'expired'
  | 'grant'
  | 'hello'
  | 'invalid'
  | 'lease'
  | 'lost'
  | 'normalized'
  | 'policy'
  | 'record'
  | 'reused'
  | 'room-head'
  | 'root-lifecycle'
  | 'schema'
  | 'size'
  | 'writer';

export type SyncSettled = 'accepted' | 'duplicate' | 'satisfied';

/** Server acknowledgement settling or refusing a submitted sync batch. */
export type SyncReceipt = Readonly<{
  seq: number;
  txId?: string;
  type: 'receipt';
  version: number;
  writer: string;
}> &
  (
    | Readonly<{
        /** The change the room appended, when its bytes differ from the batch. */
        published?: DocumentChangeJson;
        status: SyncSettled;
      }>
    | Readonly<{ code?: string; reason: SyncSubmitRefusal; status: 'refused' }>
    | Readonly<{ epoch: string; reason: 'epoch'; status: 'refused' }>
  );

export type SyncGrantMessage = Readonly<{
  access: SyncAccess;
  decide?: boolean;
  delegatedActors?: readonly SyncDelegatedActor[];
  expiresAt?: number;
  projected?: true;
  projectionToken?: string;
  type: 'grant';
}>;

/** Integrity-checked server document snapshot for SSR hydration and reads. */
export type SyncDocumentSnapshot = Readonly<{
  digest: string;
  document: JsonEditorValue;
  epoch: string;
  projected?: true;
  /** Monotonic durable room revision on canonical head reads (`version` omitted, non-projected). */
  revision?: number;
  schema: string;
  version: number;
}>;

/** One-way ephemeral server-to-client room event (persisted nowhere). */
export type SyncRoomEvent = Readonly<{
  name: string;
  payload?: unknown;
}>;

export type SyncServerMessage =
  | Readonly<{ entries: readonly SyncEntry[]; from: number; type: 'entries' }>
  | Readonly<{ name: string; payload?: unknown; type: 'event' }>
  | Readonly<{
      access: SyncAccess;
      decide?: boolean;
      delegatedActors?: readonly SyncDelegatedActor[];
      epoch: string;
      expiresAt?: number;
      maxChangeBytes: number;
      projected?: true;
      projectionToken?: string;
      schema: string;
      type: 'welcome';
      version: number;
    }>
  | Readonly<{ reason: SyncJoinRefusal; type: 'refused' }>
  | Readonly<{ epoch: string; reason: 'epoch'; type: 'refused' }>
  | Readonly<{ document: JsonEditorValue; type: 'snapshot'; version: number }>
  | SyncGrantMessage
  | SyncReceipt;

const sha256 = async (text: string) => {
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  );

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
};

export const documentDigestOf = (value: JsonEditorValue) =>
  sha256(JSON.stringify(documentOf(value)));

export const digestOf = ({
  actor,
  change,
  exactHead,
  expectedEpoch,
  seq,
  txId,
  writer,
}: Readonly<{
  actor?: string;
  change: DocumentChangeJson;
  exactHead?: true;
  expectedEpoch?: string;
  projectionToken?: string;
  seq: number;
  txId?: string;
  writer: string;
}>) =>
  sha256(
    JSON.stringify({
      writer,
      seq,
      ...(actor === undefined ? {} : { actor }),
      change,
      ...(exactHead === true ? { exactHead: true } : {}),
      ...(expectedEpoch === undefined ? {} : { expectedEpoch }),
      ...(txId === undefined ? {} : { txId }),
    })
  );

export const schemaFingerprintOf = async (editor: AnyEditor) => {
  const compiled = getCompiledEditorSchema(editor);
  const documentRecordSets = [...compiled.recordSets.entries()]
    .filter(([, spec]) => spec.scope !== 'session')
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, spec]) => [name, canonicalCompiledRecordSet(spec)] as const);

  return sha256(
    JSON.stringify({
      identity: editor.read.schema.identity(),
      recordContracts: Object.fromEntries(documentRecordSets),
      records: [
        ...new Set([
          ...documentRecordSets.map(([name]) => name),
          V4_RECORD_META_SET,
          V4_REGISTER_SET,
        ]),
      ].sort(),
      rules: SYNC_RULES,
    })
  );
};

export const documentOf = (value: JsonEditorValue): JsonEditorValue => {
  const records = recordStoreToJson(getValueRecords(value));

  return {
    children: value.children,
    ...(value.roots && hasRootNames(value.roots) ? { roots: value.roots } : {}),
    ...(Object.keys(records).length > 0 ? { records } : {}),
  };
};

export const setValuedIn = (editor: AnyEditor): DocumentSetPropertyResolver => {
  const compiled = getCompiledEditorSchema(editor);

  return (_node, key, context) =>
    getCompiledPropertyMergeStrategy(
      compiled,
      context.placement,
      key,
      context
    ) === 'set';
};

export const sameDocument = (left: JsonEditorValue, right: JsonEditorValue) =>
  jsonEqual(documentOf(left), documentOf(right));

export type SyncVerdict = 'contested' | 'held' | 'lost' | 'unjudged';

export const dispositionOf = (
  verdict: SyncVerdict,
  stretch: 'live' | 'offline'
): 'send' | Exclude<SyncVerdict, 'held'> =>
  verdict === 'held' || (verdict === 'contested' && stretch === 'live')
    ? 'send'
    : verdict;

const collectElementIds = (nodes: readonly JsonNode[], into: Set<string>) => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (typeof node.id === 'string' && node.id.length > 0) into.add(node.id);
    collectElementIds(node.children, into);
  }
};

const parentIdOf = (
  value: JsonEditorValue,
  targetId: string
): string | null => {
  const walk = (
    nodes: readonly JsonNode[],
    parentId: string | null
  ): string | null => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (node.id === targetId) return parentId;
      const nextParent =
        typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
      const found = walk(node.children, nextParent);

      if (found !== null) return found;
    }

    return null;
  };

  const mainFound = walk(value.children, null);

  if (mainFound !== null) return mainFound;
  if (value.roots) {
    for (const nodes of Object.values(value.roots)) {
      const found = walk(nodes, null);

      if (found !== null) return found;
    }
  }

  return null;
};

const writtenIdsOfSteps = (
  steps: readonly V4Step[],
  options?: Readonly<{
    head?: JsonEditorValue;
    ownWrittenIds?: ReadonlySet<string>;
  }>
): Set<string> => {
  const ids = new Set<string>();

  for (const step of steps) {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text':
      case 'wrap_inline': {
        ids.add(step.target);
        break;
      }
      case 'unwrap_inline': {
        ids.add(step.id);
        ids.add(step.parent);
        break;
      }
      case 'insert_node': {
        if ('id' in step.to) ids.add(step.to.id);
        collectElementIds([step.node], ids);
        break;
      }
      case 'remove_node':
      case 'set_props':
      case 'move_node': {
        ids.add(step.id);
        if (step.op === 'move_node' && 'id' in step.to) {
          const sameParentOwnReorder =
            options?.head !== undefined &&
            options.ownWrittenIds?.has(step.id) === true &&
            parentIdOf(options.head, step.id) === step.to.id;

          if (!sameParentOwnReorder) ids.add(step.to.id);
        }
        break;
      }
      case 'split_node': {
        ids.add(step.id);
        ids.add(step.newId);
        break;
      }
      case 'join_nodes': {
        ids.add(step.target);
        ids.add(step.source);
        break;
      }
      case 'create_root':
      case 'delete_root': {
        break;
      }
      case 'patch_record': {
        ids.add(`record:${step.recordSet}\u0000${step.id}`);
        break;
      }
    }
  }

  return ids;
};

const stepsOfChange = (
  change: DocumentChange,
  before: JsonEditorValue,
  isSetValued: DocumentSetPropertyResolver
): readonly V4Step[] =>
  getV4Steps(change) ??
  (change.empty
    ? []
    : extractV4Between(before, change.apply(before), { isSetValued }));

/**
 * Judges whether a rebuilt decision `merged` at `head` preserves `own` and all
 * unrelated concurrent writes in `accepted` using v4 ID-addressed steps.
 */
export const judgeV4DecisionSpan = ({
  accepted,
  base,
  isSetValued,
  merged,
  own,
}: Readonly<{
  accepted: readonly DocumentChange[];
  base: JsonEditorValue;
  isSetValued: DocumentSetPropertyResolver;
  merged: DocumentChange;
  own: DocumentChange;
}>): SyncVerdict => {
  let head = base;
  const acceptedWrittenIds = new Set<string>();
  const acceptedSteps: V4Step[] = [];

  for (const entry of accepted) {
    const entrySteps = stepsOfChange(entry, head, isSetValued);

    for (const step of entrySteps) acceptedSteps.push(step);
    for (const id of writtenIdsOfSteps(entrySteps)) {
      acceptedWrittenIds.add(id);
    }
    head = entry.apply(head);
  }

  const ownSteps = stepsOfChange(own, base, isSetValued);

  for (const step of ownSteps) {
    if (
      step.op === 'join_nodes' &&
      acceptedSteps.some(
        (acc) =>
          acc.op === 'split_node' && acc.id === step.source && acc.at === 0
      )
    ) {
      return 'lost';
    }
  }

  const mergedDoc = merged.apply(head);
  const rebased = rebaseOver(accepted, own, base, { isSetValued });

  if (rebased.kind === 'rebased') {
    const expectedDoc = rebased.change.apply(head);

    if (sameDocument(mergedDoc, expectedDoc)) return 'held';
  }

  if (merged.empty) {
    if (own.empty) return 'held';
    if (rebased.kind === 'rebased' && rebased.satisfied) return 'held';

    return 'lost';
  }

  const headIds = new Set<string>();

  collectElementIds(head.children, headIds);
  if (head.roots) {
    for (const nodes of Object.values(head.roots)) {
      collectElementIds(nodes, headIds);
    }
  }

  const mergedSteps = stepsOfChange(merged, head, isSetValued);
  const structuralOps = new Set([
    'insert_node',
    'join_nodes',
    'move_node',
    'remove_node',
    'split_node',
  ]);
  const mergedOps = new Set(mergedSteps.map((step) => step.op));

  for (const step of ownSteps) {
    if (structuralOps.has(step.op) && !mergedOps.has(step.op)) {
      return 'lost';
    }
    if (
      step.op === 'join_nodes' &&
      headIds.has(step.source) &&
      headIds.has(step.target) &&
      !mergedSteps.some(
        (candidate) =>
          candidate.op === 'join_nodes' &&
          candidate.source === step.source &&
          candidate.target === step.target
      )
    ) {
      return 'lost';
    }
  }

  const ownWrittenIds = writtenIdsOfSteps(ownSteps);
  const mergedWrittenIds = writtenIdsOfSteps(mergedSteps, {
    head,
    ownWrittenIds,
  });
  let ownContested = false;

  for (const id of ownWrittenIds) {
    if (acceptedWrittenIds.has(id)) {
      ownContested = true;
      break;
    }
  }

  if (ownContested) return 'contested';

  for (const id of mergedWrittenIds) {
    if (acceptedWrittenIds.has(id) && !ownWrittenIds.has(id)) {
      return 'lost';
    }
  }

  return 'held';
};

export type SyncRebaseOptions = Readonly<{
  gridSpec?: GridSchemaSpec | null;
  isSetValued?: DocumentSetPropertyResolver;
}>;

/**
 * Rebases `change` over the accepted changes one at a time, from the value
 * the first one applied to.
 */
export const rebaseOver = (
  accepted: readonly DocumentChange[],
  change: DocumentChange,
  base: JsonEditorValue,
  options?: SyncRebaseOptions
) => {
  let at = base;
  let moved = change;
  let satisfied = false;
  const rebaseOptions = options ? { ...SYNC_REBASE, ...options } : SYNC_REBASE;

  for (const entry of accepted) {
    const rebase = rebaseDocumentChange(entry, moved, at, rebaseOptions);

    if (rebase.kind !== 'pair') return rebase;

    if (rebase.bOutcomes?.some((outcome) => outcome === 'satisfied')) {
      satisfied = true;
    }
    moved = rebase.b;
    at = entry.apply(at);
  }

  return { change: moved, kind: 'rebased', satisfied } as const;
};
