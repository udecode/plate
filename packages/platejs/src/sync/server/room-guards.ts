import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type EditorLensPort,
  isElementNode,
  isSafeObjectKey,
  type Step,
} from '../../core';
import { walkProjectedOriginChain } from '../../core/clone';
import { isNumber, isObj, nonEmptyString } from '../../core/plugin-utils';
import { isNonNegativeSafeInt } from '../../core/step-validate';
import {
  isEncryptedEnvelope,
  validateWireSteps,
  type WireEnvelopeV4,
} from '../wire';
import {
  isPosInt,
  type ServerAdmissionResult,
  type SyncAdmitDecision,
  type SyncGrant,
} from './types';

const TRUSTED_ROOM_GRANTS = new WeakSet<SyncGrant>();

function buildRawIndexTables(rawNodes: readonly Descendant[]) {
  const rawIndexByRef = new Map<object, number>();
  const rawIdCounts = new Map<string, number>();
  for (let i = 0; i < rawNodes.length; i += 1) {
    const raw = rawNodes[i];
    rawIndexByRef.set(raw, i);
    const rawId = isElementNode(raw) ? nonEmptyString(raw.id) : undefined;
    if (rawId) rawIdCounts.set(rawId, (rawIdCounts.get(rawId) ?? 0) + 1);
  }
  return { rawIdCounts, rawIndexByRef };
}

function resolveRawBlockIndex(
  node: Descendant,
  rawNodes: readonly Descendant[],
  rawIndexByRef?: ReadonlyMap<object, number>,
  rawIdCounts?: ReadonlyMap<string, number>,
  claimed?: ReadonlySet<number>
): number {
  const byRef = walkProjectedOriginChain(node, (cur) => {
    const idx = rawIndexByRef
      ? rawIndexByRef.get(cur)
      : rawNodes.indexOf(cur as Descendant);
    return idx !== undefined && idx >= 0 && !claimed?.has(idx)
      ? idx
      : undefined;
  });
  if (byRef !== undefined) return byRef;
  const nodeId = isElementNode(node) ? nonEmptyString(node.id) : undefined;
  if (nodeId) {
    const count = rawIdCounts
      ? (rawIdCounts.get(nodeId) ?? 0)
      : rawNodes.filter((n) => isElementNode(n) && n.id === nodeId).length;
    if (count === 1) {
      return rawNodes.findIndex(
        (n, i) => !claimed?.has(i) && isElementNode(n) && n.id === nodeId
      );
    }
  }
  return -1;
}

function deepFreezeGrant<T>(value: T): T {
  if (!isObj(value) || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreezeGrant((value as Record<string, unknown>)[key]);
  }
  return value;
}

export function trustSyncRoomGrant<T extends SyncGrant>(grant: T): T {
  const frozen = deepFreezeGrant(cloneValue(grant));
  TRUSTED_ROOM_GRANTS.add(frozen);
  return frozen;
}

export function isTrustedSyncRoomGrant(grant: SyncGrant | undefined): boolean {
  return grant !== undefined && TRUSTED_ROOM_GRANTS.has(grant);
}

export function getRootBlocks(
  doc: DocumentValue,
  rootOpt: string | undefined
): readonly Descendant[] {
  if (rootOpt === undefined) return doc.children;
  return doc.roots &&
    isSafeObjectKey(rootOpt) &&
    Object.hasOwn(doc.roots, rootOpt)
    ? doc.roots[rootOpt]
    : [];
}

function computeVisibleBlockIndices(
  rawBlocks: readonly Descendant[],
  projBlocks: readonly Descendant[]
): { readonly isFiltered: boolean; readonly visible: Set<number> } {
  const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawBlocks);
  const visible = new Set<number>();
  for (const pNode of projBlocks) {
    const matched = resolveRawBlockIndex(
      pNode,
      rawBlocks,
      rawIndexByRef,
      rawIdCounts,
      visible
    );
    if (matched >= 0) visible.add(matched);
  }
  return { isFiltered: visible.size < rawBlocks.length, visible };
}

const isInsertIndexVisible = (visible: Set<number>, index: number): boolean =>
  isNonNegativeSafeInt(index) &&
  (visible.size === 0
    ? index === 0
    : visible.has(index) || visible.has(index - 1));

