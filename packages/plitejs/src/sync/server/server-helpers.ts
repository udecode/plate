import { getAuthoredSyncCapability } from '../../core/authored-runtime';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
} from '../../core/change/tokens';
import type { MapV4PointOptions } from '../../core/change/v4/map-point';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { parseScopedElementId } from '../../core/reserved-element-id';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import { isSchemaLensWrapperId } from '../../core/schema-lens';
import type { AnyEditor } from '../../interfaces/editor';
import {
  type SyncEntry,
  type SyncReceipt,
  type SyncSubmitRefusal,
  SYNC_MAX_BEFORE_WELCOME_BYTES,
  SYNC_MAX_MESSAGE_BYTES,
  documentOf,
} from '../wire/protocol';
import type {
  SyncAtHead,
  SyncAuthored,
  SyncCover,
  SyncGrant,
  SyncHead,
  SyncStep,
} from './grant';
import type { ScopeRecord, StoredEntry, SyncSchemaBoundary } from './storage';
import { EVENT_SCOPE_PREFIX } from './v4-admission';

export const IDLE_MS = 60_000;
export const CHECKPOINT_EVERY = 256;
export const TAKE_BACK_SCAN = 256;
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_WAITING = 8;
export const MAX_WAITING_BYTES =
  SYNC_MAX_MESSAGE_BYTES + SYNC_MAX_BEFORE_WELCOME_BYTES;

export const ABUSE_REFUSALS: ReadonlySet<string> = new Set<SyncSubmitRefusal>([
  'digest',
  'grant',
  'invalid',
  'reused',
  'writer',
]);
export const TERMINAL_PEER_REFUSALS: ReadonlySet<string> =
  new Set<SyncSubmitRefusal>([
    'digest',
    'expired',
    'grant',
    'invalid',
    'lease',
    'lost',
    'normalized',
    'policy',
    'record',
    'root-lifecycle',
    'size',
    'writer',
  ]);
export const MAX_CACHED_PEER_REFUSALS = 256;

export const REMOTE = { tags: ['collaboration', 'history-skip'] } as const;
export const SERVER_ADMIT = {
  tags: ['collaboration', 'history-skip', 'sync-admit'],
} as const;
export const SERVER_WRITER = 'server';

export const seedScopesOf = (
  document: JsonEditorValue
): readonly ScopeRecord[] => {
  const seen = new Map<string, number>();
  const visit = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && !isSchemaLensWrapperId(node.id)) {
        const parsed = parseScopedElementId(node.id);

        if (parsed) {
          const prior = seen.get(parsed.scope);

          if (prior === undefined || parsed.counter > prior) {
            seen.set(parsed.scope, parsed.counter);
          }
        }
      }
      visit(node.children);
    }
  };

  visit(document.children);
  if (document.roots) {
    for (const nodes of Object.values(document.roots)) {
      visit(nodes);
    }
  }
  const eventRecords = document.records?.['authored-events'];

  if (eventRecords) {
    for (const entry of Object.values(eventRecords)) {
      const scope =
        entry && typeof entry === 'object' ? entry.scope : undefined;

      if (typeof scope === 'string' && scope.length > 0) {
        seen.set(`${EVENT_SCOPE_PREFIX}${scope}`, -1);
      }
    }
  }

  return [...seen.entries()].map(([scope, maxCounter]) => ({
    maxCounter,
    scope,
    writer: null,
  }));
};

const AUTHORED_RECORD_SET_NAMES = new Set([
  'authored-contexts',
  'authored-events',
  'authored-meta',
  'authored-verdicts',
]);

function plainCovers(
  step: SyncStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema
): SyncCover;
function plainCovers(
  step: SyncStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema,
  head: SyncHead | undefined
): SyncAtHead | SyncCover;
function plainCovers(
  _step: SyncStep,
  grant: SyncGrant,
  _schema: CompiledEditorSchema,
  head?: SyncHead
): SyncAtHead | SyncCover {
  if (grant.access !== 'edit') {
    return { kind: 'refused', why: { kind: 'uncovered' } };
  }

  return head ? { kind: 'at-head' } : { claims: [], kind: 'covered' };
}

const PLAIN_AUTHORED: SyncAuthored = Object.freeze({
  claimsIn: () => [],
  covers: plainCovers,
  decidedIn: () => [],
});

