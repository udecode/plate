import { canonicalDocumentDigest } from '../core/canonical-digest';
import type { JsonEditorValue, JsonNode } from '../core/change/tokens';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from '../core/editor-runtime';
import { definePlugin } from '../core/plugin-definition';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import { property } from '../core/schema-definition';
import { storedElementIdOf } from '../core/stored-element-id';
import type { Editor } from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import type { Frontiers } from '../sync/wire/coordinates';
import {
  CHANGE_REQUEST_APPROVAL_RECORDS,
  CHANGE_REQUEST_RECORDS,
  type ChangeRequest,
  type ChangeRequestConflict,
  type ChangeRequestIntent,
  type ChangeRequestStatus,
  type OpenChangeRequestInput,
  type UpdateChangeRequestInput,
} from './change-request-types';
import { detectAuthoredConflicts } from './conflicts';
import { getReviewLedger } from './ledger/ledger';
import { authoredResolveSchemaOf } from './resolve-schema';
import { resolveAuthoredValue } from './tree/resolve';
import type {
  AuthoredChange,
  AuthoredConflictKind,
  AuthoredDecision,
  AuthoredOutcome,
  AuthoredResult,
} from './types';

export * from './change-request-types';

export const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isIntent = (value: unknown): value is ChangeRequestIntent =>
  value === 'draft' || value === 'open' || value === 'closed';

/**
 * Opt-in `#1` mutable typed CRDT record-set plugin for storing Change Requests
 * (`'change-requests'`) and their approval attestations (`'change-request-approvals'`)
 * inside a document without altering core `authoredRecords` schema fingerprints.
 */
export const authoredChangeRequestRecords = definePlugin(
  'authoredChangeRequestRecords',
  {
    schema: {
      records: {
        [CHANGE_REQUEST_RECORDS]: {
          fields: {
            authorId: property.string({ required: true }),
            baseDigest: property.string({ required: true }),
            baseFrontiers: property.json(),
            changeIds: property.json({
              required: true,
              validate: isStringArray,
              validationVersion: 1,
            }),
            createdAt: property.number({ required: true }),
            description: property.string(),
            documentId: property.string({ required: true }),
            headDigest: property.string({ required: true }),
            intent: property.string({
              required: true,
              validate: isIntent,
              validationVersion: 1,
            }),
            mergedAt: property.number(),
            mergedBy: property.string(),
            title: property.string({ required: true }),
            touchedDigest: property.string({ required: true }),
            touchedPaths: property.json({
              required: true,
              validate: isStringArray,
              validationVersion: 1,
            }),
            updatedAt: property.number({ required: true }),
          },
          mutable: true,
          ownerField: 'authorId',
          suggestWritable: true,
        },
        [CHANGE_REQUEST_APPROVAL_RECORDS]: {
          fields: {
            approverDid: property.string(),
            approverId: property.string({ required: true }),
            approverPrincipals: property.json(),
            contentDigest: property.string({ required: true }),
            documentId: property.string({ required: true }),
            epoch: property.number(),
            expiresAt: property.number(),
            frontiers: property.json(),
            gateId: property.string(),
            meaning: property.string(),
            policyDigest: property.string({ required: true }),
            priorStageDigest: property.string(),
            reason: property.string(),
            signature: property.string(),
            signedAt: property.number({ required: true }),
            stageId: property.string(),
            status: property.string(),
            targetId: property.string({ required: true }),
            verdict: property.string({ required: true }),
          },
          mutable: true,
          ownerField: 'approverId',
          suggestWritable: true,
        },
      },
    },
  }
);

type AuthoredReadSubset = Readonly<{
  change: (id: string) => AuthoredChange | null;
  outcome: (id: string, incarnation?: string) => AuthoredOutcome | null;
}>;

type AuthoredUpdateSubset = Readonly<{
  decide: (
    decisions: AuthoredDecision | readonly AuthoredDecision[]
  ) => AuthoredResult;
}>;

type AuthoredEditorCarrier = EditorRuntimeCarrier & {
  read: Editor['read'] & { authored?: AuthoredReadSubset };
  update: Editor['update'] & {
    authored?: AuthoredUpdateSubset;
  };
};

