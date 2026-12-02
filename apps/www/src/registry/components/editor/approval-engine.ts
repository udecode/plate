export const APPROVAL_HASH_VERSION = 1 as const;

export const PREAMBLE_SECTION_ID = '__section:preamble__' as const;
export const DOCUMENT_SECTION_ID = '__section:document__' as const;

export type ApprovalDocumentInput = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

export type SectionExtractOptions = Readonly<{
  /** Optional custom heading level extractor (`1..6` or `null`). */
  getHeadingLevel?: (block: Readonly<Record<string, unknown>>) => number | null;
  /** Optional target root name (`'main'` default). */
  root?: string;
}>;

export type ApprovalContentHashOptions = Readonly<{
  /**
   * When true, strips inline `field` element `value` properties so filling
   * template fields does not invalidate an approved SOP template. Default: false.
   */
  ignoreFieldValues?: boolean;
}>;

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

export type SectionExtractionResult = Readonly<{
  duplicateHeadingIds: readonly string[];
  hasMissingHeadingIds: boolean;
  sections: readonly ApprovalSection[];
}>;

export type CodeownerQuorum = 'all' | 'any' | number;

export type CodeownerRule = Readonly<{
  owners: readonly string[];
  pattern: string;
  quorum?: CodeownerQuorum;
}>;

export type ResolvedSectionOwners = Readonly<{
  matchedPattern: string | null;
  owners: readonly string[];
  quorum: number;
}>;

export type ApprovalSignatureMeaning =
  | 'approved'
  | 'authored'
  | 'reviewed'
  | 'verified';

export type SectionApprovalRecord = Readonly<{
  approvalId: string;
  approver: string;
  approverPrincipals?: readonly string[];
  codeownersSha256: string;
  comment?: string;
  contentSha256: string;
  dismissedAt?: number;
  dismissedReason?: string;
  epoch?: string;
  hashVersion: number;
  matchedPattern: string | null;
  meaning: ApprovalSignatureMeaning;
  printedName?: string;
  reauthenticatedAt?: number;
  sectionId: string;
  sectionPath: string;
  signedAt: number;
  status?: 'active' | 'dismissed';
}>;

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

export type SectionApprovalStatus =
  | 'approved'
  | 'pending'
  | 'stale'
  | 'unowned';

export type VerificationFreshnessStatus =
  | 'expired'
  | 'expiring-soon'
  | 'stale'
  | 'unverified'
  | 'verified';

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

export type ReadConfirmationEvaluation = Readonly<{
  confirmedReaders: readonly string[];
  pendingReaders: readonly string[];
  staleReaders: readonly string[];
}>;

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

export type DocumentGovernanceReport = Readonly<{
  codeownersSha256: string;
  docContentSha256: string;
  duplicateHeadingIds: readonly string[];
  hasMissingHeadingIds: boolean;
  readConfirmations: ReadConfirmationEvaluation;
  sections: readonly SectionGovernanceEvaluation[];
  specGate: SpecExecutionGateEvaluation;
}>;

export type EvaluateGovernanceInput = Readonly<{
  allowProjectedReadConfirmations?: boolean;
  allowSingleActorMultiRole?: boolean;
  approvalMeanings?: readonly ApprovalSignatureMeaning[];
  approvals?: readonly SectionApprovalRecord[];
  disallowUngovernedRoots?: boolean;
  dismissedApprovalIds?: ReadonlySet<string> | readonly string[];
  document: ApprovalDocumentInput;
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
  requiredReaders?: readonly string[];
  resolveActorPrincipals?: (actor: string) => readonly string[];
  rules: string | readonly CodeownerRule[];
  sectionEditors?: Readonly<Record<string, readonly string[]>>;
  sectionOptions?: SectionExtractOptions;
  strictHeadingIds?: boolean;
  verifications?: readonly SectionVerificationRecord[];
}>;

const DEFAULT_EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_APPROVAL_MEANINGS: readonly ApprovalSignatureMeaning[] = [
  'approved',
];
const LEGACY_HEADING_LEVELS: Readonly<Record<string, number>> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6,
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEditingChangeId(change: unknown): boolean {
  return typeof change === 'string' && change.startsWith('~edit:');
}

function incarnationKeyOf(member: unknown): string | null {
  if (
    !isPlainRecord(member) ||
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

function readAuthorField(rec: Record<string, unknown>): string | null {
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

function collectDecidedAuthoredKeys(
  records: ApprovalDocumentInput['records']
): Set<string> {
  const decidedKeys = new Set<string>();
  if (!isPlainRecord(records)) return decidedKeys;

  const verdictSet = isPlainRecord(records['authored-verdicts'])
    ? records['authored-verdicts']
    : null;
  if (!verdictSet) return decidedKeys;

  for (const [key, val] of Object.entries(verdictSet)) {
    decidedKeys.add(key);
    if (isPlainRecord(val)) {
      const incKey = incarnationKeyOf(val.member ?? val);
      if (incKey) decidedKeys.add(incKey);
      if (typeof val.changeId === 'string') decidedKeys.add(val.changeId);
    }
  }

  return decidedKeys;
}

export function canonicalJsonString(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonString(item === undefined ? null : item)).join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonString(record[k])}`).join(',')}}`;
}

export async function sha256HexString(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const copy = new Uint8Array(encoded.byteLength);
  copy.set(encoded);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }

  return hex;
}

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
  if (!isPlainRecord(node)) return '';
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.children)) return collectPlainText(node.children);

  return '';
}

