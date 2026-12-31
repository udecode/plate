import {
  type LiveBlockSpecShape,
  type LiveBlockStateModel,
  type SanitizeLiveBlockCoreOptions,
  sanitizeLiveBlockSpecCore as sanitizeSpec,
} from '../live-block/core';
import {
  applySafeLiveBlockSpecPatchesCore as applyPatches,
  createLiveBlockSpecStreamCore as createSpecStream,
  type LiveBlockExportCoreOptions,
  type LiveBlockSpecPatchApplier,
  liveBlockSpecToMarkdownCore as specToMarkdown,
  liveBlockSpecToPlainTextCore as specToPlainText,
} from '../live-block/state';
import { checkExplainerSvg } from './source-validation';

export {
  getLiveBlockStateByPath,
  isSafeLiveBlockUrl,
  LIVE_BLOCK_COMPUTED_FUNCTIONS,
  type LiveBlockComputedFunction,
  type LiveBlockPatch,
  type LiveBlockPatchOp,
  type LiveBlockPathReader,
  type LiveBlockPropResolutionContext,
  type LiveBlockPropResolver,
  type LiveBlockSpecShape,
  type LiveBlockStateMode,
  type LiveBlockStateModel,
  type LiveBlockUIElement,
  type LiveBlockUrlRole,
  type LiveBlockVisibilityEvaluator,
  MAX_LIVE_BLOCK_ARRAY_INDEX,
  MAX_LIVE_BLOCK_BYTES,
  MAX_LIVE_BLOCK_DEPTH,
  MAX_LIVE_BLOCK_NODES,
  MAX_LIVE_BLOCK_REPEAT_ITEMS,
  type SanitizeLiveBlockCoreOptions,
  sanitizeStatePath,
} from '../live-block/core';
export {
  LIVE_BLOCK_SPEC_SCHEMA_VERSION,
  type LiveBlockExportCoreOptions,
  type LiveBlockSpecPatchApplier,
  mergeLiveBlockState,
  normalizeLiveBlockRecordValue,
  normalizeLiveBlockSpec,
  sanitizeSpecPatch,
  setLiveBlockStateByPath,
} from '../live-block/state';

const withSvg = <T extends SanitizeLiveBlockCoreOptions>(options: T): T => ({
  checkSvg: checkExplainerSvg,
  ...options,
});

/**
 * Pure runtime-neutral validator and sanitizer for a live block spec graph.
 * Enforces byte, depth, expanded-node, and repeat-item budgets, prototype-key
 * bans, URL allowlists, and post-resolution Diagram/Formula safety.
 */
export const sanitizeLiveBlockSpecCore = (
  raw: unknown,
  options: SanitizeLiveBlockCoreOptions
): LiveBlockSpecShape | null => sanitizeSpec(raw, withSvg(options));

/**
 * Apply one or more RFC 6902 SpecStream patches to a detached copy of `spec`
 * and re-sanitize the resulting tree. Returns `null` if any patch is unsafe.
 */
export const applySafeLiveBlockSpecPatchesCore = <
  TSpec extends LiveBlockSpecShape,
>(
  spec: TSpec,
  patches: readonly unknown[],
  applySpecPatch: LiveBlockSpecPatchApplier<TSpec>,
  options: SanitizeLiveBlockCoreOptions
): LiveBlockSpecShape | null =>
  applyPatches(spec, patches, applySpecPatch, withSvg(options));

/**
 * Stateful progressive SpecStream accumulator for newline-delimited RFC 6902
 * JSON patches. Keeps a bounded detached draft so elements added on one line
 * remain available when a subsequent line attaches them to a parent's
 * `children`, while only ever emitting a fully sanitized spec.
 */
export const createLiveBlockSpecStreamCore = <TSpec extends LiveBlockSpecShape>(
  initialSpec: TSpec,
  applySpecPatch: LiveBlockSpecPatchApplier<TSpec>,
  options: SanitizeLiveBlockCoreOptions
) => createSpecStream(initialSpec, applySpecPatch, withSvg(options));

/** Deterministic Markdown exporter for a live block spec. */
export const liveBlockSpecToMarkdownCore = (
  rawSpec: unknown,
  options: LiveBlockExportCoreOptions,
  overrideState?: LiveBlockStateModel
): string => specToMarkdown(rawSpec, withSvg(options), overrideState);

/** Deterministic plain-text exporter for search, clipboard, and `/llms.txt`. */
export const liveBlockSpecToPlainTextCore = (
  rawSpec: unknown,
  options: LiveBlockExportCoreOptions,
  overrideState?: LiveBlockStateModel
): string => specToPlainText(rawSpec, withSvg(options), overrideState);
