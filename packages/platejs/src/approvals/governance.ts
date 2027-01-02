import { isRecord } from '../internal/engine-kit';
import {
  isValidApprovalDidKey,
  verifySectionApproval,
} from './approvals-signature';
import {
  normalizeCodeownerRules,
  computeCodeownersSha256,
  resolveSectionOwners,
  normalizeCodeownerToken,
  actorMatchesOwners,
  matchesCodeownerPattern,
} from './codeowners';
import {
  type ApprovalSignatureMeaning,
  type ApprovalDocumentInput,
  type ApprovalPendingChange,
  collectDecidedAuthoredKeys,
  collectExternalPendingChanges,
  isEditingChangeId,
  incarnationKeyOf,
  readAuthorField,
  scanSubtreeAuthored,
  type EvaluateGovernanceInput,
  type DocumentGovernanceReport,
  computeDocumentContentSha256,
  extractDocumentSectionsWithDiagnostics,
  computeSectionContentSha256,
  type SectionGovernanceEvaluation,
  type SectionApprovalRecord,
  APPROVAL_HASH_VERSION,
  type SectionApprovalStatus,
  type VerificationFreshnessStatus,
  type ReadConfirmationEvaluation,
  type SpecExecutionGateEvaluation,
  type ApprovalSection,
  type ApprovalContentHashOptions,
  stripEphemeralGovernanceProps,
  collectTransitiveChildRoots,
  canonicalJsonString,
  type CodeownerRule,
} from './sections';

const DEFAULT_EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000;

const DEFAULT_APPROVAL_MEANINGS: readonly ApprovalSignatureMeaning[] = [
  'approved',
];

/** Collects actor IDs with unaccepted tracked proposals in the document to enforce separation of duties. */
export function collectDocumentPendingProposers(
  document: ApprovalDocumentInput,
  pendingChanges?: readonly ApprovalPendingChange[]
): ReadonlySet<string> {
  const proposers = new Set<string>(
    collectExternalPendingChanges(document, pendingChanges).allProposers
  );
  const decidedKeys = collectDecidedAuthoredKeys(document.records);

  if (isRecord(document.records)) {
    const eventSet = isRecord(document.records['authored-events'])
      ? document.records['authored-events']
      : null;
    if (eventSet) {
      for (const [id, val] of Object.entries(eventSet)) {
        if (decidedKeys.has(id) || !isRecord(val)) continue;
        const memberObj = isRecord(val.member) ? val.member : val;
        if (isEditingChangeId(memberObj.change)) continue;
        const incKey = incarnationKeyOf(memberObj);
        if (incKey && decidedKeys.has(incKey)) continue;
        const author = readAuthorField(val);
        if (author) proposers.add(author);
      }
    }
  }

  scanSubtreeAuthored(document.children, decidedKeys, proposers);
  if (document.roots) {
    for (const rootNodes of Object.values(document.roots)) {
      if (Array.isArray(rootNodes)) {
        scanSubtreeAuthored(rootNodes, decidedKeys, proposers);
      }
    }
  }

  return proposers;
}

const maxBipartiteMatching = (
  actorSlots: ReadonlyMap<string, readonly number[]>,
  slotCount: number
): number => {
  if (actorSlots.size === 0 || slotCount === 0) return 0;

  const matchedActorBySlot = new Array<string | null>(slotCount).fill(null);

  const tryAugment = (actor: string, visitedSlots: Uint8Array): boolean => {
    const slots = actorSlots.get(actor);
    if (!slots) return false;
    for (const slot of slots) {
      if (visitedSlots[slot] === 1) continue;
      visitedSlots[slot] = 1;
      const occupant = matchedActorBySlot[slot];
      if (occupant === null || tryAugment(occupant, visitedSlots)) {
        matchedActorBySlot[slot] = actor;
        return true;
      }
    }

    return false;
  };

  let matched = 0;

  for (const actor of actorSlots.keys()) {
    const visited = new Uint8Array(slotCount);
    if (tryAugment(actor, visited)) matched += 1;
  }

  return matched;
};

