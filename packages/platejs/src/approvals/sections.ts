import { isRecord, canonicalJson, bytesToHex } from '../internal/engine-kit';

/** Version tag included in approval content digests so future canonicalization changes invalidate old hashes cleanly. */
export const APPROVAL_HASH_VERSION = 1 as const;

/** Synthetic section identifier assigned to top-level blocks appearing before the first heading. */
export const PREAMBLE_SECTION_ID = '__section:preamble__' as const;

/** Synthetic section identifier representing the whole document when no headings exist. */
export const DOCUMENT_SECTION_ID = '__section:document__' as const;

/** Minimal document shape (blocks, optional metadata, and optional records) accepted by section extraction and governance evaluators. */
export type ApprovalDocumentInput = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Pending suggestion shape (structurally compatible with `AuthoredChange`) for live governance checks. */
export type ApprovalPendingChange = Readonly<{
  author: string;
  parts: ReadonlyArray<{
    readonly base: {
      readonly anchor: { readonly pos: number; readonly root?: string };
      readonly focus: { readonly pos: number; readonly root?: string };
    };
  }>;
}>;

const rootBlocksOf = (doc: ApprovalDocumentInput, root: string) =>
  root === 'main'
    ? doc.children
    : doc.roots && Object.hasOwn(doc.roots, root)
      ? (doc.roots[root] ?? [])
      : [];

const approxNodeWidth = (node: unknown): number => {
  if (!isRecord(node)) return 0;
  if (typeof node.text === 'string') return node.text.length;
  return Array.isArray(node.children)
    ? 2 + node.children.reduce<number>((s, c) => s + approxNodeWidth(c), 0)
    : 1;
};

const addAuthor = (
  m: Map<string, Set<string>>,
  k: string,
  a: string | null
) => {
  const set = m.get(k) ?? new Set<string>();
  if (!m.has(k)) m.set(k, set);
  if (a) set.add(a);
};

export function collectExternalPendingChanges(
  doc: ApprovalDocumentInput,
  pendingChanges?: readonly ApprovalPendingChange[]
) {
  const allProposers = new Set<string>();
  const byRootBlock = new Map<string, Set<string>>();
  const byRootWhole = new Map<string, Set<string>>();
  const spanCache = new Map<string, ReadonlyArray<[number, number]>>();
  const mark = (r: string, from: number, to: number, a: string | null) => {
    addAuthor(byRootWhole, r, a);
    let spans = spanCache.get(r);
    if (!spans) {
      let cur = 0;
      spans = rootBlocksOf(doc, r).map((n) => {
        const at = cur;
        cur += approxNodeWidth(n);
        return [at, cur] as [number, number];
      });
      spanCache.set(r, spans);
    }
    spans.forEach(([at, end], i) => {
      if (to >= at && from <= end) addAuthor(byRootBlock, `${r}\0${i}`, a);
    });
  };
  const rootOf = (pt: { readonly root?: string }) => pt.root;
  for (const ch of pendingChanges ?? []) {
    const a = ch.author.trim() || null;
    if (a) allProposers.add(a);
    for (const { base } of ch.parts) {
      const r = rootOf(base.anchor) ?? rootOf(base.focus) ?? 'main';
      mark(
        r,
        Math.min(base.anchor.pos, base.focus.pos),
        Math.max(base.anchor.pos, base.focus.pos),
        a
      );
    }
  }
  const raw = isRecord(doc.records) ? doc.records['review-proposals'] : null;
  if (isRecord(raw)) {
    for (const e of Object.values(raw)) {
      if (!isRecord(e) || !Array.isArray(e.ops)) continue;
      const a = readAuthorField(e);
      if (a) allProposers.add(a);
      for (const op of e.ops) {
        if (!isRecord(op)) continue;
        const r = typeof op.root === 'string' && op.root ? op.root : 'main';
        const from =
          typeof op.from === 'number'
            ? op.from
            : typeof op.at === 'number'
              ? op.at
              : null;
        const to = typeof op.to === 'number' ? op.to : from;
        if (from !== null && to !== null) mark(r, from, to, a);
        else addAuthor(byRootWhole, r, a);
      }
    }
  }
  return { allProposers, byRootBlock, byRootWhole };
}