export const assertChangeRequestRuntime = (
  carrier: EditorRuntimeCarrier
): Readonly<{
  authoredRead: AuthoredReadSubset;
  editor: AuthoredEditorCarrier;
  owner: Editor;
}> => {
  const editor = carrier as AuthoredEditorCarrier;
  const owner = getEditorRuntimeOwner(carrier) as Editor;
  const compiled = getCompiledEditorSchema(owner);

  if (
    !compiled.recordSets.has(CHANGE_REQUEST_RECORDS) ||
    !compiled.recordSets.has(CHANGE_REQUEST_APPROVAL_RECORDS)
  ) {
    throw new Error(
      'Install authoredChangeRequestRecords to manage change requests and approvals on this editor.'
    );
  }

  const authoredRead = editor.read.authored;
  if (!authoredRead) {
    throw new Error(
      'Install authored() alongside authoredChangeRequestRecords to manage change requests.'
    );
  }

  return { authoredRead, editor, owner };
};

const stripRecordsFromValue = (
  value: JsonEditorValue
): Readonly<{
  children: readonly JsonNode[];
  roots?: Readonly<Record<string, readonly JsonNode[]>>;
}> => ({
  children: value.children,
  ...(value.roots ? { roots: value.roots } : {}),
});

/**
 * Computes record-stripped, CR-scoped content digests so recording approvals or
 * opening unrelated pending CRs never invalidates this CR's pinned digests,
 * while direct edits or merged changes touching this CR immediately change them.
 */
export const computeChangeRequestDigests = (
  editor: EditorRuntimeCarrier,
  changeIds: readonly string[]
): Readonly<{
  baseDigest: string;
  headDigest: string;
  touchedDigest: string;
  touchedPaths: readonly string[];
}> => {
  const owner = getEditorRuntimeOwner(editor) as Editor;
  const stored = owner.read.value() as unknown as JsonEditorValue;
  const resolveSchema = authoredResolveSchemaOf(owner);
  const ledger = getReviewLedger(owner);
  const book = ledger?.changes(stored);
  const changeSet = new Set(changeIds);

  const baseResolved = resolveAuthoredValue(stored, 'reject', resolveSchema, {
    stores: false,
  }).value;
  const headResolved = resolveAuthoredValue(
    stored,
    (id) => (changeSet.has(id) ? 'accept' : 'reject'),
    resolveSchema,
    { stores: false }
  ).value;

  const baseDigest = canonicalDocumentDigest(
    stripRecordsFromValue(baseResolved)
  );
  const headDigest = canonicalDocumentDigest(
    stripRecordsFromValue(headResolved)
  );

  // Collect touched top-level block IDs (or root:index fallback paths) in canonical order.
  const touchedPathSet = new Set<string>();
  const touchedBlockIds = new Set<string>();
  const touchedRootIndices = new Map<string, Set<number>>();

  if (book) {
    for (const id of changeIds) {
      for (const occ of book.occurrences(id)) {
        const topIndex = occ.path[0];
        if (topIndex === undefined) continue;
        const rootNodes =
          occ.root === 'children' || occ.root === ''
            ? stored.children
            : stored.roots && Object.hasOwn(stored.roots, occ.root)
              ? (stored.roots[occ.root] ?? [])
              : [];
        const topNode = rootNodes[topIndex];
        const blockId = topNode ? storedElementIdOf(topNode) : undefined;
        const pathLabel =
          blockId !== undefined
            ? blockId
            : `${occ.root === 'children' || occ.root === '' ? 'main' : occ.root}/${topIndex}`;
        touchedPathSet.add(pathLabel);
        if (blockId !== undefined) touchedBlockIds.add(blockId);
        let idxSet = touchedRootIndices.get(occ.root);
        if (!idxSet) {
          idxSet = new Set();
          touchedRootIndices.set(occ.root, idxSet);
        }
        idxSet.add(topIndex);
      }
    }
  }

  const touchedBlocks: JsonNode[] = [];
  if (touchedBlockIds.size > 0) {
    for (const node of headResolved.children) {
      const id = storedElementIdOf(node);
      if (id !== undefined && touchedBlockIds.has(id)) {
        touchedBlocks.push(node);
      }
    }
    for (const rootNodes of Object.values(headResolved.roots ?? {})) {
      for (const node of rootNodes) {
        const id = storedElementIdOf(node);
        if (id !== undefined && touchedBlockIds.has(id)) {
          touchedBlocks.push(node);
        }
      }
    }
  } else if (touchedRootIndices.size > 0) {
    for (const [root, indices] of touchedRootIndices) {
      const rootNodes =
        root === 'children' || root === ''
          ? headResolved.children
          : headResolved.roots && Object.hasOwn(headResolved.roots, root)
            ? (headResolved.roots[root] ?? [])
            : [];
      for (const idx of [...indices].sort((a, b) => a - b)) {
        const node = rootNodes[idx];
        if (node) touchedBlocks.push(node);
      }
    }
  }

  const touchedDigest =
    touchedBlocks.length > 0
      ? canonicalDocumentDigest({ children: touchedBlocks })
      : headDigest;

  return Object.freeze({
    baseDigest,
    headDigest,
    touchedDigest,
    touchedPaths: Object.freeze([...touchedPathSet].sort()),
  });
};

