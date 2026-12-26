import { type Descendant, isElementNode, sameValue } from '../../../core';
import type {
  MarkdownDiagnostic,
  MarkdownSpanSerializeResult,
  SerializeMarkdownPreservingSpansInput,
} from '../types';
import {
  BYTE_ORDER_MARK,
  getMarkdownFrontmatter,
  opensMarkdownFrontmatterFence,
  readMarkdownFrontmatter,
  writeMarkdownFrontmatter,
} from './markdownFrontmatter';
import {
  type AtomicSpanGroup,
  buildAtomicSpanGroups,
  canonicalListStructure,
  detectLineEnding,
  documentsSemanticallyEqual,
  getElementId,
  normalizeLineEnding,
  semanticBlockHash,
} from './markdownSpansHash';
import {
  type FreshSpanSerialization,
  resolveSpanSerializePolicies,
  serializeFreshInSession,
  withSpanCompilationSession,
} from './markdownSpansSession';

export {
  parseMarkdownWithSpans,
  serializeFreshMarkdownWithSpans,
} from './markdownSpansSession';

/**
 * Serializes `nextDoc` while preserving exact verbatim bytes from `baseText` for
 * untouched leading frontmatter, untouched atomic top-level span groups, and
 * protected inter-block trivia (reference definitions, footnotes, HTML comments).
 *
 * Runtime safety guarantee: every spliced output is re-parsed and semantically
 * compared against `nextDoc`. On any neighbor-interaction mismatch (lazy
 * continuation, footnote relabeling, deleted definition), falls back cleanly
 * to fresh serialization while keeping untouched frontmatter bytes verbatim.
 */