/** Optional customization hooks controlling how headings are detected when partitioning a document into approval sections. */
export type SectionExtractOptions = Readonly<{
  /** Optional custom heading level extractor (`1..6` or `null`). */
  getHeadingLevel?: (block: Readonly<Record<string, unknown>>) => number | null;
  /** Optional live pending suggestions (e.g. `authoredChanges(editor)`). */
  pendingChanges?: readonly ApprovalPendingChange[];
  /** Optional target root name (`'main'` default). */
  root?: string;
}>;

/** Hashing options controlling whether filled template field values are excluded from section and document content digests. */
export type ApprovalContentHashOptions = Readonly<{
  /**
   * When true, strips inline `field` element `value` properties so filling
   * template fields does not invalidate an approved SOP template. Default: false.
   */
  ignoreFieldValues?: boolean;
}>;

/** Contiguous heading-bounded slice of a document with its block IDs, indices, lock state, and child root names. */
export type ApprovalSection = Readonly<{
  allLocked: boolean;
  blockIds: readonly string[];
  blockIndices: readonly number[];
  childRootNames: readonly string[];
  endIndex: number;
  hasMissingBlockId: boolean;
  hasPendingAuthoredChanges: boolean;
  headingId: string | null;
  level: number;
  lockedBlockCount: number;
  pendingProposers: readonly string[];
  root: string;
  sectionId: string;
  sectionPath: string;
  slug: string;
  startIndex: number;
  title: string;
}>;

/** Extracted document sections plus heading-ID hygiene diagnostics (duplicates and missing IDs). */
export type SectionExtractionResult = Readonly<{
  duplicateHeadingIds: readonly string[];
  hasMissingHeadingIds: boolean;
  sections: readonly ApprovalSection[];
}>;

/** Quorum requirement for a CODEOWNERS rule: every owner (`all`), any single owner (`any`), or a positive minimum count. */
export type CodeownerQuorum = 'all' | 'any' | number;

/** Parsed CODEOWNERS rule mapping a section pattern to its owning principals and optional quorum. */
export type CodeownerRule = Readonly<{
  owners: readonly string[];
  pattern: string;
  quorum?: CodeownerQuorum;
}>;

/** Matched CODEOWNERS rule outcome for a section, resolving its owning principals and concrete numeric quorum. */
export type ResolvedSectionOwners = Readonly<{
  matchedPattern: string | null;
  owners: readonly string[];
  quorum: number;
}>;

/** 21 CFR Part 11 signature meaning tag recorded on an approval event (`approved`, `authored`, `reviewed`, or `verified`). */
export type ApprovalSignatureMeaning =
  | 'approved'
  | 'authored'
  | 'reviewed'
  | 'verified';

/** Stored section sign-off bound to a content SHA-256 digest, approver principals, and optional CODEOWNERS hash. */
export type SectionApprovalRecord = Readonly<{
  approvalId: string;
  approver: string;
  approverDid?: string;
  approverPrincipals?: readonly string[];
  codeownersSha256: string;
  comment?: string;
  contentSha256: string;
  dismissedAt?: number;
  dismissedReason?: string;
  documentId?: string;
  epoch?: string;
  hashVersion: number;
  matchedPattern: string | null;
  meaning: ApprovalSignatureMeaning;
  printedName?: string;
  reauthenticatedAt?: number;
  sectionId: string;
  sectionPath: string;
  signature?: string;
  signedAt: number;
  status?: 'active' | 'dismissed';
}>;

