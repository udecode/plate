import type { RootContent as MdRootContent } from 'mdast';

import {
  type ContentSlice,
  type Descendant,
  type Editor,
  ElementApi,
  TextApi,
  type Value,
} from '../../../core';
import { sameUpToListIds } from '../../../features/list/lib/listIdentity.internal';
import {
  assertOptionsObject,
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../internal/plugin/conversionLaws';
import {
  getMarkdownParagraphType,
  landsMarkdownParagraph,
} from '../../../internal/plugin/markdownParagraph';
import { createValidatedContentSlice } from '../../../internal/utils/trustedContentSlice';
import type {
  MarkdownDiagnostic,
  MarkdownParseLimits,
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamOptions,
  MarkdownStreamSnapshot,
  MarkdownWarningDiagnostic,
} from '../types';
import {
  MarkdownDiagnostics,
  reportMarkdownByteLimit,
  ReportedMarkdownFailureError,
  utf8ByteLength,
} from './markdownDiagnostics';
import { BYTE_ORDER_MARK } from './markdownFrontmatter';
import {
  findMarkdownParagraph,
  knowsPluginSyntax,
  markdownToSlateNodesWithRuntime,
  parseMarkdownInlineWithRuntime,
  parseMarkdownSliceWithRuntime,
  reportSchemaInvalid,
  snapshotBlocks,
} from './markdownParse';
import {
  hasOnlyKnownLocalRemarkPlugins,
  type MarkdownRuntime,
  type MarkdownRuntimeState,
  samePlugins,
  withMarkdownRuntime,
} from './markdownRuntime';
import {
  type CommittedSegment,
  countLinesBefore,
  deepFreezeNode,
  hasCompleteDefinitionOutsideCode,
  hasUnclosedTagDiagnostic,
  hasUnplacedDiagnostic,
  healDefinitionTail,
  holdsSegmentOpen,
  type IncrementalFenceState,
  type IncrementalTableState,
  inSourceOrder,
  isDefaultDecoder,
  type MarkdownStreamMetrics,
  type MutableMetrics,
  parseInlineWhitespace,
  PROSE_START_GUARD_RE,
  PROSE_TRIGGER_RE,
  proposeSegmentBoundaries,
  rebaseStreamLimitDiagnostics,
  streamMetrics,
  stripHeldSuffix,
  validateStreamPreviewBlocks,
} from './markdownStreamBoundaries';
import {
  type MarkdownStreamFastPathHost,
  maybeTrackOpenFence as runMaybeTrackOpenFence,
  tryIncrementalTable as runIncrementalTable,
  tryOpenFenceFastPath as runOpenFenceFastPath,
  tryParagraphFastPath as runParagraphFastPath,
} from './markdownStreamFastPaths';
import {
  healMarkdownTail,
  type MarkdownTailGrammar,
  probeMarkdownTailGrammar,
} from './markdownTailHeal';

export const getMarkdownStreamMetrics = (
  stream: object
): MarkdownStreamMetrics =>
  streamMetrics.get(stream) ?? {
    appendCodeFastPaths: 0,
    appendTextFastPaths: 0,
    fullTailParses: 0,
    parsedChars: 0,
    parserCalls: 0,
    tableRowFastPaths: 0,
  };

export const createMarkdownStream = <V extends Value = Value>(
  editor: Editor,
  getPluginState: () => MarkdownRuntimeState,
  getOwnerStates: () => readonly unknown[],
  options: MarkdownStreamOptions = {}
): MarkdownStream<V> => {
  assertOptionsObject('Markdown stream', options, true);
  const mode = options.mode ?? 'blocks';

  if (mode !== 'blocks' && mode !== 'inline') {
    throw new TypeError('Markdown stream mode must be "blocks" or "inline".');
  }
  const incompleteLinks = options.incompleteLinks ?? 'placeholder';

  if (incompleteLinks !== 'placeholder' && incompleteLinks !== 'text') {
    throw new TypeError(
      'Markdown stream incompleteLinks must be "placeholder" or "text".'
    );
  }
  const finishLossPolicy = resolveLossPolicy(options.lossPolicy);
  const policyLimits = resolveTextParseLimits('Markdown', options.limits);

  let rawSource = '';
  let rawByteLength = 0;
  let pendingHighSurrogate = false;
  let normalizedSource = '';
  let pendingCr = false;
  let lastPreviewSnapshot: MarkdownStreamSnapshot | null = null;
  let lastFinalResult: MarkdownSliceParseResult<V> | null = null;

  let boundFormats: object | null = null;
  let boundRemarkPlugins: readonly unknown[] = [];
  let boundOwnerStates: readonly unknown[] = [];

  let committedSegments: CommittedSegment[] = [];
  let committedBlocks: Descendant[] = [];
  let committedEnd = 0;
  let committedLines = 0;
  let committedSyntaxNodes = 0;
  let rejectedBoundaries = new Set<number>();
  let tableBailedAt = -1;
  let hasDefinition = false;
  let tailHealedLast = false;
  let tableState: IncrementalTableState | null = null;
  let fenceState: IncrementalFenceState | null = null;

  const metrics: MutableMetrics = {
    appendCodeFastPaths: 0,
    appendTextFastPaths: 0,
    fullTailParses: 0,
    parsedChars: 0,
    parserCalls: 0,
    tableRowFastPaths: 0,
  };

  const resetInternalState = () => {
    committedSegments = [];
    committedBlocks = [];
    committedEnd = 0;
    committedLines = 0;
    committedSyntaxNodes = 0;
    rejectedBoundaries = new Set();
    tableBailedAt = -1;
    hasDefinition = false;
    tailHealedLast = false;
    tableState = null;
    fenceState = null;
    lastPreviewSnapshot = null;
    lastFinalResult = null;
  };

  const exceedsByteLimit = (diagnostics: MarkdownDiagnostics): boolean =>
    reportMarkdownByteLimit(rawByteLength, policyLimits.maxBytes, diagnostics);

  const appendNormalized = (chunk: string): string => {
    if (!chunk) return '';
    let input = chunk;

    if (pendingCr) {
      pendingCr = false;
      if (input.startsWith('\n')) {
        input = input.slice(1);
      }
    }
    if (!input) return '';
    if (input.endsWith('\r')) {
      pendingCr = true;
    }

    return input.replaceAll(/\r\n?/g, '\n');
  };

  const ensureRuntimeBound = (runtime: MarkdownRuntime): boolean => {
    const ownerStates = getOwnerStates();
    const hadBinding = boundFormats !== null;
    const same =
      boundFormats === runtime.formats &&
      samePlugins(
        { remarkPlugins: boundRemarkPlugins },
        runtime.options.remarkPlugins
      ) &&
      boundOwnerStates.length === ownerStates.length &&
      boundOwnerStates.every((state, index) => state === ownerStates[index]);

    if (!same) {
      boundFormats = runtime.formats;
      boundRemarkPlugins = runtime.options.remarkPlugins;
      boundOwnerStates = ownerStates;
      if (hadBinding) {
        resetInternalState();

        return true;
      }
    }

    return false;
  };

  const parseFragment = (
    runtime: MarkdownRuntime,
    text: string,
    parseOpts: Readonly<{
      inline?: boolean;
      limits?: Partial<MarkdownParseLimits>;
      lossPolicy: 'allow' | 'reject';
      positionShift?: Readonly<{
        lines: number;
        minLine?: number;
        offset: number;
      }>;
      previousRootSibling?: MdRootContent | null;
      suppressEndTagRepair?: boolean;
    }>,
    diagnostics: MarkdownDiagnostics
  ): {
    hasDefinition: boolean;
    nodes: readonly Descendant[] | null;
    roots: readonly MdRootContent[];
    syntaxNodes: number;
  } => {
    metrics.parserCalls += 1;
    metrics.parsedChars += text.length;
    let hasDef = false;
    let roots: readonly MdRootContent[] = [];
    let syntaxNodes = 0;

    try {
      const parsed = markdownToSlateNodesWithRuntime(
        runtime,
        text,
        {
          limits: parseOpts.limits ?? policyLimits,
          lossPolicy: parseOpts.lossPolicy,
        },
        diagnostics,
        {
          inline: parseOpts.inline,
          onHasDefinition: (found) => {
            hasDef = found;
          },
          onRootChildren: (children) => {
            roots = children;
          },
          onSyntaxNodes: (count) => {
            syntaxNodes = count;
          },
          positionShift: parseOpts.positionShift,
          previousRootSibling: parseOpts.previousRootSibling,
          suppressEndTagRepair: parseOpts.suppressEndTagRepair,
        },
        text
      );

      return { hasDefinition: hasDef, nodes: parsed, roots, syntaxNodes };
    } catch (error) {
      if (error instanceof ReportedMarkdownFailureError) {
        return {
          hasDefinition: hasDef,
          nodes: null,
          roots: [],
          syntaxNodes: 0,
        };
      }
      throw error;
    }
  };

  const validatePreviewBlocks = (
    runtime: MarkdownRuntime,
    blocks: readonly Descendant[],
    diagnostics: MarkdownDiagnostics
  ) => validateStreamPreviewBlocks(runtime, blocks, diagnostics);

  const publishPreviewOk = (
    nextNodes: readonly Descendant[],
    warnings: readonly MarkdownWarningDiagnostic[]
  ): MarkdownStreamSnapshot => {
    const snap: MarkdownStreamSnapshot = Object.freeze({
      diagnostics: Object.freeze([...warnings]),
      nodes: deepFreezeNode([...nextNodes]),
      ok: true,
    });

    lastPreviewSnapshot = snap;

    return snap;
  };

  const publishPreviewError = (
    diagnostics: readonly MarkdownDiagnostic[]
  ): MarkdownStreamSnapshot => {
    const orderedDiagnostics = partitionErrorFirstDiagnostics(diagnostics);

    if (!orderedDiagnostics) {
      throw new Error(
        'Failed Markdown stream preview must contain at least one error diagnostic.'
      );
    }

    const snap: MarkdownStreamSnapshot = Object.freeze({
      diagnostics: orderedDiagnostics,
      ok: false,
    });

    lastPreviewSnapshot = snap;

    return snap;
  };

  const canUseLocalFastPath = (
    runtime: MarkdownRuntime,
    { allowCr = false, allowDefinition = false } = {}
  ) =>
    (allowDefinition || !hasDefinition) &&
    (allowCr || !rawSource.includes('\r')) &&
    !rawSource.startsWith(BYTE_ORDER_MARK) &&
    knowsPluginSyntax(runtime) &&
    hasOnlyKnownLocalRemarkPlugins(runtime);

  const rebaseLimitDiagnostics = (
    diags: readonly MarkdownDiagnostic[],
    maxNodes: number
  ) => rebaseStreamLimitDiagnostics(diags, committedSyntaxNodes, maxNodes);

  const fastPathHost: MarkdownStreamFastPathHost = {
    canUseLocalFastPath,
    getCommittedBlocks: () => committedBlocks,
    getCommittedEnd: () => committedEnd,
    getCommittedLines: () => committedLines,
    getCommittedSegments: () => committedSegments,
    getCommittedSyntaxNodes: () => committedSyntaxNodes,
    getFenceState: () => fenceState,
    getLastPreviewSnapshot: () => lastPreviewSnapshot,
    getNormalizedSource: () => normalizedSource,
    getRawSource: () => rawSource,
    getTableBailedAt: () => tableBailedAt,
    getTableState: () => tableState,
    getTailHealedLast: () => tailHealedLast,
    incompleteLinks,
    metrics,
    parseFragment,
    policyLimits,
    publishPreviewOk,
    setFenceState: (next) => {
      fenceState = next;
    },
    setTableBailedAt: (next) => {
      tableBailedAt = next;
    },
    setTableState: (next) => {
      tableState = next;
    },
    validatePreviewBlocks,
  };

  const tryParagraphFastPath = (runtime: MarkdownRuntime, normChunk: string) =>
    runParagraphFastPath(fastPathHost, runtime, normChunk);

  const tryOpenFenceFastPath = (runtime: MarkdownRuntime, normChunk: string) =>
    runOpenFenceFastPath(fastPathHost, runtime, normChunk);

  const tryIncrementalTable = (
    runtime: MarkdownRuntime,
    grammar: MarkdownTailGrammar
  ) => runIncrementalTable(fastPathHost, runtime, grammar);

  const maybeTrackOpenFence = (
    runtime: MarkdownRuntime,
    tail: string,
    tailBlocks: readonly Descendant[]
  ) => runMaybeTrackOpenFence(fastPathHost, runtime, tail, tailBlocks);

  const updateInlinePreview = (
    runtime: MarkdownRuntime,
    normChunk: string
  ): MarkdownStreamSnapshot => {
    const diagnostics = new MarkdownDiagnostics();

    if (exceedsByteLimit(diagnostics)) {
      return publishPreviewError(diagnostics.all());
    }

    const inlineBody = normalizedSource.startsWith(BYTE_ORDER_MARK)
      ? normalizedSource.slice(1)
      : normalizedSource;
    const trimmed = inlineBody.trim();

    if (!trimmed) {
      return publishPreviewOk(
        parseInlineWhitespace(inlineBody),
        diagnostics.warnings()
      );
    }

    if (
      lastPreviewSnapshot?.ok &&
      normChunk &&
      !/\s$/.test(normChunk) &&
      !tailHealedLast &&
      !PROSE_TRIGGER_RE.test(normChunk) &&
      !PROSE_TRIGGER_RE.test(normalizedSource) &&
      !PROSE_START_GUARD_RE.test(normalizedSource) &&
      canUseLocalFastPath(runtime, { allowCr: true, allowDefinition: true }) &&
      isDefaultDecoder(runtime, 'paragraph', 'markdown') &&
      lastPreviewSnapshot.nodes.length === 1 &&
      TextApi.isText(lastPreviewSnapshot.nodes[0]) &&
      Object.keys(lastPreviewSnapshot.nodes[0]).length === 1 &&
      !/\s$/.test(lastPreviewSnapshot.nodes[0].text) &&
      lastPreviewSnapshot.nodes[0].text ===
        normalizedSource.slice(0, normalizedSource.length - normChunk.length)
    ) {
      const updated: Descendant = deepFreezeNode({
        text: lastPreviewSnapshot.nodes[0].text + normChunk,
      });

      metrics.appendTextFastPaths += 1;

      return publishPreviewOk([updated], lastPreviewSnapshot.diagnostics);
    }

    const grammar = probeMarkdownTailGrammar(runtime);
    const leadingWs = /^\s*/.exec(inlineBody)?.[0] ?? '';
    const contentSource = inlineBody.slice(leadingWs.length);
    const inlineHasDef = hasCompleteDefinitionOutsideCode(inlineBody);
    const healed = inlineHasDef
      ? healDefinitionTail(contentSource, runtime.formats.tags, grammar.math)
      : healMarkdownTail(contentSource, {
          grammar,
          incompleteLinks,
          mode: 'inline',
          tags: runtime.formats.tags,
        });

    tailHealedLast = healed.modified;
    const trimmedHealed = healed.rawHtmlTail
      ? healed.healed.replace(/^[ \t\n\r]+|[\n\r]+$/g, '')
      : healed.healed.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '');

    if (!trimmedHealed) {
      return publishPreviewOk(
        parseInlineWhitespace(leadingWs),
        diagnostics.warnings()
      );
    }

    metrics.fullTailParses += 1;
    const parsed = parseFragment(
      runtime,
      trimmedHealed,
      { inline: true, lossPolicy: 'allow', suppressEndTagRepair: true },
      diagnostics
    );

    if (!parsed.nodes) {
      return publishPreviewError(diagnostics.all());
    }

    const blocks = snapshotBlocks(runtime, parsed.nodes);
    const first = blocks[0];
    const paragraphType = getMarkdownParagraphType(runtime.registry);

    if (
      blocks.length !== 1 ||
      !ElementApi.isElement(first) ||
      first.type !== paragraphType
    ) {
      diagnostics.report({
        actual: blocks.length,
        code: 'markdown-inline-blocks',
        message:
          blocks.length > 1
            ? `Inline Markdown produced ${blocks.length} blocks. Use parseSlice for block content.`
            : `Inline Markdown produced a "${ElementApi.isElement(first) ? first.type : 'text'}" block. Use parseSlice for block content.`,
        severity: 'error',
      });

      return publishPreviewError(diagnostics.all());
    }

    const rawInlineNodes: Descendant[] = [
      ...parseInlineWhitespace(leadingWs),
      ...first.children,
    ];
    const inlineNodes = stripHeldSuffix(
      rawInlineNodes,
      healed.heldSuffix,
      runtime
    );

    try {
      runtime.state.schema.assertFragment(inlineNodes);
    } catch (error) {
      reportSchemaInvalid(error, diagnostics);

      return publishPreviewError(diagnostics.all());
    }

    return publishPreviewOk(inlineNodes, diagnostics.warnings());
  };

  const updateBlocksPreview = (
    runtime: MarkdownRuntime,
    normChunk: string
  ): MarkdownStreamSnapshot => {
    const diagnostics = new MarkdownDiagnostics();

    if (exceedsByteLimit(diagnostics)) {
      return publishPreviewError(diagnostics.all());
    }

    const prevCommittedCount = committedBlocks.length;

    const invalidateForDefinition = () => {
      hasDefinition = true;
      if (committedSegments.length > 0 || tableState || fenceState) {
        committedSegments = [];
        committedBlocks = [];
        committedEnd = 0;
        committedLines = 0;
        committedSyntaxNodes = 0;
        rejectedBoundaries = new Set();
        tableBailedAt = -1;
        tableState = null;
        fenceState = null;
      }
    };

    const textHit = tryParagraphFastPath(runtime, normChunk);

    if (textHit) return textHit;

    const fenceHit = tryOpenFenceFastPath(runtime, normChunk);

    if (fenceHit) return fenceHit;

    const grammar = probeMarkdownTailGrammar(runtime);

    if (!fenceState) {
      const tableHit = tryIncrementalTable(runtime, grammar);

      if (tableHit) return tableHit;
    }

    const canSegment = canUseLocalFastPath(runtime);

    if (canSegment) {
      const candidates = proposeSegmentBoundaries(
        normalizedSource,
        committedEnd,
        runtime.formats.tags
      );

      for (const boundary of candidates) {
        if (rejectedBoundaries.has(boundary)) continue;
        const segmentText = normalizedSource.slice(committedEnd, boundary);
        const segDiag = new MarkdownDiagnostics();
        const remainingNodes = Math.max(
          1,
          policyLimits.maxNodes - committedSyntaxNodes
        );
        const parsedSeg = parseFragment(
          runtime,
          segmentText,
          {
            limits: { ...policyLimits, maxNodes: remainingNodes },
            lossPolicy: 'allow',
            positionShift: { lines: committedLines, offset: committedEnd },
            previousRootSibling: committedSegments.at(-1)?.lastRoot ?? null,
          },
          segDiag
        );

        if (!parsedSeg.nodes || segDiag.failure()) break;
        if (parsedSeg.hasDefinition) {
          invalidateForDefinition();
          break;
        }
        const lastRoot = parsedSeg.roots.at(-1) ?? null;
        const segWarnings = segDiag.warnings();

        if (
          holdsSegmentOpen(segmentText, lastRoot, committedLines) ||
          !inSourceOrder(parsedSeg.roots) ||
          hasUnplacedDiagnostic(segWarnings) ||
          hasUnclosedTagDiagnostic(segWarnings)
        ) {
          rejectedBoundaries.add(boundary);
          continue;
        }
        const blocks = snapshotBlocks(runtime, parsedSeg.nodes);
        const validated = validatePreviewBlocks(runtime, blocks, segDiag);

        // Never commit schema-repaired segments: finish() must validate them strictly.
        if (!validated || validated.repaired) {
          rejectedBoundaries.add(boundary);
          break;
        }

        committedSegments.push({
          diagnostics: segWarnings,
          lastRoot,
        });
        committedBlocks.push(...validated.nodes);
        committedLines += countLinesBefore(segmentText, segmentText.length);
        committedEnd = boundary;
        committedSyntaxNodes += Math.max(0, parsedSeg.syntaxNodes - 1);
        rejectedBoundaries = new Set();
        tableBailedAt = -1;
        tableState = null;
        fenceState = null;
      }

      if (
        !hasDefinition &&
        !fenceState &&
        committedBlocks.length > prevCommittedCount
      ) {
        const tableHit = tryIncrementalTable(runtime, grammar);

        if (tableHit) return tableHit;
      }
    }

    const parseTailPass = (): MarkdownStreamSnapshot => {
      const tail = normalizedSource.slice(committedEnd);
      const healed = hasCompleteDefinitionOutsideCode(tail)
        ? healDefinitionTail(tail, runtime.formats.tags, grammar.math)
        : healMarkdownTail(tail, {
            grammar,
            incompleteLinks,
            mode: 'blocks',
            tags: runtime.formats.tags,
          });

      tailHealedLast = healed.modified;

      let tailBlocks: readonly Descendant[] = [];
      const tailDiag = new MarkdownDiagnostics();

      if (healed.healed.length > 0) {
        metrics.fullTailParses += 1;
        const remainingNodes = Math.max(
          1,
          policyLimits.maxNodes - committedSyntaxNodes
        );
        const parsedTail = parseFragment(
          runtime,
          healed.healed,
          {
            limits: { ...policyLimits, maxNodes: remainingNodes },
            lossPolicy: 'allow',
            positionShift: { lines: committedLines, offset: committedEnd },
            previousRootSibling: committedSegments.at(-1)?.lastRoot ?? null,
            suppressEndTagRepair: true,
          },
          tailDiag
        );

        if (!parsedTail.nodes || tailDiag.failure()) {
          return publishPreviewError([
            ...committedSegments.flatMap((s) => s.diagnostics),
            ...rebaseLimitDiagnostics(tailDiag.all(), policyLimits.maxNodes),
          ]);
        }
        if (!hasDefinition && parsedTail.hasDefinition) {
          const hadCommitted =
            committedSegments.length > 0 ||
            tableState !== null ||
            fenceState !== null;

          invalidateForDefinition();
          if (hadCommitted) return parseTailPass();
        }
        const blocks = snapshotBlocks(runtime, parsedTail.nodes);
        const validated = validatePreviewBlocks(runtime, blocks, tailDiag);

        if (!validated) {
          return publishPreviewError([
            ...committedSegments.flatMap((s) => s.diagnostics),
            ...rebaseLimitDiagnostics(tailDiag.all(), policyLimits.maxNodes),
          ]);
        }
        tailBlocks = stripHeldSuffix(
          validated.nodes,
          healed.heldSuffix,
          runtime
        );
      }

      maybeTrackOpenFence(runtime, tail, tailBlocks);

      return publishPreviewOk(
        [...committedBlocks, ...tailBlocks],
        [
          ...committedSegments.flatMap((s) => s.diagnostics),
          ...tailDiag.warnings(),
        ]
      );
    };

    return parseTailPass();
  };

  const appendWithRuntime = (
    runtime: MarkdownRuntime,
    chunk: string,
    runtimeReset: boolean
  ): MarkdownStreamSnapshot => {
    if (!chunk) {
      if (!runtimeReset && lastPreviewSnapshot !== null) {
        return lastPreviewSnapshot;
      }

      return mode === 'inline'
        ? updateInlinePreview(runtime, '')
        : updateBlocksPreview(runtime, '');
    }

    if (lastFinalResult !== null) {
      resetInternalState();
    }
    const normChunk = appendNormalized(chunk);
    const byteUpdate = utf8ByteLength(chunk, pendingHighSurrogate);

    rawSource += chunk;
    rawByteLength += byteUpdate.bytes;
    pendingHighSurrogate = byteUpdate.endsHighSurrogate;
    normalizedSource += normChunk;

    return mode === 'inline'
      ? updateInlinePreview(runtime, normChunk)
      : updateBlocksPreview(runtime, normChunk);
  };

  const runAppend = (chunk: string): MarkdownStreamSnapshot =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) =>
      appendWithRuntime(runtime, chunk, ensureRuntimeBound(runtime))
    );

  const publishFinalResult = (
    result: MarkdownSliceParseResult<V>
  ): MarkdownSliceParseResult<V> => {
    lastFinalResult = result;

    return result;
  };

  const runFinish = (): MarkdownSliceParseResult<V> =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) => {
      const runtimeReset = ensureRuntimeBound(runtime);

      tableState = null;
      fenceState = null;

      if (!runtimeReset && lastFinalResult !== null) {
        return lastFinalResult;
      }

      if (mode === 'inline') {
        const result = parseMarkdownInlineWithRuntime(runtime, rawSource, {
          limits: policyLimits,
          lossPolicy: finishLossPolicy,
        }) as MarkdownSliceParseResult<V>;

        return publishFinalResult(result);
      }

      const diagnostics = new MarkdownDiagnostics();

      if (exceedsByteLimit(diagnostics)) {
        const ordered = partitionErrorFirstDiagnostics(diagnostics.all());

        if (!ordered) {
          throw new Error(
            'Failed Markdown stream finish must contain at least one error diagnostic.'
          );
        }

        return publishFinalResult(
          Object.freeze({ diagnostics: ordered, ok: false })
        );
      }

      const canReuseCommitted =
        lastPreviewSnapshot?.ok === true &&
        committedSegments.length > 0 &&
        canUseLocalFastPath(runtime) &&
        (finishLossPolicy === 'allow' ||
          committedSegments.every((seg) => seg.diagnostics.length === 0));

      if (canReuseCommitted) {
        const tail = normalizedSource.slice(committedEnd);
        const remainingNodes = Math.max(
          1,
          policyLimits.maxNodes - committedSyntaxNodes
        );
        const tailDiag = new MarkdownDiagnostics();
        const parsedTail = tail
          ? parseFragment(
              runtime,
              tail,
              {
                limits: { ...policyLimits, maxNodes: remainingNodes },
                lossPolicy: finishLossPolicy,
                positionShift: { lines: committedLines, offset: committedEnd },
                previousRootSibling: committedSegments.at(-1)?.lastRoot ?? null,
              },
              tailDiag
            )
          : {
              hasDefinition: false,
              nodes: [] as readonly Descendant[],
              roots: [],
              syntaxNodes: 0,
            };

        if (
          parsedTail.nodes &&
          !tailDiag.failure() &&
          !parsedTail.hasDefinition
        ) {
          const tailBlocks = snapshotBlocks(runtime, parsedTail.nodes);
          const unlanded =
            landsMarkdownParagraph(runtime.registry) &&
            findMarkdownParagraph(tailBlocks, []);

          if (!unlanded) {
            try {
              const schema: MarkdownRuntime['state']['schema'] =
                runtime.state.schema;

              schema.assertFragment(tailBlocks);
              const allNodes = deepFreezeNode([
                ...committedBlocks,
                ...tailBlocks,
              ]);
              const slice = createValidatedContentSlice(
                allNodes,
                runtime.state.schema
              ) as ContentSlice<V>;
              const allWarnings = Object.freeze([
                ...committedSegments.flatMap((s) => s.diagnostics),
                ...tailDiag.warnings(),
              ]);

              return publishFinalResult(
                Object.freeze({
                  diagnostics: allWarnings,
                  ok: true,
                  slice,
                })
              );
            } catch {
              // Fall through to whole-source validation for accurate full-slice diagnostics.
            }
          }
        }
      }

      const fresh = parseMarkdownSliceWithRuntime(runtime, rawSource, {
        limits: policyLimits,
        lossPolicy: finishLossPolicy,
      });

      if (!fresh.ok) {
        return publishFinalResult(fresh);
      }

      const freshNodes = fresh.slice.content;
      const keepPrefix =
        lastPreviewSnapshot?.ok === true &&
        committedBlocks.length > 0 &&
        freshNodes.length >= committedBlocks.length &&
        sameUpToListIds(
          committedBlocks,
          freshNodes.slice(0, committedBlocks.length)
        );

      if (keepPrefix) {
        const tailNodes = freshNodes.slice(committedBlocks.length);
        const mergedNodes = deepFreezeNode([...committedBlocks, ...tailNodes]);
        const slice = createValidatedContentSlice(
          mergedNodes,
          runtime.state.schema
        ) as ContentSlice<V>;

        return publishFinalResult(
          Object.freeze({
            diagnostics: fresh.diagnostics,
            ok: true,
            slice,
          })
        );
      }

      return publishFinalResult(fresh as MarkdownSliceParseResult<V>);
    });

  const runReset = () => {
    rawSource = '';
    rawByteLength = 0;
    pendingHighSurrogate = false;
    normalizedSource = '';
    pendingCr = false;
    resetInternalState();
  };

  const runSet = (source: string): MarkdownStreamSnapshot =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) => {
      const runtimeReset = ensureRuntimeBound(runtime);

      if (source === rawSource) {
        if (!runtimeReset && lastPreviewSnapshot !== null) {
          return lastPreviewSnapshot;
        }

        return mode === 'inline'
          ? updateInlinePreview(runtime, '')
          : updateBlocksPreview(runtime, '');
      }
      if (source.startsWith(rawSource) && lastFinalResult === null) {
        return appendWithRuntime(
          runtime,
          source.slice(rawSource.length),
          runtimeReset
        );
      }
      rawSource = '';
      rawByteLength = 0;
      pendingHighSurrogate = false;
      normalizedSource = '';
      pendingCr = false;
      resetInternalState();

      const normChunk = appendNormalized(source);
      const byteUpdate = utf8ByteLength(source);

      rawSource = source;
      rawByteLength = byteUpdate.bytes;
      pendingHighSurrogate = byteUpdate.endsHighSurrogate;
      normalizedSource = normChunk;

      return mode === 'inline'
        ? updateInlinePreview(runtime, normChunk)
        : updateBlocksPreview(runtime, normChunk);
    });

  const stream: MarkdownStream<V> = Object.freeze({
    append: runAppend,
    finish: runFinish,
    reset: runReset,
    set: runSet,
    get source() {
      return rawSource;
    },
  });

  streamMetrics.set(stream, metrics);

  return stream;
};
