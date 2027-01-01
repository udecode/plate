'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Undo2Icon,
} from 'lucide-react';
import {
  decorationFacet,
  definePlugin,
  type DocumentJSON,
  type Editor,
  type EditorOptions,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type Plugin,
  provide,
  rootsReplace,
  type Slice,
  span,
  valueOf,
  widthOf,
} from 'platejs';
import {
  type ApplyDiffResult,
  applyDiff,
  compare,
  type ComparedChange,
  type MergeConflict,
  type MergeConflictReason,
  type MergeInput,
  type MergeRegion,
  type MergeResolution,
  type MergeResult,
  merge,
} from 'platejs/diff';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import { PlateView, EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

type MergeChoice = MergeResolution['choice'];

const emptyPlugins: readonly Plugin[] = [];
const noResolutions: readonly MergeResolution[] = [];

const reasonLabels: Record<MergeConflictReason, string> = {
  'delete-edit': 'Delete vs edit',
  placement: 'Move conflict',
  property: 'Property conflict',
  root: 'Root conflict',
  schema: 'Schema conflict',
  structure: 'Structure conflict',
  'text-overlap': 'Text overlap',
};

const choiceLabels: Record<MergeChoice, string> = {
  both: 'Keep both',
  current: 'Keep current',
  custom: 'Custom',
  incoming: 'Take incoming',
};

const landedLabels: Record<MergeChoice, string> = {
  both: 'Kept both',
  current: 'Kept current',
  custom: 'Custom text',
  incoming: 'Took incoming',
};

const blockedMessages: Record<
  Extract<MergeResult, { kind: 'blocked' }>['reason'],
  string
> = {
  identity: 'Block identities do not match across these versions',
  resolution: 'A conflict choice is out of date',
  schema: 'The merged document breaks the editor schema',
  unsupported: 'This structure cannot be merged automatically',
  'work-limit': 'The versions differ too much to compare',
};

type MergeNotice = Readonly<{ detail: string; stale: boolean; title: string }>;

const describeRefusal = (
  outcome: Extract<ApplyDiffResult, { kind: 'blocked' | 'stale' }>
): MergeNotice => {
  if (outcome.kind === 'stale') {
    return {
      detail:
        outcome.reason === 'room-head'
          ? 'Refresh to merge the latest synced text'
          : 'Refresh to merge the latest text',
      stale: true,
      title: 'Document changed',
    };
  }

  return {
    detail:
      outcome.reason === 'write-policy'
        ? 'The editor is read-only or in suggesting mode'
        : outcome.reason === 'room-unavailable'
          ? 'Reconnect to the sync room first'
          : 'This result could not be applied safely',
    stale: false,
    title: 'Merge blocked',
  };
};

const formatPropertyValue = (value: unknown): string => {
  if (value === undefined) return 'unset';
  if (typeof value === 'string') return value;

  return JSON.stringify(value) ?? 'unset';
};

const countOf = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

const regionNodes = (regions: readonly MergeRegion[]) =>
  regions.flatMap((region) => region.content.value.children);

const textOf = (nodes: readonly NodeJSON[]): string =>
  nodes.map(nodeText).join('\n');

// Reuses the conflicting block's type and properties around the custom text.
const createCustomSlice = (conflict: MergeConflict, text: string): Slice => {
  const template = [
    ...regionNodes(conflict.current),
    ...regionNodes(conflict.incoming),
    ...regionNodes(conflict.base),
  ].find((node) => 'type' in node);
  const props = Object.fromEntries(
    Object.entries(template ?? { type: 'paragraph' }).filter(
      ([key]) => key !== 'children' && key !== 'id'
    )
  );

  return {
    openEnd: 0,
    openStart: 0,
    value: {
      children: [
        { ...props, children: [{ text }] },
      ] as unknown as readonly NodeJSON[],
    },
  };
};

/** `at` is the word position across both texts, unique within one diff. */
type DiffSegment = Readonly<{ at: number }> &
  (Readonly<{ added: string; removed: string }> | Readonly<{ same: string }>);

const diffWords = (before: string, after: string): readonly DiffSegment[] => {
  const left = before.split(/(\s+)/u).filter(Boolean);
  const right = after.split(/(\s+)/u).filter(Boolean);

  if (left.length * right.length > 250_000) {
    return [{ added: after, at: 0, removed: before }];
  }

  const table = Array.from(
    { length: left.length + 1 },
    () => new Uint16Array(right.length + 1)
  );

  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        left[i] === right[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const segments: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  const change = (removed: string, added: string) => {
    const last = segments.at(-1);
    const gap = segments.at(-2);

    if (last && 'removed' in last) {
      segments[segments.length - 1] = {
        added: last.added + added,
        at: last.at,
        removed: last.removed + removed,
      };
    } else if (last && gap && 'removed' in gap && last.same.trim() === '') {
      // A space between two changed words joins them, so a rewritten phrase
      // reads as one change.
      segments.splice(-2, 2, {
        added: gap.added + last.same + added,
        at: gap.at,
        removed: gap.removed + last.same + removed,
      });
    } else {
      segments.push({ added, at: i + j, removed });
    }
  };

  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      const last = segments.at(-1);

      if (last && 'same' in last) {
        segments[segments.length - 1] = {
          at: last.at,
          same: last.same + left[i],
        };
      } else {
        segments.push({ at: i + j, same: left[i] });
      }
      i += 1;
      j += 1;
    } else if (
      j >= right.length ||
      (i < left.length && table[i + 1][j] >= table[i][j + 1])
    ) {
      change(left[i], '');
      i += 1;
    } else {
      change('', right[j]);
      j += 1;
    }
  }

  return segments;
};

const describeBaseChange = (
  baseText: string,
  currentText: string
): string | null => {
  const base = baseText.trim();

  if (!base || base === currentText.trim()) return null;

  const segments = diffWords(baseText, currentText);
  const first = segments.findIndex((segment) => !('same' in segment));
  let last = -1;

  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (!('same' in segments[i])) {
      last = i;
      break;
    }
  }

  if (first === -1 || last === -1) return null;

  let phrase = segments
    .slice(first, last + 1)
    .map((segment) => ('same' in segment ? segment.same : segment.removed))
    .join('')
    .trim();

  if (!phrase) return null;

  const preceding = first > 0 ? segments[first - 1] : undefined;

  if (
    preceding &&
    'same' in preceding &&
    (phrase.length < 16 || /^\d/u.test(phrase))
  ) {
    const leadWord = preceding.same.trim().split(/\s+/u).at(-1);

    if (leadWord) phrase = `${leadWord} ${phrase}`;
  }

  return `Edited while drafting · was: ${phrase}`;
};

