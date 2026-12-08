import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type { EditorJsonValue } from '../interfaces/json';
import type { Frontiers } from '../sync/wire/coordinates';
import type { DidKey } from '../sync/wire/did-key';
import {
  CHANGE_REQUEST_APPROVAL_RECORDS,
  CHANGE_REQUEST_RECORDS,
  type ChangeRequest,
  type MergeChangeRequestResult,
} from './change-request-types';
import {
  assertChangeRequestRuntime,
  computeChangeRequestDigests,
  detectChangeRequestConflicts,
  getChangeRequest,
  isStringArray,
} from './change-requests';
import {
  type ApprovalAttestation,
  type ApprovalPolicy,
  type ApprovalTarget,
  type EvaluateQuorumInput,
  type EvaluateSignedQuorumInput,
  evaluateQuorum,
  evaluateSignedQuorum,
  type QuorumEvaluation,
} from './quorum';
import type { AuthoredChange } from './types';

const hydrateApprovalAttestation = (
  id: string,
  raw: Readonly<Record<string, unknown>>
): ApprovalAttestation | null => {
  if (
    typeof raw.approverId !== 'string' ||
    typeof raw.contentDigest !== 'string' ||
    typeof raw.documentId !== 'string' ||
    typeof raw.policyDigest !== 'string' ||
    typeof raw.signedAt !== 'number' ||
    typeof raw.targetId !== 'string' ||
    (raw.verdict !== 'approve' &&
      raw.verdict !== 'request-changes' &&
      raw.verdict !== 'abstain')
  ) {
    return null;
  }

  return Object.freeze({
    ...(typeof raw.approverDid === 'string'
      ? { approverDid: raw.approverDid as DidKey }
      : {}),
    approverId: raw.approverId,
    ...(isStringArray(raw.approverPrincipals)
      ? { approverPrincipals: Object.freeze([...raw.approverPrincipals]) }
      : {}),
    contentDigest: raw.contentDigest,
    documentId: raw.documentId,
    ...(typeof raw.epoch === 'number' ? { epoch: raw.epoch } : {}),
    ...(typeof raw.expiresAt === 'number' ? { expiresAt: raw.expiresAt } : {}),
    ...(Array.isArray(raw.frontiers)
      ? { frontiers: raw.frontiers as Frontiers }
      : {}),
    ...(typeof raw.gateId === 'string' ? { gateId: raw.gateId } : {}),
    id,
    ...(typeof raw.meaning === 'string' ? { meaning: raw.meaning } : {}),
    policyDigest: raw.policyDigest,
    ...(typeof raw.priorStageDigest === 'string'
      ? { priorStageDigest: raw.priorStageDigest }
      : {}),
    ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
    ...(typeof raw.signature === 'string' ? { signature: raw.signature } : {}),
    signedAt: raw.signedAt,
    ...(typeof raw.stageId === 'string' ? { stageId: raw.stageId } : {}),
    ...(raw.status === 'active' || raw.status === 'dismissed'
      ? { status: raw.status }
      : {}),
    targetId: raw.targetId,
    verdict: raw.verdict,
  });
};

/** Stores an `ApprovalAttestation` in the document's `'change-request-approvals'` record set. */
export const recordChangeRequestApproval = (
  editor: EditorRuntimeCarrier,
  attestation: ApprovalAttestation
): ApprovalAttestation => {
  const { owner } = assertChangeRequestRuntime(editor);

  const payload: Record<string, EditorJsonValue> = {
    ...(attestation.approverDid !== undefined
      ? { approverDid: attestation.approverDid }
      : {}),
    approverId: attestation.approverId,
    ...(attestation.approverPrincipals !== undefined
      ? { approverPrincipals: [...attestation.approverPrincipals] }
      : {}),
    contentDigest: attestation.contentDigest,
    documentId: attestation.documentId,
    ...(attestation.epoch !== undefined ? { epoch: attestation.epoch } : {}),
    ...(attestation.expiresAt !== undefined
      ? { expiresAt: attestation.expiresAt }
      : {}),
    ...(attestation.frontiers !== undefined
      ? { frontiers: [...attestation.frontiers] }
      : {}),
    ...(attestation.gateId !== undefined ? { gateId: attestation.gateId } : {}),
    ...(attestation.meaning !== undefined
      ? { meaning: attestation.meaning }
      : {}),
    policyDigest: attestation.policyDigest,
    ...(attestation.priorStageDigest !== undefined
      ? { priorStageDigest: attestation.priorStageDigest }
      : {}),
    ...(attestation.reason !== undefined ? { reason: attestation.reason } : {}),
    ...(attestation.signature !== undefined
      ? { signature: attestation.signature }
      : {}),
    signedAt: attestation.signedAt,
    ...(attestation.stageId !== undefined
      ? { stageId: attestation.stageId }
      : {}),
    status: attestation.status ?? 'active',
    targetId: attestation.targetId,
    verdict: attestation.verdict,
  };

  owner.update((tx) => {
    tx.records.put(CHANGE_REQUEST_APPROVAL_RECORDS, attestation.id, payload);
  });

  return attestation;
};

