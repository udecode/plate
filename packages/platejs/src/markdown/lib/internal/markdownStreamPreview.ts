import { type Descendant, isTextNode } from '../../../core';
import type { MarkdownStreamSnapshot } from '../types';
import { MarkdownDiagnostics } from './markdownDiagnostics';
import { BYTE_ORDER_MARK } from './markdownFrontmatter';
import { deliverMarkdownInline } from './markdownParse';
import {
  LEADING_WHITESPACE,
  reportSchemaInvalid,
  snapshotBlocks,
  whitespace,
} from './markdownParseCore';
import type { MarkdownRuntime } from './markdownRuntime';
import {
  countLinesBefore,
  hasCompleteDefinitionOutsideCode,
  hasUnclosedTagDiagnostic,
  hasUnplacedDiagnostic,
  healDefinitionTail,
  holdsSegmentOpen,
  inSourceOrder,
  PROSE_START_GUARD_RE,
  PROSE_TRIGGER_RE,
  proposeSegmentBoundaries,
  rebaseStreamLimitDiagnostics,
  stripHeldSuffix,
  validateStreamPreviewBlocks,
} from './markdownStreamBoundaries';
import {
  maybeTrackOpenFence,
  tryOpenFenceFastPath,
  tryParagraphFastPath,
} from './markdownStreamFastPaths';
import {
  canUseLocalFastPath,
  deepFreezeNode,
  exceedsByteLimit,
  isDefaultDecoder,
  parseFragment,
  publishPreviewError,
  publishPreviewOk,
  resetCommitState,
  type StreamState,
} from './markdownStreamState';
import { tryIncrementalTable } from './markdownStreamTable';
import { healMarkdownTail, probeMarkdownTailGrammar } from './markdownTailHeal';

export const updateInlinePreview = (
  state: StreamState,
  runtime: MarkdownRuntime,
  normChunk: string
): MarkdownStreamSnapshot => {
  const diagnostics = new MarkdownDiagnostics();

  if (exceedsByteLimit(state, diagnostics)) {
    return publishPreviewError(state, diagnostics);
  }

  const inlineBody = state.normalizedSource.startsWith(BYTE_ORDER_MARK)
    ? state.normalizedSource.slice(1)
    : state.normalizedSource;
  const trimmed = inlineBody.trim();

  if (!trimmed) {
    return publishPreviewOk(
      state,
      whitespace(inlineBody),
      diagnostics.warnings()
    );
  }

  if (
    state.lastPreviewSnapshot?.ok &&
    normChunk &&
    !/\s$/.test(normChunk) &&
    !state.tailHealedLast &&
    !PROSE_TRIGGER_RE.test(normChunk) &&
    !PROSE_TRIGGER_RE.test(state.normalizedSource) &&
    !PROSE_START_GUARD_RE.test(state.normalizedSource) &&
    canUseLocalFastPath(state, runtime, {
      allowCr: true,
      allowDefinition: true,
    }) &&
    isDefaultDecoder(runtime, 'paragraph', 'markdown') &&
    state.lastPreviewSnapshot.nodes.length === 1 &&
    isTextNode(state.lastPreviewSnapshot.nodes[0]) &&
    Object.keys(state.lastPreviewSnapshot.nodes[0]).length === 1 &&
    !/\s$/.test(state.lastPreviewSnapshot.nodes[0].text) &&
    state.lastPreviewSnapshot.nodes[0].text ===
      state.normalizedSource.slice(
        0,
        state.normalizedSource.length - normChunk.length
      )
  ) {
    const updated: Descendant = deepFreezeNode({
      text: state.lastPreviewSnapshot.nodes[0].text + normChunk,
    });

    state.metrics.appendTextFastPaths += 1;

    return publishPreviewOk(
      state,
      [updated],
      state.lastPreviewSnapshot.diagnostics
    );
  }

  const grammar = probeMarkdownTailGrammar(runtime);
  const leadingWs = LEADING_WHITESPACE.exec(inlineBody)?.[0] ?? '';
  const contentSource = inlineBody.slice(leadingWs.length);
  const inlineHasDef = hasCompleteDefinitionOutsideCode(inlineBody);
  const healed = inlineHasDef
    ? healDefinitionTail(contentSource, runtime.formats.tags, grammar.math)
    : healMarkdownTail(contentSource, {
        grammar,
        incompleteLinks: state.incompleteLinks,
        mode: 'inline',
        tags: runtime.formats.tags,
      });

  state.tailHealedLast = healed.modified;
  const trimmedHealed = healed.rawHtmlTail
    ? healed.healed.replace(/^[ \t\n\r]+|[\n\r]+$/g, '')
    : healed.healed.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '');

  if (!trimmedHealed) {
    return publishPreviewOk(
      state,
      whitespace(leadingWs),
      diagnostics.warnings()
    );
  }

  state.metrics.fullTailParses += 1;
  const parsed = parseFragment(
    state,
    runtime,
    trimmedHealed,
    { inline: true, lossPolicy: 'allow', suppressEndTagRepair: true },
    diagnostics
  );

  if (!parsed.nodes) {
    return publishPreviewError(state, diagnostics);
  }

  const rawInlineNodes = deliverMarkdownInline(
    runtime,
    inlineBody,
    parsed.nodes,
    diagnostics,
    false
  );

  if (!rawInlineNodes) {
    return publishPreviewError(state, diagnostics);
  }

  const inlineNodes = stripHeldSuffix(
    rawInlineNodes,
    healed.heldSuffix,
    runtime
  );

  try {
    runtime.state.schema.assertFragment(inlineNodes);
  } catch (error) {
    reportSchemaInvalid(error, diagnostics);

    return publishPreviewError(state, diagnostics);
  }

  return publishPreviewOk(state, inlineNodes, diagnostics.warnings());
};

