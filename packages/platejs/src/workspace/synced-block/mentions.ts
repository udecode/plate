import { isRecord, isPrototypeKey } from '../values';
import { clampInt } from './fields';
import {
  SYNCED_COMPONENT_STATE_TYPE,
  type SyncedDocumentLike,
  unwrapDocumentTarget,
} from './graph';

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

const MENTION_STOPWORDS = new Set([
  'a',
  'about',
  'after',
  'all',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'before',
  'but',
  'by',
  'can',
  'did',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'how',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'must',
  'no',
  'not',
  'of',
  'on',
  'once',
  'or',
  'our',
  'over',
  'per',
  'so',
  'that',
  'the',
  'their',
  'this',
  'to',
  'under',
  'via',
  'was',
  'we',
  'were',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'you',
  'your',
]);

const DEFAULT_SKIP_MENTION_TYPES = new Set([
  'code_block',
  'codeBlock',
  SYNCED_COMPONENT_STATE_TYPE,
]);

const LINK_CONTAINER_TYPES = new Set(['a', 'link', 'mention', 'reference']);

const isWordChar = (ch: string | undefined): boolean =>
  ch !== undefined && /[A-Za-z0-9_]/.test(ch);

const stemMentionToken = (raw: string): string => {
  let token = raw.toLowerCase();
  if (token.endsWith("'s")) token = token.slice(0, -2);
  if (token.length >= 6 && token.endsWith('ies')) {
    token = `${token.slice(0, -3)}y`;
  } else if (token.length >= 6 && token.endsWith('ing')) {
    token = token.slice(0, -3);
  } else if (token.length >= 5 && token.endsWith('ed')) {
    token = token.slice(0, -2);
  } else if (token.length >= 5 && token.endsWith('es')) {
    token = token.slice(0, -2);
  } else if (
    token.length >= 4 &&
    token.endsWith('s') &&
    !token.endsWith('ss')
  ) {
    token = token.slice(0, -1);
  }
  return token;
};

type TokenSpan = Readonly<{
  end: number;
  raw: string;
  start: number;
  stem: string;
}>;

const tokenizeWithSpans = (text: string): TokenSpan[] => {
  const out: TokenSpan[] = [];
  const re = /[A-Za-z0-9][A-Za-z0-9'-]*/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const raw = match[0];
    const lower = raw.toLowerCase();
    if (lower.length < 2 || MENTION_STOPWORDS.has(lower)) continue;
    const stem = stemMentionToken(lower);
    if (stem.length < 2 || MENTION_STOPWORDS.has(stem)) continue;
    out.push({
      end: match.index + raw.length,
      raw,
      start: match.index,
      stem,
    });
  }
  return out;
};

type PlainSegment = Readonly<{
  end: number;
  start: number;
  text: string;
}>;

type ExtractedMentionBlock = Readonly<{
  blockId?: string;
  blockPath: readonly number[];
  fullText: string;
  plainSegments: readonly PlainSegment[];
  rootKey?: string;
}>;

const collectMentionBlocksFromNodes = (
  nodes: readonly unknown[],
  skipTypes: ReadonlySet<string>,
  rootKey: string | undefined,
  parentPath: readonly number[],
  out: ExtractedMentionBlock[]
): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isRecord(node)) continue;
    const type = typeof node.type === 'string' ? node.type : '';
    if (skipTypes.has(type)) continue;
    if (!Array.isArray(node.children)) continue;

    const currentPath = [...parentPath, i];
    const hasBlockChildren = node.children.some(
      (child) =>
        isRecord(child) &&
        typeof child.type === 'string' &&
        !LINK_CONTAINER_TYPES.has(child.type) &&
        Array.isArray(child.children)
    );

    if (hasBlockChildren) {
      collectMentionBlocksFromNodes(
        node.children,
        skipTypes,
        rootKey,
        currentPath,
        out
      );
      continue;
    }

    const segments: PlainSegment[] = [];
    let fullText = '';

    const walkInlines = (inlines: readonly unknown[], insideLink: boolean) => {
      for (const child of inlines) {
        if (!isRecord(child)) continue;
        if (typeof child.text === 'string') {
          const start = fullText.length;
          fullText += child.text;
          const end = fullText.length;
          const isLinkedLeaf =
            insideLink ||
            (typeof child.url === 'string' && child.url.length > 0);
          if (!isLinkedLeaf && child.text.length > 0) {
            const prev = segments.at(-1);
            if (prev && prev.end === start) {
              segments[segments.length - 1] = {
                end,
                start: prev.start,
                text: prev.text + child.text,
              };
            } else {
              segments.push({ end, start, text: child.text });
            }
          }
          continue;
        }
        const childType = typeof child.type === 'string' ? child.type : '';
        if (Array.isArray(child.children)) {
          walkInlines(
            child.children,
            insideLink ||
              LINK_CONTAINER_TYPES.has(childType) ||
              (typeof child.url === 'string' && child.url.length > 0)
          );
        }
      }
    };

    walkInlines(node.children, false);
    if (segments.length > 0 && fullText.trim().length > 0) {
      out.push({
        ...(typeof node.id === 'string' && node.id.length > 0
          ? { blockId: node.id }
          : {}),
        blockPath: currentPath,
        fullText,
        plainSegments: segments,
        ...(rootKey !== undefined ? { rootKey } : {}),
      });
    }
  }
};