const hydrateChangeRequest = (
  id: string,
  raw: Readonly<Record<string, unknown>>,
  authoredRead: AuthoredReadSubset
): ChangeRequest | null => {
  if (
    typeof raw.authorId !== 'string' ||
    typeof raw.title !== 'string' ||
    typeof raw.documentId !== 'string' ||
    typeof raw.baseDigest !== 'string' ||
    typeof raw.headDigest !== 'string' ||
    typeof raw.touchedDigest !== 'string' ||
    typeof raw.createdAt !== 'number' ||
    typeof raw.updatedAt !== 'number' ||
    !isIntent(raw.intent) ||
    !isStringArray(raw.changeIds) ||
    !isStringArray(raw.touchedPaths)
  ) {
    return null;
  }

  const changeIds = [...raw.changeIds];
  const allAccepted =
    changeIds.length > 0 &&
    changeIds.every((cid) => authoredRead.outcome(cid) === 'accepted');
  const status: ChangeRequestStatus = allAccepted ? 'merged' : raw.intent;

  return Object.freeze({
    authorId: raw.authorId,
    baseDigest: raw.baseDigest,
    ...(Array.isArray(raw.baseFrontiers)
      ? { baseFrontiers: raw.baseFrontiers as Frontiers }
      : {}),
    changeIds: Object.freeze(changeIds),
    createdAt: raw.createdAt,
    ...(typeof raw.description === 'string'
      ? { description: raw.description }
      : {}),
    documentId: raw.documentId,
    headDigest: raw.headDigest,
    id,
    intent: raw.intent,
    ...(typeof raw.mergedAt === 'number' ? { mergedAt: raw.mergedAt } : {}),
    ...(typeof raw.mergedBy === 'string' ? { mergedBy: raw.mergedBy } : {}),
    status,
    title: raw.title,
    touchedDigest: raw.touchedDigest,
    touchedPaths: Object.freeze([...raw.touchedPaths]),
    updatedAt: raw.updatedAt,
  });
};

const pendingOrderMapOf = (owner: Editor): ReadonlyMap<string, number> => {
  const stored = owner.read.value() as unknown as JsonEditorValue;
  const book = getReviewLedger(owner)?.changes(stored);
  const map = new Map<string, number>();
  if (!book) return map;

  let idx = 0;
  for (const id of book.idsFrom({})) {
    map.set(id, idx);
    idx += 1;
  }

  return map;
};

const earliestPendingRankOf = (
  request: ChangeRequest,
  pendingOrder: ReadonlyMap<string, number>
): number => {
  let min = Number.POSITIVE_INFINITY;
  for (const id of request.changeIds) {
    const rank = pendingOrder.get(id);
    if (rank !== undefined && rank < min) min = rank;
  }

  return min;
};

const compareOpenRequests = (
  left: ChangeRequest,
  right: ChangeRequest,
  pendingOrder: ReadonlyMap<string, number>
): number => {
  const rankL = earliestPendingRankOf(left, pendingOrder);
  const rankR = earliestPendingRankOf(right, pendingOrder);
  if (rankL !== rankR) return rankL - rankR;
  if (left.createdAt !== right.createdAt) {
    return left.createdAt - right.createdAt;
  }

  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
};

/** Reads all Change Requests stored on `editor`, optionally filtered by `status` or `authorId`. */
export const listChangeRequests = (
  editor: EditorRuntimeCarrier,
  query?: Readonly<{ authorId?: string; status?: ChangeRequestStatus }>
): readonly ChangeRequest[] => {
  const { authoredRead, owner } = assertChangeRequestRuntime(editor);
  const entries = owner.read((state) =>
    state.records.entries(CHANGE_REQUEST_RECORDS)
  );
  const pendingOrder = pendingOrderMapOf(owner);
  const results: ChangeRequest[] = [];

  for (const [id, raw] of entries) {
    if (typeof raw !== 'object' || raw === null) continue;
    const hydrated = hydrateChangeRequest(id, raw, authoredRead);
    if (!hydrated) continue;
    if (query?.authorId !== undefined && hydrated.authorId !== query.authorId) {
      continue;
    }
    if (query?.status !== undefined && hydrated.status !== query.status) {
      continue;
    }
    results.push(hydrated);
  }

  results.sort((a, b) => compareOpenRequests(a, b, pendingOrder));

  return Object.freeze(results);
};

