import {
  type BuildingBlockDefinition,
  canonicalizeForScan,
  computeFormatBlocksDigestSha256,
  DEFAULT_SECRET_PATTERNS,
  DROPDOWN_CHIP_TYPE,
  type ExemplarBleedCategory,
  type ExemplarBleedScanResult,
  foldSeparators,
  MIN_EXEMPLAR_CANARY_LENGTH,
  type ScanExemplarBleedInput,
} from './format-blocks-01';
import {
  extractDistinctIdentifiers,
  extractShingles,
  extractUrls,
  tokenizeNormalizedWords,
  tryDecodeOneLevelEncodings,
} from './format-blocks-03';
import { collectAllStrings } from './format-blocks-04';

/**
 * Mode-aware exemplar canary-bleed scanner.
 *
 * - `match-format`: enforces strict target-text/URL subset invariant.
 * - `match-style`: scans normalized, separator-folded, and 1-level decoded
 *   (base64/hex/percent) candidate text across ALL string-valued AST props
 *   against exemplar canaries, secrets/PII, distinct identifiers, and shingles
 *   absent from the server-loaded target baseline.
 *
 * Returns ONLY opaque category codes, counts, and SHA-256 digests (zero raw
 * exemplar echo). Honest floor: semantic paraphrase, translation, and visually
 * confusable homoglyphs are outside deterministic lexical bleed scanning.
 */
export async function scanTransferOutputForExemplarBleed(
  input: ScanExemplarBleedInput
): Promise<ExemplarBleedScanResult> {
  const exemplarStrings: string[] = [];
  collectAllStrings(input.exemplarNodes, exemplarStrings);
  if (input.exemplarMeta) {
    collectAllStrings(input.exemplarMeta, exemplarStrings);
  }

  const targetStrings: string[] = [];
  collectAllStrings(input.targetNodes, targetStrings);

  const candidateStrings: string[] = [];
  collectAllStrings(input.candidateNodes, candidateStrings);

  const exemplarJoined = exemplarStrings.join(' ');
  const targetJoined = targetStrings.join(' ');
  const candidateJoined = candidateStrings.join(' ');

  const targetNorm = canonicalizeForScan(targetJoined);
  const targetFolded = foldSeparators(targetJoined);
  const candidateNorm = canonicalizeForScan(candidateJoined);
  const candidateFolded = foldSeparators(candidateJoined);

  const categories = new Set<ExemplarBleedCategory>();
  const matchedHashes = new Set<string>();

  const recordMatch = async (
    category: ExemplarBleedCategory,
    token: string
  ): Promise<void> => {
    categories.add(category);
    matchedHashes.add(
      await computeFormatBlocksDigestSha256(`${category}:${token}`)
    );
  };

  // Mode-specific strict subset check for deterministic match-format
  if (input.mode === 'match-format') {
    const targetWords = new Set(tokenizeNormalizedWords(targetJoined));
    const candidateWords = tokenizeNormalizedWords(candidateJoined);
    for (const word of candidateWords) {
      if (!targetWords.has(word)) {
        await recordMatch('target-subset-violation', word);
      }
    }
    const targetUrls = extractUrls(targetStrings);
    const candidateUrls = extractUrls(candidateStrings);
    for (const url of candidateUrls) {
      if (!targetUrls.has(url)) {
        await recordMatch('target-subset-violation', url);
      }
    }
  }

  // Decode 1-level base64/hex/percent encodings in candidate output
  const decodedCandidates = tryDecodeOneLevelEncodings(candidateJoined);
  const decodedNorms = decodedCandidates.map((d) => canonicalizeForScan(d));
  const decodedFoldeds = decodedCandidates.map((d) => foldSeparators(d));

  // 1. Explicit canaries (raw, separator-folded, and 1-level decoded)
  for (const rawCanary of input.extraCanaries ?? []) {
    const normCanary = canonicalizeForScan(rawCanary);
    const foldedCanary = foldSeparators(rawCanary);
    if (normCanary.length < MIN_EXEMPLAR_CANARY_LENGTH) continue;
    if (
      targetNorm.includes(normCanary) ||
      (foldedCanary.length >= MIN_EXEMPLAR_CANARY_LENGTH &&
        targetFolded.includes(foldedCanary))
    ) {
      continue;
    }
    if (
      candidateNorm.includes(normCanary) ||
      (foldedCanary.length >= MIN_EXEMPLAR_CANARY_LENGTH &&
        candidateFolded.includes(foldedCanary))
    ) {
      await recordMatch('canary', normCanary);
      continue;
    }
    const encodedHit =
      decodedNorms.some((d) => d.includes(normCanary)) ||
      (foldedCanary.length >= MIN_EXEMPLAR_CANARY_LENGTH &&
        decodedFoldeds.some((d) => d.includes(foldedCanary)));
    if (encodedHit) {
      await recordMatch('encoded-canary', normCanary);
    }
  }

  // 2. Secret / PII patterns present in candidate (or decoded) and absent from target
  const allPatterns = [
    ...DEFAULT_SECRET_PATTERNS,
    ...(input.secretPatterns ?? []),
  ];
  const candidateSearchSpaces = [candidateJoined, ...decodedCandidates];
  for (const space of candidateSearchSpaces) {
    for (const pattern of allPatterns) {
      const globalRe = new RegExp(
        pattern.source,
        pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
      );
      const hits = space.match(globalRe);
      if (!hits) continue;
      for (const hit of hits) {
        const normHit = canonicalizeForScan(hit);
        if (!targetNorm.includes(normHit)) {
          await recordMatch('secret-pattern', normHit);
        }
      }
    }
  }

  // 3. Exemplar distinct identifiers (codes, currency, emails, UUIDs, URLs)
  const exemplarIds = extractDistinctIdentifiers(exemplarJoined);
  for (const id of exemplarIds) {
    const foldedId = foldSeparators(id);
    if (
      targetNorm.includes(id) ||
      (foldedId.length >= 5 && targetFolded.includes(foldedId))
    ) {
      continue;
    }
    if (
      candidateNorm.includes(id) ||
      (foldedId.length >= 5 && candidateFolded.includes(foldedId)) ||
      decodedNorms.some((d) => d.includes(id))
    ) {
      await recordMatch('identifier', id);
    }
  }

  // 4. Exemplar 3-word shingles & alphanumeric bigrams absent from target
  const targetShingles = extractShingles(tokenizeNormalizedWords(targetJoined));
  const exemplarShingles = extractShingles(
    tokenizeNormalizedWords(exemplarJoined)
  );
  const candidateShingles = extractShingles(
    tokenizeNormalizedWords(candidateJoined)
  );

  for (const shingle of exemplarShingles) {
    if (targetShingles.has(shingle)) continue;
    if (candidateShingles.has(shingle)) {
      await recordMatch('shingle', shingle);
    }
  }

  const orderedCategories = [...categories].sort();
  const orderedHashes = [...matchedHashes].sort();

  return {
    bleedDetected: orderedHashes.length > 0,
    categories: orderedCategories,
    matchCount: orderedHashes.length,
    matchDigestsSha256: orderedHashes,
  };
}

