import {
  type ApprovalContentHashOptions,
  type ApprovalDocumentInput,
  type ApprovalSection,
  canonicalJsonString,
  type CodeownerRule,
  collectTransitiveChildRoots,
  stripEphemeralGovernanceProps,
} from './approvals-01';
import { normalizeCodeownerRules, resolveSectionOwners } from './approvals-02';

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