/** Marks a stored approval attestation `'dismissed'` in the document's approval record set. */
export const dismissChangeRequestApproval = (
  editor: EditorRuntimeCarrier,
  approvalId: string
): boolean => {
  const { owner } = assertChangeRequestRuntime(editor);
  const raw = owner.read((state) =>
    state.records.get(CHANGE_REQUEST_APPROVAL_RECORDS, approvalId)
  );
  if (typeof raw !== 'object' || raw === null) return false;

  owner.update((tx) => {
    tx.records.put(CHANGE_REQUEST_APPROVAL_RECORDS, approvalId, {
      ...(raw as Record<string, EditorJsonValue>),
      status: 'dismissed',
    });
  });

  return true;
};

/** Lists all stored approval attestations for a given Change Request ID. */
export const listChangeRequestApprovals = (
  editor: EditorRuntimeCarrier,
  requestId: string
): readonly ApprovalAttestation[] => {
  const { owner } = assertChangeRequestRuntime(editor);
  const entries = owner.read((state) =>
    state.records.entries(CHANGE_REQUEST_APPROVAL_RECORDS)
  );
  const out: ApprovalAttestation[] = [];

  for (const [id, raw] of entries) {
    if (typeof raw !== 'object' || raw === null) continue;
    const hydrated = hydrateApprovalAttestation(id, raw);
    if (hydrated && hydrated.targetId === requestId) {
      out.push(hydrated);
    }
  }

  return Object.freeze(out);
};

/** Builds the live record-stripped `ApprovalTarget` for a Change Request. */
export const buildChangeRequestApprovalTarget = (
  editor: EditorRuntimeCarrier,
  request: ChangeRequest,
  options?: Readonly<{
    authorDids?: readonly DidKey[];
    epoch?: number;
    frontiers?: Frontiers;
    lastPusherDid?: DidKey;
    lastPusherId?: string;
    scope?: 'document' | 'touched';
  }>
): ApprovalTarget => {
  const { authoredRead } = assertChangeRequestRuntime(editor);
  const liveDigests = computeChangeRequestDigests(editor, request.changeIds);
  const authors = new Set<string>([request.authorId]);

  for (const cid of request.changeIds) {
    const ch = authoredRead.change(cid);
    if (ch) authors.add(ch.authorId);
  }

  return Object.freeze({
    ...(options?.authorDids ? { authorDids: options.authorDids } : {}),
    authors: Object.freeze([...authors]),
    contentDigest:
      options?.scope === 'document'
        ? liveDigests.headDigest
        : liveDigests.touchedDigest,
    documentId: request.documentId,
    ...(options?.epoch !== undefined ? { epoch: options.epoch } : {}),
    ...(options?.frontiers ? { frontiers: options.frontiers } : {}),
    id: request.id,
    ...(options?.lastPusherDid ? { lastPusherDid: options.lastPusherDid } : {}),
    lastPusherId: options?.lastPusherId ?? request.authorId,
    touchedPaths:
      liveDigests.touchedPaths.length > 0
        ? liveDigests.touchedPaths
        : request.touchedPaths,
  });
};

/** Synchronously evaluates a Change Request against an `ApprovalPolicy` using live record-stripped digests. */
export const evaluateChangeRequestQuorum = (
  editor: EditorRuntimeCarrier,
  requestId: string,
  policy: ApprovalPolicy,
  options?: Omit<EvaluateQuorumInput, 'attestations' | 'policy' | 'target'> &
    Readonly<{
      additionalAttestations?: readonly ApprovalAttestation[];
      authorDids?: readonly DidKey[];
      epoch?: number;
      frontiers?: Frontiers;
      lastPusherDid?: DidKey;
      lastPusherId?: string;
      scope?: 'document' | 'touched';
    }>
): QuorumEvaluation => {
  const request = getChangeRequest(editor, requestId);
  if (!request) {
    throw new RangeError(`Change request "${requestId}" not found.`);
  }

  const target = buildChangeRequestApprovalTarget(editor, request, options);
  const attestations = [
    ...listChangeRequestApprovals(editor, requestId),
    ...(options?.additionalAttestations ?? []),
  ];

  return evaluateQuorum({
    attestations,
    dismissedIds: options?.dismissedIds,
    nowMs: options?.nowMs,
    policy,
    resolveActorPrincipals: options?.resolveActorPrincipals,
    target,
  });
};