const resolvedWordHighlights = (
  nodes: readonly DocumentNode[],
  baselineText: string,
  id: string,
  targetStart: number
): Highlight[] => {
  const resolvedText = nodes
    .map((node) => nodeText(node as NodeJSON))
    .join('\n');
  const segments = diffWords(baselineText, resolvedText);
  const changedRanges: Array<Readonly<{ end: number; start: number }>> = [];
  let cursor = 0;

  for (const segment of segments) {
    if ('same' in segment) {
      cursor += segment.same.length;
    } else if (segment.added) {
      const start = cursor;
      const end = cursor + segment.added.length;

      if (segment.added.trim()) changedRanges.push({ end, start });
      cursor = end;
    }
  }

  if (changedRanges.length === 0) return [];

  const spans: Highlight[] = [];
  let tokenPos = targetStart;
  let charPos = 0;

  const visit = (node: DocumentNode) => {
    const from = tokenPos;
    const to = from + tokenSizeOf(node);

    if (typeof node.text === 'string') {
      const leafStart = charPos;
      const leafEnd = leafStart + node.text.length;

      for (const range of changedRanges) {
        const start = Math.max(range.start, leafStart) - leafStart;
        const end = Math.min(range.end, leafEnd) - leafStart;

        if (start < end) {
          spans.push({
            from: from + 1 + start,
            id,
            kind: 'resolved',
            to: from + 1 + end,
          });
        }
      }
      charPos = leafEnd;
    } else {
      tokenPos = from + 1;
      for (const child of childrenOf(node)) visit(child);
    }

    tokenPos = to;
  };

  nodes.forEach((node, index) => {
    if (index > 0) charPos += 1;
    visit(node);
  });

  return spans;
};

type DocumentNode = Readonly<{
  children?: unknown;
  text?: unknown;
  type?: unknown;
}>;

const childrenOf = (node: DocumentNode): readonly DocumentNode[] =>
  Array.isArray(node.children) ? node.children : [];

const tokenSizes = new WeakMap<object, number>();

// Each node opens and closes with one token, and text adds one per UTF-16
// unit, matching the coordinate of `ComparisonSpan`.
const tokenSizeOf = (node: DocumentNode): number => {
  const cached = tokenSizes.get(node);

  if (cached !== undefined) return cached;

  const size =
    typeof node.text === 'string'
      ? node.text.length + 2
      : childrenOf(node).reduce(
          (total, child) => total + tokenSizeOf(child),
          2
        );

  tokenSizes.set(node, size);

  return size;
};

const headingAt = (
  blocks: readonly NodeJSON[],
  offset: number
): string | null => {
  let position = 0;
  let title: string | null = null;

  for (const block of blocks) {
    if (position > offset) break;
    if ('type' in block && block.type === 'heading') title = nodeText(block);
    position += tokenSizeOf(block);
  }

  return title;
};

const blockAt = (blocks: readonly NodeJSON[], offset: number | undefined) => {
  if (offset === undefined) return null;
  let position = 0;

  for (const block of blocks) {
    position += tokenSizeOf(block);
    if (position > offset) return block;
  }

  return null;
};

type Highlight = Readonly<{
  from: number;
  id: string;
  kind: 'auto' | 'conflict' | 'resolved';
  to: number;
}>;

type AutoMergedEdit = Readonly<{
  after: string;
  before: string;
  id: string;
  title: string | null;
}>;

type ReviewedConflict = Readonly<{
  conflict: MergeConflict;
  title: string | null;
}>;

type MergeReview = Readonly<{
  autoMerged: readonly AutoMergedEdit[];
  conflicts: readonly ReviewedConflict[];
  document: DocumentJSON;
  highlights: readonly Highlight[];
  resolutions: readonly MergeResolution[];
  result: MergeResult;
}>;

const resolvedNodes = (
  conflict: MergeConflict,
  resolution: MergeResolution
): readonly NodeJSON[] => {
  if (resolution.choice === 'custom') return resolution.content.value.children;

  return [
    ...(resolution.choice === 'incoming' ? [] : regionNodes(conflict.current)),
    ...(resolution.choice === 'current' ? [] : regionNodes(conflict.incoming)),
  ];
};

const changedSpans = ({ after, effects }: ComparedChange) => {
  const text = effects.filter(({ kind }) => kind === 'text');

  return text.length > 0 ? text.flatMap((effect) => effect.after) : after;
};

// The merge without choices keeps the current side of every conflict, so all
// it changes in `current` merged automatically. A choice then only replaces its
// own conflict block, which moves the later highlights by the size difference.
const reviewMerge = async (
  input: Omit<MergeInput, 'current' | 'resolutions'> &
    Readonly<{
      current: DocumentJSON;
      resolutions: readonly MergeResolution[];
      signal: AbortSignal;
    }>
): Promise<MergeReview | null> => {
  const { current, resolutions, signal, ...versions } = input;
  const failed = (
    result: Extract<MergeResult, { kind: 'blocked' }>
  ): MergeReview => ({
    autoMerged: [],
    conflicts: [],
    document: current,
    highlights: [],
    resolutions,
    result,
  });

  try {
    const baseline = await merge({ ...versions, current, signal });

    if (baseline.kind === 'blocked') return failed(baseline);

    const conflicts = baseline.kind === 'conflicts' ? baseline.conflicts : [];
    const conflictIds = new Set(conflicts.map(({ id }) => id));
    const choices = new Map(
      resolutions.flatMap((item) =>
        conflictIds.has(item.conflictId)
          ? [[item.conflictId, item] as const]
          : []
      )
    );
    const result =
      choices.size > 0
        ? await merge({
            ...versions,
            current,
            resolutions: [...choices.values()],
            signal,
          })
        : baseline;

    if (result.kind === 'blocked') return failed(result);

    const automatic: DocumentJSON =
      baseline.kind === 'conflicts' ? baseline.preview : baseline.diff.after;
    const { changes } = await compare({
      after: automatic,
      before: current,
      signal,
    });

    if (signal.aborted) return null;

    const conflictSpans = conflicts.flatMap(({ id, previewSpans }) =>
      previewSpans.flatMap(({ from, root, to }) =>
        root === null ? [{ from, id, to }] : []
      )
    );
    const autoChanges = changes.filter(
      ({ after, before }) =>
        [...after, ...before].every(({ root }) => root === null) &&
        !after.some((itemSpan) =>
          conflictSpans.some(
            ({ from, to }) => itemSpan.from < to && itemSpan.to > from
          )
        )
    );
    const autoSpans = autoChanges.flatMap((change) =>
      changedSpans(change).map(({ from, to }) => ({ from, id: change.id, to }))
    );
    const highlights: Highlight[] = [];
    let source = 0;
    let target = 0;

    for (const block of automatic.children) {
      const size = tokenSizeOf(block);
      const start = source;
      const conflictId = conflictSpans.find(({ from }) => from === start)?.id;
      const conflict = conflicts.find(({ id }) => id === conflictId);
      const choice = conflict && choices.get(conflict.id);
      const nextSize =
        conflict && choice
          ? resolvedNodes(conflict, choice).reduce(
              (total, node) => total + tokenSizeOf(node),
              0
            )
          : size;

      if (conflict) {
        if (choice) {
          const chosenNodes = resolvedNodes(conflict, choice);
          const baselineText =
            choice.choice === 'current'
              ? textOf(regionNodes(conflict.incoming))
              : textOf(regionNodes(conflict.current));

          highlights.push(
            ...resolvedWordHighlights(
              chosenNodes,
              baselineText,
              conflict.id,
              target
            )
          );
        } else {
          highlights.push({
            from: target,
            id: conflict.id,
            kind: 'conflict',
            to: target + nextSize,
          });
        }
      } else {
        for (const { from, id, to } of autoSpans) {
          if (from < start + size && to > start) {
            highlights.push({
              from: from - start + target,
              id,
              kind: 'auto',
              to: to - start + target,
            });
          }
        }
      }
      source += size;
      target += nextSize;
    }

    return {
      autoMerged: autoChanges.map(({ after, before, id }) => {
        const landed = blockAt(automatic.children, after[0]?.from);
        const replaced = blockAt(current.children, before[0]?.from);

        return {
          after: landed ? nodeText(landed) : '',
          before: replaced ? nodeText(replaced) : '',
          id,
          title: after[0]
            ? headingAt(automatic.children, after[0].from)
            : headingAt(current.children, before[0]?.from ?? 0),
        };
      }),
      conflicts: conflicts.map((conflict) => ({
        conflict,
        title: headingAt(
          automatic.children,
          conflict.previewSpans[0]?.from ?? 0
        ),
      })),
      document:
        result.kind === 'conflicts' ? result.preview : result.diff.after,
      highlights,
      resolutions,
      result,
    };
  } catch {
    return signal.aborted
      ? null
      : failed({ kind: 'blocked', reason: 'unsupported' });
  }
};

