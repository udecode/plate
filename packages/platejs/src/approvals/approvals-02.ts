import {
  APPROVAL_HASH_VERSION,
  type ApprovalContentHashOptions,
  type ApprovalDocumentInput,
  type ApprovalSection,
  canonicalJsonString,
  type CodeownerQuorum,
  type CodeownerRule,
  collectDecidedAuthoredKeys,
  DEFAULT_APPROVAL_MEANINGS,
  DEFAULT_EXPIRING_SOON_MS,
  type DocumentGovernanceReport,
  type EvaluateGovernanceInput,
  extractDocumentSectionsWithDiagnostics,
  incarnationKeyOf,
  isEditingChangeId,
  isPlainRecord,
  readAuthorField,
  type ReadConfirmationEvaluation,
  type ResolvedSectionOwners,
  scanSubtreeAuthored,
  type SectionApprovalRecord,
  type SectionApprovalStatus,
  type SectionGovernanceEvaluation,
  sha256HexString,
  type SpecExecutionGateEvaluation,
  stripEphemeralGovernanceProps,
  type VerificationFreshnessStatus,
} from './approvals-01';
import {
  isValidApprovalDidKey,
  verifySectionApproval,
} from './approvals-signature';

/** Computes the canonical SHA-256 digest covering all blocks and referenced child roots inside one approval section. */
export async function computeSectionContentSha256(
  section: ApprovalSection,
  document: ApprovalDocumentInput,
  options?: ApprovalContentHashOptions
): Promise<string> {
  const rootBlocks =
    section.root === 'main'
      ? document.children
      : document.roots && Object.hasOwn(document.roots, section.root)
        ? (document.roots[section.root] ?? [])
        : [];
  const slice = rootBlocks.slice(section.startIndex, section.endIndex);
  const strippedBlocks = slice.map((block) =>
    stripEphemeralGovernanceProps(block, options)
  );

  const childRoots: Record<string, unknown> = {};
  for (const cr of section.childRootNames) {
    const crNodes =
      document.roots && Object.hasOwn(document.roots, cr)
        ? document.roots[cr]
        : undefined;
    if (Array.isArray(crNodes)) {
      childRoots[cr] = crNodes.map((n) =>
        stripEphemeralGovernanceProps(n, options)
      );
    }
  }

  const payload = {
    blocks: strippedBlocks,
    childRoots,
    kind: 'section',
    root: section.root,
    v: APPROVAL_HASH_VERSION,
  };

  return sha256HexString(canonicalJsonString(payload));
}

/** Computes the canonical SHA-256 digest of an entire document for read-confirmation and governance binding. */
export async function computeDocumentContentSha256(
  document: ApprovalDocumentInput,
  options?: ApprovalContentHashOptions
): Promise<string> {
  const strippedChildren = document.children.map((block) =>
    stripEphemeralGovernanceProps(block, options)
  );

  const roots: Record<string, unknown> = {};
  if (document.roots) {
    const rootKeys = Object.keys(document.roots).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    for (const rk of rootKeys) {
      const rNodes = Object.hasOwn(document.roots, rk)
        ? document.roots[rk]
        : undefined;
      if (Array.isArray(rNodes)) {
        roots[rk] = rNodes.map((n) =>
          stripEphemeralGovernanceProps(n, options)
        );
      }
    }
  }

  const payload = {
    children: strippedChildren,
    kind: 'document',
    records: document.records ?? null,
    roots,
    v: APPROVAL_HASH_VERSION,
  };

  return sha256HexString(canonicalJsonString(payload));
}

/** Trims and normalizes a CODEOWNERS principal token so `@user`, `@team`, and `did:key:` identifiers compare consistently. */
export function normalizeCodeownerToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('did:key:')) return trimmed;

  return trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
}

