import { clampInt, compact } from './fields';
import {
  type SyncedDocumentLike,
  isValidSyncedId,
  unwrapDocumentTarget,
} from './graph';
import {
  DEFAULT_SKIP_MENTION_TYPES,
  type ExtractedMentionBlock,
  type TextMatch,
  extractSnippet,
  findBestSemanticWindow,
  findPhraseOccurrences,
  readMentionBlocks,
  tokenizeWithSpans,
} from './mentions-tokenize';

/** Allowed synced transclusion scope values ('block' | 'document' | 'section') in the workspace synced block graph, projection, and voting engine. */
export type SyncedTransclusionScope = 'block' | 'document' | 'section';

/** Allowed synced transclusion role values ('embed' | 'source') in the workspace synced block graph, projection, and voting engine. */
export type SyncedTransclusionRole = 'embed' | 'source';

/** Structured parsed synced doc url contract in the workspace synced block graph, projection, and voting engine. */
export type ParsedSyncedDocUrl = Readonly<{
  blockId?: string;
  docId: string;
  root?: string;
}>;

/** Allowed unlinked mention match kind values ('alias' | 'exact' | 'semantic') in the workspace synced block graph, projection, and voting engine. */
export type UnlinkedMentionMatchKind = 'alias' | 'exact' | 'semantic';

/** Structured unlinked mention target contract in the workspace synced block graph, projection, and voting engine. */
export type UnlinkedMentionTarget = Readonly<{
  aliases?: readonly string[];
  docId: string;
  keywords?: readonly string[];
  summary?: string;
  tenantId?: string;
  title: string;
}>;

/** Structured unlinked mention document contract in the workspace synced block graph, projection, and voting engine. */
export type UnlinkedMentionDocument = Readonly<{
  document: SyncedDocumentLike | readonly unknown[];
  documentId: string;
  tenantId?: string;
  title: string;
}>;

/** Structured unlinked mention candidate contract in the workspace synced block graph, projection, and voting engine. */
export type UnlinkedMentionCandidate = Readonly<{
  blockId?: string;
  blockPath: readonly number[];
  confidence: number;
  endOffset: number;
  id: string;
  matchKind: UnlinkedMentionMatchKind;
  matchedText: string;
  reason: string;
  rootKey?: string;
  snippet: string;
  sourceDocId: string;
  sourceTitle: string;
  startOffset: number;
  targetDocId: string;
  targetTitle: string;
}>;

/** Structured find unlinked mentions options contract in the workspace synced block graph, projection, and voting engine. */
export type FindUnlinkedMentionsOptions = Readonly<{
  includeSemantic?: boolean;
  maxPerTarget?: number;
  maxResults?: number;
  minSemanticScore?: number;
  skipTypes?: readonly string[];
  tenantId?: string;
}>;

/** Structured semantic mention score contract in the workspace synced block graph, projection, and voting engine. */
export type SemanticMentionScore = Readonly<{
  candidateId: string;
  reason?: string;
  score: number;
}>;

