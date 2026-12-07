import { dequal } from 'dequal';

import {
  type BlockIdSpanMap,
  type BlockSpanEntry,
  type Descendant,
  type EditorDocumentValue,
  ElementApi,
  type ParsedBlockSpan,
  type SpanFidelity,
  TextApi,
  type TextSourceSpan,
  type WorkspaceDocumentCodec,
} from '../../../core';
import type { RuntimePluginReference } from '../../../facade';
import { sha256HexSync } from '../../../internal/edge-crypto';
import {
  assertDetachedPlugins,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../internal/plugin/conversionLaws';
import { isConfiguredPluginDescriptor } from '../../../internal/utils/mergePlugins';
import { withPlateFormatCompilation } from '../../../lib/editor/withPlite';
import { MarkdownPlugin } from '../MarkdownPlugin';
import type { MdRootContent } from '../mdast';
import type {
  MarkdownBridgeCodecOptions,
  MarkdownDiagnostic,
  MarkdownParseOptions,
  MarkdownSerializeOptions,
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

const OBSIDIAN_BLOCK_ID_PATTERN = /(?:^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/;

type RawBlockSpan = Readonly<{
  endOffset: number;
  groupEndOffset: number;
  groupStartOffset: number;
  sourceExplicitId?: string;
  startOffset: number;
}>;

const detectLineEnding = (source: string): '\n' | '\r\n' => {
  const crlf = source.indexOf('\r\n');
  const lf = source.indexOf('\n');

  if (crlf !== -1 && (lf === -1 || crlf < lf)) return '\r\n';

  return '\n';
};

const normalizeLineEnding = (text: string, ending: '\n' | '\r\n'): string => {
  const lf = text.replaceAll(/\r\n?/g, '\n');

  return ending === '\r\n' ? lf.replaceAll('\n', '\r\n') : lf;
};

const stripTransientIdentity = (
  node: Descendant,
  listIdMap?: Map<string, string>
): unknown => {
  if (TextApi.isText(node)) return node;
  if (!ElementApi.isElement(node)) return node;
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(node).sort()) {
    if (key === 'id') continue;
    if (key === 'listId') {
      if (listIdMap) {
        const rawListId = (node as Readonly<Record<string, unknown>>).listId;

        if (typeof rawListId === 'string' && rawListId.length > 0) {
          let canonical = listIdMap.get(rawListId);

          if (!canonical) {
            canonical = `list#${listIdMap.size}`;
            listIdMap.set(rawListId, canonical);
          }
          out.listId = canonical;
        }
      }
      continue;
    }
    if (key === 'children') {
      out.children = node.children.map((child) =>
        stripTransientIdentity(child, listIdMap)
      );
    } else {
      out[key] = (node as Readonly<Record<string, unknown>>)[key];
    }
  }

  return out;
};

const semanticBlockHash = (node: Descendant): string =>
  sha256HexSync(JSON.stringify(stripTransientIdentity(node)));

const findLastTextLeaf = (
  children: readonly Descendant[]
): Readonly<Record<string, unknown>> | null => {
  let lastLeaf: Readonly<Record<string, unknown>> | null = null;

  for (const child of children) {
    if (TextApi.isText(child)) {
      if (child.text.length > 0 || lastLeaf === null) {
        lastLeaf = child;
      }
    } else if (ElementApi.isElement(child)) {
      const nested = findLastTextLeaf(child.children);

      if (nested !== null) {
        lastLeaf = nested;
      }
    }
  }

  return lastLeaf;
};

const extractTrailingObsidianBlockId = (
  node: Descendant,
  rawSlice: string
): string | undefined => {
  if (!ElementApi.isElement(node)) return undefined;
  const lastLeaf = findLastTextLeaf(node.children);

  if (!lastLeaf) return undefined;
  // Ignore inline code spans such as `` `code ^fake` ``.
  if (lastLeaf.code === true) return undefined;
  const lastText = typeof lastLeaf.text === 'string' ? lastLeaf.text : '';
  const match = OBSIDIAN_BLOCK_ID_PATTERN.exec(lastText);

  if (!match?.[1]) return undefined;

  // Verify the raw source actually ends with an unescaped `^<id>` marker (rejects `\^anchor` and backticks).
  const trimmedRaw = rawSlice.trimEnd();
  const suffix = `^${match[1]}`;

  if (!trimmedRaw.endsWith(suffix)) return undefined;
  const caretPos = trimmedRaw.length - suffix.length;

  if (caretPos > 0) {
    const prevCh = trimmedRaw[caretPos - 1];

    if (prevCh !== ' ' && prevCh !== '\t') return undefined;
  }

  return match[1];
};

const diagnosticOverlapsSpan = (
  diagnostic: MarkdownDiagnostic,
  span: RawBlockSpan
): boolean => {
  if (!('impact' in diagnostic) || diagnostic.impact !== 'lossy') {
    return false;
  }
  if (!('source' in diagnostic) || !diagnostic.source) return false;
  const start = diagnostic.source.start?.offset;
  const end = diagnostic.source.end?.offset;

  if (typeof start !== 'number') return false;
  const diagEnd = typeof end === 'number' ? end : start;

  return start < span.groupEndOffset && diagEnd >= span.groupStartOffset;
};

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

  const result = withPlateFormatCompilation(
    {
      plugins: [MarkdownPlugin, ...plugins],
      ...(schema ? { schema } : {}),
    },
    ({ editor, readState }) =>
      readState((state) => {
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
              // When `groupMarkdownInlineRuns` wrapped inline nodes into a synthetic paragraph,
              // compute the merged source span of its wrapped children.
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

            // When remark parses a list into N flat indent-list blocks, attribute each
            // top-level block to its own listItem span when counts align, while keeping
            // the atomic list span as `groupStartOffset..groupEndOffset`.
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
                ((slateNode as Readonly<Record<string, unknown>>).id as string)
                  .length > 0
                  ? ((slateNode as Readonly<Record<string, unknown>>)
                      .id as string)
                  : undefined;
              const span: RawBlockSpan = {
                endOffset,
                groupEndOffset: groupEnd,
                groupStartOffset: groupStart,
                ...(sourceExplicitId !== undefined ? { sourceExplicitId } : {}),
                startOffset,
              };

              if (slateNode && typeof slateNode === 'object') {
                spanByNode.set(slateNode, span);
              }
              orderedRawSpans.push(span);
            }
          },
        });
      })
  );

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