/** Parses a CODEOWNERS text block into ordered section ownership rules with optional quorum annotations. */
export function parseCodeowners(source: string): readonly CodeownerRule[] {
  const rules: CodeownerRule[] = [];
  const lines = source.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed === '#' || /^#[\s#]/.test(trimmed)) continue;

    // Strip inline comments preceded by whitespace, preserving leading `#sectionId`
    const tokens = trimmed.split(/\s+/);
    const cleanedTokens: string[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!tok) continue;
      if (i > 0 && tok.startsWith('#')) break;
      cleanedTokens.push(tok);
    }

    if (cleanedTokens.length < 2) continue;

    const pattern = cleanedTokens[0];
    if (!pattern) continue;
    const isIdSelector = pattern.startsWith('#');
    let quorum: CodeownerQuorum | undefined;
    const owners: string[] = [];
    let isCommentLine = false;

    for (let i = 1; i < cleanedTokens.length; i += 1) {
      const tok = cleanedTokens[i];
      if (!tok) continue;
      const quorumMatch = /^\[quorum=(all|any|[1-9]\d*)\]$/i.exec(tok);
      const rawQuorum = quorumMatch?.[1];
      if (rawQuorum) {
        const rawQ = rawQuorum.toLowerCase();
        quorum =
          rawQ === 'all' || rawQ === 'any' ? rawQ : Number.parseInt(rawQ, 10);
        continue;
      }
      if (isIdSelector && !tok.startsWith('@') && !tok.startsWith('did:key:')) {
        isCommentLine = true;
        break;
      }
      const norm = normalizeCodeownerToken(tok);
      if (norm && !owners.includes(norm)) {
        owners.push(norm);
      }
    }

    if (isCommentLine || owners.length === 0) continue;
    rules.push(
      quorum !== undefined ? { owners, pattern, quorum } : { owners, pattern }
    );
  }

  return rules;
}

/** Accepts raw CODEOWNERS text or pre-parsed rules and returns a normalized rule array. */
export function normalizeCodeownerRules(
  rules: string | readonly CodeownerRule[]
): readonly CodeownerRule[] {
  if (typeof rules === 'string') return parseCodeowners(rules);

  const normalized: CodeownerRule[] = [];
  for (const rule of rules) {
    const pattern = rule.pattern.trim();
    if (!pattern) continue;
    const owners: string[] = [];
    for (const owner of rule.owners) {
      const norm = normalizeCodeownerToken(owner);
      if (norm && !owners.includes(norm)) owners.push(norm);
    }
    if (owners.length === 0) continue;
    normalized.push(
      rule.quorum !== undefined
        ? { owners, pattern, quorum: rule.quorum }
        : { owners, pattern }
    );
  }

  return normalized;
}

/** Computes a canonical SHA-256 digest of the active CODEOWNERS policy for attestation binding. */
export async function computeCodeownersSha256(
  rules: string | readonly CodeownerRule[]
): Promise<string> {
  const normalized = normalizeCodeownerRules(rules);

  return sha256HexString(
    canonicalJsonString({
      kind: 'codeowners',
      rules: normalized,
      v: APPROVAL_HASH_VERSION,
    })
  );
}

function globToRegExp(glob: string): RegExp {
  let out = '^';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (!ch) continue;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i += 1;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  out += '$';

  return new RegExp(out, 'u');
}

/** Tests whether a section ID, heading ID, path, or slug matches a CODEOWNERS glob or heading pattern. */
export function matchesCodeownerPattern(
  section: Pick<
    ApprovalSection,
    'headingId' | 'sectionId' | 'sectionPath' | 'slug'
  >,
  pattern: string
): boolean {
  const p = pattern.trim();
  if (!p) return false;
  if (p === '*' || p === '/**') return true;

  if (p.startsWith('#')) {
    const targetId = p.slice(1);
    return (
      targetId.length > 0 &&
      (section.sectionId === targetId || section.headingId === targetId)
    );
  }

  const normalizedPath = section.sectionPath.toLowerCase();
  const normalizedPattern = p.toLowerCase();

  if (normalizedPattern.endsWith('/**')) {
    const prefix = normalizedPattern.slice(0, -3);
    return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`);
  }

  if (normalizedPattern.endsWith('/*')) {
    const prefix = normalizedPattern.slice(0, -2);
    return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`);
  }

  if (normalizedPattern.includes('*') || normalizedPattern.includes('?')) {
    return globToRegExp(normalizedPattern).test(normalizedPath);
  }

  if (normalizedPattern.startsWith('/')) {
    return normalizedPath === normalizedPattern;
  }

  return (
    section.slug.toLowerCase() === normalizedPattern ||
    normalizedPath.endsWith(`/${normalizedPattern}`)
  );
}