/** Stored freshness verification stamp binding a section content hash to an expiration timestamp. */
export type SectionVerificationRecord = Readonly<{
  codeownersSha256?: string;
  contentSha256: string;
  epoch?: string;
  expiresAtMs: number | null;
  hashVersion: number;
  invalidateOnEdit?: boolean;
  sectionId: string;
  sectionPath: string;
  verifiedAt: number;
  verifier: string;
}>;

/** Stored reader acknowledgment binding a reader principal to a whole-document content SHA-256 digest. */
export type ReadConfirmationRecord = Readonly<{
  confirmedAt: number;
  docContentSha256: string;
  epoch?: string;
  hashVersion: number;
  printedName?: string;
  projectedDocSha256?: string;
  reader: string;
  sectionContentSha256?: string;
  sectionId?: string;
  statement?: string;
  version?: number;
}>;

/** Computed approval state of a section (`approved`, `pending`, `stale`, or `unowned`). */
export type SectionApprovalStatus =
  | 'approved'
  | 'pending'
  | 'stale'
  | 'unowned';

/** Computed verification freshness state of a section relative to the current clock and content digest. */
export type VerificationFreshnessStatus =
  | 'expired'
  | 'expiring-soon'
  | 'stale'
  | 'unverified'
  | 'verified';

/** Per-section governance summary combining owner resolution, active/stale approvals, and verification freshness. */
export type SectionGovernanceEvaluation = Readonly<{
  activeApprovals: readonly SectionApprovalRecord[];
  activeApprovers: readonly string[];
  contentSha256: string;
  dismissedApprovals: readonly SectionApprovalRecord[];
  matchedPattern: string | null;
  missingOwners: readonly string[];
  owners: readonly string[];
  quorum: number;
  remainingQuorum: number;
  section: ApprovalSection;
  staleApprovals: readonly SectionApprovalRecord[];
  status: SectionApprovalStatus;
  verification: Readonly<{
    expiresAtMs: number | null;
    record: SectionVerificationRecord | null;
    remainingMs: number | null;
    status: VerificationFreshnessStatus;
  }>;
}>;

/** Summary of confirmed, pending, and stale required readers for the current document content digest. */
export type ReadConfirmationEvaluation = Readonly<{
  confirmedReaders: readonly string[];
  pendingReaders: readonly string[];
  staleReaders: readonly string[];
}>;

/** Pass/fail readiness gate summarizing whether all governed sections satisfy approval and freshness requirements. */
export type SpecExecutionGateEvaluation = Readonly<{
  approvedSectionIds: readonly string[];
  blockingReasons: readonly string[];
  codeownersSha256: string;
  docContentSha256: string;
  expiredVerificationSectionIds: readonly string[];
  missingReaders: readonly string[];
  pendingSectionIds: readonly string[];
  ready: boolean;
  staleReaders: readonly string[];
  staleSectionIds: readonly string[];
  unmatchedRulePatterns: readonly string[];
  unownedSectionIds: readonly string[];
}>;

/** Full document governance report aggregating section evaluations, read confirmations, digests, and spec-gate readiness. */
export type DocumentGovernanceReport = Readonly<{
  codeownersSha256: string;
  docContentSha256: string;
  duplicateHeadingIds: readonly string[];
  hasMissingHeadingIds: boolean;
  readConfirmations: ReadConfirmationEvaluation;
  sections: readonly SectionGovernanceEvaluation[];
  specGate: SpecExecutionGateEvaluation;
}>;