type AtomicSpanGroup = Readonly<{
  blockIds: readonly string[];
  entries: readonly BlockSpanEntry[];
  groupEndOffset: number;
  groupStartOffset: number;
}>;

const buildAtomicSpanGroups = (
  baseSpans: BlockIdSpanMap
): readonly AtomicSpanGroup[] => {
  const sorted = Object.values(baseSpans).sort(
    (a, b) => a.blockIndex - b.blockIndex
  );
  const groups: AtomicSpanGroup[] = [];

  for (const entry of sorted) {
    const prev = groups.at(-1);

    if (
      prev &&
      prev.groupStartOffset === entry.groupStartOffset &&
      prev.groupEndOffset === entry.groupEndOffset
    ) {
      groups[groups.length - 1] = {
        blockIds: [...prev.blockIds, entry.blockId],
        entries: [...prev.entries, entry],
        groupEndOffset: prev.groupEndOffset,
        groupStartOffset: prev.groupStartOffset,
      };
    } else {
      groups.push({
        blockIds: [entry.blockId],
        entries: [entry],
        groupEndOffset: entry.groupEndOffset,
        groupStartOffset: entry.groupStartOffset,
      });
    }
  }

  return groups;
};

const serializeStandaloneDocument = (
  document: EditorDocumentValue,
  options: MarkdownSerializeOptions
) => {
  assertDetachedPlugins('Markdown serialization', options);
  const { plugins, schema, ...policy } = options;

  resolveLossPolicy(policy.lossPolicy);
  const projection = resolveFormatProjection(policy.projection);

  return withPlateFormatCompilation(
    { plugins: [MarkdownPlugin, ...plugins], ...(schema ? { schema } : {}) },
    ({ editor, readDocument }) =>
      readDocument(document, projection, (state, ownedDocument, diagnostics) =>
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
      )
  );
};

const serializeBodyNodes = (
  nodes: readonly Descendant[],
  options: MarkdownSerializeOptions
): ReturnType<typeof serializeStandaloneDocument> =>
  serializeStandaloneDocument(
    { children: nodes as EditorDocumentValue['children'] },
    options
  );

const canonicalListStructure = (
  doc: EditorDocumentValue
): ReadonlyArray<string | null> => {
  const map = new Map<string, string>();

  return doc.children.map((node) => {
    if (!ElementApi.isElement(node)) return null;
    const rawListId = (node as Readonly<Record<string, unknown>>).listId;

    if (typeof rawListId !== 'string' || rawListId.length === 0) return null;
    let canonical = map.get(rawListId);

    if (!canonical) {
      canonical = `list#${map.size}`;
      map.set(rawListId, canonical);
    }

    return canonical;
  });
};