/** Reads one Change Request by ID, or `null` if absent. */
export const getChangeRequest = (
  editor: EditorRuntimeCarrier,
  id: string
): ChangeRequest | null => {
  const { authoredRead, owner } = assertChangeRequestRuntime(editor);
  const raw = owner.read((state) =>
    state.records.get(CHANGE_REQUEST_RECORDS, id)
  );
  if (typeof raw !== 'object' || raw === null) return null;

  return hydrateChangeRequest(id, raw, authoredRead);
};

let crSequence = 0;

/** Opens a new Change Request over a non-empty list of pending authored change IDs. */
export const openChangeRequest = (
  editor: EditorRuntimeCarrier,
  input: OpenChangeRequestInput
): ChangeRequest => {
  const { authoredRead, owner } = assertChangeRequestRuntime(editor);
  const uniqueIds = [...new Set(input.changeIds)].filter((id) => id.length > 0);
  if (uniqueIds.length === 0) {
    throw new RangeError(
      'A change request must claim at least one pending change ID.'
    );
  }

  const changes: AuthoredChange[] = [];
  for (const id of uniqueIds) {
    const ch = authoredRead.change(id);
    if (!ch) {
      throw new RangeError(`Pending authored change "${id}" does not exist.`);
    }
    changes.push(ch);
  }

  // Enforce single-change ownership across open CRs.
  const openRequests = listChangeRequests(editor, { status: 'open' });
  for (const existing of openRequests) {
    const overlap = uniqueIds.find((id) => existing.changeIds.includes(id));
    if (overlap !== undefined) {
      throw new RangeError(
        `Change "${overlap}" is already claimed by open change request "${existing.id}".`
      );
    }
  }

  const now = input.createdAt ?? Date.now();
  const authorId = input.authorId ?? changes[0].authorId;
  const documentId = input.documentId ?? (owner.id || 'document');
  crSequence += 1;
  const id = input.id ?? `cr:${now}:${crSequence}`;
  const intent: ChangeRequestIntent = input.intent ?? 'open';
  const digests = computeChangeRequestDigests(editor, uniqueIds);

  const record: Record<string, EditorJsonValue> = {
    authorId,
    baseDigest: digests.baseDigest,
    ...(input.baseFrontiers ? { baseFrontiers: [...input.baseFrontiers] } : {}),
    changeIds: uniqueIds,
    createdAt: now,
    ...(input.description !== undefined
      ? { description: input.description }
      : {}),
    documentId,
    headDigest: digests.headDigest,
    intent,
    title: input.title,
    touchedDigest: digests.touchedDigest,
    touchedPaths: [...digests.touchedPaths],
    updatedAt: now,
  };

  owner.update((tx) => {
    tx.records.put(CHANGE_REQUEST_RECORDS, id, record);
  });

  const created = getChangeRequest(editor, id);
  if (!created) {
    throw new Error(`Failed to persist change request "${id}".`);
  }

  return created;
};