export const resolveRoomAuthored = (
  editor: AnyEditor,
  explicit?: SyncAuthored
): Readonly<{ authored: SyncAuthored; hasAuthored: boolean }> => {
  const capability = explicit ?? getAuthoredSyncCapability(editor);
  const compiled = getCompiledEditorSchema(editor);

  if (!capability) {
    for (const setName of compiled.recordSets.keys()) {
      if (AUTHORED_RECORD_SET_NAMES.has(setName)) {
        throw new Error(
          `Sync room schema declares authored record set "${setName}", so authored() must be installed on the room editor.`
        );
      }
    }

    return { authored: PLAIN_AUTHORED, hasAuthored: false };
  }

  return { authored: capability, hasAuthored: true };
};

export const MAX_HOOK_DEPTH = 4;

type HookAsyncFrame = Readonly<{
  depth: number;
  room: string;
  serverToken: object;
}>;

export type HookAsyncStorageLike = Readonly<{
  getStore: () => HookAsyncFrame | undefined;
  run: <T>(store: HookAsyncFrame, callback: () => T) => T;
}>;

const createHookAsyncStorage = (): HookAsyncStorageLike | null => {
  try {
    const proc = (
      globalThis as {
        process?: { getBuiltinModule?: (id: string) => unknown };
      }
    ).process;
    const mod = proc?.getBuiltinModule?.('node:async_hooks') as
      | { AsyncLocalStorage?: new () => HookAsyncStorageLike }
      | undefined;

    return mod?.AsyncLocalStorage ? new mod.AsyncLocalStorage() : null;
  } catch {
    return null;
  }
};

export const HOOK_ASYNC_STORAGE = createHookAsyncStorage();

export const sameGrantAuthorization = (
  left: SyncGrant | null,
  right: SyncGrant | null
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.access !== right.access ||
    left.actor !== right.actor ||
    left.decide !== right.decide
  ) {
    return false;
  }

  return (
    JSON.stringify(left.delegatedActors ?? null) ===
      JSON.stringify(right.delegatedActors ?? null) &&
    JSON.stringify(left.meta ?? null) === JSON.stringify(right.meta ?? null) &&
    JSON.stringify(left.scope ?? null) === JSON.stringify(right.scope ?? null)
  );
};

export const DEFAULT_SERVER_PRESENCE_TTL_MS = 30_000;
export const MIN_SERVER_PRESENCE_TTL_MS = 1000;
export const MAX_SERVER_PRESENCE_TTL_MS = 300_000;
export const DEFAULT_MAX_ACTOR_LEASES = 256;
export const MAX_ALLOWED_ACTOR_LEASES = 1024;
export const SERVER_LEASE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
export const SERVER_PRESENCE_POINT_OPTIONS: MapV4PointOptions = {
  insertAssociation: 1,
  splitAssociation: -1,
};

export const serverPresencePeerIdOf = (
  actor: string,
  leaseId: string
): string => `server:${actor.length}:${actor}:${leaseId}`;

export const attempt = <T>(fn: () => T): T | null => {
  try {
    return fn();
  } catch {
    return null;
  }
};

export const refusal = (
  {
    seq,
    txId,
    writer,
  }: Readonly<{ seq: number; txId?: string; writer: string }>,
  reason: SyncSubmitRefusal,
  version: number,
  code?: string,
  retryAfterMs?: number
): SyncReceipt => ({
  ...(code === undefined ? {} : { code }),
  reason,
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  seq,
  status: 'refused',
  ...(txId === undefined ? {} : { txId }),
  type: 'receipt',
  version,
  writer,
});

export const entryOf = ({
  change,
  seq,
  version,
  writer,
}: StoredEntry): SyncEntry => ({
  change,
  seq,
  version,
  writer,
});

export const valueOf = (editor: AnyEditor): JsonEditorValue =>
  documentOf(editor.read.value());

export const entrySchemaAt = (
  boundaries: readonly SyncSchemaBoundary[],
  currentSchema: string,
  entryVersion: number
): string => {
  for (const boundary of boundaries) {
    if (entryVersion <= boundary.version) return boundary.fromSchema;
  }

  return currentSchema;
};

export const checkpointSchemaAt = (
  boundaries: readonly SyncSchemaBoundary[],
  currentSchema: string,
  checkpointVersion: number
): string => {
  for (const boundary of boundaries) {
    if (checkpointVersion < boundary.version) return boundary.fromSchema;
  }

  return currentSchema;
};

export const hasElementIdInDocument = (
  doc: JsonEditorValue,
  targetId: string
): boolean => {
  const walk = (nodes: readonly JsonNode[]): boolean => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (node.id === targetId) return true;
      if (walk(node.children)) return true;
    }

    return false;
  };

  if (walk(doc.children)) return true;
  if (doc.roots) {
    for (const list of Object.values(doc.roots)) {
      if (walk(list)) return true;
    }
  }

  return false;
};