const documentsSemanticallyEqual = (
  left: EditorDocumentValue,
  right: EditorDocumentValue
): boolean => {
  if (!dequal(getMarkdownFrontmatter(left), getMarkdownFrontmatter(right))) {
    return false;
  }
  if (left.children.length !== right.children.length) return false;
  const leftListMap = new Map<string, string>();
  const rightListMap = new Map<string, string>();

  for (let i = 0; i < left.children.length; i += 1) {
    if (
      !dequal(
        stripTransientIdentity(left.children[i], leftListMap),
        stripTransientIdentity(right.children[i], rightListMap)
      )
    ) {
      return false;
    }
  }

  return true;
};

const serializeFreshWithOptionalVerbatimFrontmatter = (
  nextDoc: EditorDocumentValue,
  options: MarkdownSerializeOptions,
  parseOptions: Omit<MarkdownParseOptions, 'plugins' | 'schema'> | undefined,
  verbatimFrontmatter: string | null,
  lineEnding: '\n' | '\r\n',
  hasBom: boolean
): MarkdownSpanSerializeResult => {
  const docToSerialize: EditorDocumentValue =
    verbatimFrontmatter !== null ? { children: nextDoc.children } : nextDoc;
  const fresh = serializeStandaloneDocument(docToSerialize, options);

  if (!fresh.ok) return fresh;

  let text = normalizeLineEnding(fresh.data, lineEnding);

  if (verbatimFrontmatter !== null) {
    const body = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;

    text = `${verbatimFrontmatter}${body}`;
  } else if (hasBom && !text.startsWith(BYTE_ORDER_MARK)) {
    text = `${BYTE_ORDER_MARK}${text}`;
  }

  const reparsed = parseMarkdownWithSpans(text, {
    ...parseOptions,
    lossPolicy: parseOptions?.lossPolicy ?? 'allow',
    plugins: options.plugins,
    ...(options.schema ? { schema: options.schema } : {}),
  });

  return Object.freeze({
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
  });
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

  if (groups.length === 0 || baseText.length === 0) {
    return serializeFreshWithOptionalVerbatimFrontmatter(
      nextDoc,
      options,
      parseOptions,
      verbatimFrontmatter,
      lineEnding,
      hasBom
    );
  }

  // Index base groups by their first blockId AND every member blockId for O(1) anchor lookup.
  const groupByFirstId = new Map<
    string,
    { group: AtomicSpanGroup; index: number }
  >();
  const groupIndexByBlockId = new Map<string, number>();

  for (let gi = 0; gi < groups.length; gi += 1) {
    const firstId = groups[gi].blockIds[0];

    if (firstId) groupByFirstId.set(firstId, { group: groups[gi], index: gi });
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

  // Lazily check whether a block whose raw hash differs only because of non-Markdown
  // attributes/marks (e.g. `align: 'center'`) still round-trips to `entry.encodedHash`.
  const blockMatchesEncodedHash = (
    node: Descendant,
    rawHash: string,
    expectedHash: string
  ): boolean => {
    if (rawHash === expectedHash) return true;
    const rendered = serializeBodyNodes([node], options);

    if (!rendered.ok) return false;
    const reparsedSingle = parseMarkdownWithSpans(rendered.data, {
      ...parseOptions,
      lossPolicy: parseOptions?.lossPolicy ?? 'allow',
      plugins: options.plugins,
      ...(options.schema ? { schema: options.schema } : {}),
    });

    return (
      reparsedSingle.ok &&
      reparsedSingle.document.children.length === 1 &&
      semanticBlockHash(reparsedSingle.document.children[0]) === expectedHash
    );
  };

  // Walk nextChildren and determine which atomic base span groups survive intact.
  type OutputSegment =
    | Readonly<{
        endGroupIndex: number;
        groupIndex: number;
        kind: 'preserved';
        rawText: string;
        startGroupIndex: number;
      }>
    | Readonly<{
        endGroupIndex: number | null;
        kind: 'rewritten';
        nodes: readonly Descendant[];
        startGroupIndex: number | null;
      }>;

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
          rawText: baseText.slice(group.groupStartOffset, group.groupEndOffset),
          startGroupIndex: gi,
        });
        ni += group.entries.length;
        continue;
      }
    }

    // Batch contiguous rewritten/inserted nodes into one segment ONLY when they share a
    // list or have no inter-block trivia gap between their original base positions.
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
      segments[segments.length - 1] = {
        endGroupIndex:
          nodeOrigGroup !== null ? nodeOrigGroup : prevSeg.endGroupIndex,
        kind: 'rewritten',
        nodes: [...prevSeg.nodes, nextChildren[ni]],
        startGroupIndex: prevSeg.startGroupIndex ?? nodeOrigGroup,
      };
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

  // Extract protected non-whitespace inter-block trivia (e.g. reference definitions, HTML comments)
  // that sits outside preserved/deleted group spans so edits/deletions keep trivia in place.
  const bodyStart = baseFmRead ? baseFmRead.end : hasBom ? 1 : 0;
  const leadingTriviaRaw = baseText.slice(
    bodyStart,
    groups[0].groupStartOffset
  );
  const lastGroup = groups.at(-1);
  const trailingTriviaRaw = lastGroup
    ? baseText.slice(lastGroup.groupEndOffset)
    : '';

  // Assemble the spliced body, tracking emitted inter-group gaps strictly by gap index.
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

  const allDiagnostics: MarkdownDiagnostic[] = [];
  let lastAnchorGroupIndex: number | null = null;

  for (let si = 0; si < segments.length; si += 1) {
    const seg = segments[si];
    const prevSeg = si > 0 ? segments[si - 1] : null;
    const currStartAnchor = seg.startGroupIndex;

    if (seg.kind === 'preserved') {
      if (
        prevSeg &&
        lastAnchorGroupIndex !== null &&
        currStartAnchor !== null &&
        currStartAnchor > lastAnchorGroupIndex
      ) {
        emitGapRange(
          lastAnchorGroupIndex,
          currStartAnchor,
          prevSeg.kind === 'preserved'
        );
      } else if (parts.length > 0) {
        parts.push(blankSep);
      }
      parts.push(seg.rawText);
    } else {
      const serializedSeg = serializeBodyNodes(seg.nodes, options);

      if (!serializedSeg.ok) {
        return serializeFreshWithOptionalVerbatimFrontmatter(
          nextDoc,
          options,
          parseOptions,
          verbatimFrontmatter,
          lineEnding,
          hasBom
        );
      }
      allDiagnostics.push(...serializedSeg.diagnostics);
      const rendered = normalizeLineEnding(
        serializedSeg.data,
        lineEnding
      ).trimEnd();

      if (
        prevSeg &&
        lastAnchorGroupIndex !== null &&
        currStartAnchor !== null &&
        currStartAnchor > lastAnchorGroupIndex
      ) {
        emitGapRange(lastAnchorGroupIndex, currStartAnchor, false);
      } else if (parts.length > 0) {
        parts.push(blankSep);
      }
      parts.push(rendered);
    }

    if (seg.endGroupIndex !== null) {
      lastAnchorGroupIndex = seg.endGroupIndex;
    }
  }

  // Emit any remaining unemitted non-whitespace inter-block trivia from deleted regions by index.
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

  // Re-attach frontmatter (verbatim when unchanged, freshly formatted when edited).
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
    // Guard against block 0 accidentally opening a frontmatter fence when frontmatter is absent.
    const guardedBody = opensMarkdownFrontmatterFence(bodyText)
      ? `${lineEnding}${bodyText}`
      : bodyText;

    fullText = `${hasBom ? BYTE_ORDER_MARK : ''}${guardedBody}`;
  }

  // Runtime round-trip equivalence guard (Sol C5 / Fable C3):
  // Re-parse the spliced document and compare against `nextDoc` (including canonical `listId`
  // equivalence classes so merged lists never slip through). When `nextDoc` carries non-Markdown
  // attributes/marks (e.g. `align: 'center'`), compare against the Markdown-representable
  // projection of `nextDoc` while still enforcing canonical `listId` equivalence with `nextDoc`.
  const reparsed = parseMarkdownWithSpans(fullText, {
    ...parseOptions,
    lossPolicy: parseOptions?.lossPolicy ?? 'allow',
    plugins: options.plugins,
    ...(options.schema ? { schema: options.schema } : {}),
  });

  let semanticallyEquivalent =
    reparsed.ok && documentsSemanticallyEqual(reparsed.document, nextDoc);

  if (
    reparsed.ok &&
    !semanticallyEquivalent &&
    dequal(
      canonicalListStructure(reparsed.document),
      canonicalListStructure(nextDoc)
    )
  ) {
    const freshExpected = serializeFreshWithOptionalVerbatimFrontmatter(
      nextDoc,
      options,
      parseOptions,
      verbatimFrontmatter,
      lineEnding,
      hasBom
    );

    if (freshExpected.ok) {
      const expectedParsed = parseMarkdownWithSpans(freshExpected.text, {
        ...parseOptions,
        lossPolicy: parseOptions?.lossPolicy ?? 'allow',
        plugins: options.plugins,
        ...(options.schema ? { schema: options.schema } : {}),
      });

      if (
        expectedParsed.ok &&
        documentsSemanticallyEqual(reparsed.document, expectedParsed.document)
      ) {
        semanticallyEquivalent = true;
      }
    }
  }

  if (!reparsed.ok || !semanticallyEquivalent) {
    return serializeFreshWithOptionalVerbatimFrontmatter(
      nextDoc,
      options,
      parseOptions,
      verbatimFrontmatter,
      lineEnding,
      hasBom
    );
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
};