export const serializeMarkdownPreservingSpans = (
  input: SerializeMarkdownPreservingSpansInput
): MarkdownSpanSerializeResult => {
  const { baseDoc, baseSpans, baseText, nextDoc, options, parseOptions } =
    input;
  const { plugins, projection, reparsePolicy, schema, serializePolicy } =
    resolveSpanSerializePolicies(options, parseOptions);

  const lineEnding = detectLineEnding(baseText);
  const hasBom = baseText.startsWith(BYTE_ORDER_MARK);
  const baseFm = getMarkdownFrontmatter(baseDoc);
  const nextFm = getMarkdownFrontmatter(nextDoc);
  const baseFmRead = readMarkdownFrontmatter(baseText);
  const fmUnchanged = sameValue(baseFm, nextFm);
  const verbatimFrontmatter =
    fmUnchanged && baseFmRead !== null
      ? baseText.slice(0, baseFmRead.end)
      : null;

  const groups = buildAtomicSpanGroups(baseSpans, baseDoc, baseText);

  return withSpanCompilationSession({ plugins, schema }, (session) => {
    const serializeFresh = () =>
      serializeFreshInSession(
        session,
        nextDoc,
        serializePolicy,
        projection,
        reparsePolicy,
        verbatimFrontmatter,
        lineEnding,
        hasBom
      );

    if (groups.length === 0 || baseText.length === 0) {
      return serializeFresh().result;
    }

    const groupByFirstId = new Map<
      string,
      { group: AtomicSpanGroup; index: number }
    >();
    const groupIndexByBlockId = new Map<string, number>();

    for (let gi = 0; gi < groups.length; gi += 1) {
      const firstId = groups[gi].blockIds[0];

      if (firstId) {
        groupByFirstId.set(firstId, { group: groups[gi], index: gi });
      }
      for (const bid of groups[gi].blockIds) {
        groupIndexByBlockId.set(bid, gi);
      }
    }

    const nextChildren = nextDoc.children;
    const nextHashes = nextChildren.map(semanticBlockHash);
    const nextIds = nextChildren.map((node) => getElementId(node) ?? null);

    const serializeBodyNodes = (nodes: readonly Descendant[]) =>
      session.serializeDocument(
        { children: nodes },
        serializePolicy,
        projection
      );

    const blockMatchesEncodedHash = (
      node: Descendant,
      rawHash: string,
      expectedHash: string
    ): boolean => {
      if (rawHash === expectedHash) return true;
      const rendered = serializeBodyNodes([node]);

      if (!rendered.ok) return false;
      const reparsedSingle = session.parseWithSpans(
        rendered.data,
        reparsePolicy
      );

      return (
        reparsedSingle.ok &&
        reparsedSingle.document.children.length === 1 &&
        semanticBlockHash(reparsedSingle.document.children[0]) === expectedHash
      );
    };

    type OutputSegment =
      | Readonly<{
          endGroupIndex: number;
          groupIndex: number;
          kind: 'preserved';
          rawText: string;
          startGroupIndex: number;
        }>
      | {
          endGroupIndex: number | null;
          kind: 'rewritten';
          nodes: Descendant[];
          startGroupIndex: number | null;
        };

    const segments: OutputSegment[] = [];
    let ni = 0;
    let preservedSpanCount = 0;
    let rewrittenSpanCount = 0;
    let lastPreservedGroupIndex = -1;
    const usedGroupIndices = new Set<number>();

    while (ni < nextChildren.length) {
      const id = nextIds[ni];
      const match = id ? groupByFirstId.get(id) : undefined;

      if (
        match &&
        !usedGroupIndices.has(match.index) &&
        match.index > lastPreservedGroupIndex
      ) {
        const { group, index: gi } = match;
        let allMatch = ni + group.entries.length <= nextChildren.length;

        if (allMatch) {
          for (let k = 0; k < group.entries.length; k += 1) {
            const entry = group.entries[k];

            if (
              nextIds[ni + k] !== entry.blockId ||
              !blockMatchesEncodedHash(
                nextChildren[ni + k],
                nextHashes[ni + k],
                entry.encodedHash
              )
            ) {
              allMatch = false;
              break;
            }
          }
        }

        if (allMatch) {
          usedGroupIndices.add(gi);
          lastPreservedGroupIndex = gi;
          preservedSpanCount += group.entries.length;
          segments.push({
            endGroupIndex: gi,
            groupIndex: gi,
            kind: 'preserved',
            rawText: baseText.slice(
              group.groupStartOffset,
              group.groupEndOffset
            ),
            startGroupIndex: gi,
          });
          ni += group.entries.length;
          continue;
        }
      }

      const nodeOrigGroup = id ? (groupIndexByBlockId.get(id) ?? null) : null;
      const prevSeg = segments.at(-1);
      const prevLastNode =
        prevSeg?.kind === 'rewritten' ? prevSeg.nodes.at(-1) : undefined;
      const sameListRun =
        prevLastNode !== undefined &&
        isElementNode(prevLastNode) &&
        isElementNode(nextChildren[ni]) &&
        typeof (prevLastNode as Readonly<Record<string, unknown>>).listId ===
          'string' &&
        (prevLastNode as Readonly<Record<string, unknown>>).listId ===
          (nextChildren[ni] as Readonly<Record<string, unknown>>).listId;
      const hasInterveningGap =
        prevSeg?.kind === 'rewritten' &&
        prevSeg.endGroupIndex !== null &&
        nodeOrigGroup !== null &&
        nodeOrigGroup > prevSeg.endGroupIndex;

      if (
        prevSeg &&
        prevSeg.kind === 'rewritten' &&
        (sameListRun || !hasInterveningGap)
      ) {
        prevSeg.nodes.push(nextChildren[ni]);
        if (nodeOrigGroup !== null) prevSeg.endGroupIndex = nodeOrigGroup;
        if (prevSeg.startGroupIndex === null) {
          prevSeg.startGroupIndex = nodeOrigGroup;
        }
      } else {
        segments.push({
          endGroupIndex: nodeOrigGroup,
          kind: 'rewritten',
          nodes: [nextChildren[ni]],
          startGroupIndex: nodeOrigGroup,
        });
      }
      rewrittenSpanCount += 1;
      ni += 1;
    }

    const bodyStart = baseFmRead ? baseFmRead.end : hasBom ? 1 : 0;
    const leadingTriviaRaw = baseText.slice(
      bodyStart,
      groups[0].groupStartOffset
    );
    const lastGroup = groups.at(-1);
    const trailingTriviaRaw = lastGroup
      ? baseText.slice(lastGroup.groupEndOffset)
      : '';

    const parts: string[] = [];
    const blankSep = `${lineEnding}${lineEnding}`;
    const emittedGapIndices = new Set<number>();

    if (leadingTriviaRaw.trim().length > 0) {
      parts.push(leadingTriviaRaw.trimEnd());
    }

    const emitGapRange = (
      fromGroupIdx: number,
      toGroupIdx: number,
      bothPreservedConsecutive: boolean
    ): void => {
      if (bothPreservedConsecutive && toGroupIdx === fromGroupIdx + 1) {
        emittedGapIndices.add(fromGroupIdx);
        parts.push(
          baseText.slice(
            groups[fromGroupIdx].groupEndOffset,
            groups[toGroupIdx].groupStartOffset
          )
        );

        return;
      }

      const keptTrivia: string[] = [];

      for (let g = fromGroupIdx; g < toGroupIdx; g += 1) {
        if (emittedGapIndices.has(g)) continue;
        emittedGapIndices.add(g);
        const innerGap = baseText.slice(
          groups[g].groupEndOffset,
          groups[g + 1].groupStartOffset
        );

        if (innerGap.trim().length > 0) {
          keptTrivia.push(innerGap.trim());
        }
      }

      if (keptTrivia.length > 0) {
        parts.push(`${blankSep}${keptTrivia.join(blankSep)}${blankSep}`);
      } else {
        parts.push(blankSep);
      }
    };

    const emitSeparator = (
      prevSeg: OutputSegment | null,
      lastAnchorGroupIndex: number | null,
      currStartAnchor: number | null,
      bothPreserved: boolean
    ) => {
      if (
        prevSeg &&
        lastAnchorGroupIndex !== null &&
        currStartAnchor !== null &&
        currStartAnchor > lastAnchorGroupIndex
      ) {
        emitGapRange(lastAnchorGroupIndex, currStartAnchor, bothPreserved);
      } else if (parts.length > 0) {
        parts.push(blankSep);
      }
    };

    const allDiagnostics: MarkdownDiagnostic[] = [];
    let lastAnchorGroupIndex: number | null = null;

    for (let si = 0; si < segments.length; si += 1) {
      const seg = segments[si];
      const prevSeg = si > 0 ? segments[si - 1] : null;
      const currStartAnchor = seg.startGroupIndex;

      if (seg.kind === 'preserved') {
        emitSeparator(
          prevSeg,
          lastAnchorGroupIndex,
          currStartAnchor,
          prevSeg?.kind === 'preserved'
        );
        parts.push(seg.rawText);
      } else {
        const serializedSeg = serializeBodyNodes(seg.nodes);

        if (!serializedSeg.ok) {
          return serializeFresh().result;
        }
        allDiagnostics.push(...serializedSeg.diagnostics);
        const rendered = normalizeLineEnding(
          serializedSeg.data,
          lineEnding
        ).trimEnd();

        emitSeparator(prevSeg, lastAnchorGroupIndex, currStartAnchor, false);
        parts.push(rendered);
      }

      if (seg.endGroupIndex !== null) {
        lastAnchorGroupIndex = seg.endGroupIndex;
      }
    }

    for (let g = 0; g < groups.length - 1; g += 1) {
      if (emittedGapIndices.has(g)) continue;
      const gap = baseText.slice(
        groups[g].groupEndOffset,
        groups[g + 1].groupStartOffset
      );

      if (gap.trim().length > 0) {
        if (parts.length > 0) parts.push(blankSep);
        parts.push(gap.trim());
      }
    }

    let bodyText = parts.join('');

    if (trailingTriviaRaw.trim().length > 0) {
      bodyText = `${bodyText}${blankSep}${trailingTriviaRaw.trim()}${lineEnding}`;
    } else if (bodyText.length > 0 && !bodyText.endsWith('\n')) {
      bodyText += lineEnding;
    }

    let fullText: string;

    if (verbatimFrontmatter !== null) {
      const gapAfterFm =
        baseFmRead && groups[0]
          ? baseText.slice(baseFmRead.end, groups[0].groupStartOffset)
          : lineEnding;
      const leadingBlank =
        gapAfterFm.trim().length === 0 && gapAfterFm.length > 0
          ? gapAfterFm
          : lineEnding;

      fullText = `${verbatimFrontmatter}${leadingBlank}${bodyText}`;
    } else if (nextFm !== undefined) {
      const writtenFm = writeMarkdownFrontmatter(nextFm);

      if (writtenFm === null) {
        return serializeFresh().result;
      }
      const fmBlock = normalizeLineEnding(`${writtenFm}\n`, lineEnding);

      fullText = `${hasBom ? BYTE_ORDER_MARK : ''}${fmBlock}${bodyText}`;
    } else {
      const guardedBody = opensMarkdownFrontmatterFence(bodyText)
        ? `${lineEnding}${bodyText}`
        : bodyText;

      fullText = `${hasBom ? BYTE_ORDER_MARK : ''}${guardedBody}`;
    }

    const reparsed = session.parseWithSpans(fullText, reparsePolicy);

    let semanticallyEquivalent =
      reparsed.ok && documentsSemanticallyEqual(reparsed.document, nextDoc);
    let freshFallback: FreshSpanSerialization | null = null;

    if (
      reparsed.ok &&
      !semanticallyEquivalent &&
      sameValue(
        canonicalListStructure(reparsed.document),
        canonicalListStructure(nextDoc)
      )
    ) {
      freshFallback = serializeFresh();
      if (
        freshFallback.result.ok &&
        freshFallback.document !== null &&
        documentsSemanticallyEqual(reparsed.document, freshFallback.document)
      ) {
        semanticallyEquivalent = true;
      }
    }

    if (!reparsed.ok || !semanticallyEquivalent) {
      return (freshFallback ?? serializeFresh()).result;
    }

    return Object.freeze({
      blockSpans: reparsed.blockSpans,
      diagnostics: Object.freeze(
        allDiagnostics.filter((d) => d.severity === 'warning')
      ),
      fellBackToFresh: false,
      ...(reparsed.frontmatterSpan
        ? { frontmatterSpan: reparsed.frontmatterSpan }
        : {}),
      ok: true,
      preservedSpanCount,
      rewrittenSpanCount,
      text: fullText,
    });
  });
};
