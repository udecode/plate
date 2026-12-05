import {
  type DocumentChange,
  getInternalDocumentChangeRecords,
} from '../../core/change/document-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../../core/change/tokens';
import type { V4Step } from '../../core/change/v4/types';
import {
  canonicalRecordJson,
  getRecordEntries,
  getValueRecords,
} from '../../core/record-store';
import {
  REPAIR_SCOPE,
  parseScopedElementId,
} from '../../core/reserved-element-id';
import type { SyncGrant } from './grant';
import type { DeletedIdRecord, ScopeRecord, SyncStorage } from './storage';

export const EVENT_SCOPE_PREFIX = 'ev:';
export { REPAIR_SCOPE };
const AUTHORED_EVENTS_SET = 'authored-events';

const putEventScopesOf = (change?: DocumentChange): readonly string[] => {
  if (!change) return [];

  const ops = getInternalDocumentChangeRecords(change).get(AUTHORED_EVENTS_SET);

  if (!ops) return [];

  const scopes = new Set<string>();

  for (const json of ops.values()) {
    if (typeof json !== 'string') continue;
    try {
      const parsed: unknown = JSON.parse(json);

      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof (parsed as Record<string, unknown>).scope === 'string' &&
        ((parsed as Record<string, unknown>).scope as string).length > 0
      ) {
        scopes.add((parsed as Record<string, unknown>).scope as string);
      }
    } catch {
      // Malformed event records are already refused by authored grant checks.
    }
  }

  return [...scopes];
};

const sha256Hex = async (text: string): Promise<string> => {
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  );

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
};

export const canonicalElementHash = (node: JsonElementNode): Promise<string> =>
  sha256Hex(canonicalRecordJson(node));

const collectElements = (
  value: JsonEditorValue
): Map<string, JsonElementNode> => {
  const elements = new Map<string, JsonElementNode>();
  const walk = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        elements.set(node.id, node);
      }
      walk(node.children);
    }
  };

  walk(value.children);
  if (value.roots) {
    for (const nodes of Object.values(value.roots)) {
      walk(nodes);
    }
  }

  return elements;
};

const collectAuthoredReserveIds = (value: JsonEditorValue): Set<string> => {
  const ids = new Set<string>();
  const store = getValueRecords(value);

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);

      return;
    }

    const record = node as Record<string, unknown>;

    if (typeof record.id === 'string' && record.id.length > 0) {
      ids.add(record.id);
    }
    if (Array.isArray(record.children)) walk(record.children);
    if (record.node && typeof record.node === 'object') walk(record.node);
  };

  for (const [, text] of getRecordEntries(store, 'authored-reserves')) {
    try {
      walk(JSON.parse(text));
    } catch {
      // ignore
    }
  }

  const walkElements = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (Array.isArray(node.authored)) {
        for (const member of node.authored) {
          if (
            member &&
            typeof member === 'object' &&
            (member as Record<string, unknown>).kind === 'reserve'
          ) {
            walk((member as Record<string, unknown>).node);
          }
        }
      }
      walkElements(node.children);
    }
  };

  walkElements(value.children);
  if (value.roots) {
    for (const nodes of Object.values(value.roots)) {
      walkElements(nodes);
    }
  }

  return ids;
};

export type V4AdmissionOutcome =
  | Readonly<{
      deletedIds: readonly DeletedIdRecord[];
      ok: true;
      restoredIds: readonly string[];
      scopes: readonly ScopeRecord[];
    }>
  | Readonly<{ ok: false; reason: 'invalid' }>;