/** Asynchronously verifies `#30` `did:key` Ed25519 signatures and evaluates a Change Request's approval quorum. */
export const evaluateSignedChangeRequestQuorum = async (
  editor: EditorRuntimeCarrier,
  requestId: string,
  policy: ApprovalPolicy,
  options?: Omit<
    EvaluateSignedQuorumInput,
    'attestations' | 'policy' | 'target'
  > &
    Readonly<{
      additionalAttestations?: readonly ApprovalAttestation[];
      authorDids?: readonly DidKey[];
      epoch?: number;
      frontiers?: Frontiers;
      lastPusherDid?: DidKey;
      lastPusherId?: string;
      scope?: 'document' | 'touched';
    }>
): Promise<QuorumEvaluation> => {
  const request = getChangeRequest(editor, requestId);
  if (!request) {
    throw new RangeError(`Change request "${requestId}" not found.`);
  }

  const target = buildChangeRequestApprovalTarget(editor, request, options);
  const attestations = [
    ...listChangeRequestApprovals(editor, requestId),
    ...(options?.additionalAttestations ?? []),
  ];

  return evaluateSignedQuorum({
    attestations,
    dismissedIds: options?.dismissedIds,
    nowMs: options?.nowMs,
    policy,
    resolveActorDids: options?.resolveActorDids,
    resolveActorPrincipals: options?.resolveActorPrincipals,
    target,
  });
};

const commitChangeRequestMerge = (
  carrier: EditorRuntimeCarrier,
  request: ChangeRequest,
  mergedBy?: string,
  mergedAt?: number
): MergeChangeRequestResult => {
  const { authoredRead, editor, owner } = assertChangeRequestRuntime(carrier);
  const pendingChanges: AuthoredChange[] = [];

  for (const cid of request.changeIds) {
    const ch = authoredRead.change(cid);
    if (ch) pendingChanges.push(ch);
  }

  if (pendingChanges.length === 0) {
    return Object.freeze({ reason: 'empty-changes', status: 'invalid' });
  }

  // Commit 1: strictly decide ONLY this CR's approved members (`onConflict: 'block'`)
  // so merging an earlier CR never silently drops a later CR's changes and `grantCovers`
  // sync replay validates cleanly.
  const authoredUpdate = editor.update.authored;
  if (!authoredUpdate) {
    throw new Error('Authored plugin update API is not installed on editor.');
  }
  const decision = authoredUpdate.decide({
    action: 'accept',
    changes: pendingChanges,
    onConflict: 'block',
  });

  if (decision.status !== 'applied') {
    return Object.freeze({ decision, status: 'decision-failed' });
  }

  // Commit 2: record merge metadata (even if interrupted before Commit 2,
  // `getChangeRequest` derives `status: 'merged'` canonically from `authored-verdicts`).
  const raw = owner.read((state) =>
    state.records.get(CHANGE_REQUEST_RECORDS, request.id)
  );
  const now = mergedAt ?? Date.now();
  if (typeof raw === 'object' && raw !== null) {
    owner.update((tx) => {
      tx.records.put(CHANGE_REQUEST_RECORDS, request.id, {
        ...(raw as Record<string, EditorJsonValue>),
        mergedAt: now,
        ...(mergedBy !== undefined ? { mergedBy } : {}),
        updatedAt: now,
      });
    });
  }

  const mergedRequest = getChangeRequest(carrier, request.id) ?? {
    ...request,
    mergedAt: now,
    ...(mergedBy !== undefined ? { mergedBy } : {}),
    status: 'merged' as const,
    updatedAt: now,
  };

  return Object.freeze({
    decision,
    request: mergedRequest,
    status: 'merged',
  });
};

/**
 * Synchronously validates conflicts and optional unsigned `ApprovalPolicy` quorum,
 * then atomically settles a Change Request's changes via `decide({ onConflict: 'block' })`.
 */
