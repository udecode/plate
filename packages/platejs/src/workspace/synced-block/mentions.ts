import { isPrototypeKey } from '../values';
import { clampInt } from './fields';
import { type SyncedDocumentLike, unwrapDocumentTarget } from './graph';
import {
  DEFAULT_SKIP_MENTION_TYPES,
  type ExtractedMentionBlock,
  collectMentionBlocksFromNodes,
  extractSnippet,
  findBestSemanticWindow,
  findPhraseOccurrences,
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

const DOC_URL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Evaluates is valid synced transclusion scope in the workspace synced block graph, projection, and voting engine. */
export function isValidSyncedTransclusionScope(
  value: unknown
): value is SyncedTransclusionScope {
  return value === 'block' || value === 'section' || value === 'document';
}

/** Evaluates parse synced doc url in the workspace synced block graph, projection, and voting engine. */
export function parseSyncedDocUrl(raw: string): ParsedSyncedDocUrl | null {
  if (typeof raw !== 'string' || !raw.startsWith('doc://')) return null;
  const remainder = raw.slice('doc://'.length);
  if (remainder.length === 0) return null;

  let head = remainder;
  let blockId: string | undefined;
  const hashIndex = head.indexOf('#');
  if (hashIndex !== -1) {
    const rawHash = head.slice(hashIndex + 1);
    head = head.slice(0, hashIndex);
    if (rawHash.length === 0) return null;
    try {
      blockId = decodeURIComponent(rawHash);
    } catch {
      return null;
    }
    if (blockId.length === 0 || blockId.length > 160) return null;
  }

  let root: string | undefined;
  const queryIndex = head.indexOf('?');
  if (queryIndex !== -1) {
    const rawQuery = head.slice(queryIndex + 1);
    head = head.slice(0, queryIndex);
    const params = new URLSearchParams(rawQuery);
    const rootParam = params.get('root');
    if (rootParam !== null) {
      if (rootParam.length === 0 || rootParam.length > 160) return null;
      root = rootParam;
    }
  }

  let docId: string;
  try {
    docId = decodeURIComponent(head);
  } catch {
    return null;
  }
  if (!DOC_URL_ID_RE.test(docId) || isPrototypeKey(docId)) return null;

  return {
    ...(blockId !== undefined ? { blockId } : {}),
    docId,
    ...(root !== undefined ? { root } : {}),
  };
}

const makeCandidate = (
  doc: UnlinkedMentionDocument,
  block: ExtractedMentionBlock,
  target: UnlinkedMentionTarget,
  hit: Readonly<{
    confidence: number;
    end: number;
    matchKind: UnlinkedMentionMatchKind;
    matchedText: string;
    reason: string;
    start: number;
  }>
): UnlinkedMentionCandidate => ({
  ...(block.blockId !== undefined ? { blockId: block.blockId } : {}),
  blockPath: block.blockPath,
  confidence: hit.confidence,
  endOffset: hit.end,
  id: `${doc.documentId}:${block.rootKey ?? 'main'}:${block.blockPath.join('.')}:${hit.start}:${target.docId}`,
  matchKind: hit.matchKind,
  matchedText: hit.matchedText,
  reason: hit.reason,
  ...(block.rootKey !== undefined ? { rootKey: block.rootKey } : {}),
  snippet: extractSnippet(block.fullText, hit.start, hit.end),
  sourceDocId: doc.documentId,
  sourceTitle: doc.title,
  startOffset: hit.start,
  targetDocId: target.docId,
  targetTitle: target.title,
});

const compareCandidates = (
  a: UnlinkedMentionCandidate,
  b: UnlinkedMentionCandidate
): number =>
  b.confidence - a.confidence ||
  a.sourceDocId.localeCompare(b.sourceDocId) ||
  a.targetDocId.localeCompare(b.targetDocId) ||
  a.startOffset - b.startOffset;

/** Evaluates find workspace unlinked mentions in the workspace synced block graph, projection, and voting engine. */
export function findWorkspaceUnlinkedMentions(
  documents: readonly UnlinkedMentionDocument[],
  targets: readonly UnlinkedMentionTarget[],
  options?: FindUnlinkedMentionsOptions
): readonly UnlinkedMentionCandidate[] {
  const includeSemantic = options?.includeSemantic ?? true;
  const minSemanticScore = options?.minSemanticScore ?? 0.56;
  const maxPerTarget = clampInt(options?.maxPerTarget ?? 12, 1, 200);
  const maxResults = clampInt(options?.maxResults ?? 64, 1, 500);
  const skipTypes = new Set<string>([
    ...DEFAULT_SKIP_MENTION_TYPES,
    ...(options?.skipTypes ?? []),
  ]);

  const scopedTargets = targets.filter((target) => {
    if (target.title.trim().length < 2) return false;
    if (options?.tenantId !== undefined) {
      return target.tenantId === options.tenantId;
    }
    return true;
  });
  if (scopedTargets.length === 0) return [];

  const targetProfiles = scopedTargets.map((target) => {
    const titleTokens = tokenizeWithSpans(target.title);
    const aliasTokens = (target.aliases ?? []).flatMap((a) =>
      tokenizeWithSpans(a)
    );
    const keywordTokens = (target.keywords ?? []).flatMap((k) =>
      tokenizeWithSpans(k)
    );
    const summaryTokens = target.summary
      ? tokenizeWithSpans(target.summary)
      : [];
    const stems = new Set<string>([
      ...titleTokens.map((t) => t.stem),
      ...aliasTokens.map((t) => t.stem),
      ...keywordTokens.map((t) => t.stem),
      ...summaryTokens.map((t) => t.stem),
    ]);
    const keywordStems = new Set<string>(keywordTokens.map((t) => t.stem));
    return { keywordStems, stems, target };
  });

  const stemDocFreq = new Map<string, number>();
  for (const profile of targetProfiles) {
    for (const stem of profile.stems) {
      stemDocFreq.set(stem, (stemDocFreq.get(stem) ?? 0) + 1);
    }
  }
  const totalTargets = targetProfiles.length;
  const stemIdf = (stem: string): number => {
    const df = stemDocFreq.get(stem) ?? 1;
    return Math.log((totalTargets + 1) / (df + 0.5)) + 1;
  };

  const candidates: UnlinkedMentionCandidate[] = [];
  const perTargetCount = new Map<string, number>();

  for (const doc of documents) {
    if (options?.tenantId !== undefined && doc.tenantId !== options.tenantId) {
      continue;
    }
    const unwrapped = unwrapDocumentTarget(doc.document);
    if (!unwrapped) continue;

    const blocks: ExtractedMentionBlock[] = [];
    if (unwrapped.children) {
      collectMentionBlocksFromNodes(
        unwrapped.children,
        skipTypes,
        undefined,
        [],
        blocks
      );
    }
    if (unwrapped.roots) {
      for (const [rootKey, rootNodes] of Object.entries(unwrapped.roots)) {
        if (!Array.isArray(rootNodes)) continue;
        collectMentionBlocksFromNodes(
          rootNodes,
          skipTypes,
          rootKey,
          [],
          blocks
        );
      }
    }

    for (const block of blocks) {
      const blockMatches: UnlinkedMentionCandidate[] = [];

      for (const profile of targetProfiles) {
        const { keywordStems, stems, target } = profile;
        if (target.docId === doc.documentId) continue;
        if (
          options?.tenantId === undefined &&
          (doc.tenantId !== undefined || target.tenantId !== undefined) &&
          doc.tenantId !== target.tenantId
        ) {
          continue;
        }

        let matchedBlockForTarget = false;

        for (const segment of block.plainSegments) {
          for (const hit of findPhraseOccurrences(segment, target.title)) {
            matchedBlockForTarget = true;
            blockMatches.push(
              makeCandidate(doc, block, target, {
                confidence: 0.98,
                end: hit.end,
                matchKind: 'exact',
                matchedText: hit.matchedText,
                reason: `Exact title match for "${target.title}"`,
                start: hit.start,
              })
            );
          }

          for (const alias of target.aliases ?? []) {
            for (const hit of findPhraseOccurrences(segment, alias)) {
              matchedBlockForTarget = true;
              blockMatches.push(
                makeCandidate(doc, block, target, {
                  confidence: 0.9,
                  end: hit.end,
                  matchKind: 'alias',
                  matchedText: hit.matchedText,
                  reason: `Matches alias "${alias}" of "${target.title}"`,
                  start: hit.start,
                })
              );
            }
          }

          if (!includeSemantic || matchedBlockForTarget || stems.size === 0) {
            continue;
          }

          const bestWindow = findBestSemanticWindow(
            segment,
            stems,
            keywordStems,
            stemIdf,
            minSemanticScore
          );
          if (bestWindow) {
            blockMatches.push(
              makeCandidate(doc, block, target, {
                confidence: bestWindow.score,
                end: bestWindow.end,
                matchKind: 'semantic',
                matchedText: bestWindow.matchedText,
                reason: `Semantic overlap with "${target.title}" (${bestWindow.matchedTerms.join(', ')})`,
                start: bestWindow.start,
              })
            );
          }
        }
      }

      blockMatches.sort(
        (a, b) =>
          b.confidence - a.confidence ||
          b.matchedText.length - a.matchedText.length ||
          a.startOffset - b.startOffset ||
          a.targetDocId.localeCompare(b.targetDocId)
      );

      const acceptedInBlock: UnlinkedMentionCandidate[] = [];
      for (const candidate of blockMatches) {
        const overlaps = acceptedInBlock.some(
          (kept) =>
            candidate.startOffset < kept.endOffset &&
            candidate.endOffset > kept.startOffset
        );
        if (overlaps) continue;
        const targetUsed = perTargetCount.get(candidate.targetDocId) ?? 0;
        if (targetUsed >= maxPerTarget) continue;
        perTargetCount.set(candidate.targetDocId, targetUsed + 1);
        acceptedInBlock.push(candidate);
        candidates.push(candidate);
      }
    }
  }

  candidates.sort(compareCandidates);

  return candidates.slice(0, maxResults);
}

/** Evaluates rank unlinked mention candidates in the workspace synced block graph, projection, and voting engine. */
export function rankUnlinkedMentionCandidates(
  candidates: readonly UnlinkedMentionCandidate[],
  scores: readonly SemanticMentionScore[]
): readonly UnlinkedMentionCandidate[] {
  if (scores.length === 0) return candidates;
  const byId = new Map<string, SemanticMentionScore>();
  for (const entry of scores) {
    if (
      typeof entry.candidateId === 'string' &&
      typeof entry.score === 'number' &&
      Number.isFinite(entry.score)
    ) {
      byId.set(entry.candidateId, entry);
    }
  }
  if (byId.size === 0) return candidates;

  return candidates
    .map((candidate) => {
      const override = byId.get(candidate.id);
      if (!override) return candidate;
      const clamped = Math.max(0, Math.min(1, override.score));
      const nextConfidence =
        candidate.matchKind === 'exact'
          ? Math.max(0.92, Math.round(clamped * 100) / 100)
          : candidate.matchKind === 'alias'
            ? Math.max(0.84, Math.round(clamped * 100) / 100)
            : Math.round(clamped * 100) / 100;
      return {
        ...candidate,
        confidence: nextConfidence,
        ...(override.reason && override.reason.trim().length > 0
          ? { reason: override.reason.trim() }
          : {}),
      };
    })
    .sort(compareCandidates);
}