const withDefaultBridgeReferenceFormat = (
  plugins: readonly RuntimePluginReference[],
  defaultFormat: 'ref' | 'wikilink'
): readonly RuntimePluginReference[] => {
  if (defaultFormat === 'ref') return plugins;

  return plugins.map((plugin) => {
    const candidate = plugin as Readonly<{
      configure?: (config: unknown) => RuntimePluginReference;
      initialState?: Readonly<Record<string, unknown>>;
      name?: string;
    }>;

    // Only flip unconfigured BaseReferencePlugin (still at its default `'ref'` initialState).
    if (
      candidate &&
      typeof candidate === 'object' &&
      !isConfiguredPluginDescriptor(candidate) &&
      candidate.name === 'reference' &&
      typeof candidate.configure === 'function' &&
      candidate.initialState?.markdownFormat === 'ref'
    ) {
      return candidate.configure({
        initialState: { markdownFormat: 'wikilink' },
      });
    }

    return plugin;
  });
};

/**
 * Creates a neutral `WorkspaceDocumentCodec` connecting `platejs/markdown`
 * (including span-preserving serialization and native `[[wikilink]]`/`![[embed]]`)
 * directly to `openWorkspaceFilesystemBridge`.
 */
export const createMarkdownBridgeCodec = (
  options: MarkdownBridgeCodecOptions
): WorkspaceDocumentCodec => {
  assertDetachedPlugins('createMarkdownBridgeCodec', options);
  const defaultReferenceFormat = options.defaultReferenceFormat ?? 'wikilink';
  const plugins = withDefaultBridgeReferenceFormat(
    options.plugins,
    defaultReferenceFormat
  );
  const parseOpts: MarkdownParseOptions = {
    lossPolicy: 'allow',
    ...options.parseOptions,
    plugins,
    ...(options.schema ? { schema: options.schema } : {}),
  };
  const serializeOpts: MarkdownSerializeOptions = {
    lossPolicy: 'allow',
    ...options.serializeOptions,
    plugins,
    ...(options.schema ? { schema: options.schema } : {}),
  };

  return Object.freeze({
    parseWithSpans: (source) => {
      const parsed = parseMarkdownWithSpans(source, parseOpts);

      if (!parsed.ok) {
        return Object.freeze({
          message: parsed.diagnostics[0].message,
          ok: false,
        });
      }

      return Object.freeze({
        blockSpans: parsed.blockSpans,
        document: parsed.document,
        ...(parsed.frontmatterSpan
          ? { frontmatterSpan: parsed.frontmatterSpan }
          : {}),
        ok: true,
        rawLineEnding: parsed.rawLineEnding,
      });
    },
    serializeFresh: (document) => {
      const serialized = serializeFreshWithOptionalVerbatimFrontmatter(
        document,
        serializeOpts,
        options.parseOptions,
        null,
        '\n',
        false
      );

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.diagnostics[0].message,
          ok: false,
        });
      }

      return Object.freeze({
        blockSpans: serialized.blockSpans,
        fellBackToFresh: serialized.fellBackToFresh,
        ...(serialized.frontmatterSpan
          ? { frontmatterSpan: serialized.frontmatterSpan }
          : {}),
        ok: true,
        preservedSpanCount: serialized.preservedSpanCount,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        text: serialized.text,
      });
    },
    serializePreservingSpans: ({ baseDoc, baseSpans, baseText, nextDoc }) => {
      const serialized = serializeMarkdownPreservingSpans({
        baseDoc,
        baseSpans,
        baseText,
        nextDoc,
        options: serializeOpts,
        parseOptions: options.parseOptions,
      });

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.diagnostics[0].message,
          ok: false,
        });
      }

      return Object.freeze({
        blockSpans: serialized.blockSpans,
        fellBackToFresh: serialized.fellBackToFresh,
        ...(serialized.frontmatterSpan
          ? { frontmatterSpan: serialized.frontmatterSpan }
          : {}),
        ok: true,
        preservedSpanCount: serialized.preservedSpanCount,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        text: serialized.text,
      });
    },
  });
};