/** Evaluates all sections, CODEOWNERS quorums, verification freshness, read confirmations, and spec-gate blockers for a document. */
export async function evaluateDocumentGovernance(
  input: EvaluateGovernanceInput
): Promise<DocumentGovernanceReport> {
  const nowMs = input.nowMs ?? Date.now();
  const expiringSoonMs = input.expiringSoonMs ?? DEFAULT_EXPIRING_SOON_MS;
  const approvalMeanings = new Set(
    input.approvalMeanings ?? DEFAULT_APPROVAL_MEANINGS
  );
  const requireNoPendingSuggestions =
    input.requireNoPendingSuggestions !== false;
  const requireAllSectionsOwned = input.requireAllSectionsOwned !== false;
  const requireAllRulesMatched = input.requireAllRulesMatched === true;
  const requireFreshVerification = input.requireFreshVerification === true;
  const requireReadConfirmations =
    input.requireReadConfirmations === true ||
    (input.requiredReaders !== undefined && input.requiredReaders.length > 0);
  const allowSingleActorMultiRole = input.allowSingleActorMultiRole === true;

  const rules = normalizeCodeownerRules(input.rules);
  const dismissedIds = new Set<string>(input.dismissedApprovalIds);

  const [docContentSha256, codeownersSha256] = await Promise.all([
    computeDocumentContentSha256(input.document, input.hashOptions),
    computeCodeownersSha256(rules),
  ]);

  const extraction = extractDocumentSectionsWithDiagnostics(
    input.document,
    input.sectionOptions
  );

  const sectionHashes = await Promise.all(
    extraction.sections.map((section) =>
      computeSectionContentSha256(section, input.document, input.hashOptions)
    )
  );

  const approvals = input.approvals ?? [];
  const verifications = input.verifications ?? [];
  const evaluations: SectionGovernanceEvaluation[] = [];

  for (let i = 0; i < extraction.sections.length; i += 1) {
    const section = extraction.sections[i];
    const contentSha256 = sectionHashes[i];
    if (!section || !contentSha256) continue;
    const resolved = resolveSectionOwners(section, rules);

    const editorsForSection = new Set<string>([
      ...section.pendingProposers,
      ...(input.sectionEditors?.[section.sectionId] ?? []),
      ...(input.sectionEditors?.['*'] ?? []),
    ]);

    const sectionApprovals = approvals.filter(
      (rec) => rec.sectionId === section.sectionId
    );
    const activeApprovals: SectionApprovalRecord[] = [];
    const staleApprovals: SectionApprovalRecord[] = [];
    const dismissedApprovals: SectionApprovalRecord[] = [];

    const matchedOwnerSlots = new Set<string>();
    const activeApproverSet = new Set<string>();
    const actorToSlotIndices = new Map<string, Set<number>>();
    const requireSignatures = input.requireSignatures === true;
    const ownerDids = new Set(
      resolved.owners.filter((owner) => isValidApprovalDidKey(owner))
    );
    const normalizedOwners = resolved.owners.map(normalizeCodeownerToken);

    for (const rec of sectionApprovals) {
      if (rec.status === 'dismissed' || dismissedIds.has(rec.approvalId)) {
        dismissedApprovals.push(rec);
        continue;
      }

      if (requireSignatures) {
        const trustedDids = input.resolveActorDids?.(rec.approver);
        let sigValid = false;

        if (trustedDids !== undefined) {
          sigValid =
            (await verifySectionApproval(rec, {
              expectedDocumentId: input.documentId,
              trustedDids,
            })) === 'valid';
        } else if (
          isValidApprovalDidKey(rec.approverDid) &&
          ownerDids.has(rec.approverDid)
        ) {
          sigValid =
            (await verifySectionApproval(rec, {
              expectedDocumentId: input.documentId,
            })) === 'valid';
        }

        if (!sigValid) {
          staleApprovals.push(rec);
          continue;
        }
      }

      const epochMatches =
        input.expectedEpoch === undefined || rec.epoch === input.expectedEpoch;

      const hashAndPolicyMatch =
        rec.hashVersion === APPROVAL_HASH_VERSION &&
        rec.contentSha256 === contentSha256 &&
        rec.sectionPath === section.sectionPath &&
        rec.matchedPattern === resolved.matchedPattern &&
        rec.codeownersSha256 === codeownersSha256 &&
        epochMatches;

      if (!hashAndPolicyMatch) {
        staleApprovals.push(rec);
        continue;
      }

      if (!approvalMeanings.has(rec.meaning)) {
        continue;
      }

      if (
        editorsForSection.has(rec.approver) ||
        (rec.approverDid !== undefined &&
          editorsForSection.has(rec.approverDid))
      ) {
        continue;
      }

      // Signed governance never trusts self-asserted `rec.approverPrincipals`:
      // owner membership comes strictly from verified `approverDid` and
      // caller-supplied `resolveActorPrincipals` (when `resolveActorDids` bound `approver`).
      const restrictToVerifiedDid =
        requireSignatures && input.resolveActorDids === undefined;
      let matchedOwners: readonly string[];

      if (restrictToVerifiedDid) {
        matchedOwners = rec.approverDid
          ? resolved.owners.filter(
              (owner) => normalizeCodeownerToken(owner) === rec.approverDid
            )
          : [];
      } else {
        const recordPrincipalResolver = (actor: string): readonly string[] => {
          const out = new Set<string>();
          if (rec.approverDid) out.add(rec.approverDid);
          if (input.resolveActorPrincipals) {
            for (const p of input.resolveActorPrincipals(actor)) out.add(p);
          }
          if (
            !requireSignatures &&
            actor === rec.approver &&
            rec.approverPrincipals
          ) {
            for (const p of rec.approverPrincipals) out.add(p);
          }

          return [...out];
        };

        matchedOwners = actorMatchesOwners(
          rec.approver,
          resolved.owners,
          recordPrincipalResolver
        );
      }

      if (matchedOwners.length === 0) {
        staleApprovals.push(rec);
        continue;
      }

      const actorKey =
        restrictToVerifiedDid && rec.approverDid
          ? rec.approverDid
          : rec.approver;

      activeApprovals.push(rec);
      activeApproverSet.add(actorKey);
      let slotSet = actorToSlotIndices.get(actorKey);
      if (!slotSet) {
        slotSet = new Set();
        actorToSlotIndices.set(actorKey, slotSet);
      }
      for (const owner of matchedOwners) {
        matchedOwnerSlots.add(owner);
        const normOwner = normalizeCodeownerToken(owner);
        for (
          let ownerIdx = 0;
          ownerIdx < normalizedOwners.length;
          ownerIdx += 1
        ) {
          if (normalizedOwners[ownerIdx] === normOwner) {
            slotSet.add(ownerIdx);
          }
        }
      }
    }

    const effectiveApproverCount = allowSingleActorMultiRole
      ? matchedOwnerSlots.size
      : maxBipartiteMatching(
          new Map(
            [...actorToSlotIndices.entries()].map(([actor, slots]) => [
              actor,
              [...slots],
            ])
          ),
          resolved.owners.length
        );

    const missingOwners = resolved.owners.filter(
      (owner) => !matchedOwnerSlots.has(owner)
    );
    const remainingQuorum = Math.max(
      0,
      resolved.quorum - effectiveApproverCount
    );

    let status: SectionApprovalStatus;
    if (resolved.owners.length === 0) {
      status = 'unowned';
    } else if (
      remainingQuorum === 0 &&
      (!requireNoPendingSuggestions || !section.hasPendingAuthoredChanges)
    ) {
      status = 'approved';
    } else if (staleApprovals.length > 0 || dismissedApprovals.length > 0) {
      status = 'stale';
    } else {
      status = 'pending';
    }

    // Verification freshness: take the most recent verification record for this section
    const sectionVerifications = verifications
      .filter((v) => v.sectionId === section.sectionId)
      .sort((a, b) => b.verifiedAt - a.verifiedAt);
    const latestVer = sectionVerifications[0] ?? null;

    let verStatus: VerificationFreshnessStatus = 'unverified';
    let remainingMs: number | null = null;
    if (latestVer) {
      const epochOk =
        input.expectedEpoch === undefined ||
        latestVer.epoch === input.expectedEpoch;
      const editInvalidated =
        !epochOk ||
        (latestVer.invalidateOnEdit !== false &&
          (latestVer.hashVersion !== APPROVAL_HASH_VERSION ||
            latestVer.contentSha256 !== contentSha256 ||
            latestVer.sectionPath !== section.sectionPath));

      if (editInvalidated) {
        verStatus = 'stale';
      } else if (latestVer.expiresAtMs !== null) {
        remainingMs = latestVer.expiresAtMs - nowMs;
        if (remainingMs <= 0) {
          verStatus = 'expired';
        } else if (remainingMs <= expiringSoonMs) {
          verStatus = 'expiring-soon';
        } else {
          verStatus = 'verified';
        }
      } else {
        verStatus = 'verified';
      }
    }

    evaluations.push({
      activeApprovals,
      activeApprovers: [...activeApproverSet].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0
      ),
      contentSha256,
      dismissedApprovals,
      matchedPattern: resolved.matchedPattern,
      missingOwners,
      owners: resolved.owners,
      quorum: resolved.quorum,
      remainingQuorum,
      section,
      staleApprovals,
      status,
      verification: {
        expiresAtMs: latestVer?.expiresAtMs ?? null,
        record: latestVer,
        remainingMs,
        status: verStatus,
      },
    });
  }

  // Evaluate revision-pinned read confirmations
  const requiredReaders = [...new Set(input.requiredReaders)];
  const readConfirmations = input.readConfirmations ?? [];
  const confirmedReadersSet = new Set<string>();
  const staleReadersSet = new Set<string>();

  for (const rc of readConfirmations) {
    // Section-scoped receipts cannot satisfy document-wide reader requirements.
    if (rc.sectionId !== undefined) continue;
    const epochOk =
      input.expectedEpoch === undefined || rc.epoch === input.expectedEpoch;
    const projectionOk =
      input.allowProjectedReadConfirmations === true ||
      rc.projectedDocSha256 === undefined ||
      rc.projectedDocSha256 === docContentSha256;
    if (
      rc.hashVersion === APPROVAL_HASH_VERSION &&
      rc.docContentSha256 === docContentSha256 &&
      epochOk &&
      projectionOk
    ) {
      confirmedReadersSet.add(rc.reader);
    } else {
      staleReadersSet.add(rc.reader);
    }
  }

  for (const confirmed of confirmedReadersSet) {
    staleReadersSet.delete(confirmed);
  }

  const pendingReaders = requiredReaders.filter(
    (r) => !confirmedReadersSet.has(r)
  );
  const readEval: ReadConfirmationEvaluation = {
    confirmedReaders: [...confirmedReadersSet].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    ),
    pendingReaders,
    staleReaders: [...staleReadersSet].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    ),
  };

  // Check unmatched explicit rules (#id or exact /path)
  const unmatchedRulePatterns: string[] = [];
  if (requireAllRulesMatched) {
    for (const rule of rules) {
      if (
        rule.pattern.startsWith('#') ||
        (rule.pattern.startsWith('/') && !rule.pattern.includes('*'))
      ) {
        const anyMatched = extraction.sections.some((sec) =>
          matchesCodeownerPattern(sec, rule.pattern)
        );
        if (!anyMatched) {
          unmatchedRulePatterns.push(rule.pattern);
        }
      }
    }
  }

  // Compute Spec-to-Code Execution Gate
  const approvedSectionIds: string[] = [];
  const pendingSectionIds: string[] = [];
  const staleSectionIds: string[] = [];
  const unownedSectionIds: string[] = [];
  const expiredVerificationSectionIds: string[] = [];
  const blockingReasons: string[] = [];

  if (
    input.strictHeadingIds &&
    (extraction.hasMissingHeadingIds ||
      extraction.duplicateHeadingIds.length > 0)
  ) {
    blockingReasons.push('Heading IDs are missing or duplicated.');
  }

  if (evaluations.length === 0) {
    blockingReasons.push('Document contains no sections to approve.');
  }

  for (const ev of evaluations) {
    if (ev.status === 'approved') {
      approvedSectionIds.push(ev.section.sectionId);
    } else if (ev.status === 'stale') {
      staleSectionIds.push(ev.section.sectionId);
      blockingReasons.push(
        `Section "${ev.section.title}" (${ev.section.sectionPath}) has stale or dismissed approvals.`
      );
    } else if (ev.status === 'pending') {
      pendingSectionIds.push(ev.section.sectionId);
      blockingReasons.push(
        `Section "${ev.section.title}" (${ev.section.sectionPath}) awaits ${ev.remainingQuorum} CODEOWNERS sign-off(s).`
      );
    } else {
      unownedSectionIds.push(ev.section.sectionId);
      if (requireAllSectionsOwned) {
        blockingReasons.push(
          `Section "${ev.section.title}" (${ev.section.sectionPath}) has no matching CODEOWNERS rule.`
        );
      }
    }

    if (requireNoPendingSuggestions && ev.section.hasPendingAuthoredChanges) {
      blockingReasons.push(
        `Section "${ev.section.title}" has unresolved pending suggestions.`
      );
    }

    if (
      requireFreshVerification &&
      ev.status !== 'unowned' &&
      ev.verification.status !== 'verified' &&
      ev.verification.status !== 'expiring-soon'
    ) {
      expiredVerificationSectionIds.push(ev.section.sectionId);
      blockingReasons.push(
        `Section "${ev.section.title}" verification is ${ev.verification.status}.`
      );
    }
  }

  if (unmatchedRulePatterns.length > 0) {
    blockingReasons.push(
      `Required CODEOWNERS rule(s) matched no section: ${unmatchedRulePatterns.join(', ')}.`
    );
  }

  const allPendingProposers = collectDocumentPendingProposers(
    input.document,
    input.sectionOptions?.pendingChanges
  );
  if (
    requireNoPendingSuggestions &&
    allPendingProposers.size > 0 &&
    !blockingReasons.some((r) => r.includes('pending suggestions'))
  ) {
    blockingReasons.push('Document contains unresolved pending suggestions.');
  }

  if (input.disallowUngovernedRoots === true) {
    const governedRoot = input.sectionOptions?.root ?? 'main';
    const governedRoots = new Set<string>([governedRoot]);
    for (const sec of extraction.sections) {
      for (const cr of sec.childRootNames) governedRoots.add(cr);
    }
    const ungoverned: string[] = [];
    if (
      governedRoot !== 'main' &&
      !governedRoots.has('main') &&
      input.document.children.length > 0
    ) {
      ungoverned.push('main');
    }
    if (input.document.roots) {
      for (const [rootName, nodes] of Object.entries(input.document.roots)) {
        if (
          !governedRoots.has(rootName) &&
          Array.isArray(nodes) &&
          nodes.length > 0
        ) {
          ungoverned.push(rootName);
        }
      }
    }
    ungoverned.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const rootName of ungoverned) {
      blockingReasons.push(
        `Ungoverned root "${rootName}" is not covered by any approved section.`
      );
    }
  }

  if (requireReadConfirmations && pendingReaders.length > 0) {
    blockingReasons.push(
      `Missing revision-pinned read confirmation(s) from: ${pendingReaders.join(', ')}.`
    );
  }

  const specGate: SpecExecutionGateEvaluation = {
    approvedSectionIds,
    blockingReasons,
    codeownersSha256,
    docContentSha256,
    expiredVerificationSectionIds,
    missingReaders: pendingReaders,
    pendingSectionIds,
    ready: blockingReasons.length === 0,
    staleReaders: readEval.staleReaders,
    staleSectionIds,
    unmatchedRulePatterns,
    unownedSectionIds,
  };

  return {
    codeownersSha256,
    docContentSha256,
    duplicateHeadingIds: extraction.duplicateHeadingIds,
    hasMissingHeadingIds: extraction.hasMissingHeadingIds,
    readConfirmations: readEval,
    sections: evaluations,
    specGate,
  };
}