type PaintedRange = Readonly<{
  end: number;
  id: string;
  kind: Highlight['kind'];
  start: number;
}>;

// Text inside an element a highlight covers is painted whole, and text a
// highlight only partly covers is painted over the covered range. Keys are
// text paths joined with commas.
const paintHighlights = (
  children: readonly DocumentNode[],
  highlights: readonly Highlight[]
) => {
  const texts = new Map<string, readonly PaintedRange[]>();
  let position = 0;

  const visit = (node: DocumentNode, path: readonly number[]) => {
    const from = position;
    const to = from + tokenSizeOf(node);

    if (!highlights.some((item) => item.from < to && item.to > from)) {
      position = to;
      return;
    }

    if (typeof node.text === 'string') {
      const { text } = node;
      const ranges = highlights.flatMap(
        ({ from: start, id, kind, to: end }) => {
          const offset = Math.max(start - from - 1, 0);
          const covered = text.slice(offset, Math.max(end - from - 1, offset));
          const first = offset + covered.length - covered.trimStart().length;
          const last = offset + covered.trimEnd().length;

          return first < last ? [{ end: last, id, kind, start: first }] : [];
        }
      );

      if (ranges.length > 0) texts.set(path.join(','), ranges);
    } else {
      position = from + 1;
      childrenOf(node).forEach((child, index) => {
        visit(child, [...path, index]);
      });
    }

    position = to;
  };

  children.forEach((node, index) => {
    visit(node, [index]);
  });

  return texts;
};

const highlightAttributes = (
  { id, kind }: PaintedRange,
  activeId: string | null
) =>
  kind === 'auto'
    ? { 'data-merge-auto': 'true', 'data-merge-auto-id': id }
    : {
        'data-merge-conflict-active': id === activeId ? 'true' : undefined,
        'data-merge-conflict-id': id,
        'data-merge-conflict-state':
          kind === 'resolved' ? 'resolved' : 'unresolved',
      };

// One instance per preview editor. Plate repaints only changed nodes, so a
// new highlight set or active conflict refreshes every node's decorations.
// Decorations rather than element props carry the paint for that reason.
const createMergeHighlight = () => {
  const refreshers = new Set<() => void>();
  let state: Readonly<{
    activeId: string | null;
    highlights: readonly Highlight[];
  }> = { activeId: null, highlights: [] };
  const paints = new WeakMap<
    object,
    Readonly<{
      highlights: readonly Highlight[];
      texts: ReturnType<typeof paintHighlights>;
    }>
  >();

  const textsOf = (children: readonly DocumentNode[]) => {
    const cached = paints.get(children);

    if (cached?.highlights === state.highlights) return cached.texts;

    const texts = paintHighlights(children, state.highlights);

    paints.set(children, { highlights: state.highlights, texts });

    return texts;
  };

  return {
    plugin: definePlugin({
      key: 'mergePreviewHighlight',
      build() {
        return [
          provide(decorationFacet, {
            decorate({ state: editorState }) {
              const { children } = valueOf(editorState);
              const texts = textsOf(children);
              if (texts.size === 0) return [];
              const result: Array<{
                readonly kind: 'mark';
                readonly range: ReturnType<typeof span>;
                readonly spec: {
                  readonly attrs: Readonly<Record<string, string>>;
                  readonly tag: string;
                };
              }> = [];
              const walkNodes = (
                nodes: readonly NodeJSON[],
                path: readonly number[],
                basePos: number
              ) => {
                let pos = basePos;
                for (let i = 0; i < nodes.length; i += 1) {
                  const node = nodes[i];
                  const nextPath = [...path, i];
                  if (isTextNode(node)) {
                    const painted = texts.get(nextPath.join(','));
                    if (painted) {
                      for (const range of painted) {
                        const rawAttrs = highlightAttributes(
                          range,
                          state.activeId
                        );
                        const attrs: Record<string, string> = {};
                        for (const [k, v] of Object.entries(rawAttrs)) {
                          if (v !== undefined) attrs[k] = v;
                        }
                        result.push({
                          kind: 'mark',
                          range: span(pos + range.start, pos + range.end),
                          spec: { attrs, tag: 'span' },
                        });
                      }
                    }
                  } else if (isElementNode(node)) {
                    walkNodes(node.children, nextPath, pos + 1);
                  }
                  pos += widthOf(editorState, node);
                }
              };
              walkNodes(children, [], 0);
              return result;
            },
            observe: ({ refresh }) => {
              refreshers.add(refresh);
              return () => {
                refreshers.delete(refresh);
              };
            },
            pluginKey: 'mergePreviewHighlight',
          }),
        ];
      },
    }),
    setState: (next: typeof state) => {
      if (
        next.activeId === state.activeId &&
        next.highlights === state.highlights
      ) {
        return;
      }
      state = next;
      for (const refresh of refreshers) refresh();
    },
  };
};

const highlightClassName = cn(
  '**:data-merge-auto:rounded-xs **:data-merge-auto:bg-editor-insert/18 **:data-merge-auto:box-decoration-clone',
  '**:data-merge-conflict-id:rounded-xs **:data-merge-conflict-id:box-decoration-clone',
  '**:data-[merge-conflict-state=unresolved]:bg-amber-500/18 **:data-[merge-conflict-state=resolved]:bg-blue-500/18 dark:**:data-[merge-conflict-state=resolved]:bg-blue-400/25',
  '[&_[data-merge-conflict-active][data-merge-conflict-state=unresolved]]:bg-amber-500/28'
);

const scrollIntoPane = (
  pane: HTMLElement | null,
  attribute:
    | 'data-conflict-id'
    | 'data-merge-auto-id'
    | 'data-merge-conflict-id',
  id: string
) => {
  Array.from(pane?.querySelectorAll(`[${attribute}]`) ?? [])
    .find((element) => element.getAttribute(attribute) === id)
    ?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : 'smooth',
      block: 'nearest',
    });
};