export function slugifyHeadingTitle(title: string): string {
  const normalized = title
    .trim()
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');

  return normalized.length > 0 ? normalized : 'section';
}

function collectTransitiveChildRoots(
  nodes: readonly unknown[],
  allRoots: ApprovalDocumentInput['roots'],
  visited: Set<string>
): void {
  const walk = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) walk(child);
      return;
    }
    if (!isPlainRecord(item)) return;

    if (isPlainRecord(item.childRoots)) {
      const rootNames = Object.values(item.childRoots)
        .filter((v): v is string => typeof v === 'string' && v.length > 0)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

      for (const rootName of rootNames) {
        if (visited.has(rootName)) continue;
        visited.add(rootName);
        const targetNodes = allRoots?.[rootName];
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

function scanSubtreeAuthored(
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
    if (!isPlainRecord(item)) return;

    if (Array.isArray(item.authored)) {
      for (const entry of item.authored) {
        if (!isPlainRecord(entry) || isEditingChangeId(entry.change)) continue;
        const incKey = incarnationKeyOf(entry);
        if (incKey && decidedKeys.has(incKey)) continue;
        hasPending = true;
        const author = readAuthorField(entry);
        if (author) proposers.add(author);
      }
    } else if (isPlainRecord(item.authored)) {
      const directAuthor = readAuthorField(item.authored);
      if (directAuthor) {
        hasPending = true;
        proposers.add(directAuthor);
      }
      for (const val of Object.values(item.authored)) {
        if (isPlainRecord(val)) {
          hasPending = true;
          const author = readAuthorField(val);
          if (author) proposers.add(author);
        }
      }
    }

    for (const [key, val] of Object.entries(item)) {
      if (key.startsWith('suggestion_') && isPlainRecord(val)) {
        hasPending = true;
        const author = readAuthorField(val);
        if (author) proposers.add(author);
      }
    }

    if (Array.isArray(item.children)) walk(item.children);
  };

  walk(nodes);

  return hasPending;
}

function stripEphemeralGovernanceProps(
  node: unknown,
  options?: ApprovalContentHashOptions
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => stripEphemeralGovernanceProps(item, options));
  }
  if (!isPlainRecord(node)) return node;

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

export function extractDocumentSectionsWithDiagnostics(
  document: ApprovalDocumentInput,
  options?: SectionExtractOptions
): SectionExtractionResult {
  const rootName = options?.root ?? 'main';
  const blocks =
    rootName === 'main'
      ? document.children
      : (document.roots?.[rootName] ?? []);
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
    if (!isPlainRecord(block)) continue;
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
      if (isPlainRecord(block)) {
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
    for (const cr of childRootNames) {
      const crNodes = document.roots?.[cr];
      if (
        Array.isArray(crNodes) &&
        scanSubtreeAuthored(crNodes, decidedKeys, proposers)
      ) {
        hasPending = true;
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

export function extractDocumentSections(
  document: ApprovalDocumentInput,
  options?: SectionExtractOptions
): readonly ApprovalSection[] {
  return extractDocumentSectionsWithDiagnostics(document, options).sections;
}

export async function computeSectionContentSha256(
  section: ApprovalSection,
  document: ApprovalDocumentInput,
  options?: ApprovalContentHashOptions
): Promise<string> {
  const rootBlocks =
    section.root === 'main'
      ? document.children
      : (document.roots?.[section.root] ?? []);
  const slice = rootBlocks.slice(section.startIndex, section.endIndex);
  const strippedBlocks = slice.map((block) =>
    stripEphemeralGovernanceProps(block, options)
  );

  const childRoots: Record<string, unknown> = {};
  for (const cr of section.childRootNames) {
    const crNodes = document.roots?.[cr];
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
      const rNodes = document.roots[rk];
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

export function normalizeCodeownerToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return '';

  return trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
}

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
      if (isIdSelector && !tok.startsWith('@')) {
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

    for (const rec of sectionApprovals) {
      if (rec.status === 'dismissed' || dismissedIds.has(rec.approvalId)) {
        dismissedApprovals.push(rec);
        continue;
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

      if (editorsForSection.has(rec.approver)) {
        continue;
      }

      const recordPrincipalResolver = (actor: string): readonly string[] => {
        const out = new Set<string>();
        if (input.resolveActorPrincipals) {
          for (const p of input.resolveActorPrincipals(actor)) out.add(p);
        }
        if (actor === rec.approver && rec.approverPrincipals) {
          for (const p of rec.approverPrincipals) out.add(p);
        }

        return [...out];
      };
      const matchedOwners = actorMatchesOwners(
        rec.approver,
        resolved.owners,
        recordPrincipalResolver
      );
      if (matchedOwners.length === 0) {
        staleApprovals.push(rec);
        continue;
      }

      activeApprovals.push(rec);
      activeApproverSet.add(rec.approver);
      for (const owner of matchedOwners) {
        matchedOwnerSlots.add(owner);
      }
    }

    const effectiveApproverCount = allowSingleActorMultiRole
      ? matchedOwnerSlots.size
      : Math.min(activeApproverSet.size, matchedOwnerSlots.size);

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
      : (document.roots?.[section.root] ?? []);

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
    const crNodes = document.roots?.[cr];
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