export const mergeChangeRequest = (
  editor: EditorRuntimeCarrier,
  requestId: string,
  options?: Readonly<{
    additionalAttestations?: readonly ApprovalAttestation[];
    authorDids?: readonly DidKey[];
    dismissedIds?: ReadonlySet<string> | readonly string[];
    epoch?: number;
    frontiers?: Frontiers;
    lastPusherDid?: DidKey;
    lastPusherId?: string;
    mergedAt?: number;
    mergedBy?: string;
    nowMs?: number;
    policy?: ApprovalPolicy;
    resolveActorPrincipals?: (actorId: string) => readonly string[];
    scope?: 'document' | 'touched';
  }>
): MergeChangeRequestResult => {
  const request = getChangeRequest(editor, requestId);
  if (!request) {
    return Object.freeze({ reason: 'not-found', status: 'invalid' });
  }
  if (request.status === 'merged') {
    return Object.freeze({ reason: 'already-merged', status: 'invalid' });
  }
  if (request.status === 'closed') {
    return Object.freeze({ reason: 'already-closed', status: 'invalid' });
  }
  if (request.status !== 'open') {
    return Object.freeze({ reason: 'not-open', status: 'invalid' });
  }

  const conflicts = detectChangeRequestConflicts(editor, requestId);
  if (conflicts.length > 0) {
    return Object.freeze({ conflicts, status: 'conflicted' });
  }

  if (options?.policy) {
    const evaluation = evaluateChangeRequestQuorum(
      editor,
      requestId,
      options.policy,
      options
    );
    if (!evaluation.satisfied) {
      return Object.freeze({ evaluation, status: 'quorum-unmet' });
    }
  }

  return commitChangeRequestMerge(
    editor,
    request,
    options?.mergedBy,
    options?.mergedAt
  );
};

/**
 * Asynchronously verifies `#30` `did:key` Ed25519 approval signatures, rechecks the
 * CR's live content digest, status, membership, and conflicts right before commit,
 * and atomically merges the Change Request.
 */
export const mergeSignedChangeRequest = async (
  editor: EditorRuntimeCarrier,
  requestId: string,
  options: Readonly<{
    additionalAttestations?: readonly ApprovalAttestation[];
    authorDids?: readonly DidKey[];
    dismissedIds?: ReadonlySet<string> | readonly string[];
    epoch?: number;
    frontiers?: Frontiers;
    lastPusherDid?: DidKey;
    lastPusherId?: string;
    mergedAt?: number;
    mergedBy?: string;
    nowMs?: number;
    policy: ApprovalPolicy;
    resolveActorDids?: (actorId: string) => readonly DidKey[];
    resolveActorPrincipals?: (actorId: string) => readonly string[];
    scope?: 'document' | 'touched';
  }>
): Promise<MergeChangeRequestResult> => {
  const before = getChangeRequest(editor, requestId);
  if (!before) return Object.freeze({ reason: 'not-found', status: 'invalid' });
  if (before.status === 'merged') {
    return Object.freeze({ reason: 'already-merged', status: 'invalid' });
  }
  if (before.status === 'closed') {
    return Object.freeze({ reason: 'already-closed', status: 'invalid' });
  }
  if (before.status !== 'open') {
    return Object.freeze({ reason: 'not-open', status: 'invalid' });
  }

  const initialDigests = computeChangeRequestDigests(editor, before.changeIds);
  const initialConflicts = detectChangeRequestConflicts(editor, requestId);
  if (initialConflicts.length > 0) {
    return Object.freeze({ conflicts: initialConflicts, status: 'conflicted' });
  }

  const evaluation = await evaluateSignedChangeRequestQuorum(
    editor,
    requestId,
    options.policy,
    options
  );
  if (!evaluation.satisfied) {
    return Object.freeze({ evaluation, status: 'quorum-unmet' });
  }

  // Recheck status, membership, conflicts, and content digest after async verification (TOCTOU guard).
  const after = getChangeRequest(editor, requestId);
  if (!after) return Object.freeze({ reason: 'not-found', status: 'invalid' });
  if (after.status !== 'open') {
    return Object.freeze({
      reason:
        after.status === 'merged'
          ? 'already-merged'
          : after.status === 'closed'
            ? 'already-closed'
            : 'not-open',
      status: 'invalid',
    });
  }
  if (
    after.changeIds.length !== before.changeIds.length ||
    after.changeIds.some((cid, i) => cid !== before.changeIds[i])
  ) {
    return Object.freeze({ reason: 'revision-changed', status: 'invalid' });
  }

  const currentDigests = computeChangeRequestDigests(editor, after.changeIds);
  const verifiedDigest =
    options.scope === 'document'
      ? initialDigests.headDigest
      : initialDigests.touchedDigest;
  const liveDigest =
    options.scope === 'document'
      ? currentDigests.headDigest
      : currentDigests.touchedDigest;
  if (liveDigest !== verifiedDigest) {
    return Object.freeze({ reason: 'revision-changed', status: 'invalid' });
  }

  const currentConflicts = detectChangeRequestConflicts(editor, requestId);
  if (currentConflicts.length > 0) {
    return Object.freeze({ conflicts: currentConflicts, status: 'conflicted' });
  }

  return commitChangeRequestMerge(
    editor,
    after,
    options.mergedBy,
    options.mergedAt
  );
};