const describeStatus = ({
  autoMerged,
  conflicts,
  incomingLabel,
  notice,
  phase,
  result,
  unresolved,
}: {
  autoMerged: number;
  conflicts: number;
  incomingLabel: string;
  notice: MergeNotice | null;
  phase: 'comparing' | 'drafting' | 'merged' | 'stale' | MergeResult['kind'];
  result: MergeResult | undefined;
  unresolved: number;
}): Readonly<{ detail: string; title: string }> => {
  const merges = autoMerged > 0 && `${autoMerged} auto-merged`;
  const summary = [
    conflicts > 0 && `${countOf(conflicts, 'conflict')} resolved`,
    merges,
  ]
    .filter(Boolean)
    .join(', ');

  switch (phase) {
    case 'comparing': {
      return { detail: '', title: 'Comparing changes' };
    }
    case 'conflicts': {
      const resolved = conflicts - unresolved;

      return {
        detail: [resolved > 0 && `${resolved} resolved`, merges]
          .filter(Boolean)
          .join(', '),
        title: `${countOf(unresolved, 'conflict')} left`,
      };
    }
    case 'drafting': {
      return {
        detail: 'Keep editing while it writes',
        title: `${incomingLabel} in progress`,
      };
    }
    case 'merged': {
      return { detail: summary, title: 'Merged in one step' };
    }
    case 'ready': {
      return summary
        ? { detail: summary, title: 'Ready to merge' }
        : { detail: 'Both versions match', title: 'Nothing to merge' };
    }
    default: {
      return (
        notice ?? {
          detail:
            result?.kind === 'blocked' ? blockedMessages[result.reason] : '',
          title: 'Merge blocked',
        }
      );
    }
  }
};

const focusMergeView = (event: PointerEvent) => {
  const container = event.currentTarget;
  const target = event.target instanceof Element ? event.target : null;

  if (
    !(container instanceof HTMLElement) ||
    target?.closest(
      'a, button, input, select, summary, textarea, [contenteditable="true"], [tabindex]:not([tabindex="-1"])'
    )
  ) {
    return;
  }
  container.focus({ preventScroll: true });
};

/** One side of a word diff, or both sides inline when `side` is omitted. */
function WordDiff({
  segments,
  side,
}: {
  segments: readonly DiffSegment[];
  side?: 'current' | 'incoming';
}) {
  return segments.map((segment) => {
    const isSame = 'same' in segment;
    const removed = isSame || side === 'incoming' ? '' : segment.removed;
    const added = isSame || side === 'current' ? '' : segment.added;
    // Space around a changed phrase stays unpainted, or it shows as a stub of
    // color where the line wraps.
    const [lead] = /^\s*/u.exec(removed || added) ?? [''];
    const [tail] = /\s*$/u.exec(added || removed) ?? [''];

    return (
      <React.Fragment key={segment.at}>
        {isSame ? segment.same : lead}
        {removed && (
          <del
            className={cn(
              'rounded-xs bg-editor-delete/15 box-decoration-clone',
              side ? 'no-underline' : 'decoration-editor-delete/60'
            )}
          >
            {removed.trim()}
          </del>
        )}
        {removed && added && ' '}
        {added && (
          <ins className="rounded-xs bg-editor-insert/18 box-decoration-clone no-underline">
            {added.trim()}
          </ins>
        )}
        {!isSame && tail}
      </React.Fragment>
    );
  });
}

function ConflictSide({
  baseNote,
  hint,
  label,
  segments,
  side,
  state,
}: {
  baseNote?: string | null;
  hint: string;
  label: string;
  segments: readonly DiffSegment[];
  side: 'current' | 'incoming';
  /** `undefined` until the conflict has a choice. */
  state?: 'chosen' | 'unchosen';
}) {
  const empty = segments.every((segment) =>
    'same' in segment
      ? segment.same === ''
      : !(side === 'current' ? segment.removed : segment.added)
  );

  return (
    <div
      className={cn(
        'rounded-md border bg-muted/25 px-2.5 py-2 transition-colors',
        state === 'chosen' && 'border-foreground/25 bg-background',
        state === 'unchosen' && 'text-muted-foreground'
      )}
      data-merge-side={side}
      data-state={state}
    >
      <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate font-medium">{label}</span>
        {hint !== label && <span className="shrink-0">{hint}</span>}
      </div>
      <p className="text-sm break-words whitespace-pre-line">
        {empty ? (
          <span className="text-muted-foreground italic">Deleted</span>
        ) : (
          <WordDiff segments={segments} side={side} />
        )}
      </p>
      {baseNote && (
        <p className="mt-1.5 border-t border-border/60 pt-1.5 text-[11px] leading-snug text-muted-foreground">
          {baseNote}
        </p>
      )}
    </div>
  );
}

function MergeCardHeader({
  children,
  isActive,
  onReveal,
  title,
}: {
  children: React.ReactNode;
  isActive?: boolean;
  onReveal?: () => void;
  title: string;
}) {
  return (
    <div className="flex min-h-6 items-center justify-between gap-2">
      {onReveal ? (
        <button
          aria-current={isActive || undefined}
          className="min-w-0 cursor-pointer truncate rounded-xs text-start text-sm font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onReveal}
          type="button"
        >
          {title}
        </button>
      ) : (
        <span className="min-w-0 truncate text-sm font-semibold">{title}</span>
      )}
      {children}
    </div>
  );
}

function ChangeCard({
  after,
  badge,
  before,
  onReveal,
  title,
  tone,
}: {
  after: string;
  badge: string;
  before: string;
  onReveal?: () => void;
  title: string;
  tone: 'auto' | 'choice';
}) {
  return (
    <article
      aria-label={`${badge}: ${title}`}
      className="space-y-1.5 rounded-lg border bg-background p-3"
      data-slot="merge-change"
      data-tone={tone}
    >
      <MergeCardHeader onReveal={onReveal} title={title}>
        <span
          className={cn(
            'shrink-0 rounded-sm px-1.5 py-0.5 text-xs font-medium',
            tone === 'auto'
              ? 'bg-editor-insert/10 text-editor-insert'
              : 'bg-muted text-muted-foreground'
          )}
        >
          {badge}
        </span>
      </MergeCardHeader>
      <p className="text-sm break-words whitespace-pre-line">
        <WordDiff segments={diffWords(before, after)} />
      </p>
    </article>
  );
}