export function isStepBlockedByVisibleRange(
  lens: EditorLensPort,
  curDoc: DocumentValue,
  step: Step
): boolean {
  if (
    step.kind === 'setSelection' ||
    step.kind === 'setMeta' ||
    step.kind === 'recordOp' ||
    step.kind === 'rootOp'
  ) {
    return false;
  }
  const projected = lens.projectValue(curDoc);
  const getRootVis = (rootOpt: string | undefined) =>
    computeVisibleBlockIndices(
      getRootBlocks(curDoc, rootOpt),
      getRootBlocks(projected, rootOpt)
    );
  const blockHidden = (visible: Set<number>, idx: unknown) =>
    !isNumber(idx) || !visible.has(idx);

  if (step.kind === 'moveNode') {
    const fromVis = getRootVis(step.fromRoot);
    if (fromVis.isFiltered && blockHidden(fromVis.visible, step.from[0])) {
      return true;
    }
    const toVis = getRootVis(step.toRoot);
    if (!toVis.isFiltered) return false;
    return step.to.length > 1
      ? blockHidden(toVis.visible, step.to[0])
      : !isNumber(step.to[0]) ||
          !isInsertIndexVisible(toVis.visible, step.to[0]);
  }

  if (!('path' in step)) return false;
  const vis = getRootVis('root' in step ? step.root : undefined);
  if (!vis.isFiltered) return false;

  if (step.kind === 'spliceChildren' && step.path.length === 0) {
    for (let k = 0; k < step.removed.length; k += 1) {
      if (!vis.visible.has(step.index + k)) return true;
    }
    return !isInsertIndexVisible(vis.visible, step.index);
  }

  const blockIdx = step.path[0];
  return (
    blockHidden(vis.visible, blockIdx) ||
    (step.kind === 'joinNodes' &&
      step.path.length === 1 &&
      !vis.visible.has(blockIdx - 1))
  );
}

export const isPreservedStructuralLensReason = (reason: string): boolean =>
  reason.startsWith('lens-record-') ||
  reason.startsWith('lens-root-') ||
  reason.startsWith('lens-read-only:');

export function validateAdmitDecisionShape(
  raw: unknown,
  revision: number
):
  | {
      readonly allow: true;
      readonly entryMeta?: Readonly<Record<string, unknown>>;
    }
  | { readonly allow: false; readonly result: ServerAdmissionResult } {
  if (!isObj(raw) || typeof raw.allow !== 'boolean') {
    return {
      allow: false,
      result: { accepted: false, reason: 'invalid-admit-decision', revision },
    };
  }
  const decision = raw as unknown as SyncAdmitDecision;
  if (!decision.allow) {
    return {
      allow: false,
      result: {
        accepted: false,
        ...(decision.code && { code: decision.code }),
        reason: decision.reason || 'admit-denied',
        ...(decision.retryAfterMs !== undefined && {
          retryAfterMs: decision.retryAfterMs,
        }),
        revision,
      },
    };
  }
  return { allow: true, entryMeta: decision.entryMeta };
}

export function redactWireEnvelope(
  committed: WireEnvelopeV4,
  mode: 'foreign-redacted' | 'self-ack-stripped'
): WireEnvelopeV4 {
  const scrubIdentity = mode === 'foreign-redacted';
  return {
    actorId: scrubIdentity ? 'redacted' : committed.actorId,
    baseRevision: committed.baseRevision,
    clientSeq: scrubIdentity ? 0 : committed.clientSeq,
    ...(committed.revision !== undefined && { revision: committed.revision }),
    steps: [],
    timestamp: scrubIdentity ? 0 : committed.timestamp,
    version: 4,
  };
}

export function validateEnvelopeHeader(
  envelope: WireEnvelopeV4,
  enforceUpperBase: boolean,
  currentRevision = 0
): string | null {
  if (!isObj(envelope)) return 'invalid-envelope';
  if (envelope.version !== 4) return 'unsupported-wire-version';
  if (!nonEmptyString(envelope.actorId)) return 'invalid-actor-id';
  if (!isPosInt(envelope.clientSeq)) return 'invalid-client-seq';
  if (
    !isNumber(envelope.timestamp) ||
    !Number.isFinite(envelope.timestamp) ||
    envelope.timestamp < 0
  ) {
    return 'invalid-timestamp';
  }
  if (
    !isNonNegativeSafeInt(envelope.baseRevision) ||
    (enforceUpperBase && envelope.baseRevision > currentRevision)
  ) {
    return 'invalid-base-revision';
  }
  if (
    Object.hasOwn(envelope, 'encryptedPayload') &&
    envelope.encryptedPayload !== undefined &&
    !nonEmptyString(envelope.encryptedPayload)
  ) {
    return 'invalid-encrypted-payload';
  }
  return null;
}

export function validateInitialLogEntry(
  env: WireEnvelopeV4,
  lastRev: number,
  seenInit: Set<string>
): void {
  const headerErr = validateEnvelopeHeader(env, false);
  if (headerErr) {
    throw new TypeError(`Invalid initialLog entry: ${headerErr}`);
  }
  const key = `${env.actorId}:${env.clientSeq}`;
  if (seenInit.has(key)) {
    throw new TypeError(`Duplicate initialLog entry for ${key}`);
  }
  seenInit.add(key);
  if (
    env.revision !== undefined &&
    (!isPosInt(env.revision) || env.revision <= lastRev)
  ) {
    throw new TypeError('Invalid initialLog entry: non-monotonic revision');
  }
  if (
    env.clientBaseRevision !== undefined &&
    !isNonNegativeSafeInt(env.clientBaseRevision)
  ) {
    throw new TypeError('Invalid initialLog entry: invalid clientBaseRevision');
  }
  if (!isEncryptedEnvelope(env)) {
    validateWireSteps(env.steps);
    if (env.originalSteps !== undefined) {
      validateWireSteps(env.originalSteps);
    }
  }
}