export const updateBlocksPreview = (
  state: StreamState,
  runtime: MarkdownRuntime,
  normChunk: string
): MarkdownStreamSnapshot => {
  const diagnostics = new MarkdownDiagnostics();

  if (exceedsByteLimit(state, diagnostics)) {
    return publishPreviewError(state, diagnostics);
  }

  const prevCommittedCount = state.committedBlocks.length;

  const invalidateForDefinition = () => {
    state.hasDefinition = true;
    if (
      state.committedSegments.length > 0 ||
      state.tableState ||
      state.fenceState
    ) {
      resetCommitState(state);
    }
  };

  const textHit = tryParagraphFastPath(state, runtime, normChunk);

  if (textHit) return textHit;

  const fenceHit = tryOpenFenceFastPath(state, runtime, normChunk);

  if (fenceHit) return fenceHit;

  const grammar = probeMarkdownTailGrammar(runtime);

  if (!state.fenceState) {
    const tableHit = tryIncrementalTable(state, runtime, grammar);

    if (tableHit) return tableHit;
  }

  if (canUseLocalFastPath(state, runtime)) {
    const candidates = proposeSegmentBoundaries(
      state.normalizedSource,
      state.committedEnd,
      runtime.formats.tags
    );

    for (const boundary of candidates) {
      if (state.rejectedBoundaries.has(boundary)) continue;
      const segmentText = state.normalizedSource.slice(
        state.committedEnd,
        boundary
      );
      const segDiag = new MarkdownDiagnostics();
      const remainingNodes = Math.max(
        1,
        state.policyLimits.maxNodes - state.committedSyntaxNodes
      );
      const parsedSeg = parseFragment(
        state,
        runtime,
        segmentText,
        {
          limits: { ...state.policyLimits, maxNodes: remainingNodes },
          lossPolicy: 'allow',
          positionShift: {
            lines: state.committedLines,
            offset: state.committedEnd,
          },
          previousRootSibling: state.committedSegments.at(-1)?.lastRoot ?? null,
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
        holdsSegmentOpen(segmentText, lastRoot, state.committedLines) ||
        !inSourceOrder(parsedSeg.roots) ||
        hasUnplacedDiagnostic(segWarnings) ||
        hasUnclosedTagDiagnostic(segWarnings)
      ) {
        state.rejectedBoundaries.add(boundary);
        continue;
      }
      const blocks = snapshotBlocks(runtime, parsedSeg.nodes);
      const validated = validateStreamPreviewBlocks(runtime, blocks, segDiag);

      // Never commit schema-repaired segments: finish() must validate them strictly.
      if (!validated || validated.repaired) {
        state.rejectedBoundaries.add(boundary);
        break;
      }

      state.committedSegments.push({
        diagnostics: segWarnings,
        lastRoot,
      });
      state.committedBlocks.push(...validated.nodes);
      state.committedLines += countLinesBefore(segmentText, segmentText.length);
      state.committedEnd = boundary;
      state.committedSyntaxNodes += Math.max(0, parsedSeg.syntaxNodes - 1);
      state.rejectedBoundaries = new Set();
      state.tableBailedAt = -1;
      state.tableState = null;
      state.fenceState = null;
    }

    if (
      !state.hasDefinition &&
      !state.fenceState &&
      state.committedBlocks.length > prevCommittedCount
    ) {
      const tableHit = tryIncrementalTable(state, runtime, grammar);

      if (tableHit) return tableHit;
    }
  }

  const parseTailPass = (): MarkdownStreamSnapshot => {
    const tail = state.normalizedSource.slice(state.committedEnd);
    const healed = hasCompleteDefinitionOutsideCode(tail)
      ? healDefinitionTail(tail, runtime.formats.tags, grammar.math)
      : healMarkdownTail(tail, {
          grammar,
          incompleteLinks: state.incompleteLinks,
          mode: 'blocks',
          tags: runtime.formats.tags,
        });

    state.tailHealedLast = healed.modified;

    let tailBlocks: readonly Descendant[] = [];
    const tailDiag = new MarkdownDiagnostics();

    if (healed.healed.length > 0) {
      state.metrics.fullTailParses += 1;
      const remainingNodes = Math.max(
        1,
        state.policyLimits.maxNodes - state.committedSyntaxNodes
      );
      const parsedTail = parseFragment(
        state,
        runtime,
        healed.healed,
        {
          limits: { ...state.policyLimits, maxNodes: remainingNodes },
          lossPolicy: 'allow',
          positionShift: {
            lines: state.committedLines,
            offset: state.committedEnd,
          },
          previousRootSibling: state.committedSegments.at(-1)?.lastRoot ?? null,
          suppressEndTagRepair: true,
        },
        tailDiag
      );

      if (!parsedTail.nodes || tailDiag.failure()) {
        return publishPreviewError(state, [
          ...state.committedSegments.flatMap((s) => s.diagnostics),
          ...rebaseStreamLimitDiagnostics(
            tailDiag.all(),
            state.committedSyntaxNodes,
            state.policyLimits.maxNodes
          ),
        ]);
      }
      if (!state.hasDefinition && parsedTail.hasDefinition) {
        const hadCommitted =
          state.committedSegments.length > 0 ||
          state.tableState !== null ||
          state.fenceState !== null;

        invalidateForDefinition();
        if (hadCommitted) return parseTailPass();
      }
      const blocks = snapshotBlocks(runtime, parsedTail.nodes);
      const validated = validateStreamPreviewBlocks(runtime, blocks, tailDiag);

      if (!validated) {
        return publishPreviewError(state, [
          ...state.committedSegments.flatMap((s) => s.diagnostics),
          ...rebaseStreamLimitDiagnostics(
            tailDiag.all(),
            state.committedSyntaxNodes,
            state.policyLimits.maxNodes
          ),
        ]);
      }
      tailBlocks = stripHeldSuffix(validated.nodes, healed.heldSuffix, runtime);
    }

    maybeTrackOpenFence(state, runtime, tail, tailBlocks);

    return publishPreviewOk(
      state,
      [...state.committedBlocks, ...tailBlocks],
      [
        ...state.committedSegments.flatMap((s) => s.diagnostics),
        ...tailDiag.warnings(),
      ]
    );
  };

  return parseTailPass();
};