function ConflictCard({
  children,
  choice,
  conflict,
  currentLabel,
  incomingLabel,
  isActive,
  onChoose,
  onReveal,
  title,
}: {
  /** The custom text field, while the custom choice is selected. */
  children?: React.ReactNode;
  choice: MergeChoice | undefined;
  conflict: MergeConflict;
  currentLabel: string;
  incomingLabel: string;
  isActive: boolean;
  onChoose: (choice: MergeChoice) => void;
  onReveal: () => void;
  title: string;
}) {
  const currentText = textOf(regionNodes(conflict.current));
  const incomingText = textOf(regionNodes(conflict.incoming));
  const baseNote = describeBaseChange(
    textOf(regionNodes(conflict.base)),
    currentText
  );
  const segments = diffWords(currentText, incomingText);
  const sideState = (side: 'current' | 'incoming') =>
    choice && (choice === side || choice === 'both' ? 'chosen' : 'unchosen');

  return (
    <article
      aria-label={`${title}: ${reasonLabels[conflict.reason]}`}
      className={cn(
        'scroll-m-3 space-y-3 rounded-lg border bg-background p-3 transition-colors',
        !choice && (isActive ? 'border-amber-500/60' : 'border-amber-500/30')
      )}
      data-active={isActive || undefined}
      data-conflict-id={conflict.id}
      data-conflict-reason={conflict.reason}
      data-slot="merge-conflict"
      data-state={choice ? 'resolved' : 'unresolved'}
    >
      <MergeCardHeader isActive={isActive} onReveal={onReveal} title={title}>
        <span className="flex shrink-0 items-center gap-2 text-xs font-medium">
          {conflict.reason !== 'text-overlap' && (
            <span className="rounded-sm bg-muted px-1.5 py-0.5 text-muted-foreground">
              {reasonLabels[conflict.reason]}
            </span>
          )}
          {choice ? (
            <span className="flex items-center gap-1 text-editor-insert">
              <CheckIcon aria-hidden="true" className="size-3.5" />
              Resolved
            </span>
          ) : (
            <span className="text-amber-700 dark:text-amber-400">
              Needs choice
            </span>
          )}
        </span>
      </MergeCardHeader>

      {conflict.properties && conflict.properties.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border bg-muted/25 px-2.5 py-2 text-xs">
          {conflict.properties.map((property) => (
            <React.Fragment key={property.key}>
              <dt className="font-mono text-muted-foreground">
                {property.key}
              </dt>
              <dd className="break-words">
                {currentLabel}:{' '}
                <code>{formatPropertyValue(property.current)}</code> vs{' '}
                {incomingLabel}:{' '}
                <code>{formatPropertyValue(property.incoming)}</code>
              </dd>
            </React.Fragment>
          ))}
        </dl>
      )}

      <div className="grid gap-2 @lg/merge:grid-cols-2 @3xl/merge:grid-cols-1">
        <ConflictSide
          baseNote={baseNote}
          hint="Current"
          label={currentLabel}
          segments={segments}
          side="current"
          state={sideState('current')}
        />
        <ConflictSide
          hint="Incoming"
          label={incomingLabel}
          segments={segments}
          side="incoming"
          state={sideState('incoming')}
        />
      </div>

      <div
        aria-label={`Resolve ${title}`}
        className="grid grid-cols-2 gap-1.5 @lg/merge:grid-cols-4 @3xl/merge:grid-cols-2"
        role="group"
      >
        {conflict.choices.map((item) => (
          <Button
            key={item}
            aria-pressed={choice === item}
            className={cn(
              'w-full last:odd:col-span-2',
              choice === item &&
                'border border-transparent text-foreground shadow-none'
            )}
            onClick={() => onChoose(item)}
            size="sm"
            variant={choice === item ? 'secondary' : 'outline'}
          >
            {choice === item && <CheckIcon aria-hidden="true" />}
            {choiceLabels[item]}
          </Button>
        ))}
      </div>

      {children}
    </article>
  );
}

const documentBlocks = (
  document: DocumentJSON | EditorOptions['initialValue'] | null
): readonly NodeJSON[] => {
  if (!document) return [];
  if (Array.isArray(document)) return document;

  return 'children' in document ? document.children : [];
};

// The blocks a streaming draft has changed so far, matched by position like
// `merge()` does.
const draftedBlocks = (
  base: DocumentJSON,
  incoming: DocumentJSON | EditorOptions['initialValue'] | null
) => {
  let title: string | null = null;

  return documentBlocks(incoming).flatMap((block, index) => {
    const source = base.children.at(index);
    const text = nodeText(block);

    if ('type' in block && block.type === 'heading') title = text;

    return source && nodeText(source) === text ? [] : [{ index, text, title }];
  });
};

function DraftProgress({
  base,
  incoming,
}: {
  base: DocumentJSON;
  incoming: DocumentJSON | EditorOptions['initialValue'] | null;
}) {
  const blocks = draftedBlocks(base, incoming);

  return (
    <div aria-busy="true" className="space-y-3" data-slot="merge-draft">
      {blocks.map(({ index, text, title }, position) => (
        <article
          key={index}
          className="space-y-1.5 rounded-lg border bg-background p-3"
        >
          <MergeCardHeader title={title ?? `Change ${position + 1}`}>
            <span className="shrink-0 text-xs text-muted-foreground">
              {position === blocks.length - 1 ? 'Writing' : 'Drafted'}
            </span>
          </MergeCardHeader>
          <p className="text-sm break-words whitespace-pre-line">
            {text}
            {position === blocks.length - 1 && (
              <span
                aria-hidden="true"
                className="ms-1 inline-block size-2 rounded-full bg-primary align-middle motion-safe:animate-pulse"
              />
            )}
          </p>
        </article>
      ))}
      {blocks.length === 0 && (
        <div className="space-y-2.5 rounded-lg border bg-background p-3">
          <div className="h-3.5 w-2/5 rounded-xs bg-muted motion-safe:animate-pulse" />
          <div className="h-3 w-full rounded-xs bg-muted motion-safe:animate-pulse" />
          <div className="h-3 w-4/5 rounded-xs bg-muted motion-safe:animate-pulse" />
        </div>
      )}
    </div>
  );
}

const sameDocument = (left: DocumentJSON, right: DocumentJSON) =>
  left === right ||
  (left.children.length === right.children.length &&
    left.children.every(
      (block, index) =>
        block === right.children[index] ||
        JSON.stringify(block) === JSON.stringify(right.children[index])
    ) &&
    JSON.stringify(left.roots ?? {}) === JSON.stringify(right.roots ?? {}));

type LandedMerge = Readonly<{
  after: DocumentJSON;
  before: DocumentJSON;
  incoming: DocumentJSON | EditorOptions['initialValue'];
  /** `false` once undo has brought back the document from before the merge. */
  landed: boolean;
}>;