const extractSnippet = (text: string, start: number, end: number): string => {
  const pad = 42;
  const from = Math.max(0, start - pad);
  const to = Math.min(text.length, end + pad);
  const prefix = from > 0 ? '...' : '';
  const suffix = to < text.length ? '...' : '';
  return `${prefix}${text.slice(from, to).trim()}${suffix}`;
};

const findPhraseOccurrences = (
  segment: PlainSegment,
  phrase: string
): Array<{ end: number; matchedText: string; start: number }> => {
  const needle = phrase.trim();
  if (needle.length < 3) return [];
  const lowerHay = segment.text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const hits: Array<{ end: number; matchedText: string; start: number }> = [];
  let cursor = 0;

  while (cursor <= lowerHay.length - lowerNeedle.length) {
    const idx = lowerHay.indexOf(lowerNeedle, cursor);
    if (idx === -1) break;
    const before = idx > 0 ? segment.text[idx - 1] : undefined;
    const after =
      idx + lowerNeedle.length < segment.text.length
        ? segment.text[idx + lowerNeedle.length]
        : undefined;
    if (!isWordChar(before) && !isWordChar(after)) {
      hits.push({
        end: segment.start + idx + lowerNeedle.length,
        matchedText: segment.text.slice(idx, idx + lowerNeedle.length),
        start: segment.start + idx,
      });
    }
    cursor = idx + lowerNeedle.length;
  }
  return hits;
};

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
            blockMatches.push({
              ...(block.blockId !== undefined
                ? { blockId: block.blockId }
                : {}),
              blockPath: block.blockPath,
              confidence: 0.98,
              endOffset: hit.end,
              id: `${doc.documentId}:${block.rootKey ?? 'main'}:${block.blockPath.join('.')}:${hit.start}:${target.docId}`,
              matchKind: 'exact',
              matchedText: hit.matchedText,
              reason: `Exact title match for "${target.title}"`,
              ...(block.rootKey !== undefined
                ? { rootKey: block.rootKey }
                : {}),
              snippet: extractSnippet(block.fullText, hit.start, hit.end),
              sourceDocId: doc.documentId,
              sourceTitle: doc.title,
              startOffset: hit.start,
              targetDocId: target.docId,
              targetTitle: target.title,
            });
          }

          for (const alias of target.aliases ?? []) {
            for (const hit of findPhraseOccurrences(segment, alias)) {
              matchedBlockForTarget = true;
              blockMatches.push({
                ...(block.blockId !== undefined
                  ? { blockId: block.blockId }
                  : {}),
                blockPath: block.blockPath,
                confidence: 0.9,
                endOffset: hit.end,
                id: `${doc.documentId}:${block.rootKey ?? 'main'}:${block.blockPath.join('.')}:${hit.start}:${target.docId}`,
                matchKind: 'alias',
                matchedText: hit.matchedText,
                reason: `Matches alias "${alias}" of "${target.title}"`,
                ...(block.rootKey !== undefined
                  ? { rootKey: block.rootKey }
                  : {}),
                snippet: extractSnippet(block.fullText, hit.start, hit.end),
                sourceDocId: doc.documentId,
                sourceTitle: doc.title,
                startOffset: hit.start,
                targetDocId: target.docId,
                targetTitle: target.title,
              });
            }
          }

          if (!includeSemantic || matchedBlockForTarget || stems.size === 0) {
            continue;
          }

          const tokens = tokenizeWithSpans(segment.text);
          if (tokens.length === 0) continue;

          let bestWindow:
            | {
                end: number;
                matchedTerms: string[];
                score: number;
                start: number;
              }
            | undefined;

          for (let i = 0; i < tokens.length; i += 1) {
            const first = tokens[i];
            if (!first || !stems.has(first.stem)) continue;

            const windowEndIdx = Math.min(tokens.length - 1, i + 7);
            const matchedStems = new Set<string>([first.stem]);
            const matchedRaw: string[] = [first.raw.toLowerCase()];
            let lastMatchedIdx = i;
            let weightedSum = stemIdf(first.stem);
            let keywordHits = keywordStems.has(first.stem) ? 1 : 0;

            for (let j = i + 1; j <= windowEndIdx; j += 1) {
              const tok = tokens[j];
              if (!tok || !stems.has(tok.stem)) continue;
              if (!matchedStems.has(tok.stem)) {
                matchedStems.add(tok.stem);
                matchedRaw.push(tok.raw.toLowerCase());
                weightedSum += stemIdf(tok.stem);
                if (keywordStems.has(tok.stem)) keywordHits += 1;
              }
              lastMatchedIdx = j;
            }

            if (matchedStems.size < 2 && keywordHits === 0) continue;
            if (matchedStems.size < 2 && first.raw.length < 6) continue;

            const spanTokens = lastMatchedIdx - i + 1;
            const density = matchedStems.size / Math.max(1, spanTokens);
            const coverage = matchedStems.size / Math.min(4, stems.size);
            const idfBoost = Math.min(1, weightedSum / 3.2);
            const rawScore =
              0.42 +
              0.24 * Math.min(1, coverage) +
              0.14 * density +
              0.06 * idfBoost;
            const score = Math.round(Math.min(0.86, rawScore) * 100) / 100;

            if (
              score >= minSemanticScore &&
              (!bestWindow || score > bestWindow.score)
            ) {
              const lastTok = tokens[lastMatchedIdx] ?? first;
              bestWindow = {
                end: segment.start + lastTok.end,
                matchedTerms: matchedRaw.slice(0, 3),
                score,
                start: segment.start + first.start,
              };
            }
          }

          if (bestWindow) {
            const localStart = bestWindow.start - segment.start;
            const localEnd = bestWindow.end - segment.start;
            const matchedText = segment.text.slice(localStart, localEnd).trim();
            if (matchedText.length >= 3) {
              blockMatches.push({
                ...(block.blockId !== undefined
                  ? { blockId: block.blockId }
                  : {}),
                blockPath: block.blockPath,
                confidence: bestWindow.score,
                endOffset: bestWindow.end,
                id: `${doc.documentId}:${block.rootKey ?? 'main'}:${block.blockPath.join('.')}:${bestWindow.start}:${target.docId}`,
                matchKind: 'semantic',
                matchedText,
                reason: `Semantic overlap with "${target.title}" (${bestWindow.matchedTerms.join(', ')})`,
                ...(block.rootKey !== undefined
                  ? { rootKey: block.rootKey }
                  : {}),
                snippet: extractSnippet(
                  block.fullText,
                  bestWindow.start,
                  bestWindow.end
                ),
                sourceDocId: doc.documentId,
                sourceTitle: doc.title,
                startOffset: bestWindow.start,
                targetDocId: target.docId,
                targetTitle: target.title,
              });
            }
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

  candidates.sort(
    (a, b) =>
      b.confidence - a.confidence ||
      a.sourceDocId.localeCompare(b.sourceDocId) ||
      a.targetDocId.localeCompare(b.targetDocId) ||
      a.startOffset - b.startOffset
  );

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
    .sort(
      (a, b) =>
        b.confidence - a.confidence ||
        a.sourceDocId.localeCompare(b.sourceDocId) ||
        a.targetDocId.localeCompare(b.targetDocId) ||
        a.startOffset - b.startOffset
    );
}