const DOC_URL_RE = /^doc:\/\/([^#?]*)(?:\?([^#]*))?(?:#(.*))?$/s;

/** Evaluates is valid synced transclusion scope in the workspace synced block graph, projection, and voting engine. */
export function isValidSyncedTransclusionScope(
  value: unknown
): value is SyncedTransclusionScope {
  return value === 'block' || value === 'section' || value === 'document';
}

const isOptionalName = (name: string | undefined): boolean =>
  name === undefined || (name.length > 0 && name.length <= 160);

/** Evaluates parse synced doc url in the workspace synced block graph, projection, and voting engine. */
export function parseSyncedDocUrl(raw: string): ParsedSyncedDocUrl | null {
  const match = typeof raw === 'string' ? DOC_URL_RE.exec(raw) : null;
  if (!match) return null;
  const [, rawId, query, rawBlockId] = match;
  const root = new URLSearchParams(query).get('root') ?? undefined;
  try {
    const docId = decodeURIComponent(rawId);
    const blockId = rawBlockId && decodeURIComponent(rawBlockId);
    const isValid =
      isValidSyncedId(docId) && isOptionalName(blockId) && isOptionalName(root);
    return isValid ? compact({ blockId, docId, root }) : null;
  } catch {
    return null;
  }
}

const compareCandidates = (
  a: UnlinkedMentionCandidate,
  b: UnlinkedMentionCandidate
): number =>
  b.confidence - a.confidence ||
  a.sourceDocId.localeCompare(b.sourceDocId) ||
  a.targetDocId.localeCompare(b.targetDocId) ||
  a.startOffset - b.startOffset;

const toCandidate = (
  { documentId, title }: UnlinkedMentionDocument,
  { blockId, blockPath, fullText, rootKey }: ExtractedMentionBlock,
  target: UnlinkedMentionTarget,
  { end, matchedText, start }: TextMatch,
  match: Pick<UnlinkedMentionCandidate, 'confidence' | 'matchKind' | 'reason'>
): UnlinkedMentionCandidate =>
  compact({
    blockId,
    blockPath,
    confidence: match.confidence,
    endOffset: end,
    id: `${documentId}:${rootKey ?? 'main'}:${blockPath.join('.')}:${start}:${target.docId}`,
    matchKind: match.matchKind,
    matchedText,
    reason: match.reason,
    rootKey,
    snippet: extractSnippet(fullText, start, end),
    sourceDocId: documentId,
    sourceTitle: title,
    startOffset: start,
    targetDocId: target.docId,
    targetTitle: target.title,
  });

const stemsOf = (texts: readonly string[] | undefined): string[] =>
  (texts ?? []).flatMap((text) =>
    tokenizeWithSpans(text).map(({ stem }) => stem)
  );

const readTargetProfile = (target: UnlinkedMentionTarget) => {
  const { aliases, keywords, summary, title } = target;
  const keywordStems = new Set(stemsOf(keywords));
  return {
    keywordStems,
    names: [
      {
        confidence: 0.98,
        matchKind: 'exact' as const,
        name: title,
        reason: `Exact title match for "${title}"`,
      },
      ...(aliases ?? []).map((name) => ({
        confidence: 0.9,
        matchKind: 'alias' as const,
        name,
        reason: `Matches alias "${name}" of "${title}"`,
      })),
    ],
    stems: new Set([
      ...stemsOf([title, summary ?? '']),
      ...stemsOf(aliases),
      ...keywordStems,
    ]),
    target,
  };
};

/** Evaluates find workspace unlinked mentions in the workspace synced block graph, projection, and voting engine. */
export function findWorkspaceUnlinkedMentions(
  documents: readonly UnlinkedMentionDocument[],
  targets: readonly UnlinkedMentionTarget[],
  options: FindUnlinkedMentionsOptions = {}
): readonly UnlinkedMentionCandidate[] {
  const { tenantId } = options;
  const minSemanticScore = options.minSemanticScore ?? 0.56;
  const maxPerTarget = clampInt(options.maxPerTarget ?? 12, 1, 200);
  const maxResults = clampInt(options.maxResults ?? 64, 1, 500);
  const skipTypes = new Set([
    ...DEFAULT_SKIP_MENTION_TYPES,
    ...(options.skipTypes ?? []),
  ]);
  const isInScope = (item: Readonly<{ tenantId?: string }>) =>
    tenantId === undefined || item.tenantId === tenantId;
  const profiles = targets
    .filter((target) => target.title.trim().length >= 2 && isInScope(target))
    .map(readTargetProfile);
  const frequencies = new Map<string, number>();
  for (const stem of profiles.flatMap(({ stems }) => [...stems])) {
    frequencies.set(stem, (frequencies.get(stem) ?? 0) + 1);
  }
  /** A word that few targets have says more about them. */
  const stemWeights = new Map(
    [...frequencies].map(([stem, count]) => [
      stem,
      Math.log((profiles.length + 1) / (count + 0.5)) + 1,
    ])
  );

  const findInBlock = (
    doc: UnlinkedMentionDocument,
    block: ExtractedMentionBlock
  ): UnlinkedMentionCandidate[] => {
    const isSemantic = options.includeSemantic !== false;
    const tokens = block.plainSegments.map(({ text }) =>
      isSemantic ? tokenizeWithSpans(text) : []
    );
    return profiles.flatMap(({ keywordStems, names, stems, target }) => {
      // Without a `tenantId` in the options, a document still gets nothing from another tenant.
      if (target.docId === doc.documentId || target.tenantId !== doc.tenantId) {
        return [];
      }
      const found: UnlinkedMentionCandidate[] = [];
      for (const [index, segment] of block.plainSegments.entries()) {
        for (const { name, ...match } of names) {
          for (const hit of findPhraseOccurrences(segment, name)) {
            found.push(toCandidate(doc, block, target, hit, match));
          }
        }
        const isNamed = found.some(({ matchKind }) => matchKind !== 'semantic');
        if (isNamed) continue;
        const hit = findBestSemanticWindow(
          segment,
          tokens[index],
          stems,
          keywordStems,
          stemWeights,
          minSemanticScore
        );
        if (!hit) continue;
        const match = {
          confidence: hit.score,
          matchKind: 'semantic',
          reason: `Semantic overlap with "${target.title}" (${hit.matchedTerms.join(', ')})`,
        } as const;
        found.push(toCandidate(doc, block, target, hit, match));
      }
      return found;
    });
  };

  const candidates: UnlinkedMentionCandidate[] = [];
  const counts = new Map<string, number>();
  for (const doc of documents.filter(isInScope)) {
    const { children, roots } = unwrapDocumentTarget(doc.document) ?? {};
    const blocks = [
      ...readMentionBlocks(children ?? [], skipTypes),
      ...Object.entries(roots ?? {}).flatMap(([rootKey, nodes]) =>
        Array.isArray(nodes) ? readMentionBlocks(nodes, skipTypes, rootKey) : []
      ),
    ];
    for (const block of blocks) {
      const accepted: UnlinkedMentionCandidate[] = [];
      const found = findInBlock(doc, block).sort(
        (a, b) =>
          b.confidence - a.confidence ||
          b.matchedText.length - a.matchedText.length ||
          a.startOffset - b.startOffset ||
          a.targetDocId.localeCompare(b.targetDocId)
      );
      for (const candidate of found) {
        const { endOffset, startOffset, targetDocId } = candidate;
        const count = counts.get(targetDocId) ?? 0;
        const isTaken = accepted.some(
          (kept) => startOffset < kept.endOffset && endOffset > kept.startOffset
        );
        if (isTaken || count >= maxPerTarget) continue;
        counts.set(targetDocId, count + 1);
        accepted.push(candidate);
      }
      candidates.push(...accepted);
    }
  }
  return candidates.sort(compareCandidates).slice(0, maxResults);
}

const LOWEST_CONFIDENCE = { alias: 0.84, exact: 0.92, semantic: 0 };

/** Evaluates rank unlinked mention candidates in the workspace synced block graph, projection, and voting engine. */
export function rankUnlinkedMentionCandidates(
  candidates: readonly UnlinkedMentionCandidate[],
  scores: readonly SemanticMentionScore[]
): readonly UnlinkedMentionCandidate[] {
  const byId = new Map(
    scores
      .filter(({ score }) => Number.isFinite(score))
      .map((entry) => [entry.candidateId, entry])
  );
  if (byId.size === 0) return candidates;
  return candidates
    .map((candidate) => {
      const override = byId.get(candidate.id);
      if (!override) return candidate;
      const score = Math.max(0, Math.min(1, override.score));
      return {
        ...candidate,
        confidence: Math.max(
          LOWEST_CONFIDENCE[candidate.matchKind],
          Math.round(score * 100) / 100
        ),
        reason: override.reason?.trim() || candidate.reason,
      };
    })
    .sort(compareCandidates);
}