export type MergeViewProps = Readonly<{
  /** Common ancestor document snapshot where the incoming draft branched. */
  base: DocumentJSON;
  /**
   * The live editor surface, such as `<Editor />` inside your `EditorRoot`. It
   * takes over the canvas while a draft streams, in "Edit live" and after a
   * merge. Without it the canvas always shows a read-only preview.
   */
  children?: React.ReactNode;
  className?: string;
  /** Latest local document snapshot to merge against. */
  current: DocumentJSON;
  /** Display label for the local branch. Defaults to `"Current"`. */
  currentLabel?: string;
  /** Optional live editor to receive direct `applyDiff` commits. */
  editor?: Editor;
  /**
   * Incoming document or ID-less draft snapshot. While `status` is
   * `"drafting"`, pass the partial draft to show it as it streams, or `null`.
   */
  incoming: DocumentJSON | EditorOptions['initialValue'] | null;
  /** Display label for the incoming branch. Defaults to `"Incoming"`. */
  incomingLabel?: string;
  /** Called after `applyDiff` finishes on `editor`. */
  onApplied?: (outcome: ApplyDiffResult) => void;
  /** Called when the user clicks refresh after a stale apply refusal. */
  onRefresh?: () => void;
  /** Called whenever a new `MergeResult` finishes computing. */
  onResultChange?: (result: MergeResult) => void;
  /** Adds a "Try another draft" action after a merge. */
  onTryAnotherDraft?: () => void;
  /**
   * Adds an "Undo" action after a merge. Undo the editor's last history step.
   * The review reopens, choices included, once `current` is back to the
   * document from before the merge.
   */
  onUndo?: () => void;
  /** Plugins used to render the read-only merged preview and schema fallback. */
  plugins?: readonly Plugin[];
  /** Pass `"drafting"` while an incoming AI or remote draft is still streaming. */
  status?: 'drafting' | 'ready';
}>;

