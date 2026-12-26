import type { Descendant, Editor } from '../../../core';
import {
  assertOptionsObject,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../interchange/conversion-laws';
import type {
  MarkdownContentSlice,
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamOptions,
  MarkdownStreamSnapshot,
  Value,
} from '../types';
import { sameUpToListIds } from './listHelpers';
import { MarkdownDiagnostics } from './markdownDiagnostics';
import { landsMarkdownParagraph } from './markdownParagraph';
import {
  parseMarkdownInlineWithRuntime,
  parseMarkdownSliceWithRuntime,
} from './markdownParse';
import {
  failedMarkdownParse,
  findMarkdownParagraph,
  snapshotBlocks,
} from './markdownParseCore';
import {
  type MarkdownRuntime,
  type MarkdownRuntimeState,
  samePlugins,
  withMarkdownRuntime,
} from './markdownRuntime';
import {
  updateBlocksPreview,
  updateInlinePreview,
} from './markdownStreamPreview';
import {
  canUseLocalFastPath,
  createStreamState,
  deepFreezeNode,
  exceedsByteLimit,
  ingestChunk,
  parseFragment,
  resetAllState,
  resetInternalState,
  streamMetrics,
} from './markdownStreamState';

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

  const state = createStreamState<V>({
    finishLossPolicy: resolveLossPolicy(options.lossPolicy),
    incompleteLinks,
    mode,
    policyLimits: resolveTextParseLimits('Markdown', options.limits),
  });

  const updatePreview = (
    runtime: MarkdownRuntime,
    normChunk: string
  ): MarkdownStreamSnapshot =>
    state.mode === 'inline'
      ? updateInlinePreview(state, runtime, normChunk)
      : updateBlocksPreview(state, runtime, normChunk);

  const ensureRuntimeBound = (runtime: MarkdownRuntime): boolean => {
    const ownerStates = getOwnerStates();
    const hadBinding = state.boundFormats !== null;
    const same =
      state.boundFormats === runtime.formats &&
      samePlugins(
        { remarkPlugins: state.boundRemarkPlugins },
        runtime.options.remarkPlugins
      ) &&
      state.boundOwnerStates.length === ownerStates.length &&
      state.boundOwnerStates.every(
        (entry, index) => entry === ownerStates[index]
      );

    if (!same) {
      state.boundFormats = runtime.formats;
      state.boundRemarkPlugins = runtime.options.remarkPlugins;
      state.boundOwnerStates = ownerStates;
      if (hadBinding) {
        resetInternalState(state);

        return true;
      }
    }

    return false;
  };

  const appendWithRuntime = (
    runtime: MarkdownRuntime,
    chunk: string,
    runtimeReset: boolean
  ): MarkdownStreamSnapshot => {
    if (!chunk) {
      if (!runtimeReset && state.lastPreviewSnapshot !== null) {
        return state.lastPreviewSnapshot;
      }

      return updatePreview(runtime, '');
    }

    if (state.lastFinalResult !== null) {
      resetInternalState(state);
    }

    return updatePreview(runtime, ingestChunk(state, chunk));
  };

  const runAppend = (chunk: string): MarkdownStreamSnapshot =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) =>
      appendWithRuntime(runtime, chunk, ensureRuntimeBound(runtime))
    );

  const publishFinalResult = (
    result: MarkdownSliceParseResult<V>
  ): MarkdownSliceParseResult<V> => {
    state.lastFinalResult = result;

    return result;
  };

  const runFinish = (): MarkdownSliceParseResult<V> =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) => {
      const runtimeReset = ensureRuntimeBound(runtime);

      state.tableState = null;
      state.fenceState = null;

      if (!runtimeReset && state.lastFinalResult !== null) {
        return state.lastFinalResult;
      }

      if (state.mode === 'inline') {
        const result = parseMarkdownInlineWithRuntime(
          runtime,
          state.rawSource,
          {
            limits: state.policyLimits,
            lossPolicy: state.finishLossPolicy,
          }
        ) as MarkdownSliceParseResult<V>;

        return publishFinalResult(result);
      }

      const diagnostics = new MarkdownDiagnostics();

      if (exceedsByteLimit(state, diagnostics)) {
        return publishFinalResult(failedMarkdownParse(diagnostics));
      }

      const canReuseCommitted =
        state.lastPreviewSnapshot?.ok === true &&
        state.committedSegments.length > 0 &&
        canUseLocalFastPath(state, runtime) &&
        (state.finishLossPolicy === 'allow' ||
          state.committedSegments.every((seg) => seg.diagnostics.length === 0));

      if (canReuseCommitted) {
        const tail = state.normalizedSource.slice(state.committedEnd);
        const remainingNodes = Math.max(
          1,
          state.policyLimits.maxNodes - state.committedSyntaxNodes
        );
        const tailDiag = new MarkdownDiagnostics();
        const parsedTail = tail
          ? parseFragment(
              state,
              runtime,
              tail,
              {
                limits: { ...state.policyLimits, maxNodes: remainingNodes },
                lossPolicy: state.finishLossPolicy,
                positionShift: {
                  lines: state.committedLines,
                  offset: state.committedEnd,
                },
                previousRootSibling:
                  state.committedSegments.at(-1)?.lastRoot ?? null,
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
                ...state.committedBlocks,
                ...tailBlocks,
              ]);
              const slice = Object.freeze({
                content: allNodes,
                openEnd: 0,
                openStart: 0,
              }) as unknown as MarkdownContentSlice<V>;
              const allWarnings = Object.freeze([
                ...state.committedSegments.flatMap((s) => s.diagnostics),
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

      const fresh = parseMarkdownSliceWithRuntime(runtime, state.rawSource, {
        limits: state.policyLimits,
        lossPolicy: state.finishLossPolicy,
      });

      if (!fresh.ok) {
        return publishFinalResult(fresh);
      }

      const freshNodes = fresh.slice.content;
      const keepPrefix =
        state.lastPreviewSnapshot?.ok === true &&
        state.committedBlocks.length > 0 &&
        freshNodes.length >= state.committedBlocks.length &&
        sameUpToListIds(
          state.committedBlocks,
          freshNodes.slice(0, state.committedBlocks.length)
        );

      if (keepPrefix) {
        const tailNodes = freshNodes.slice(state.committedBlocks.length);
        const mergedNodes = deepFreezeNode([
          ...state.committedBlocks,
          ...tailNodes,
        ]);
        const slice = Object.freeze({
          content: mergedNodes,
          openEnd: 0,
          openStart: 0,
        }) as unknown as MarkdownContentSlice<V>;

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
    resetAllState(state);
  };

  const runSet = (source: string): MarkdownStreamSnapshot =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) => {
      const runtimeReset = ensureRuntimeBound(runtime);

      if (source === state.rawSource) {
        if (!runtimeReset && state.lastPreviewSnapshot !== null) {
          return state.lastPreviewSnapshot;
        }

        return updatePreview(runtime, '');
      }
      if (
        source.startsWith(state.rawSource) &&
        state.lastFinalResult === null
      ) {
        return appendWithRuntime(
          runtime,
          source.slice(state.rawSource.length),
          runtimeReset
        );
      }
      resetAllState(state);

      return updatePreview(runtime, ingestChunk(state, source));
    });

  const stream: MarkdownStream<V> = Object.freeze({
    append: runAppend,
    finish: runFinish,
    reset: runReset,
    set: runSet,
    get source() {
      return state.rawSource;
    },
  });

  streamMetrics.set(stream, state.metrics);

  return stream;
};