/**
 * Return the most specific (deepest / narrowest-span) section containing
 * `blockIndex`, so edits or lock toggles inside a subsection do not taint
 * every enclosing parent heading section.
 */
export function findInnermostSectionForBlockIndex(
  sections: readonly ApprovalSection[],
  blockIndex: number
): ApprovalSection | null {
  let best: ApprovalSection | null = null;
  for (const sec of sections) {
    if (
      blockIndex >= sec.startIndex &&
      blockIndex < sec.endIndex &&
      (!best ||
        sec.endIndex - sec.startIndex < best.endIndex - best.startIndex ||
        (sec.endIndex - sec.startIndex === best.endIndex - best.startIndex &&
          sec.level > best.level))
    ) {
      best = sec;
    }
  }

  return best;
}

function sectionOwnContentSignature(
  section: ApprovalSection,
  allSections: readonly ApprovalSection[],
  document: ApprovalDocumentInput,
  hashOptions?: ApprovalContentHashOptions
): string {
  const blocks =
    section.root === 'main'
      ? document.children
      : document.roots && Object.hasOwn(document.roots, section.root)
        ? (document.roots[section.root] ?? [])
        : [];

  const ownRawBlocks: unknown[] = [];
  for (const idx of section.blockIndices) {
    const inner = findInnermostSectionForBlockIndex(allSections, idx);
    if (inner?.sectionId === section.sectionId) {
      ownRawBlocks.push(blocks[idx]);
    }
  }

  const ownBlocks = ownRawBlocks.map((block) =>
    stripEphemeralGovernanceProps(block, hashOptions)
  );

  const ownChildRootSet = new Set<string>();
  collectTransitiveChildRoots(ownRawBlocks, document.roots, ownChildRootSet);
  const ownChildRootNames = [...ownChildRootSet].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  const childRoots: Record<string, unknown> = {};
  for (const cr of ownChildRootNames) {
    const crNodes =
      document.roots && Object.hasOwn(document.roots, cr)
        ? document.roots[cr]
        : undefined;
    if (Array.isArray(crNodes)) {
      childRoots[cr] = crNodes.map((n) =>
        stripEphemeralGovernanceProps(n, hashOptions)
      );
    }
  }

  // Track ordered direct child sections so adding/removing/reordering subsections taints the parent.
  const nested = allSections.filter(
    (other) =>
      other.sectionId !== section.sectionId &&
      other.startIndex >= section.startIndex &&
      other.endIndex <= section.endIndex
  );
  const directChildIds = nested
    .filter(
      (candidate) =>
        !nested.some(
          (outer) =>
            outer.sectionId !== candidate.sectionId &&
            outer.startIndex <= candidate.startIndex &&
            outer.endIndex >= candidate.endIndex
        )
    )
    .sort((a, b) => a.startIndex - b.startIndex)
    .map((c) => c.sectionId);

  return canonicalJsonString({ childRoots, directChildIds, ownBlocks });
}