/** Updates an existing non-merged Change Request, recomputing its content digests so stale approvals invalidate automatically. */
export const updateChangeRequest = (
  editor: EditorRuntimeCarrier,
  id: string,
  patch: UpdateChangeRequestInput
): ChangeRequest => {
  const { authoredRead, owner } = assertChangeRequestRuntime(editor);
  const existing = getChangeRequest(editor, id);
  if (!existing) {
    throw new RangeError(`Change request "${id}" not found.`);
  }
  if (existing.status === 'merged') {
    throw new RangeError(`Merged change request "${id}" cannot be modified.`);
  }

  const nextChangeIds =
    patch.changeIds !== undefined
      ? [...new Set(patch.changeIds)].filter((cid) => cid.length > 0)
      : [...existing.changeIds];
  if (nextChangeIds.length === 0) {
    throw new RangeError('A change request must claim at least one change ID.');
  }

  const nextIntent = patch.intent ?? existing.intent;
  if (nextIntent === 'open') {
    for (const cid of nextChangeIds) {
      if (!authoredRead.change(cid)) {
        throw new RangeError(
          `Pending authored change "${cid}" does not exist.`
        );
      }
    }
    for (const other of listChangeRequests(editor, { status: 'open' })) {
      if (other.id === id) continue;
      const overlap = nextChangeIds.find((cid) =>
        other.changeIds.includes(cid)
      );
      if (overlap !== undefined) {
        throw new RangeError(
          `Change "${overlap}" is already claimed by open change request "${other.id}".`
        );
      }
    }
  }

  const digests = computeChangeRequestDigests(editor, nextChangeIds);
  const now = patch.updatedAt ?? Date.now();

  const updatedRecord: Record<string, EditorJsonValue> = {
    authorId: existing.authorId,
    baseDigest: digests.baseDigest,
    ...((patch.baseFrontiers ?? existing.baseFrontiers)
      ? {
          baseFrontiers: (patch.baseFrontiers ??
            existing.baseFrontiers) as unknown as EditorJsonValue,
        }
      : {}),
    changeIds: nextChangeIds,
    createdAt: existing.createdAt,
    ...((patch.description ?? existing.description) !== undefined
      ? { description: (patch.description ?? existing.description) as string }
      : {}),
    documentId: existing.documentId,
    headDigest: digests.headDigest,
    intent: nextIntent,
    title: patch.title ?? existing.title,
    touchedDigest: digests.touchedDigest,
    touchedPaths: [...digests.touchedPaths],
    updatedAt: now,
  };

  owner.update((tx) => {
    tx.records.put(CHANGE_REQUEST_RECORDS, id, updatedRecord);
  });

  const updated = getChangeRequest(editor, id);
  if (!updated) {
    throw new Error(`Failed to update change request "${id}".`);
  }

  return updated;
};

/**
 * Detects conflicts between open Change Requests in deterministic document order.
 * Every conflict is attributed to the *later* Change Request (`ownerToResolve = later.authorId`),
 * naming the earlier conflicting request and exact conflicting change IDs (Law 5).
 */
export const detectChangeRequestConflicts = (
  editor: EditorRuntimeCarrier,
  requestId?: string
): readonly ChangeRequestConflict[] => {
  const { owner } = assertChangeRequestRuntime(editor);
  const stored = owner.read.value() as unknown as JsonEditorValue;
  const book = getReviewLedger(owner)?.changes(stored);
  const openRequests = listChangeRequests(editor, { status: 'open' });

  if (openRequests.length < 2 || !book) return Object.freeze([]);

  const authoredConflicts = detectAuthoredConflicts(book, stored);
  const results: ChangeRequestConflict[] = [];

  for (let i = 0; i < openRequests.length; i += 1) {
    const earlier = openRequests[i];
    const earlierSet = new Set(earlier.changeIds);

    for (let j = i + 1; j < openRequests.length; j += 1) {
      const later = openRequests[j];
      if (requestId !== undefined && later.id !== requestId) continue;

      const laterSet = new Set(later.changeIds);
      const conflictingChangeIds = new Set<string>();
      const partnerChangeIds = new Set<string>();
      const conflictKinds = new Set<AuthoredConflictKind | 'duplicate-claim'>();

      // Check concurrent duplicate claims of the exact same pending change ID.
      for (const cid of laterSet) {
        if (earlierSet.has(cid)) {
          conflictingChangeIds.add(cid);
          partnerChangeIds.add(cid);
          conflictKinds.add('duplicate-claim');
        }
      }

      // Check cross-author either-or conflicts between changes in `earlier` and `later`.
      for (const conflict of authoredConflicts) {
        const [a, b] = conflict.changeIds;
        if (earlierSet.has(a) && laterSet.has(b)) {
          partnerChangeIds.add(a);
          conflictingChangeIds.add(b);
          conflictKinds.add(conflict.kind);
        } else if (earlierSet.has(b) && laterSet.has(a)) {
          partnerChangeIds.add(b);
          conflictingChangeIds.add(a);
          conflictKinds.add(conflict.kind);
        }
      }

      if (conflictingChangeIds.size > 0) {
        results.push(
          Object.freeze({
            conflictKinds: Object.freeze([...conflictKinds]),
            conflictingChangeIds: Object.freeze([...conflictingChangeIds]),
            conflictsWithRequestId: earlier.id,
            ownerToResolve: later.authorId,
            partnerChangeIds: Object.freeze([...partnerChangeIds]),
            requestId: later.id,
          })
        );
      }
    }
  }

  return Object.freeze(results);
};
