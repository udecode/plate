import {
  assertDetachedPlugins,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../interchange/conversion-laws';
import type { RootContent } from '../mdast';
import type {
  EditorDocumentValue,
  MarkdownParseOptions,
  MarkdownParsePolicy,
  MarkdownSerializeOptions,
  MarkdownSerializePolicy,
  MarkdownSerializeResult,
  MarkdownSpanParseResult,
  MarkdownSpanSerializeResult,
  ParsedBlockSpan,
  SpanFidelity,
  TextSourceSpan,
} from '../types';
import {
  BYTE_ORDER_MARK,
  readMarkdownFrontmatter,
} from './markdownFrontmatter';
import {
  buildMarkdownHostFromPlugins,
  projectDocumentForMarkdown,
} from './markdownHost';
import { parseMarkdownDocumentWithRuntime } from './markdownParse';
import { createMarkdownRuntimeFromHost } from './markdownRuntime';
import { serializeMarkdownWithRuntime } from './markdownSerialize';
import {
  detectLineEnding,
  diagnosticOverlapsSpan,
  extractTrailingObsidianBlockId,
  getElementId,
  normalizeLineEnding,
  type RawBlockSpan,
  semanticBlockHash,
  sha256HexSync,
} from './markdownSpansHash';

export type SpanCompilationSession = Readonly<{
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

export type FreshSpanSerialization = Readonly<{
  document: EditorDocumentValue | null;
  result: MarkdownSpanSerializeResult;
}>;

export const resolveSpanSerializePolicies = (
  options: MarkdownSerializeOptions,
  parseOptions?: Omit<MarkdownParseOptions, 'plugins' | 'schema'>
) => {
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

  return { plugins, projection, reparsePolicy, schema, serializePolicy };
};

export const withSpanCompilationSession = <T>(
  options: Pick<MarkdownParseOptions, 'plugins' | 'schema'>,
  run: (session: SpanCompilationSession) => T
): T => {
  const host = buildMarkdownHostFromPlugins(
    options.plugins ?? [],
    options.schema
  );
  const runtime = createMarkdownRuntimeFromHost(host);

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
    const bodyStart = frontmatter ? frontmatter.end : 0;
    const fallbackSpan: RawBlockSpan = {
      endOffset: source.length,
      groupEndOffset: source.length,
      groupStartOffset: bodyStart,
      startOffset: bodyStart,
    };

    const spanByNode = new WeakMap<object, RawBlockSpan>();
    const orderedRawSpans: RawBlockSpan[] = [];
    let normalizedSpans: RawBlockSpan[] | null = null;

    const result = parseMarkdownDocumentWithRuntime(runtime, source, policy, {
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
            groupEndOffset = Math.max(groupEndOffset, childSpan.groupEndOffset);
            if (sourceExplicitId === undefined) {
              ({ sourceExplicitId } = childSpan);
            }
          }

          if (Number.isFinite(startOffset) && endOffset >= startOffset) {
            return {
              endOffset,
              groupEndOffset,
              groupStartOffset,
              ...(sourceExplicitId !== undefined ? { sourceExplicitId } : {}),
              startOffset,
            };
          }

          return orderedRawSpans[idx] ?? fallbackSpan;
        });
      },
      onTopLevelBlockSpan: (slateNodes, mdastNode: RootContent) => {
        const groupStart = mdastNode.position?.start?.offset;
        const groupEnd = mdastNode.position?.end?.offset;

        if (typeof groupStart !== 'number' || typeof groupEnd !== 'number') {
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
          const sourceExplicitId = getElementId(slateNode);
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

    if (!result.ok) return result;

    const resolvedSpans = normalizedSpans ?? orderedRawSpans;
    const blockSpans: ParsedBlockSpan[] = result.document.children.map(
      (block, blockIndex) => {
        const span =
          spanByNode.get(block) ?? resolvedSpans[blockIndex] ?? fallbackSpan;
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
  ): MarkdownSerializeResult => {
    const projected = projectDocumentForMarkdown(document, projection);

    return serializeMarkdownWithRuntime(
      runtime,
      projected.document,
      policy,
      projected.diagnostics,
      { skipAssertDocument: true }
    );
  };

  return run({ parseWithSpans, serializeDocument });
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

  return withSpanCompilationSession({ plugins, schema }, ({ parseWithSpans }) =>
    parseWithSpans(source, policy)
  );
};

export const serializeFreshInSession = (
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
  const { plugins, projection, reparsePolicy, schema, serializePolicy } =
    resolveSpanSerializePolicies(options, parseOptions);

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