/**
 * Determine which sections' own content changed between `before` and `after`
 * for Separation-of-Duties editor attribution. Detects text edits, block
 * deletions, insertions, moves/reorders, and `childRoots` edits while ignoring
 * lock-only toggles and avoiding false taint on enclosing parents when only an
 * owned child subsection changed. If an edited subsection is unowned, walks up
 * to taint the nearest owned ancestor.
 */
export function computeEditedSectionIds(
  input: Readonly<{
    after: ApprovalDocumentInput;
    afterSections: readonly ApprovalSection[];
    before: ApprovalDocumentInput;
    beforeSections: readonly ApprovalSection[];
    hashOptions?: ApprovalContentHashOptions;
    rules?: string | readonly CodeownerRule[];
  }>
): readonly string[] {
  const normalizedRules =
    input.rules !== undefined ? normalizeCodeownerRules(input.rules) : null;

  const beforeSigById = new Map<string, string>();
  for (const bSec of input.beforeSections) {
    beforeSigById.set(
      bSec.sectionId,
      sectionOwnContentSignature(
        bSec,
        input.beforeSections,
        input.before,
        input.hashOptions
      )
    );
  }

  const afterSigById = new Map<string, string>();
  const afterById = new Map<string, ApprovalSection>();
  for (const aSec of input.afterSections) {
    afterById.set(aSec.sectionId, aSec);
    afterSigById.set(
      aSec.sectionId,
      sectionOwnContentSignature(
        aSec,
        input.afterSections,
        input.after,
        input.hashOptions
      )
    );
  }

  const edited = new Set<string>();
  const markEditedWithOwnedAncestor = (
    sec: ApprovalSection,
    sectionsList: readonly ApprovalSection[]
  ): void => {
    edited.add(sec.sectionId);
    if (!normalizedRules) return;
    if (resolveSectionOwners(sec, normalizedRules).owners.length > 0) return;

    const ancestors = sectionsList
      .filter(
        (cand) =>
          cand.sectionId !== sec.sectionId &&
          cand.startIndex <= sec.startIndex &&
          cand.endIndex >= sec.endIndex
      )
      .sort((a, b) => a.endIndex - a.startIndex - (b.endIndex - b.startIndex));
    for (const anc of ancestors) {
      if (resolveSectionOwners(anc, normalizedRules).owners.length > 0) {
        edited.add(anc.sectionId);
        break;
      }
    }
  };

  for (const aSec of input.afterSections) {
    const prevSig = beforeSigById.get(aSec.sectionId);
    const nextSig = afterSigById.get(aSec.sectionId);
    if (prevSig === undefined || prevSig !== nextSig) {
      markEditedWithOwnedAncestor(aSec, input.afterSections);
    }
  }

  for (const bSec of input.beforeSections) {
    if (afterById.has(bSec.sectionId)) continue;
    const survivingAncestors = input.beforeSections
      .filter(
        (cand) =>
          cand.sectionId !== bSec.sectionId &&
          cand.startIndex <= bSec.startIndex &&
          cand.endIndex >= bSec.endIndex &&
          afterById.has(cand.sectionId)
      )
      .sort((a, b) => a.endIndex - a.startIndex - (b.endIndex - b.startIndex));
    const nearestSurviving = survivingAncestors[0]
      ? afterById.get(survivingAncestors[0].sectionId)
      : undefined;
    if (nearestSurviving) {
      markEditedWithOwnedAncestor(nearestSurviving, input.afterSections);
    }
  }

  return [...edited].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
