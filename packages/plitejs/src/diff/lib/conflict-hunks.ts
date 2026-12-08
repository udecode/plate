import type { Value } from '../..';
import { isElementNode, type JsonNode } from '../../core/change/tokens';
import { storedElementIdOf } from '../../core/stored-element-id';
import type { EditorStateSchemaApi } from '../../interfaces/editor';
import type {
  ComparisonSnapshot,
  ComparisonSpan,
  MergeConflict,
  MergeConflictProperty,
  MergeConflictReason,
  MergeRegion,
  MergeResolution,
  MergeResult,
  PreparedDiff,
} from './comparison-types';
import { merge } from './merge';

/** Valid resolution choices for a three-way semantic `ConflictHunk`. */
export type ConflictHunkChoice = 'both' | 'current' | 'custom' | 'incoming';

/** Semantic three-way conflict hunk projected from a `MergeConflict`. */
export type ConflictHunk<V extends Value = Value> = Readonly<{
  base: ReadonlyArray<MergeRegion<V>>;
  baseText: string;
  blockIds: readonly string[];
  choices: readonly ConflictHunkChoice[];
  current: ReadonlyArray<MergeRegion<V>>;
  currentText: string;
  id: string;
  incoming: ReadonlyArray<MergeRegion<V>>;
  incomingText: string;
  previewSpans: readonly ComparisonSpan[];
  properties?: readonly MergeConflictProperty[];
  reason: MergeConflictReason;
  root: string | null;
}>;

/** Explicit resolution choice for a `ConflictHunk`, reusing `MergeResolution` directly. */
export type ConflictHunkResolution<V extends Value = Value> =
  MergeResolution<V>;

const collectNodeText = (node: JsonNode, out: string[]): void => {
  if (typeof node.text === 'string') {
    out.push(node.text);
    return;
  }
  if (!isElementNode(node)) return;
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    if (!child) continue;
    if (i > 0 && isElementNode(child) && out.length > 0) {
      out.push('\n');
    }
    collectNodeText(child, out);
  }
};

const collectNodeIds = (node: JsonNode, out: Set<string>): void => {
  if (!isElementNode(node)) return;
  const id = storedElementIdOf(node);
  if (id !== undefined) out.add(id);
  for (const child of node.children) {
    collectNodeIds(child, out);
  }
};

/** Extracts readable plain text from one side's `MergeRegion` list. */
export const mergeRegionText = <V extends Value = Value>(
  regions: ReadonlyArray<MergeRegion<V>>
): string => {
  const parts: string[] = [];

  for (const region of regions) {
    const { content } = region.content as unknown as {
      content?: readonly JsonNode[];
    };
    if (!Array.isArray(content)) continue;
    const regionParts: string[] = [];
    for (const node of content) {
      collectNodeText(node, regionParts);
    }
    const text = regionParts.join('');
    if (text.length > 0) parts.push(text);
  }

  return parts.join('\n');
};

const collectRegionBlockIds = <V extends Value>(
  regions: ReadonlyArray<MergeRegion<V>>,
  out: Set<string>
): void => {
  for (const region of regions) {
    const { content } = region.content as unknown as {
      content?: readonly JsonNode[];
    };
    if (Array.isArray(content)) {
      for (const node of content) {
        collectNodeIds(node, out);
      }
    }
    if (region.placement.parentId !== null) {
      out.add(region.placement.parentId);
    }
  }
};

/** Projects one `MergeConflict` into a semantic `ConflictHunk` with text previews and block IDs. */
export const conflictHunkOf = <V extends Value = Value>(
  conflict: MergeConflict<V>
): ConflictHunk<V> => {
  const blockIdSet = new Set<string>();

  collectRegionBlockIds(conflict.base, blockIdSet);
  collectRegionBlockIds(conflict.current, blockIdSet);
  collectRegionBlockIds(conflict.incoming, blockIdSet);

  const root =
    conflict.previewSpans[0]?.root ??
    conflict.base[0]?.span.root ??
    conflict.current[0]?.span.root ??
    conflict.incoming[0]?.span.root ??
    null;

  return Object.freeze({
    base: conflict.base,
    baseText: mergeRegionText(conflict.base),
    blockIds: Object.freeze([...blockIdSet]),
    choices: conflict.choices,
    current: conflict.current,
    currentText: mergeRegionText(conflict.current),
    id: conflict.id,
    incoming: conflict.incoming,
    incomingText: mergeRegionText(conflict.incoming),
    previewSpans: conflict.previewSpans,
    ...(conflict.properties ? { properties: conflict.properties } : {}),
    reason: conflict.reason,
    root,
  });
};

/** Projects all conflicts of a `merge()` result into semantic `ConflictHunk`s (`[]` when clean or blocked). */
export const conflictHunksOf = <V extends Value = Value>(
  result: MergeResult<V>
): ReadonlyArray<ConflictHunk<V>> => {
  if (result.kind !== 'conflicts') return Object.freeze([]);

  return Object.freeze(result.conflicts.map(conflictHunkOf));
};

/** Result of rebasing a Patchwork-style branch Change Request against current head via `merge()`. */
export type RebaseChangeRequestBranchResult<V extends Value = Value> =
  | Readonly<{
      diff: PreparedDiff<V>;
      hunks: readonly [];
      status: 'rebased';
    }>
  | Readonly<{
      hunks: ReadonlyArray<ConflictHunk<V>>;
      preview: ComparisonSnapshot<V>['document'];
      status: 'conflicted';
    }>
  | Readonly<{
      reason: Extract<MergeResult<V>, { kind: 'blocked' }>['reason'];
      status: 'blocked';
    }>;

/**
 * Rebases a Patchwork-style branch Change Request content snapshot (`base` -> `branch`)
 * against the live `current` document via three-way `merge()`, surfacing semantic
 * `ConflictHunk`s and `preview` when conflicts remain.
 */
export const rebaseChangeRequestBranch = async <V extends Value = Value>(
  input: Readonly<{
    base: unknown;
    branch: unknown;
    current: unknown;
    resolutions?: ReadonlyArray<ConflictHunkResolution<V>>;
    schema: EditorStateSchemaApi<V>;
    signal?: AbortSignal;
    workLimit?: number;
  }>
): Promise<RebaseChangeRequestBranchResult<V>> => {
  const merged = await merge<V>({
    base: input.base,
    current: input.current,
    incoming: input.branch,
    resolutions: input.resolutions,
    schema: input.schema,
    signal: input.signal,
    workLimit: input.workLimit,
  });

  if (merged.kind === 'ready') {
    return Object.freeze({
      diff: merged.diff,
      hunks: Object.freeze([] as const),
      status: 'rebased',
    });
  }

  if (merged.kind === 'blocked') {
    return Object.freeze({
      reason: merged.reason,
      status: 'blocked',
    });
  }

  return Object.freeze({
    hunks: conflictHunksOf(merged),
    preview: merged.preview,
    status: 'conflicted',
  });
};