export const checkV4Admission = async ({
  after,
  allowedRepairIds,
  allowedWrapperIds,
  before,
  change,
  grant,
  isRoomDecisionReplay = false,
  isTakeBack,
  matchDeletedNodeHash,
  replayedIds,
  roomName,
  source,
  steps,
  storage,
  version,
  writer,
}: Readonly<{
  after: JsonEditorValue;
  allowedRepairIds?: ReadonlySet<string>;
  allowedWrapperIds?: ReadonlySet<string>;
  before: JsonEditorValue;
  change?: DocumentChange;
  grant: SyncGrant;
  isRoomDecisionReplay?: boolean;
  isTakeBack: boolean;
  matchDeletedNodeHash?: (
    node: JsonElementNode,
    deleted: DeletedIdRecord
  ) => Promise<boolean> | boolean;
  replayedIds?: ReadonlySet<string>;
  roomName: string;
  source: 'peer' | 'server';
  steps: readonly V4Step[];
  storage: SyncStorage;
  version: number;
  writer: string;
}>): Promise<V4AdmissionOutcome> => {
  const eventScopes: ScopeRecord[] = [];
  const putEventScopes = putEventScopesOf(change);

  if (putEventScopes.length > 0) {
    const namespaced = putEventScopes.map(
      (scope) => `${EVENT_SCOPE_PREFIX}${scope}`
    );
    const storedEventScopes = await storage.scopes(roomName, namespaced);
    const eventScopeByName = new Map(
      storedEventScopes.map((record) => [record.scope, record])
    );

    for (const key of namespaced) {
      const existing = eventScopeByName.get(key);

      if (existing) {
        if (existing.writer === null || existing.writer !== writer) {
          return { ok: false, reason: 'invalid' };
        }
      } else {
        eventScopes.push({ maxCounter: -1, scope: key, writer });
      }
    }
  }

  const canAlterElementSet = steps.some(
    (step) =>
      step.op === 'insert_node' ||
      step.op === 'remove_node' ||
      step.op === 'split_node' ||
      step.op === 'join_nodes' ||
      step.op === 'wrap_inline' ||
      step.op === 'unwrap_inline' ||
      step.op === 'delete_root' ||
      step.op === 'delete_text'
  );

  if (!canAlterElementSet) {
    return { deletedIds: [], ok: true, restoredIds: [], scopes: eventScopes };
  }

  const liveBefore = collectElements(before);
  const liveAfter = collectElements(after);
  const joinedSources = new Map<string, string>();
  const splitNewIds = new Map<string, string>();

  for (const step of steps) {
    if (step.op === 'join_nodes') {
      joinedSources.set(step.source, step.target);
    } else if (step.op === 'split_node') {
      splitNewIds.set(step.newId, step.id);
    }
  }

  const deletedIds: DeletedIdRecord[] = [];

  for (const [id, node] of liveBefore) {
    if (liveAfter.has(id)) continue;

    const targetId = joinedSources.get(id);

    if (targetId !== undefined) {
      deletedIds.push({
        deletedBy: writer,
        id,
        kind: 'joined',
        nodeHash: null,
        targetId,
        version,
      });
    } else {
      deletedIds.push({
        deletedBy: writer,
        id,
        kind: 'removed',
        nodeHash: await canonicalElementHash(node),
        targetId: null,
        version,
      });
    }
  }

  const introducedIds: string[] = [];

  for (const id of liveAfter.keys()) {
    if (!liveBefore.has(id)) introducedIds.push(id);
  }

  if (introducedIds.length === 0) {
    return { deletedIds, ok: true, restoredIds: [], scopes: eventScopes };
  }

  const reserveIds = collectAuthoredReserveIds(before);
  const storedDeleted = await storage.deletedIds(roomName, introducedIds);
  const deletedById = new Map(
    storedDeleted.map((record) => [record.id, record])
  );
  const freshScopes = new Set<string>();

  for (const id of introducedIds) {
    if (reserveIds.has(id) || deletedById.has(id)) continue;

    if (allowedWrapperIds?.has(id)) {
      continue;
    }

    const parsed = parseScopedElementId(id);

    if (parsed) freshScopes.add(parsed.scope);
  }

  const storedScopes =
    freshScopes.size > 0
      ? await storage.scopes(roomName, [...freshScopes])
      : [];
  const scopeByName = new Map(
    storedScopes.map((record) => [record.scope, record])
  );
  const restoredIds: string[] = [];
  const nextScopeMax = new Map<string, number>();
  const serverPrivileged = source === 'server' && grant.access === 'edit';

  for (const id of introducedIds) {
    if (reserveIds.has(id)) continue;

    const priorDeleted = deletedById.get(id);

    if (priorDeleted) {
      if (priorDeleted.kind === 'removed') {
        const canRestore =
          priorDeleted.deletedBy === writer ||
          serverPrivileged ||
          isTakeBack ||
          grant.decide;
        const node = liveAfter.get(id);

        const matchesDeletedHash =
          node && priorDeleted.nodeHash !== null
            ? (await canonicalElementHash(node)) === priorDeleted.nodeHash ||
              Boolean(
                matchDeletedNodeHash &&
                (await matchDeletedNodeHash(node, priorDeleted))
              )
            : false;

        if (!canRestore || !matchesDeletedHash) {
          return { ok: false, reason: 'invalid' };
        }
      } else {
        const splitTarget = splitNewIds.get(id);
        const restoredByOrigin =
          (priorDeleted.deletedBy === writer ||
            serverPrivileged ||
            isTakeBack ||
            grant.decide) &&
          priorDeleted.targetId !== null &&
          liveAfter.has(priorDeleted.targetId);

        if (
          priorDeleted.targetId === null ||
          (splitTarget !== priorDeleted.targetId && !restoredByOrigin)
        ) {
          return { ok: false, reason: 'invalid' };
        }
      }
      restoredIds.push(id);
      continue;
    }

    if (isRoomDecisionReplay || replayedIds?.has(id)) {
      continue;
    }

    if (allowedWrapperIds?.has(id)) {
      continue;
    }

    const parsed = parseScopedElementId(id);

    if (parsed?.scope === REPAIR_SCOPE && allowedRepairIds?.has(id)) {
      continue;
    }

    if (
      !parsed ||
      parsed.scope === 'fill' ||
      parsed.scope === REPAIR_SCOPE ||
      parsed.scope.startsWith(EVENT_SCOPE_PREFIX)
    ) {
      return { ok: false, reason: 'invalid' };
    }

    const existingScope = scopeByName.get(parsed.scope);

    if (existingScope) {
      if (existingScope.writer === null || existingScope.writer !== writer) {
        return { ok: false, reason: 'invalid' };
      }
      if (parsed.counter <= existingScope.maxCounter) {
        return { ok: false, reason: 'invalid' };
      }
    }

    const prevMax = nextScopeMax.get(parsed.scope);

    if (prevMax === undefined || parsed.counter > prevMax) {
      nextScopeMax.set(parsed.scope, parsed.counter);
    }
  }

  const scopes: ScopeRecord[] = [
    ...eventScopes,
    ...[...nextScopeMax.entries()].map(([scope, maxCounter]) => ({
      maxCounter,
      scope,
      writer,
    })),
  ];

  return { deletedIds, ok: true, restoredIds, scopes };
};
