import { isValidDidKey } from '../sync/wire/did-key';
import {
  compareAttestationsDesc,
  computeApprovalPolicyDigest,
  computeMatchedPathsByGate,
  computeStageSatisfactionDigest,
  gatePatternsOf,
  maxBipartiteMatching,
  normalizePrincipal,
  resolveThreshold,
  safeFrontiersMatch,
  type SignedVerificationContext,
  verifyApprovalAttestation,
} from './quorum-crypto';
import type {
  ApprovalAttestation,
  ApprovalSignatureStatus,
  EvaluateQuorumInput,
  EvaluateSignedQuorumInput,
  GateEvaluation,
  GateEvaluationStatus,
  IneligibleApprovalEntry,
  InvalidSignatureApprovalEntry,
  QuorumEvaluation,
  QuorumEvaluationStatus,
  StageEvaluation,
  StageEvaluationStatus,
} from './quorum-types';

export {
  approvalAttestationPayloadBytes,
  computeApprovalPolicyDigest,
  computeStageSatisfactionDigest,
  matchSubtreePattern,
  signApprovalAttestation,
  verifyApprovalAttestation,
} from './quorum-crypto';
export * from './quorum-types';

const evaluateQuorumInternal = (
  input: EvaluateQuorumInput,
  verified: SignedVerificationContext | null
): QuorumEvaluation => {
  const { attestations, policy, target } = input;
  const nowMs = input.nowMs ?? Date.now();
  const dismissStaleOnChange = policy.dismissStaleOnChange !== false;
  const dismissStaleRequestChanges = policy.dismissStaleRequestChanges === true;
  const isSequential = policy.mode === 'sequential';
  const requirePriorStagePin = policy.requirePriorStagePin !== false;
  const policyDigest = computeApprovalPolicyDigest(policy);
  const dismissedIds = new Set<string>(input.dismissedIds);

  const authorSet = new Set<string>([
    ...(target.authors ?? []).map(normalizePrincipal),
    ...(target.authorDids ?? []).map(normalizePrincipal),
  ]);
  const lastPusherSet = new Set<string>([
    ...(target.lastPusherId ? [normalizePrincipal(target.lastPusherId)] : []),
    ...(target.lastPusherDid ? [normalizePrincipal(target.lastPusherDid)] : []),
  ]);

  const matchedPathsByGate = computeMatchedPathsByGate(
    policy,
    target.touchedPaths
  );

  const stageResults: StageEvaluation[] = [];
  const allActiveApprovals: ApprovalAttestation[] = [];
  const allActiveChangeRequests: ApprovalAttestation[] = [];
  const allStale: ApprovalAttestation[] = [];
  const allDismissed: ApprovalAttestation[] = [];
  const allExpired: ApprovalAttestation[] = [];
  const allOutOfOrder: ApprovalAttestation[] = [];
  const allIneligible: IneligibleApprovalEntry[] = [];
  const allInvalidSig: InvalidSignatureApprovalEntry[] = [];
  const allMissingOwners = new Set<string>();

  let priorStagesSatisfied = true;
  let lastNonSkippedDigest: string | null = null;
  let lastNonSkippedSatisfiedAt: number | null = null;
  let anyGateMatched = false;

  for (const stage of policy.stages) {
    const stageActive = !isSequential || priorStagesSatisfied;
    const gateResults: GateEvaluation[] = [];
    const stageActiveApprovals: ApprovalAttestation[] = [];

    for (const gate of stage.gates) {
      const patterns = gatePatternsOf(gate);
      const matchedPaths = matchedPathsByGate.get(gate.id) ?? [];
      const gateApplies =
        patterns.length === 0 ||
        target.touchedPaths === undefined ||
        matchedPaths.length > 0;

      if (!gateApplies) {
        gateResults.push(
          Object.freeze({
            activeApprovals: Object.freeze([]),
            activeChangeRequests: Object.freeze([]),
            dismissedAttestations: Object.freeze([]),
            effectiveApprovals: 0,
            expiredAttestations: Object.freeze([]),
            gateId: gate.id,
            ineligibleAttestations: Object.freeze([]),
            invalidSignatureAttestations: Object.freeze([]),
            matchedPaths: Object.freeze([]),
            missingOwners: Object.freeze([]),
            outOfOrderAttestations: Object.freeze([]),
            remainingApprovals: 0,
            requiredApprovals: 0,
            satisfied: true,
            staleAttestations: Object.freeze([]),
            status: 'skipped',
          })
        );
        continue;
      }

      anyGateMatched = true;

      const normalizedOwners = gate.owners.map(normalizePrincipal);
      const thresholdInfo = resolveThreshold(
        normalizedOwners.length,
        gate.threshold
      );

      // Filter attestations targeting this document/target and matching this stage/gate.
      const relevant = attestations.filter(
        (att) =>
          att.documentId === target.documentId &&
          att.targetId === target.id &&
          (att.stageId === undefined || att.stageId === stage.id) &&
          (att.gateId === undefined || att.gateId === gate.id)
      );

      if (!stageActive) {
        for (const att of relevant) {
          allOutOfOrder.push(att);
        }
        gateResults.push(
          Object.freeze({
            activeApprovals: Object.freeze([]),
            activeChangeRequests: Object.freeze([]),
            dismissedAttestations: Object.freeze([]),
            effectiveApprovals: 0,
            expiredAttestations: Object.freeze([]),
            gateId: gate.id,
            ineligibleAttestations: Object.freeze([]),
            invalidSignatureAttestations: Object.freeze([]),
            matchedPaths: Object.freeze([...matchedPaths]),
            missingOwners: Object.freeze([...gate.owners]),
            outOfOrderAttestations: Object.freeze([...relevant]),
            remainingApprovals: thresholdInfo.required,
            requiredApprovals: thresholdInfo.required,
            satisfied: false,
            staleAttestations: Object.freeze([]),
            status: 'waiting-stage',
          })
        );
        for (const owner of gate.owners) allMissingOwners.add(owner);
        continue;
      }

      const gateDismissed: ApprovalAttestation[] = [];
      const gateInvalidSig: InvalidSignatureApprovalEntry[] = [];
      const gateExpired: ApprovalAttestation[] = [];
      const gateStale: ApprovalAttestation[] = [];
      const gateOutOfOrder: ApprovalAttestation[] = [];
      const gateIneligible: IneligibleApprovalEntry[] = [];
      const eligibleCandidates: ApprovalAttestation[] = [];

      const allowedMeanings = gate.meanings ? new Set(gate.meanings) : null;

      for (const att of relevant) {
        if (att.status === 'dismissed' || dismissedIds.has(att.id)) {
          gateDismissed.push(att);
          continue;
        }

        // Signature gate fails closed if `requireSignatures` is set and no verified status is present.
        if (gate.requireSignatures) {
          const sigStatus = verified?.statuses.get(att) ?? 'unsigned';
          if (sigStatus !== 'valid') {
            gateInvalidSig.push(
              Object.freeze({ attestation: att, status: sigStatus })
            );
            continue;
          }
        }

        // Sequential causal ordering check: reject pre-signed or mismatched prior-stage attestations.
        if (isSequential && lastNonSkippedDigest !== null) {
          const preSigned =
            lastNonSkippedSatisfiedAt !== null &&
            att.signedAt < lastNonSkippedSatisfiedAt;
          const pinMismatch =
            (requirePriorStagePin || att.priorStageDigest !== undefined) &&
            att.priorStageDigest !== lastNonSkippedDigest;

          if (preSigned || pinMismatch) {
            gateOutOfOrder.push(att);
            continue;
          }
        }

        // Expiration & max age check.
        const isExpired =
          (att.expiresAt !== undefined && att.expiresAt <= nowMs) ||
          (gate.maxAgeMs !== undefined && nowMs - att.signedAt > gate.maxAgeMs);

        if (isExpired) {
          gateExpired.push(att);
          continue;
        }

        // Policy digest pinning is always required (never bypassed by omitting policyDigest).
        if (att.policyDigest !== policyDigest) {
          gateStale.push(att);
          continue;
        }

        const contentMatches = att.contentDigest === target.contentDigest;
        const epochMatches =
          target.epoch === undefined || att.epoch === target.epoch;
        const frontiersMatch =
          target.frontiers === undefined ||
          safeFrontiersMatch(att.frontiers, target.frontiers);
        const revisionMatches =
          contentMatches && epochMatches && frontiersMatch;

        const stalesThisVerdict =
          att.verdict === 'request-changes'
            ? dismissStaleRequestChanges
            : dismissStaleOnChange;

        if (!revisionMatches && stalesThisVerdict) {
          gateStale.push(att);
          continue;
        }

        // Meaning check (21 CFR Part 11).
        if (
          allowedMeanings &&
          att.verdict === 'approve' &&
          (!att.meaning || !allowedMeanings.has(att.meaning))
        ) {
          gateIneligible.push(
            Object.freeze({ attestation: att, reason: 'meaning-mismatch' })
          );
          continue;
        }

        // Separation of duties checks (against both actor ID and DID).
        const normActor = normalizePrincipal(att.approverId);
        const normDid = att.approverDid
          ? normalizePrincipal(att.approverDid)
          : null;

        if (
          gate.forbidSelfApproval &&
          att.verdict === 'approve' &&
          (authorSet.has(normActor) ||
            (normDid !== null && authorSet.has(normDid)))
        ) {
          gateIneligible.push(
            Object.freeze({ attestation: att, reason: 'self-approval' })
          );
          continue;
        }

        if (
          gate.requireLastPushApproval &&
          att.verdict === 'approve' &&
          (lastPusherSet.has(normActor) ||
            (normDid !== null && lastPusherSet.has(normDid)))
        ) {
          gateIneligible.push(
            Object.freeze({ attestation: att, reason: 'last-pusher' })
          );
          continue;
        }

        // Owner principal matching.
        // On signed gates without `resolveActorDids`, only the verified `approverDid`
        // may satisfy owner slots so a DID holder cannot claim an unverified actor handle.
        const restrictToVerifiedDid =
          gate.requireSignatures === true &&
          verified !== null &&
          !verified.hasActorDidResolver;
        const actorPrincipals = new Set<string>();
        if (normDid) actorPrincipals.add(normDid);
        if (!restrictToVerifiedDid) {
          actorPrincipals.add(normActor);
          if (att.approverPrincipals) {
            for (const p of att.approverPrincipals) {
              const norm = normalizePrincipal(p);
              if (norm) actorPrincipals.add(norm);
            }
          }
          if (input.resolveActorPrincipals) {
            for (const p of input.resolveActorPrincipals(att.approverId)) {
              const norm = normalizePrincipal(p);
              if (norm) actorPrincipals.add(norm);
            }
          }
        }

        const matchedSlotIndices: number[] = [];
        for (let idx = 0; idx < normalizedOwners.length; idx += 1) {
          const owner = normalizedOwners[idx];
          if (owner && actorPrincipals.has(owner)) {
            matchedSlotIndices.push(idx);
          }
        }

        if (matchedSlotIndices.length === 0) {
          gateIneligible.push(
            Object.freeze({ attestation: att, reason: 'not-owner' })
          );
          continue;
        }

        eligibleCandidates.push(att);
      }

      // Deduplicate per actor AFTER filtering invalid/expired/stale/ineligible records.
      const dedupeByVerifiedDid =
        gate.requireSignatures === true &&
        verified !== null &&
        !verified.hasActorDidResolver;
      const latestByActor = new Map<string, ApprovalAttestation>();

      for (const att of [...eligibleCandidates].sort(compareAttestationsDesc)) {
        const actorKey =
          dedupeByVerifiedDid && att.approverDid
            ? normalizePrincipal(att.approverDid)
            : normalizePrincipal(att.approverId);
        if (!latestByActor.has(actorKey)) {
          latestByActor.set(actorKey, att);
        }
      }

      const gateActiveApprovals: ApprovalAttestation[] = [];
      const gateActiveChangeRequests: ApprovalAttestation[] = [];
      const actorToSlots = new Map<string, number[]>();
      const coveredSlots = new Set<number>();

      for (const [actorKey, att] of latestByActor) {
        if (att.verdict === 'request-changes') {
          gateActiveChangeRequests.push(att);
          continue;
        }
        if (att.verdict !== 'approve') continue;

        gateActiveApprovals.push(att);

        const restrictToVerifiedDid =
          gate.requireSignatures === true &&
          verified !== null &&
          !verified.hasActorDidResolver;
        const actorPrincipals = new Set<string>();
        if (att.approverDid) {
          actorPrincipals.add(normalizePrincipal(att.approverDid));
        }
        if (!restrictToVerifiedDid) {
          actorPrincipals.add(actorKey);
          if (att.approverPrincipals) {
            for (const p of att.approverPrincipals) {
              const norm = normalizePrincipal(p);
              if (norm) actorPrincipals.add(norm);
            }
          }
          if (input.resolveActorPrincipals) {
            for (const p of input.resolveActorPrincipals(att.approverId)) {
              const norm = normalizePrincipal(p);
              if (norm) actorPrincipals.add(norm);
            }
          }
        }

        const slots: number[] = [];
        for (let idx = 0; idx < normalizedOwners.length; idx += 1) {
          const owner = normalizedOwners[idx];
          if (owner && actorPrincipals.has(owner)) {
            slots.push(idx);
            coveredSlots.add(idx);
          }
        }
        actorToSlots.set(actorKey, slots);
      }

      const effectiveApprovals = gate.allowSingleActorMultiRole
        ? coveredSlots.size
        : maxBipartiteMatching(actorToSlots, normalizedOwners.length);

      const missingOwners = gate.owners.filter(
        (_, idx) => !coveredSlots.has(idx)
      );
      const remainingApprovals = Math.max(
        0,
        thresholdInfo.required - effectiveApprovals
      );

      const missingLastPusher =
        gate.requireLastPushApproval === true && lastPusherSet.size === 0;
      const vetoed =
        gate.blockOnRequestChanges !== false &&
        gateActiveChangeRequests.length > 0;
      const unownedBlocked =
        normalizedOwners.length === 0 && gate.allowUnowned !== true;
      const syncSignatureBlocked =
        gate.requireSignatures === true && verified === null;

      let gateStatus: GateEvaluationStatus;
      let gateSatisfied = false;

      if (unownedBlocked) {
        gateStatus = 'unowned';
      } else if (thresholdInfo.unsatisfiable) {
        gateStatus = 'unsatisfiable';
      } else if (missingLastPusher) {
        gateStatus = 'missing-last-pusher';
      } else if (syncSignatureBlocked) {
        gateStatus = 'invalid-signature';
      } else if (vetoed) {
        gateStatus = 'changes-requested';
      } else if (remainingApprovals === 0) {
        gateStatus = 'approved';
        gateSatisfied = true;
      } else if (gateInvalidSig.length > 0) {
        gateStatus = 'invalid-signature';
      } else if (gateStale.length > 0 || gateDismissed.length > 0) {
        gateStatus = 'stale';
      } else if (gateExpired.length > 0) {
        gateStatus = 'expired';
      } else {
        gateStatus = 'pending';
      }

      if (!gateSatisfied) {
        for (const owner of missingOwners) allMissingOwners.add(owner);
      }

      allActiveApprovals.push(...gateActiveApprovals);
      allActiveChangeRequests.push(...gateActiveChangeRequests);
      allStale.push(...gateStale);
      allDismissed.push(...gateDismissed);
      allExpired.push(...gateExpired);
      allOutOfOrder.push(...gateOutOfOrder);
      allIneligible.push(...gateIneligible);
      allInvalidSig.push(...gateInvalidSig);
      stageActiveApprovals.push(...gateActiveApprovals);

      gateResults.push(
        Object.freeze({
          activeApprovals: Object.freeze(gateActiveApprovals),
          activeChangeRequests: Object.freeze(gateActiveChangeRequests),
          dismissedAttestations: Object.freeze(gateDismissed),
          effectiveApprovals,
          expiredAttestations: Object.freeze(gateExpired),
          gateId: gate.id,
          ineligibleAttestations: Object.freeze(gateIneligible),
          invalidSignatureAttestations: Object.freeze(gateInvalidSig),
          matchedPaths: Object.freeze([...matchedPaths]),
          missingOwners: Object.freeze(missingOwners),
          outOfOrderAttestations: Object.freeze(gateOutOfOrder),
          remainingApprovals,
          requiredApprovals: thresholdInfo.required,
          satisfied: gateSatisfied,
          staleAttestations: Object.freeze(gateStale),
          status: gateStatus,
        })
      );
    }

    const allSkipped =
      gateResults.length > 0 &&
      gateResults.every((g) => g.status === 'skipped');
    const stageSatisfied = stageActive && gateResults.every((g) => g.satisfied);

    let stageStatus: StageEvaluationStatus;
    if (!stageActive) {
      stageStatus = 'waiting-stage';
    } else if (allSkipped) {
      stageStatus = 'skipped';
    } else if (gateResults.some((g) => g.status === 'changes-requested')) {
      stageStatus = 'changes-requested';
    } else if (
      gateResults.some(
        (g) =>
          g.status === 'unsatisfiable' ||
          g.status === 'unowned' ||
          g.status === 'missing-last-pusher'
      )
    ) {
      stageStatus = 'unsatisfiable';
    } else if (stageSatisfied) {
      stageStatus = 'approved';
    } else if (gateResults.some((g) => g.status === 'stale')) {
      stageStatus = 'stale';
    } else {
      stageStatus = 'pending';
    }

    const satisfactionDigest =
      stageSatisfied && !allSkipped
        ? computeStageSatisfactionDigest(
            stageActiveApprovals.map((att) => att.id)
          )
        : null;
    const satisfiedAt =
      stageSatisfied && !allSkipped && stageActiveApprovals.length > 0
        ? Math.max(...stageActiveApprovals.map((att) => att.signedAt))
        : null;

    if (!allSkipped) {
      if (stageSatisfied) {
        lastNonSkippedDigest = satisfactionDigest;
        lastNonSkippedSatisfiedAt = satisfiedAt;
      } else {
        priorStagesSatisfied = false;
      }
    }

    stageResults.push(
      Object.freeze({
        gates: Object.freeze(gateResults),
        satisfactionDigest,
        satisfied: stageSatisfied,
        satisfiedAt,
        stageId: stage.id,
        status: stageStatus,
      })
    );
  }

  const matchedGateMissing =
    policy.requireMatchedGate === true && !anyGateMatched;
  const allStagesSatisfied =
    stageResults.every((s) => s.satisfied) && !matchedGateMissing;
  const currentStage =
    stageResults.find((s) => !s.satisfied && s.status !== 'skipped') ?? null;

  const remainingApprovals = stageResults.reduce(
    (sum, s) =>
      sum + s.gates.reduce((gSum, g) => gSum + g.remainingApprovals, 0),
    0
  );

  let overallStatus: QuorumEvaluationStatus;

  if (
    matchedGateMissing ||
    stageResults.some((s) => s.status === 'unsatisfiable')
  ) {
    overallStatus = 'unsatisfiable';
  } else if (stageResults.some((s) => s.status === 'changes-requested')) {
    overallStatus = 'changes-requested';
  } else if (allStagesSatisfied) {
    overallStatus = 'approved';
  } else if (
    stageResults.some((s) =>
      s.gates.some((g) => g.status === 'invalid-signature')
    )
  ) {
    overallStatus = 'invalid-signature';
  } else if (allStale.length > 0 || allDismissed.length > 0) {
    overallStatus = 'stale';
  } else if (allExpired.length > 0) {
    overallStatus = 'expired';
  } else {
    overallStatus = 'pending';
  }

  return Object.freeze({
    activeApprovals: Object.freeze(allActiveApprovals),
    activeChangeRequests: Object.freeze(allActiveChangeRequests),
    currentStageId: currentStage?.stageId ?? null,
    dismissedAttestations: Object.freeze(allDismissed),
    expiredAttestations: Object.freeze(allExpired),
    ineligibleAttestations: Object.freeze(allIneligible),
    invalidSignatureAttestations: Object.freeze(allInvalidSig),
    missingOwners: Object.freeze([...allMissingOwners]),
    outOfOrderAttestations: Object.freeze(allOutOfOrder),
    policyDigest,
    remainingApprovals,
    satisfied: allStagesSatisfied,
    stages: Object.freeze(stageResults),
    staleAttestations: Object.freeze(allStale),
    status: overallStatus,
  });
};

