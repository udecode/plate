import { dequal } from 'dequal';

import {
  type Descendant,
  type EditorDocumentValue,
  ElementApi,
  type ParsedBlockSpan,
  type SpanFidelity,
  type TextSourceSpan,
} from '../../../core';
import { sha256HexSync } from '../../../internal/edge-crypto';
import {
  assertDetachedPlugins,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../internal/plugin/conversionLaws';
import { withPlateFormatCompilation } from '../../../lib/editor/withPlite';
import { MarkdownPlugin } from '../MarkdownPlugin';
import type { MdRootContent } from '../mdast';
import type {
  MarkdownDiagnostic,
  MarkdownParseOptions,
  MarkdownParsePolicy,
  MarkdownSerializeOptions,
  MarkdownSerializePolicy,
  MarkdownSerializeResult,
  MarkdownSpanParseResult,
  MarkdownSpanSerializeResult,
  SerializeMarkdownPreservingSpansInput,
} from '../types';
import {
  BYTE_ORDER_MARK,
  getMarkdownFrontmatter,
  opensMarkdownFrontmatterFence,
  readMarkdownFrontmatter,
} from './markdownFrontmatter';
import { parseMarkdownDocumentWithRuntime } from './markdownParse';
import { createMarkdownRuntime } from './markdownRuntime';
import { serializeMarkdownWithRuntime } from './markdownSerialize';
import {
  type AtomicSpanGroup,
  buildAtomicSpanGroups,
  canonicalListStructure,
  detectLineEnding,
  diagnosticOverlapsSpan,
  documentsSemanticallyEqual,
  extractTrailingObsidianBlockId,
  normalizeLineEnding,
  type RawBlockSpan,
  semanticBlockHash,
} from './markdownSpansHash';

type SpanCompilationSession = Readonly<{
  parseWithSpans: (
    source: string,
    policy: MarkdownParsePolicy
  ) => MarkdownSpanParseResult;
  serializeDocument: (
    document: EditorDocumentValue,
    policy: MarkdownSerializePolicy,
    projection: ReturnType<typeof resolveFormatProjection>
  ) => MarkdownSerializeResult;
}>;

const withSpanCompilationSession = <T>(
  options: Pick<MarkdownParseOptions, 'plugins' | 'schema'>,
  run: (session: SpanCompilationSession) => T
): T =>
  withPlateFormatCompilation(
    {
      plugins: [MarkdownPlugin, ...options.plugins],
      ...(options.schema ? { schema: options.schema } : {}),
    },
    ({ editor, readDocument, readState }) => {
      const parseWithSpans = (
        source: string,
        policy: MarkdownParsePolicy
      ): MarkdownSpanParseResult => {
        const rawLineEnding = detectLineEnding(source);
        const frontmatter = readMarkdownFrontmatter(source);
        const frontmatterSpan: TextSourceSpan | undefined = frontmatter
          ? Object.freeze({
              endOffset: frontmatter.end,
              startOffset: 0,
            })
          : undefined;

        const spanByNode = new WeakMap<object, RawBlockSpan>();
        const orderedRawSpans: RawBlockSpan[] = [];
        let normalizedSpans: RawBlockSpan[] | null = null;

        const result = readState((state) => {
          const runtime = createMarkdownRuntime(
            editor,
            editor.plugin(MarkdownPlugin).store.get(),
            state
          );

          return parseMarkdownDocumentWithRuntime(runtime, source, policy, {
            onNormalizedTopLevelBlocks: (blocks) => {
              normalizedSpans = blocks.map((block, idx) => {
                const direct = spanByNode.get(block);

                if (direct) return direct;
                let startOffset = Number.POSITIVE_INFINITY;
                let endOffset = -1;
                let groupStartOffset = Number.POSITIVE_INFINITY;
                let groupEndOffset = -1;
                let sourceExplicitId: string | undefined;

                for (const child of block.children) {
                  const childSpan =
                    child && typeof child === 'object'
                      ? spanByNode.get(child)
                      : undefined;

                  if (!childSpan) continue;
                  startOffset = Math.min(startOffset, childSpan.startOffset);
                  endOffset = Math.max(endOffset, childSpan.endOffset);
                  groupStartOffset = Math.min(
                    groupStartOffset,
                    childSpan.groupStartOffset
                  );
                  groupEndOffset = Math.max(
                    groupEndOffset,
                    childSpan.groupEndOffset
                  );
                  if (sourceExplicitId === undefined) {
                    ({ sourceExplicitId } = childSpan);
                  }
                }

                if (Number.isFinite(startOffset) && endOffset >= startOffset) {
                  return {
                    endOffset,
                    groupEndOffset,
                    groupStartOffset,
                    ...(sourceExplicitId !== undefined
                      ? { sourceExplicitId }
                      : {}),
                    startOffset,
                  };
                }

                return (
                  orderedRawSpans[idx] ?? {
                    endOffset: source.length,
                    groupEndOffset: source.length,
                    groupStartOffset: frontmatter ? frontmatter.end : 0,
                    startOffset: frontmatter ? frontmatter.end : 0,
                  }
                );
              });
            },
            onTopLevelBlockSpan: (slateNodes, mdastNode: MdRootContent) => {
              const groupStart = mdastNode.position?.start?.offset;
              const groupEnd = mdastNode.position?.end?.offset;

              if (
                typeof groupStart !== 'number' ||
                typeof groupEnd !== 'number'
              ) {
                return;
              }

              const listItems =
                mdastNode.type === 'list' &&
                Array.isArray(mdastNode.children) &&
                mdastNode.children.length === slateNodes.length
                  ? mdastNode.children
                  : null;

              for (let i = 0; i < slateNodes.length; i += 1) {
                const slateNode = slateNodes[i];
                const itemPos = listItems?.[i]?.position;
                const startOffset =
                  typeof itemPos?.start?.offset === 'number'
                    ? itemPos.start.offset
                    : groupStart;
                const endOffset =
                  typeof itemPos?.end?.offset === 'number'
                    ? itemPos.end.offset
                    : groupEnd;
                const sourceExplicitId =
                  ElementApi.isElement(slateNode) &&
                  typeof (slateNode as Readonly<Record<string, unknown>>).id ===
                    'string' &&
                  (
                    (slateNode as Readonly<Record<string, unknown>>)
                      .id as string
                  ).length > 0
                    ? ((slateNode as Readonly<Record<string, unknown>>)
                        .id as string)
                    : undefined;
                const span: RawBlockSpan = {
                  endOffset,
                  groupEndOffset: groupEnd,
                  groupStartOffset: groupStart,
                  ...(sourceExplicitId !== undefined
                    ? { sourceExplicitId }
                    : {}),
                  startOffset,
                };

                if (slateNode && typeof slateNode === 'object') {
                  spanByNode.set(slateNode, span);
                }
                orderedRawSpans.push(span);
              }
            },
          });
        });

        if (!result.ok) return result;

        const resolvedSpans = normalizedSpans ?? orderedRawSpans;
        const blockSpans: ParsedBlockSpan[] = result.document.children.map(
          (block, blockIndex) => {
            const span = spanByNode.get(block) ??
              resolvedSpans[blockIndex] ?? {
                endOffset: source.length,
                groupEndOffset: source.length,
                groupStartOffset: frontmatter ? frontmatter.end : 0,
                startOffset: frontmatter ? frontmatter.end : 0,
              };
            const rawSlice = source.slice(span.startOffset, span.endOffset);
            const explicitBlockId =
              span.sourceExplicitId ??
              extractTrailingObsidianBlockId(block, rawSlice);
            const isLossy = result.diagnostics.some((diag) =>
              diagnosticOverlapsSpan(diag, span)
            );
            const fidelity: SpanFidelity = isLossy ? 'lossy' : 'exact';

            return Object.freeze({
              blockIndex,
              encodedHash: semanticBlockHash(block),
              endOffset: span.endOffset,
              ...(explicitBlockId !== undefined ? { explicitBlockId } : {}),
              fidelity,
              groupEndOffset: span.groupEndOffset,
              groupStartOffset: span.groupStartOffset,
              rawHash: sha256HexSync(rawSlice),
              startOffset: span.startOffset,
            });
          }
        );

        return Object.freeze({
          blockSpans: Object.freeze(blockSpans),
          diagnostics: result.diagnostics,
          document: result.document,
          ...(frontmatterSpan ? { frontmatterSpan } : {}),
          ok: true,
          rawLineEnding,
        });
      };

      const serializeDocument = (
        document: EditorDocumentValue,
        policy: MarkdownSerializePolicy,
        projection: ReturnType<typeof resolveFormatProjection>
      ): MarkdownSerializeResult =>
        readDocument(
          document,
          projection,
          (state, ownedDocument, diagnostics) =>
            serializeMarkdownWithRuntime(
              createMarkdownRuntime(
                editor,
                editor.plugin(MarkdownPlugin).store.get(),
                state
              ),
              ownedDocument,
              policy,
              diagnostics,
              { skipAssertDocument: true }
            )
        );

      return run({ parseWithSpans, serializeDocument });
    }
  );

/**
 * Parses a Markdown document and returns disposable UTF-16 source-span attribution
 * for every top-level block alongside `frontmatterSpan`, `rawLineEnding`, `fidelity`,
 * and optional Obsidian trailing ` ^block-id` hints.
 */
export const parseMarkdownWithSpans = (
  source: string,
  options: MarkdownParseOptions
): MarkdownSpanParseResult => {
  assertDetachedPlugins('Markdown parse', options);
  const { plugins, schema, ...policy } = options;

  resolveLossPolicy(policy.lossPolicy);
  resolveTextParseLimits('Markdown', policy.limits);

  return withSpanCompilationSession({ plugins, schema }, ({ parseWithSpans }) =>
    parseWithSpans(source, policy)
  );
};

type FreshSpanSerialization = Readonly<{
  document: EditorDocumentValue | null;
  result: MarkdownSpanSerializeResult;
}>;

const serializeFreshInSession = (
  session: SpanCompilationSession,
  nextDoc: EditorDocumentValue,
  serializePolicy: MarkdownSerializePolicy,
  projection: ReturnType<typeof resolveFormatProjection>,
  reparsePolicy: MarkdownParsePolicy,
  verbatimFrontmatter: string | null,
  lineEnding: '\n' | '\r\n',
  hasBom: boolean
): FreshSpanSerialization => {
  const docToSerialize: EditorDocumentValue =
    verbatimFrontmatter !== null ? { children: nextDoc.children } : nextDoc;
  const fresh = session.serializeDocument(
    docToSerialize,
    serializePolicy,
    projection
  );

  if (!fresh.ok) {
    return { document: null, result: fresh };
  }

  let text = normalizeLineEnding(fresh.data, lineEnding);

  if (verbatimFrontmatter !== null) {
    const body = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;

    text = `${verbatimFrontmatter}${body}`;
  } else if (hasBom && !text.startsWith(BYTE_ORDER_MARK)) {
    text = `${BYTE_ORDER_MARK}${text}`;
  }

  const reparsed = session.parseWithSpans(text, reparsePolicy);

  return {
    document: reparsed.ok ? reparsed.document : null,
    result: Object.freeze({
      blockSpans: reparsed.ok ? reparsed.blockSpans : Object.freeze([]),
      diagnostics: fresh.diagnostics,
      fellBackToFresh: true,
      ...(reparsed.ok && reparsed.frontmatterSpan
        ? { frontmatterSpan: reparsed.frontmatterSpan }
        : {}),
      ok: true,
      preservedSpanCount: 0,
      rewrittenSpanCount: nextDoc.children.length,
      text,
    }),
  };
};

export const serializeFreshMarkdownWithSpans = (
  nextDoc: EditorDocumentValue,
  options: MarkdownSerializeOptions,
  parseOptions?: Omit<MarkdownParseOptions, 'plugins' | 'schema'>
): MarkdownSpanSerializeResult => {
  assertDetachedPlugins('Markdown serialization', options);
  const { plugins, schema, ...serializePolicy } = options;

  resolveLossPolicy(serializePolicy.lossPolicy);
  const projection = resolveFormatProjection(serializePolicy.projection);
  const reparsePolicy: MarkdownParsePolicy = {
    ...parseOptions,
    lossPolicy: parseOptions?.lossPolicy ?? 'allow',
  };

  resolveLossPolicy(reparsePolicy.lossPolicy);
  resolveTextParseLimits('Markdown', reparsePolicy.limits);

  return withSpanCompilationSession(
    { plugins, schema },
    (session) =>
      serializeFreshInSession(
        session,
        nextDoc,
        serializePolicy,
        projection,
        reparsePolicy,
        null,
        '\n',
        false
      ).result
  );
};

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

  assertDetachedPlugins('Markdown serialization', options);
  const { plugins, schema, ...serializePolicy } = options;

  resolveLossPolicy(serializePolicy.lossPolicy);
  const projection = resolveFormatProjection(serializePolicy.projection);
  const reparsePolicy: MarkdownParsePolicy = {
    ...parseOptions,
    lossPolicy: parseOptions?.lossPolicy ?? 'allow',
  };

  resolveLossPolicy(reparsePolicy.lossPolicy);
  resolveTextParseLimits('Markdown', reparsePolicy.limits);

  const lineEnding = detectLineEnding(baseText);
  const hasBom = baseText.startsWith(BYTE_ORDER_MARK);
  const baseFm = getMarkdownFrontmatter(baseDoc);
  const nextFm = getMarkdownFrontmatter(nextDoc);
  const baseFmRead = readMarkdownFrontmatter(baseText);
  const fmUnchanged = dequal(baseFm, nextFm);
  const verbatimFrontmatter =
    fmUnchanged && baseFmRead !== null
      ? baseText.slice(0, baseFmRead.end)
      : null;

  const groups = buildAtomicSpanGroups(baseSpans);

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
    const nextIds = nextChildren.map((node) => {
      if (!ElementApi.isElement(node)) return null;
      const { id } = node as Readonly<Record<string, unknown>>;

      return typeof id === 'string' && id.length > 0 ? id : null;
    });

    const serializeBodyNodes = (nodes: readonly Descendant[]) =>
      session.serializeDocument(
        { children: nodes as EditorDocumentValue['children'] },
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
        ElementApi.isElement(prevLastNode) &&
        ElementApi.isElement(nextChildren[ni]) &&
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
      const fence = nextFm.format === 'toml' ? '+++' : '---';
      const fmBlock = normalizeLineEnding(
        `${fence}\n${nextFm.value ? `${nextFm.value}\n` : ''}${fence}\n\n`,
        lineEnding
      );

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
      dequal(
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
