import {
  SYNCED_BLOCK_TYPE,
  SYNCED_COMPONENT_STATE_TYPE,
  type SyncedDocumentLike,
  clampInt,
  isPlainObject,
  unwrapDocumentTarget,
} from './synced-block-01';
import {
  type FindUnlinkedMentionsOptions,
  type RenderSyncedMarkdownOptions,
  type RenderSyncedMarkdownResult,
  type SemanticMentionScore,
  type UnlinkedMentionCandidate,
  type UnlinkedMentionDocument,
  type UnlinkedMentionTarget,
  flattenSyncedDocument,
  isValidSyncedTransclusionScope,
  serializeInlineMarkdown,
} from './synced-block-03';

const serializeBlockMarkdown = (node: Record<string, unknown>): string => {
  const type = typeof node.type === 'string' ? node.type : 'paragraph';
  const children = Array.isArray(node.children) ? node.children : [];

  if (type === 'heading' && typeof node.level === 'number') {
    const level = clampInt(node.level, 1, 6);
    return `${'#'.repeat(level)} ${serializeInlineMarkdown(children)}`;
  }
  if (/^h[1-6]$/.test(type)) {
    const level = Number(type.slice(1));
    return `${'#'.repeat(level)} ${serializeInlineMarkdown(children)}`;
  }
  if (type === 'blockquote') {
    const text = serializeInlineMarkdown(children);
    return text
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
  }
  if (type === 'code_block' || type === 'codeBlock') {
    const lang = typeof node.lang === 'string' ? node.lang : '';
    const body = children
      .map((line) =>
        isPlainObject(line) && Array.isArray(line.children)
          ? serializeInlineMarkdown(line.children)
          : isPlainObject(line) && typeof line.text === 'string'
            ? line.text
            : ''
      )
      .join('\n');
    return `\`\`\`${lang}\n${body}\n\`\`\``;
  }
  return serializeInlineMarkdown(children);
};

/** Evaluates render synced document markdown in the workspace synced block graph, projection, and voting engine. */
export function renderSyncedDocumentMarkdown(
  document: SyncedDocumentLike,
  resolveRoot: (syncedId: string) => readonly unknown[] | null | undefined,
  options?: RenderSyncedMarkdownOptions
): RenderSyncedMarkdownResult {
  const flat = flattenSyncedDocument(document, resolveRoot, options);
  const lines: string[] = [];

  if (options?.includeAttribution) {
    for (const raw of document.children) {
      if (!isPlainObject(raw) || raw.type !== SYNCED_BLOCK_TYPE) continue;
      const docUrl = typeof raw.docUrl === 'string' ? raw.docUrl : undefined;
      const scope = isValidSyncedTransclusionScope(raw.transclusionScope)
        ? raw.transclusionScope
        : undefined;
      if (docUrl) {
        lines.push(
          `<!-- transclusion: ${docUrl}${scope ? ` scope=${scope}` : ''} -->`
        );
      }
    }
  }

  for (const block of flat.children) {
    const serialized = serializeBlockMarkdown(block).trimEnd();
    if (serialized.length > 0) {
      lines.push(serialized);
    }
  }

  return {
    cyclesDetected: flat.cyclesDetected,
    depthExceeded: flat.depthExceeded,
    expandedCount: flat.expandedCount,
    markdown: lines.join('\n\n'),
    unavailableIds: flat.unavailableIds,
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
    if (!isPlainObject(node)) continue;
    const type = typeof node.type === 'string' ? node.type : '';
    if (skipTypes.has(type)) continue;
    if (!Array.isArray(node.children)) continue;

    const currentPath = [...parentPath, i];
    const hasBlockChildren = node.children.some(
      (child) =>
        isPlainObject(child) &&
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
        if (!isPlainObject(child)) continue;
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