/**
 * Pure synchronous deterministic approval quorum evaluator.
 * Fails closed (`status: 'invalid-signature'`, `satisfied: false`) on any active gate
 * with `requireSignatures: true`; use `evaluateSignedQuorum` when cryptographic
 * Ed25519 signature verification is required.
 */
export const evaluateQuorum = (input: EvaluateQuorumInput): QuorumEvaluation =>
  evaluateQuorumInternal(input, null);

/**
 * Asynchronous `#30` `did:key` Ed25519-verified approval quorum evaluator.
 * Verifies every attestation signature and trusted DID-to-actor binding before
 * evaluating quorum using private object-reference verification results.
 */
export const evaluateSignedQuorum = async (
  input: EvaluateSignedQuorumInput
): Promise<QuorumEvaluation> => {
  const verifiedMap = new Map<ApprovalAttestation, ApprovalSignatureStatus>();
  const ownerDids = new Set<string>();

  for (const stage of input.policy.stages) {
    for (const gate of stage.gates) {
      for (const owner of gate.owners) {
        if (isValidDidKey(owner)) ownerDids.add(owner);
      }
    }
  }

  await Promise.all(
    input.attestations.map(async (att) => {
      if (!att.approverDid || !att.signature) {
        verifiedMap.set(att, 'unsigned');
        return;
      }

      const trustedDids = input.resolveActorDids?.(att.approverId);
      const isDirectOwnerDid = ownerDids.has(att.approverDid);

      // Fail closed when neither `resolveActorDids` nor a direct DID owner binds `approverDid`.
      if (trustedDids !== undefined) {
        const status = await verifyApprovalAttestation(att, { trustedDids });
        verifiedMap.set(att, status);
        return;
      }

      if (!isDirectOwnerDid) {
        verifiedMap.set(att, 'untrusted-did');
        return;
      }

      const status = await verifyApprovalAttestation(att);
      verifiedMap.set(att, status);
    })
  );

  return evaluateQuorumInternal(input, {
    hasActorDidResolver: input.resolveActorDids !== undefined,
    statuses: verifiedMap,
  });
};