/** Complete input payload for evaluating approvals, verifications, read confirmations, and spec-gate readiness. */
export type EvaluateGovernanceInput = Readonly<{
  allowProjectedReadConfirmations?: boolean;
  allowSingleActorMultiRole?: boolean;
  approvalMeanings?: readonly ApprovalSignatureMeaning[];
  approvals?: readonly SectionApprovalRecord[];
  disallowUngovernedRoots?: boolean;
  dismissedApprovalIds?: ReadonlySet<string> | readonly string[];
  document: ApprovalDocumentInput;
  /** Optional document ID bound into signed approval records when `requireSignatures` is true. */
  documentId?: string;
  expectedEpoch?: string;
  expiringSoonMs?: number;
  hashOptions?: ApprovalContentHashOptions;
  nowMs?: number;
  readConfirmations?: readonly ReadConfirmationRecord[];
  requireAllRulesMatched?: boolean;
  requireAllSectionsOwned?: boolean;
  requireFreshVerification?: boolean;
  requireNoPendingSuggestions?: boolean;
  requireReadConfirmations?: boolean;
  /** Require `#30` `did:key` Ed25519 verification and ignore self-asserted `approverPrincipals`. */
  requireSignatures?: boolean;
  requiredReaders?: readonly string[];
  /** Resolves trusted `#30` `did:key`s authorized for an actor handle when `requireSignatures` is true. */
  resolveActorDids?: (actor: string) => readonly string[];
  resolveActorPrincipals?: (actor: string) => readonly string[];
  rules: string | readonly CodeownerRule[];
  sectionEditors?: Readonly<Record<string, readonly string[]>>;
  sectionOptions?: SectionExtractOptions;
  strictHeadingIds?: boolean;
  verifications?: readonly SectionVerificationRecord[];
}>;

const LEGACY_HEADING_LEVELS: Readonly<Record<string, number>> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6,
};

export function isEditingChangeId(change: unknown): boolean {
  return typeof change === 'string' && change.startsWith('~edit:');
}

export function incarnationKeyOf(member: unknown): string | null {
  if (
    !isRecord(member) ||
    typeof member.change !== 'string' ||
    isEditingChangeId(member.change)
  ) {
    return null;
  }
  if (member.inc !== undefined) {
    return JSON.stringify([member.change, member.inc]);
  }
  if (member.at !== undefined) {
    return JSON.stringify([member.change, member.at]);
  }

  return null;
}

export function readAuthorField(rec: Record<string, unknown>): string | null {
  if (typeof rec.author === 'string' && rec.author.trim()) {
    return rec.author.trim();
  }
  if (typeof rec.authorId === 'string' && rec.authorId.trim()) {
    return rec.authorId.trim();
  }
  if (typeof rec.userId === 'string' && rec.userId.trim()) {
    return rec.userId.trim();
  }

  return null;
}

export function collectDecidedAuthoredKeys(
  records: ApprovalDocumentInput['records']
): Set<string> {
  const decidedKeys = new Set<string>();
  if (!isRecord(records)) return decidedKeys;

  const verdictSet = isRecord(records['authored-verdicts'])
    ? records['authored-verdicts']
    : null;
  if (!verdictSet) return decidedKeys;

  for (const [key, val] of Object.entries(verdictSet)) {
    decidedKeys.add(key);
    if (isRecord(val)) {
      const incKey = incarnationKeyOf(val.member ?? val);
      if (incKey) decidedKeys.add(incKey);
      if (typeof val.changeId === 'string') decidedKeys.add(val.changeId);
    }
  }

  return decidedKeys;
}