export function MergeView({
  base,
  children,
  className,
  current,
  currentLabel = 'Current',
  editor,
  incoming,
  incomingLabel = 'Incoming',
  onApplied,
  onRefresh,
  onResultChange,
  onTryAnotherDraft,
  onUndo,
  plugins = emptyPlugins,
  status = 'ready',
}: MergeViewProps) {
  const [highlight] = React.useState(createMergeHighlight);
  const previewEditor = useCreateEditor({
    initialValue: current,
    plugins: [...plugins, highlight.plugin],
  });
  const { schema } = (editor ?? previewEditor).state;

  const [resolutions, setResolutions] = React.useState(noResolutions);
  const [customDrafts, setCustomDrafts] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [review, setReview] = React.useState<MergeReview | null>(null);
  const [notice, setNotice] = React.useState<MergeNotice | null>(null);
  const [merged, setMerged] = React.useState<LandedMerge | null>(null);
  const [canvasMode, setCanvasMode] = React.useState<'live' | 'preview'>(
    'preview'
  );
  const [pickedConflictId, setPickedConflictId] = React.useState<string | null>(
    null
  );
  const [refreshKey, setRefreshKey] = React.useState(0);

  const isDrafting = status === 'drafting' || incoming === null;
  const [wasDrafting, setWasDrafting] = React.useState(isDrafting);
  const [seenCurrent, setSeenCurrent] = React.useState(current);

  if (wasDrafting !== isDrafting) {
    setWasDrafting(isDrafting);
    if (isDrafting) {
      setCanvasMode('preview');
      setMerged(null);
      setNotice(null);
      setResolutions(noResolutions);
      setReview(null);
    }
  }
  // Keyboard undo and redo cross the merge the same way the Undo button does,
  // so the document itself decides which side of it the view shows.
  if (seenCurrent !== current) {
    setSeenCurrent(current);
    setNotice(null);
    if (
      merged &&
      sameDocument(current, merged.landed ? merged.before : merged.after)
    ) {
      setMerged({ ...merged, landed: !merged.landed });
    }
  }

  const isMerged =
    !isDrafting && merged?.landed === true && merged.incoming === incoming;

  const reportResult = React.useEffectEvent((result: MergeResult) => {
    onResultChange?.(result);
  });

  React.useEffect(() => {
    if (isDrafting || isMerged) return undefined;

    const controller = new AbortController();

    void reviewMerge({
      base,
      current,
      editor: editor ?? previewEditor,
      incoming,
      resolutions,
      signal: controller.signal,
    }).then((next) => {
      if (!next || controller.signal.aborted) return;
      setReview(next);
      reportResult(next.result);
    });

    return () => {
      controller.abort();
    };
  }, [
    base,
    current,
    editor,
    incoming,
    isDrafting,
    isMerged,
    previewEditor,
    refreshKey,
    resolutions,
    schema,
  ]);

  const result = review?.result;
  const conflicts = review?.conflicts ?? [];
  const autoMerged = review?.autoMerged ?? [];
  const resolutionById = new Map(
    resolutions.map((item) => [item.conflictId, item] as const)
  );
  const unresolved = conflicts.filter(
    ({ conflict }) => !resolutionById.has(conflict.id)
  );
  const canMerge =
    result?.kind === 'ready' && conflicts.length + autoMerged.length > 0;

  // The first unresolved conflict is active until the user picks or steps.
  const activeConflictId = conflicts.some(
    ({ conflict }) => conflict.id === pickedConflictId
  )
    ? pickedConflictId
    : (unresolved[0]?.conflict.id ?? conflicts[0]?.conflict.id ?? null);
  const activeIndex = conflicts.findIndex(
    ({ conflict }) => conflict.id === activeConflictId
  );

  const showsLive =
    children !== undefined && (isDrafting || isMerged || canvasMode === 'live');
  const previewDocument =
    isDrafting || isMerged ? current : (review?.document ?? current);
  const highlights = isDrafting || isMerged ? undefined : review?.highlights;

  // Layout effects keep the text and its highlights in one paint.
  useIsomorphicLayoutEffect(() => {
    if (showsLive) return;
    previewEditor.update(
      (tx) => {
        rootsReplace(tx, undefined, previewDocument.children);
      },
      { save: false }
    );
  }, [previewDocument, previewEditor, showsLive]);

  useIsomorphicLayoutEffect(() => {
    highlight.setState({
      activeId: activeConflictId,
      highlights: highlights ?? [],
    });
  }, [activeConflictId, highlight, highlights]);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const railRef = React.useRef<HTMLDivElement>(null);

  // A button that goes away or turns disabled on click drops focus to the page,
  // where the conflict shortcuts no longer reach this view.
  const focusView = () => {
    containerRef.current?.focus({ preventScroll: true });
  };

  const choose = (choices: readonly MergeResolution[]) => {
    const ids = new Set(choices.map(({ conflictId }) => conflictId));

    setNotice(null);
    setCanvasMode('preview');
    setResolutions([
      ...resolutions.filter(({ conflictId }) => !ids.has(conflictId)),
      ...choices,
    ]);
  };

  const chooseCustom = (conflict: MergeConflict, text: string) => {
    setCustomDrafts((drafts) => ({ ...drafts, [conflict.id]: text }));
    choose([
      {
        choice: 'custom',
        conflictId: conflict.id,
        content: createCustomSlice(conflict, text),
      },
    ]);
  };

  const toggleChoice = (conflict: MergeConflict, choice: MergeChoice) => {
    if (resolutionById.get(conflict.id)?.choice === choice) {
      setNotice(null);
      setResolutions(
        resolutions.filter(({ conflictId }) => conflictId !== conflict.id)
      );
    } else if (choice === 'custom') {
      chooseCustom(
        conflict,
        customDrafts[conflict.id] ??
          (textOf(regionNodes(conflict.incoming)) ||
            textOf(regionNodes(conflict.current)))
      );
      requestAnimationFrame(() => {
        railRef.current
          ?.querySelector<HTMLTextAreaElement>(
            `#merge-custom-${CSS.escape(conflict.id)}`
          )
          ?.focus();
      });
    } else {
      choose([{ choice, conflictId: conflict.id }]);
    }
  };

  const chooseAll = (choice: 'current' | 'incoming') => {
    focusView();
    choose(
      unresolved.flatMap(({ conflict }) =>
        conflict.choices.includes(choice)
          ? [{ choice, conflictId: conflict.id }]
          : []
      )
    );
  };

  const applyMerge = () => {
    if (
      !editor ||
      !review ||
      review.result.kind !== 'ready' ||
      review.resolutions !== resolutions ||
      incoming === null
    ) {
      return;
    }

    const { diff } = review.result;

    setCanvasMode('preview');
    setNotice(null);
    // Set before the write, so the document change it causes is not reviewed
    // against the same draft again.
    setMerged({ after: diff.after, before: current, incoming, landed: true });

    void applyDiff({ diff, editor }).then((outcome) => {
      if (outcome.kind === 'applied' || outcome.kind === 'unchanged') {
        const after = valueOf(editor);

        setMerged((landed) => landed && { ...landed, after });
      } else {
        setMerged(null);
        setNotice(describeRefusal(outcome));
      }
      onApplied?.(outcome);
    });
  };

  const revealConflict = (conflictId: string) => {
    setPickedConflictId(conflictId);
    requestAnimationFrame(() => {
      scrollIntoPane(canvasRef.current, 'data-merge-conflict-id', conflictId);
    });
  };

  const stepConflict = (direction: -1 | 1) => {
    const count = conflicts.length;

    if (count === 0) return;

    const { id } =
      conflicts[(Math.max(0, activeIndex) + direction + count) % count]
        .conflict;

    revealConflict(id);
    requestAnimationFrame(() => {
      scrollIntoPane(railRef.current, 'data-conflict-id', id);
    });
  };

  const handleKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (
      isDrafting ||
      isMerged ||
      conflicts.length < 2 ||
      event.defaultPrevented ||
      isComposingKeyEvent(event)
    ) {
      return;
    }

    const direction = isHotkey(
      ['shift+f7', 'mod+alt+bracketleft', 'mod+alt+['],
      event
    )
      ? -1
      : isHotkey(['f7', 'mod+alt+bracketright', 'mod+alt+]'], event)
        ? 1
        : null;

    if (direction === null) return;
    event.preventDefault();
    event.stopPropagation();
    stepConflict(direction);
  });

  // A press on a conflict's card or its text makes it the active conflict.
  const handlePointerDown = React.useEffectEvent((event: PointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const cardId = target
      ?.closest('[data-slot="merge-conflict"]')
      ?.getAttribute('data-conflict-id');
    const textId = target
      ?.closest('[data-merge-conflict-id]')
      ?.getAttribute('data-merge-conflict-id');

    if (cardId) revealConflict(cardId);
    if (textId) {
      setPickedConflictId(textId);
      scrollIntoPane(railRef.current, 'data-conflict-id', textId);
    }
    focusMergeView(event);
  });

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const onKeyDown = (event: KeyboardEvent) => handleKeyDown(event);
    const onPointerDown = (event: PointerEvent) => handlePointerDown(event);

    container.addEventListener('keydown', onKeyDown);
    container.addEventListener('pointerdown', onPointerDown);

    return () => {
      container.removeEventListener('keydown', onKeyDown);
      container.removeEventListener('pointerdown', onPointerDown);
    };
  }, []);

  const phase = isDrafting
    ? 'drafting'
    : isMerged
      ? 'merged'
      : notice
        ? notice.stale
          ? 'stale'
          : 'blocked'
        : (result?.kind ?? 'comparing');
  const headline = describeStatus({
    autoMerged: autoMerged.length,
    conflicts: conflicts.length,
    incomingLabel,
    notice,
    phase,
    result,
    unresolved: unresolved.length,
  });
  const canRefresh =
    notice?.stale ||
    (result?.kind === 'blocked' && result.reason === 'resolution');
  const railTitle =
    phase === 'drafting'
      ? incomingLabel
      : phase === 'merged'
        ? 'Merged changes'
        : 'Review';

  return (
    <div
      className={cn(
        '@container/merge flex h-full min-h-0 min-w-0 flex-col bg-background outline-none',
        className
      )}
      data-slot="merge-view"
      data-state={phase}
      ref={containerRef}
      tabIndex={-1}
    >
      <header
        className="flex h-14 shrink-0 items-center justify-between gap-3 border-b px-4 @3xl/merge:h-12"
        data-slot="merge-header"
      >
        <p
          aria-live="polite"
          className="flex min-w-0 items-center gap-2.5 text-sm"
          data-slot="merge-status"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full bg-muted-foreground/40',
              phase === 'drafting' && 'bg-primary motion-safe:animate-pulse',
              (phase === 'conflicts' || phase === 'stale') && 'bg-amber-500',
              (phase === 'ready' || phase === 'merged') && 'bg-editor-insert',
              phase === 'blocked' && 'bg-destructive'
            )}
          />
          <span className="flex min-w-0 flex-col @2xl/merge:flex-row">
            <span className="truncate font-semibold">{headline.title}</span>
            {headline.detail && (
              <span
                className={cn(
                  'min-w-0 truncate text-xs text-muted-foreground @2xl/merge:text-sm',
                  // The rail lists the same changes, and two buttons need the
                  // room.
                  isMerged && '@max-lg/merge:sr-only'
                )}
              >
                <span className="whitespace-pre @max-2xl/merge:sr-only">
                  {' · '}
                </span>
                {headline.detail}
              </span>
            )}
          </span>
        </p>

        {editor && (
          <div className="flex shrink-0 items-center gap-1.5">
            {isMerged ? (
              onUndo && (
                <Button
                  onClick={() => {
                    setCanvasMode('preview');
                    // Keeping the current side of every conflict writes
                    // nothing, so there is no history step to undo.
                    if (sameDocument(merged.before, merged.after)) {
                      setMerged(null);
                    } else {
                      onUndo();
                    }
                  }}
                  size="sm"
                  variant="ghost"
                >
                  <Undo2Icon />
                  <span className="@max-lg/merge:sr-only">Undo</span>
                </Button>
              )
            ) : canRefresh ? (
              <Button
                onClick={() => {
                  focusView();
                  setNotice(null);
                  setRefreshKey((key) => key + 1);
                  onRefresh?.();
                }}
                size="sm"
                variant="outline"
              >
                Refresh merge
              </Button>
            ) : (
              <Button
                disabled={isDrafting || !canMerge}
                onClick={applyMerge}
                size="sm"
                variant={!isDrafting && canMerge ? 'default' : 'secondary'}
              >
                Merge
              </Button>
            )}
            {isMerged && onTryAnotherDraft && (
              <Button
                onClick={(event) => {
                  // This button replaces Merge under the pointer, so the second
                  // click of a double-click lands here.
                  if (event.detail >= 2) return;

                  focusView();
                  onTryAnotherDraft();
                }}
                size="sm"
                variant="outline"
              >
                Try another draft
              </Button>
            )}
          </div>
        )}
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,49fr)_minmax(0,51fr)] @3xl/merge:grid-cols-[minmax(0,1fr)_20rem] @3xl/merge:grid-rows-[minmax(0,1fr)] @5xl/merge:grid-cols-[minmax(0,1fr)_23rem]">
        <section
          aria-label="Document"
          className="flex min-h-0 min-w-0 flex-col"
        >
          <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b px-4 text-xs text-muted-foreground">
            {children === undefined || isDrafting || isMerged ? (
              <h3 className="truncate font-medium">
                {showsLive ? currentLabel : 'Preview'}
              </h3>
            ) : (
              <div
                aria-label="Canvas"
                className="-ms-1 flex items-center gap-0.5 rounded-md bg-muted p-0.5"
                role="group"
              >
                {(['preview', 'live'] as const).map((mode) => (
                  <Button
                    key={mode}
                    aria-pressed={canvasMode === mode}
                    className={cn(
                      'text-muted-foreground',
                      canvasMode === mode &&
                        'bg-background text-foreground shadow-xs hover:bg-background'
                    )}
                    onClick={() => setCanvasMode(mode)}
                    size="xs"
                    variant="ghost"
                  >
                    {mode === 'preview' ? 'Preview' : 'Edit live'}
                  </Button>
                ))}
              </div>
            )}
            {!showsLive && (
              <div className="flex shrink-0 items-center gap-3">
                {unresolved.length > 0 && (
                  <span className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-xs bg-amber-500/40" />
                    Conflict
                  </span>
                )}
                {!isMerged &&
                  conflicts.some(({ conflict }) =>
                    resolutionById.has(conflict.id)
                  ) && (
                    <span className="flex items-center gap-1.5">
                      <span className="size-2.5 rounded-xs bg-blue-500/40 dark:bg-blue-400/45" />
                      Resolved
                    </span>
                  )}
                {autoMerged.length > 0 && !isMerged && (
                  <span className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-xs bg-editor-insert/30" />
                    Auto-merged
                  </span>
                )}
              </div>
            )}
          </div>
          <div
            className={cn(
              'min-h-0 flex-1 overflow-y-auto overscroll-contain',
              highlightClassName
            )}
            data-slot="merge-canvas"
            ref={canvasRef}
          >
            <div className="mx-auto w-full max-w-[760px] px-5 py-4 @3xl/merge:px-10 @3xl/merge:py-10">
              {showsLive ? (
                <div
                  data-slot="merge-live"
                  onFocus={() => {
                    // Typing goes on through the end of a draft or an undo.
                    setCanvasMode('live');
                  }}
                >
                  {children}
                </div>
              ) : (
                <div data-slot="merge-preview">
                  <EditorRoot editor={previewEditor} readOnly>
                    <PlateView
                      aria-label="Merged preview"
                      className="cursor-default break-words whitespace-break-spaces outline-none"
                    />
                  </EditorRoot>
                </div>
              )}
            </div>
          </div>
        </section>

        <section
          aria-label={railTitle}
          className="flex min-h-0 min-w-0 flex-col border-t bg-muted/30 @3xl/merge:border-s @3xl/merge:border-t-0"
          data-slot="merge-conflict-list"
        >
          <div
            className={cn(
              'flex h-10 shrink-0 items-center justify-between gap-2 border-b px-4 text-xs text-muted-foreground',
              conflicts.length < 2 && '@max-3xl/merge:hidden'
            )}
          >
            <h3 className="truncate font-medium">{railTitle}</h3>
            {!isDrafting && !isMerged && conflicts.length > 1 && (
              <div className="-me-1.5 flex items-center gap-0.5">
                <span className="me-1 tabular-nums">
                  {activeIndex + 1} / {conflicts.length}
                </span>
                <Button
                  aria-label="Previous conflict"
                  onClick={() => stepConflict(-1)}
                  size="icon-xs"
                  title="Previous conflict (Shift+F7)"
                  variant="ghost"
                >
                  <ChevronUpIcon />
                </Button>
                <Button
                  aria-label="Next conflict"
                  onClick={() => stepConflict(1)}
                  size="icon-xs"
                  title="Next conflict (F7)"
                  variant="ghost"
                >
                  <ChevronDownIcon />
                </Button>
              </div>
            )}
          </div>

          <div
            className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain p-2.5 @3xl/merge:space-y-3 @3xl/merge:p-3"
            ref={railRef}
          >
            {isDrafting ? (
              <DraftProgress base={base} incoming={incoming} />
            ) : (
              <>
                {!isMerged && conflicts.length > 1 && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button
                      disabled={unresolved.length === 0}
                      onClick={() => chooseAll('current')}
                      size="sm"
                      variant="outline"
                    >
                      Keep all current
                    </Button>
                    <Button
                      disabled={unresolved.length === 0}
                      onClick={() => chooseAll('incoming')}
                      size="sm"
                      variant="outline"
                    >
                      Take all incoming
                    </Button>
                  </div>
                )}
                {conflicts.map(({ conflict, title }, index) => {
                  const resolution = resolutionById.get(conflict.id);
                  const label = title ?? `Conflict ${index + 1}`;

                  if (isMerged && resolution) {
                    return (
                      <ChangeCard
                        key={conflict.id}
                        after={textOf(resolvedNodes(conflict, resolution))}
                        badge={landedLabels[resolution.choice]}
                        before={textOf(regionNodes(conflict.current))}
                        title={label}
                        tone="choice"
                      />
                    );
                  }

                  return (
                    <ConflictCard
                      key={conflict.id}
                      choice={resolution?.choice}
                      conflict={conflict}
                      currentLabel={currentLabel}
                      incomingLabel={incomingLabel}
                      isActive={conflict.id === activeConflictId}
                      onChoose={(choice) => toggleChoice(conflict, choice)}
                      onReveal={() => revealConflict(conflict.id)}
                      title={label}
                    >
                      {resolution?.choice === 'custom' && (
                        <Textarea
                          aria-label={`Custom text for ${label}`}
                          className="bg-background shadow-none"
                          id={`merge-custom-${conflict.id}`}
                          onChange={(event) =>
                            chooseCustom(conflict, event.target.value)
                          }
                          value={customDrafts[conflict.id] ?? ''}
                        />
                      )}
                    </ConflictCard>
                  );
                })}
                {autoMerged.map(({ after, before, id, title }, index) => (
                  <ChangeCard
                    key={id}
                    after={after}
                    badge="Auto-merged"
                    before={before}
                    onReveal={
                      isMerged
                        ? undefined
                        : () => {
                            setCanvasMode('preview');
                            requestAnimationFrame(() => {
                              scrollIntoPane(
                                canvasRef.current,
                                'data-merge-auto-id',
                                id
                              );
                            });
                          }
                    }
                    title={title ?? `Change ${index + 1}`}
                    tone="auto"
                  />
                ))}
                {isMerged && children !== undefined && (
                  <p className="px-1 text-xs text-muted-foreground">
                    {onUndo
                      ? 'Edit the document directly or Undo to step back.'
                      : 'Edit the document directly.'}
                  </p>
                )}
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