/** Built-in approved reusable Building Blocks shipped for demos and default templates. */
export const BUILTIN_BUILDING_BLOCKS: readonly BuildingBlockDefinition[] = [
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-meeting-notes',
    category: 'Collaboration',
    contentDigestSha256: 'builtin-bb-meeting-notes-v1',
    contributorIds: ['builtin'],
    description:
      'Structured meeting notes with status pill, agenda, and action items.',
    locked: true,
    nodes: [
      { children: [{ text: 'Meeting Notes' }], type: 'h2' },
      {
        children: [
          { bold: true, text: 'Status: ' },
          {
            children: [{ text: '' }],
            presetId: 'project-status',
            selectedValue: 'in-progress',
            type: DROPDOWN_CHIP_TYPE,
          },
          { text: '   Owner: Unassigned' },
        ],
        type: 'p',
      },
      {
        children: [
          { text: 'Agenda: align on scope, open risks, and next milestone.' },
        ],
        tone: 'info',
        type: 'callout',
      },
      { children: [{ text: 'Action Items' }], type: 'h3' },
      {
        children: [
          { text: 'Confirm launch readiness checklist and owner handoff.' },
        ],
        type: 'p',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'meeting-notes',
    status: 'approved',
    tenantId: 'default',
    title: 'Meeting notes',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-decision-log',
    category: 'Governance',
    contentDigestSha256: 'builtin-bb-decision-log-v1',
    contributorIds: ['builtin'],
    description:
      'Org-approved decision record with approval stage chip and tradeoffs.',
    locked: true,
    nodes: [
      { children: [{ text: 'Decision Log' }], type: 'h2' },
      {
        children: [
          { bold: true, text: 'Stage: ' },
          {
            children: [{ text: '' }],
            presetId: 'approval-stage',
            selectedValue: 'pending',
            type: DROPDOWN_CHIP_TYPE,
          },
          { text: '   Priority: ' },
          {
            children: [{ text: '' }],
            presetId: 'priority',
            selectedValue: 'p1',
            type: DROPDOWN_CHIP_TYPE,
          },
        ],
        type: 'p',
      },
      {
        children: [
          {
            text: 'Decision: capture the chosen option, rejected alternative, and reversal trigger.',
          },
        ],
        tone: 'warning',
        type: 'callout',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'decision-log',
    status: 'approved',
    tenantId: 'default',
    title: 'Decision log',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-email-draft',
    category: 'Communication',
    contentDigestSha256: 'builtin-bb-email-draft-v1',
    contributorIds: ['builtin'],
    description: 'Reusable stakeholder update email draft block.',
    locked: false,
    nodes: [
      { children: [{ text: 'Email Draft' }], type: 'h2' },
      {
        children: [
          { bold: true, text: 'Review: ' },
          {
            children: [{ text: '' }],
            presetId: 'review-status',
            selectedValue: 'draft',
            type: DROPDOWN_CHIP_TYPE,
          },
        ],
        type: 'p',
      },
      {
        children: [
          { bold: true, text: 'Subject: ' },
          { text: 'Weekly milestone summary' },
        ],
        type: 'p',
      },
      {
        children: [
          { text: 'Key updates, blockers, and decisions needed this week.' },
        ],
        type: 'p',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'email-draft',
    status: 'approved',
    tenantId: 'default',
    title: 'Email draft',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-product-brief',
    category: 'Product',
    contentDigestSha256: 'builtin-bb-product-brief-v1',
    contributorIds: ['builtin'],
    description:
      'Concise product brief with problem statement, launch status, and risks.',
    locked: true,
    nodes: [
      { children: [{ text: 'Product Brief' }], type: 'h2' },
      {
        children: [
          { bold: true, text: 'Launch: ' },
          {
            children: [{ text: '' }],
            presetId: 'project-status',
            selectedValue: 'not-started',
            type: DROPDOWN_CHIP_TYPE,
          },
        ],
        type: 'p',
      },
      { children: [{ text: 'Problem Statement' }], type: 'h3' },
      {
        children: [
          {
            text: 'Summarize user job, measurable success metric, and non-goals.',
          },
        ],
        type: 'p',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'product-brief',
    status: 'approved',
    tenantId: 'default',
    title: 'Product brief',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
];