/** Serializes a JSON value with deterministically sorted object keys for cross-runtime content hashing. */
export function canonicalJsonString(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonString(item === undefined ? null : item)).join(',')}]`;
  }
  return canonicalJson(value, canonicalJsonString);
}

/** Computes a lowercase hexadecimal SHA-256 digest of a UTF-8 string using WebCrypto. */
export async function sha256HexString(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(input)
  );
  return bytesToHex(new Uint8Array(digest));
}

/** Extracts a heading level (`1` to `6`) from standard Plate heading block shapes, returning `null` for non-headings. */
export function defaultGetHeadingLevel(
  block: Readonly<Record<string, unknown>>
): number | null {
  const { type } = block;
  if (typeof type !== 'string') return null;

  if (type === 'heading' || type === 'summary') {
    const rawLevel = block.level;
    if (
      typeof rawLevel === 'number' &&
      Number.isInteger(rawLevel) &&
      rawLevel >= 1 &&
      rawLevel <= 6
    ) {
      return rawLevel;
    }
    if (type === 'heading') return 1;

    return null;
  }

  return LEGACY_HEADING_LEVELS[type] ?? null;
}

function collectPlainText(node: unknown): string {
  if (Array.isArray(node)) {
    return node.map((item) => collectPlainText(item)).join('');
  }
  if (!isRecord(node)) return '';
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.children)) return collectPlainText(node.children);

  return '';
}

/** Converts a heading title into a deterministic NFKC ASCII slug for CODEOWNERS pattern matching. */
export function slugifyHeadingTitle(title: string): string {
  const normalized = title
    .trim()
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');

  return normalized.length > 0 ? normalized : 'section';
}

export function collectTransitiveChildRoots(
  nodes: readonly unknown[],
  allRoots: ApprovalDocumentInput['roots'],
  visited: Set<string>
): void {
  const walk = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) walk(child);
      return;
    }
    if (!isRecord(item)) return;

    if (isRecord(item.childRoots)) {
      const rootNames = Object.values(item.childRoots)
        .filter((v): v is string => typeof v === 'string' && v.length > 0)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

      for (const rootName of rootNames) {
        if (visited.has(rootName)) continue;
        visited.add(rootName);
        const targetNodes =
          allRoots && Object.hasOwn(allRoots, rootName)
            ? allRoots[rootName]
            : undefined;
        if (Array.isArray(targetNodes)) {
          walk(targetNodes);
        }
      }
    }

    if (Array.isArray(item.children)) {
      walk(item.children);
    }
  };

  walk(nodes);
}

export function scanSubtreeAuthored(
  nodes: readonly unknown[],
  decidedKeys: ReadonlySet<string>,
  proposers: Set<string>
): boolean {
  let hasPending = false;

  const walk = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) walk(child);
      return;
    }
    if (!isRecord(item)) return;

    if (Array.isArray(item.authored)) {
      for (const entry of item.authored) {
        if (!isRecord(entry) || isEditingChangeId(entry.change)) continue;
        const incKey = incarnationKeyOf(entry);
        if (incKey && decidedKeys.has(incKey)) continue;
        hasPending = true;
        const author = readAuthorField(entry);
        if (author) proposers.add(author);
      }
    } else if (isRecord(item.authored)) {
      const directAuthor = readAuthorField(item.authored);
      if (directAuthor) {
        hasPending = true;
        proposers.add(directAuthor);
      }
      for (const val of Object.values(item.authored)) {
        if (isRecord(val)) {
          hasPending = true;
          const author = readAuthorField(val);
          if (author) proposers.add(author);
        }
      }
    }

    if (Array.isArray(item.children)) walk(item.children);
  };

  walk(nodes);

  return hasPending;
}

export function stripEphemeralGovernanceProps(
  node: unknown,
  options?: ApprovalContentHashOptions
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => stripEphemeralGovernanceProps(item, options));
  }
  if (!isRecord(node)) return node;

  const isTextLeaf =
    typeof node.text === 'string' && !Array.isArray(node.children);
  if (isTextLeaf) {
    return node;
  }

  const out: Record<string, unknown> = {};
  const isFieldElement =
    options?.ignoreFieldValues === true && node.type === 'field';

  for (const [key, val] of Object.entries(node)) {
    if (key === 'locked') continue;
    if (isFieldElement && key === 'value') continue;
    if (key === 'children' && Array.isArray(val)) {
      out.children = val.map((child) =>
        stripEphemeralGovernanceProps(child, options)
      );
    } else {
      out[key] = val;
    }
  }

  return out;
}

/** Partitions a document into heading-bounded approval sections while reporting missing or duplicate heading IDs. */
export function extractDocumentSectionsWithDiagnostics(
  document: ApprovalDocumentInput,
  options?: SectionExtractOptions
): SectionExtractionResult {
  const externalPending = collectExternalPendingChanges(
    document,
    options?.pendingChanges
  );
  const rootName = options?.root ?? 'main';
  const blocks = rootBlocksOf(document, rootName);
  const getLevel = options?.getHeadingLevel ?? defaultGetHeadingLevel;
  const decidedKeys = collectDecidedAuthoredKeys(document.records);

  const headings: Array<{
    headingId: string | null;
    index: number;
    level: number;
    title: string;
  }> = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (!isRecord(block)) continue;
    const level = getLevel(block);
    if (level !== null) {
      const headingId =
        typeof block.id === 'string' && block.id.trim().length > 0
          ? block.id.trim()
          : null;
      const title = collectPlainText(block).trim() || `Heading ${i + 1}`;
      headings.push({ headingId, index: i, level, title });
    }
  }

  const seenHeadingIds = new Map<string, number>();
  const duplicateHeadingIds = new Set<string>();
  let hasMissingHeadingIds = false;

  const buildSection = (params: {
    endIndex: number;
    headingId: string | null;
    level: number;
    sectionId: string;
    sectionPath: string;
    slug: string;
    startIndex: number;
    title: string;
  }): ApprovalSection => {
    const sliceBlocks = blocks.slice(params.startIndex, params.endIndex);
    const blockIndices: number[] = [];
    const blockIds: string[] = [];
    let lockedBlockCount = 0;
    let hasMissingBlockId = false;

    for (let i = params.startIndex; i < params.endIndex; i += 1) {
      blockIndices.push(i);
      const block = blocks[i];
      if (isRecord(block)) {
        if (typeof block.id === 'string' && block.id.trim().length > 0) {
          blockIds.push(block.id.trim());
        } else {
          hasMissingBlockId = true;
        }
        if (block.locked === true) {
          lockedBlockCount += 1;
        }
      }
    }

    const childRootSet = new Set<string>();
    collectTransitiveChildRoots(sliceBlocks, document.roots, childRootSet);
    const childRootNames = [...childRootSet].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );

    const proposers = new Set<string>();
    let hasPending = scanSubtreeAuthored(sliceBlocks, decidedKeys, proposers);
    for (const bi of blockIndices) {
      const ext = externalPending.byRootBlock.get(`${rootName}\0${bi}`);
      if (ext) {
        hasPending = true;
        for (const author of ext) proposers.add(author);
      }
    }
    for (const cr of childRootNames) {
      const crNodes =
        document.roots && Object.hasOwn(document.roots, cr)
          ? document.roots[cr]
          : undefined;
      if (
        Array.isArray(crNodes) &&
        scanSubtreeAuthored(crNodes, decidedKeys, proposers)
      ) {
        hasPending = true;
      }
      const extRoot = externalPending.byRootWhole.get(cr);
      if (extRoot) {
        hasPending = true;
        for (const author of extRoot) proposers.add(author);
      }
    }

    return {
      allLocked:
        blockIndices.length > 0 && lockedBlockCount === blockIndices.length,
      blockIds,
      blockIndices,
      childRootNames,
      endIndex: params.endIndex,
      hasMissingBlockId,
      hasPendingAuthoredChanges: hasPending,
      headingId: params.headingId,
      level: params.level,
      lockedBlockCount,
      pendingProposers: [...proposers].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0
      ),
      root: rootName,
      sectionId: params.sectionId,
      sectionPath: params.sectionPath,
      slug: params.slug,
      startIndex: params.startIndex,
      title: params.title,
    };
  };

  const sections: ApprovalSection[] = [];

  if (headings.length === 0) {
    if (blocks.length > 0) {
      sections.push(
        buildSection({
          endIndex: blocks.length,
          headingId: null,
          level: 0,
          sectionId:
            rootName === 'main'
              ? DOCUMENT_SECTION_ID
              : `${DOCUMENT_SECTION_ID}:${rootName}`,
          sectionPath:
            rootName === 'main' ? '/document' : `/${rootName}/document`,
          slug: 'document',
          startIndex: 0,
          title: rootName === 'main' ? 'Document' : `Tab: ${rootName}`,
        })
      );
    }

    return {
      duplicateHeadingIds: [],
      hasMissingHeadingIds: false,
      sections,
    };
  }

  const firstHeading = headings[0];
  if (firstHeading && firstHeading.index > 0) {
    sections.push(
      buildSection({
        endIndex: firstHeading.index,
        headingId: null,
        level: 0,
        sectionId:
          rootName === 'main'
            ? PREAMBLE_SECTION_ID
            : `${PREAMBLE_SECTION_ID}:${rootName}`,
        sectionPath:
          rootName === 'main' ? '/preamble' : `/${rootName}/preamble`,
        slug: 'preamble',
        startIndex: 0,
        title: 'Preamble',
      })
    );
  }

  const ancestorStack: Array<{ level: number; slug: string }> = [];
  const siblingSlugCounts = new Map<string, number>();

  for (let hIdx = 0; hIdx < headings.length; hIdx += 1) {
    const heading = headings[hIdx];
    if (!heading) continue;

    while (ancestorStack.length > 0) {
      const top = ancestorStack.at(-1);
      if (!top || top.level < heading.level) break;
      ancestorStack.pop();
    }

    // Hierarchical range: covers every block until the next heading of level <= heading.level
    let endIndex = blocks.length;
    for (let next = hIdx + 1; next < headings.length; next += 1) {
      const nextHeading = headings[next];
      if (nextHeading && nextHeading.level <= heading.level) {
        endIndex = nextHeading.index;
        break;
      }
    }

    const baseSlug = slugifyHeadingTitle(heading.title);
    const parentPrefix =
      ancestorStack.length > 0
        ? `/${ancestorStack.map((a) => a.slug).join('/')}`
        : rootName === 'main'
          ? ''
          : `/${slugifyHeadingTitle(rootName)}`;
    const siblingKey = `${parentPrefix}/${baseSlug}`;
    const count = (siblingSlugCounts.get(siblingKey) ?? 0) + 1;
    siblingSlugCounts.set(siblingKey, count);
    const uniqueSlug = count === 1 ? baseSlug : `${baseSlug}-${count}`;
    const sectionPath = `${parentPrefix}/${uniqueSlug}`;

    ancestorStack.push({ level: heading.level, slug: uniqueSlug });

    let sectionId: string;
    if (heading.headingId === null) {
      hasMissingHeadingIds = true;
      sectionId = `__missing:${rootName}:${heading.index}`;
    } else {
      const prevCount = seenHeadingIds.get(heading.headingId) ?? 0;
      seenHeadingIds.set(heading.headingId, prevCount + 1);
      if (prevCount === 0) {
        sectionId = heading.headingId;
      } else {
        duplicateHeadingIds.add(heading.headingId);
        sectionId = `${heading.headingId}#dup${prevCount + 1}`;
      }
    }

    sections.push(
      buildSection({
        endIndex,
        headingId: heading.headingId,
        level: heading.level,
        sectionId,
        sectionPath,
        slug: uniqueSlug,
        startIndex: heading.index,
        title: heading.title,
      })
    );
  }

  return {
    duplicateHeadingIds: [...duplicateHeadingIds].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    ),
    hasMissingHeadingIds,
    sections,
  };
}

/** Partitions a document into heading-bounded approval sections. */
export function extractDocumentSections(
  document: ApprovalDocumentInput,
  options?: SectionExtractOptions
): readonly ApprovalSection[] {
  return extractDocumentSectionsWithDiagnostics(document, options).sections;
}

/** Computes the canonical SHA-256 digest covering all blocks and referenced child roots inside one approval section. */
export async function computeSectionContentSha256(
  section: ApprovalSection,
  document: ApprovalDocumentInput,
  options?: ApprovalContentHashOptions
): Promise<string> {
  const rootBlocks = rootBlocksOf(document, section.root);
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