/** Resolves a `CodeownerQuorum` specification against an owner count into the required integer number of approvals. */
export function resolveQuorumCount(
  ownersCount: number,
  quorum?: CodeownerQuorum
): number {
  if (ownersCount <= 0) return 0;
  if (quorum === 'any') return 1;
  if (quorum === 'all' || quorum === undefined) return ownersCount;
  if (typeof quorum === 'number' && Number.isFinite(quorum)) {
    return Math.min(Math.max(1, Math.floor(quorum)), ownersCount);
  }

  return ownersCount;
}

/** Applies last-match-wins CODEOWNERS rules to determine a section's owning principals and required quorum. */
export function resolveSectionOwners(
  section: Pick<
    ApprovalSection,
    'headingId' | 'sectionId' | 'sectionPath' | 'slug'
  >,
  rules: string | readonly CodeownerRule[]
): ResolvedSectionOwners {
  const parsed = normalizeCodeownerRules(rules);
  let matched: CodeownerRule | null = null;

  // GitHub CODEOWNERS semantics: last matching rule wins.
  for (const rule of parsed) {
    if (matchesCodeownerPattern(section, rule.pattern)) {
      matched = rule;
    }
  }

  if (!matched) {
    return { matchedPattern: null, owners: [], quorum: 0 };
  }

  return {
    matchedPattern: matched.pattern,
    owners: matched.owners,
    quorum: resolveQuorumCount(matched.owners.length, matched.quorum),
  };
}

/** Expands an actor identifier into all normalized user and team principals it holds. */
export function actorPrincipalsOf(
  actor: string,
  resolveActorPrincipals?: (actor: string) => readonly string[]
): readonly string[] {
  const set = new Set<string>();
  const base = actor.trim();
  if (base) {
    set.add(normalizeCodeownerToken(base));
  }
  if (resolveActorPrincipals) {
    for (const p of resolveActorPrincipals(actor)) {
      const norm = normalizeCodeownerToken(p);
      if (norm) set.add(norm);
    }
  }

  return [...set];
}

/** Returns true if any normalized principal held by `actor` matches one of the section `owners`. */
export function actorMatchesOwners(
  actor: string,
  owners: readonly string[],
  resolveActorPrincipals?: (actor: string) => readonly string[]
): readonly string[] {
  const principals = new Set(actorPrincipalsOf(actor, resolveActorPrincipals));

  return owners.filter((owner) =>
    principals.has(normalizeCodeownerToken(owner))
  );
}

/** Collects actor IDs with unaccepted tracked proposals in the document to enforce separation of duties. */
export function collectDocumentPendingProposers(
  document: ApprovalDocumentInput
): ReadonlySet<string> {
  const proposers = new Set<string>();
  const decidedKeys = collectDecidedAuthoredKeys(document.records);

  if (isPlainRecord(document.records)) {
    const eventSet = isPlainRecord(document.records['authored-events'])
      ? document.records['authored-events']
      : null;
    if (eventSet) {
      for (const [id, val] of Object.entries(eventSet)) {
        if (decidedKeys.has(id) || !isPlainRecord(val)) continue;
        const memberObj = isPlainRecord(val.member) ? val.member : val;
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

  const allPendingProposers = collectDocumentPendingProposers(input.document);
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
