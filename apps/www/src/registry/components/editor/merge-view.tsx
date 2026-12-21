'use client';

import { cn } from 'cn';
import {
  type ContentSlice,
  definePlugin,
  type Editor,
  type EditorDocumentValue,
  type InitialValue,
  NodeApi,
  type PluginReference,
  type Value,
} from 'platejs';
import {
  type ApplyDiffResult,
  applyDiff,
  type MergeConflict,
  type MergeConflictReason,
  type MergeRegion,
  type MergeResolution,
  type MergeResult,
  merge,
} from 'platejs/diff';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { editorViewStages } from '@/registry/components/editor/editor';

const emptyPlugins: readonly PluginReference[] = [];
const noConflicts: readonly MergeConflict[] = [];

const reasonLabels: Record<MergeConflictReason, string> = {
  'delete-edit': 'Delete vs edit',
  placement: 'Move conflict',
  property: 'Property conflict',
  root: 'Root conflict',
  schema: 'Schema conflict',
  structure: 'Structure conflict',
  'text-overlap': 'Text overlap',
};

const choiceLabels: Record<'both' | 'current' | 'custom' | 'incoming', string> =
  {
    both: 'Keep both',
    current: 'Keep current',
    custom: 'Custom',
    incoming: 'Take incoming',
  };

const formatPropertyValue = (value: unknown): string => {
  if (value === undefined) return 'unset';
  if (typeof value === 'string') return value;

  return JSON.stringify(value) ?? 'unset';
};

const extractRegionsText = (regions: readonly MergeRegion[]): string =>
  regions
    .flatMap((region) =>
      region.content.content.map((node) => NodeApi.string(node))
    )
    .join('\n');

const buildCustomSlice = (
  conflict: MergeConflict,
  text: string
): ContentSlice => {
  const template =
    conflict.current[0]?.content.content[0] ??
    conflict.incoming[0]?.content.content[0] ??
    conflict.base[0]?.content.content[0];

  if (
    template &&
    typeof template === 'object' &&
    'type' in template &&
    typeof template.type === 'string'
  ) {
    const rest: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(template)) {
      if (key !== 'children' && key !== 'id') {
        rest[key] = value;
      }
    }

    return {
      content: [
        {
          ...rest,
          children: [{ text }],
          type: template.type,
        },
      ] as Value,
      openEnd: 0,
      openStart: 0,
    };
  }

  return {
    content: [{ children: [{ text }], type: 'paragraph' }],
    openEnd: 0,
    openStart: 0,
  };
};

const describeApplyOutcome = (
  outcome: ApplyDiffResult
): Readonly<{ kind: ApplyDiffResult['kind']; message: string }> => {
  if (outcome.kind === 'applied') {
    return {
      kind: 'applied',
      message: 'Merged directly into the document in one undoable step.',
    };
  }
  if (outcome.kind === 'unchanged') {
    return {
      kind: 'unchanged',
      message: 'Document already matches the merged result.',
    };
  }
  if (outcome.kind === 'stale') {
    return {
      kind: 'stale',
      message:
        outcome.reason === 'room-head'
          ? 'The sync room updated or has unsent local edits. Refresh to review against the latest text.'
          : 'The live document changed before the merge completed. Refresh to review against the latest text.',
    };
  }
  if (outcome.reason === 'write-policy') {
    return {
      kind: 'blocked',
      message:
        'Direct merge is blocked while the editor is read-only or in suggesting mode.',
    };
  }
  if (outcome.reason === 'room-unavailable') {
    return {
      kind: 'blocked',
      message:
        'Sync room is offline or still catching up. Reconnect before merging.',
    };
  }

  return {
    kind: 'blocked',
    message: 'Could not apply this merge safely.',
  };
};

const describeBlockedMerge = (
  reason: 'identity' | 'resolution' | 'schema' | 'unsupported' | 'work-limit'
): string => {
  switch (reason) {
    case 'identity': {
      return 'Could not match element identities across these snapshots.';
    }
    case 'resolution': {
      return 'One or more conflict choices are out of date. Refresh to re-evaluate.';
    }
    case 'schema': {
      return 'The merged document violates the active editor schema.';
    }
    case 'work-limit': {
      return 'Document differences exceeded the merge step budget.';
    }
    default: {
      return 'This merge contains a structure that cannot be merged automatically.';
    }
  }
};

type WordPart = Readonly<{ changed: boolean; text: string }>;

// A space between two changed words joins them, so a rewritten phrase reads
// as one mark instead of one per word.
const joinChangedRuns = (parts: readonly WordPart[]) => {
  const joined: WordPart[] = [];

  parts.forEach((part, index) => {
    const previous = joined.at(-1);
    const gap =
      !part.changed &&
      part.text.trim() === '' &&
      previous?.changed === true &&
      index + 1 < parts.length &&
      parts[index + 1].changed;

    if (previous && (gap || previous.changed === part.changed)) {
      joined[joined.length - 1] = {
        changed: previous.changed,
        text: previous.text + part.text,
      };
    } else {
      joined.push(part);
    }
  });

  return joined;
};

// Word-level LCS between two conflict texts. Whitespace runs are tokens too,
// so each side's parts join back into its exact text.
const diffWords = (current: string, incoming: string) => {
  const left = current.split(/(\s+)/u).filter(Boolean);
  const right = incoming.split(/(\s+)/u).filter(Boolean);

  if (left.length * right.length > 250_000) {
    return {
      current: [{ changed: true, text: current }],
      incoming: [{ changed: true, text: incoming }],
    };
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

  const parts: Record<'current' | 'incoming', WordPart[]> = {
    current: [],
    incoming: [],
  };
  const push = (
    side: 'current' | 'incoming',
    text: string,
    changed: boolean
  ) => {
    const list = parts[side];
    const last = list.at(-1);

    if (last?.changed === changed) {
      list[list.length - 1] = { changed, text: last.text + text };
    } else {
      list.push({ changed, text });
    }
  };
  let i = 0;
  let j = 0;

  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      push('current', left[i], false);
      push('incoming', right[j], false);
      i += 1;
      j += 1;
    } else if (
      j >= right.length ||
      (i < left.length && table[i + 1][j] >= table[i][j + 1])
    ) {
      push('current', left[i], true);
      i += 1;
    } else {
      push('incoming', right[j], true);
      j += 1;
    }
  }

  return {
    current: joinChangedRuns(parts.current),
    incoming: joinChangedRuns(parts.incoming),
  };
};

const conflictSides = {
  current: {
    mark: 'bg-editor-delete/22',
    panel: 'bg-muted/20',
  },
  incoming: {
    mark: 'bg-editor-insert/22',
    panel: 'border-editor-insert/25 bg-editor-insert/10',
  },
};

function ConflictSide({
  label,
  parts,
  side,
}: {
  label: string;
  parts: readonly WordPart[];
  side: keyof typeof conflictSides;
}) {
  const style = conflictSides[side];

  return (
    <div
      className={cn('rounded-sm border p-2 text-xs', style.panel)}
      data-merge-side={side}
    >
      <div className="mb-1 font-medium text-muted-foreground">{label}</div>
      <div className="whitespace-pre-wrap text-foreground">
        {parts.length === 0 ? (
          <span className="text-muted-foreground italic">(deleted)</span>
        ) : (
          parts.map((part, index) =>
            part.changed ? (
              <mark
                key={index}
                className={cn('rounded-xs text-inherit', style.mark)}
              >
                {part.text}
              </mark>
            ) : (
              <React.Fragment key={index}>{part.text}</React.Fragment>
            )
          )
        )}
      </div>
    </div>
  );
}

type PreviewNode = Readonly<{ children?: unknown; text?: unknown }>;

type ConflictRange = Readonly<{ end: number; id: string; start: number }>;

const childrenOf = (node: PreviewNode): readonly PreviewNode[] =>
  Array.isArray(node.children) ? node.children : [];

const tokenSizes = new WeakMap<object, number>();

// Each node opens and closes with one token, and text adds one per UTF-16
// unit, matching the coordinate of `MergeConflict.previewSpans`.
const tokenSizeOf = (node: PreviewNode): number => {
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

// Text inside an element a conflict span covers is painted whole, and text a
// span only partly covers is painted over the covered range. Keys are text
// paths joined with commas.
const paintConflicts = (
  children: readonly PreviewNode[],
  conflicts: readonly MergeConflict[]
) => {
  const spans = conflicts.flatMap(({ id, previewSpans }) =>
    previewSpans.flatMap(({ from, root, to }) =>
      root === null ? [{ from, id, to }] : []
    )
  );
  const texts = new Map<string, ConflictRange[]>();
  let position = 0;

  const visit = (node: PreviewNode, path: number[], coveredBy?: string) => {
    const from = position;

    position += 1;

    if (typeof node.text === 'string') {
      const contentFrom = position;
      const contentTo = contentFrom + node.text.length;
      const ranges = coveredBy
        ? [{ end: node.text.length, id: coveredBy, start: 0 }]
        : spans.flatMap((span) => {
            const start = Math.max(span.from, contentFrom) - contentFrom;
            const end = Math.min(span.to, contentTo) - contentFrom;

            return start < end ? [{ end, id: span.id, start }] : [];
          });

      position = contentTo;
      if (ranges.length > 0) texts.set(path.join(','), ranges);
    } else {
      const to = from + tokenSizeOf(node);
      const covering =
        coveredBy ??
        spans.find((span) => span.from <= from && span.to >= to)?.id;

      childrenOf(node).forEach((child, index) => {
        visit(child, [...path, index], covering);
      });
    }

    position += 1;
  };

  children.forEach((node, index) => {
    visit(node, [index]);
  });

  return texts;
};

// One instance per preview editor. Plite repaints only changed nodes, so a
// new conflict set or active conflict refreshes every node's decorations;
// decorations rather than element props carry the paint for that reason.
const createMergePreviewHighlight = () => {
  const refreshers = new Set<() => void>();
  let state: Readonly<{
    activeId: string | null;
    conflicts: readonly MergeConflict[];
  }> = { activeId: null, conflicts: [] };
  const paints = new WeakMap<
    object,
    Readonly<{
      conflicts: readonly MergeConflict[];
      texts: ReturnType<typeof paintConflicts>;
    }>
  >();

  const textsOf = (children: readonly PreviewNode[]) => {
    const cached = paints.get(children);

    if (cached?.conflicts === state.conflicts) return cached.texts;

    const texts = paintConflicts(children, state.conflicts);

    paints.set(children, { conflicts: state.conflicts, texts });

    return texts;
  };

  return {
    plugin: definePlugin('mergePreviewHighlight', {
      decorate: {
        static: false,
        observe: ({ refresh }) => {
          const refreshAll = () => refresh({ nodeKeys: 'all' });

          refreshers.add(refreshAll);

          return () => {
            refreshers.delete(refreshAll);
          };
        },
        read: ({ editor, entry: [node, path] }) =>
          'text' in node
            ? (textsOf(editor.read.children()).get(path.join(',')) ?? []).map(
                ({ end, id, start }) => ({
                  attributes: {
                    'data-merge-conflict-active':
                      id === state.activeId ? 'true' : undefined,
                    'data-merge-conflict-id': id,
                  },
                  key: `${id}:${path.join(',')}:${start}`,
                  range: {
                    anchor: { offset: start, path },
                    focus: { offset: end, path },
                  },
                })
              )
            : [],
      },
    }),
    setState: (next: typeof state) => {
      if (
        next.activeId === state.activeId &&
        next.conflicts === state.conflicts
      ) {
        return;
      }
      state = next;
      for (const refresh of refreshers) refresh();
    },
  };
};

const conflictHighlightClassName = [
  '[&_[data-merge-conflict-id]]:rounded-xs',
  '[&_[data-merge-conflict-id]]:bg-amber-500/20',
  '[&_[data-merge-conflict-id]]:box-decoration-clone',
  '[&_[data-merge-conflict-active=true]]:ring-2',
  '[&_[data-merge-conflict-active=true]]:ring-primary',
  '[&_[data-merge-conflict-active=true]]:ring-offset-1',
].join(' ');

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

const prefersReducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const scrollToConflict = (
  container: HTMLElement | null,
  attribute: 'data-conflict-id' | 'data-merge-conflict-id',
  conflictId: string
) => {
  Array.from(container?.querySelectorAll(`[${attribute}]`) ?? [])
    .find((element) => element.getAttribute(attribute) === conflictId)
    ?.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'nearest',
    });
};

function MergePreview({
  activeConflictId,
  conflicts,
  document,
  plugins,
}: {
  activeConflictId: string | null;
  conflicts: readonly MergeConflict[];
  document: EditorDocumentValue;
  plugins: readonly PluginReference[];
}) {
  const [highlight] = React.useState(createMergePreviewHighlight);
  const previewEditor = useCreateEditor({
    initialValue: document,
    plugins: [...plugins, highlight.plugin],
  });

  React.useEffect(() => {
    previewEditor.update({ history: 'skip' }).value.replace(document);
  }, [document, previewEditor]);

  React.useEffect(() => {
    highlight.setState({ activeId: activeConflictId, conflicts });
  }, [activeConflictId, conflicts, highlight]);

  return (
    <div data-slot="merge-preview">
      <EditorRoot editor={previewEditor} readOnly>
        <EditorContent
          stages={editorViewStages}
          aria-label="Merged preview"
          className={cn(
            'min-h-28 rounded-md border bg-muted/20 p-3 text-sm outline-none',
            conflictHighlightClassName
          )}
        />
      </EditorRoot>
    </div>
  );
}

export type MergeViewProps = Readonly<{
  /** Common ancestor document snapshot where the incoming draft branched. */
  base: EditorDocumentValue;
  className?: string;
  /** Latest local document snapshot to merge against. */
  current: EditorDocumentValue;
  /** Display label for the local branch. Defaults to `"Current"`. */
  currentLabel?: string;
  /** Optional live editor to receive direct `applyDiff` commits. */
  editor?: Editor;
  /** Incoming document or ID-less draft snapshot. Pass `null` while drafting. */
  incoming: EditorDocumentValue | InitialValue | null;
  /** Display label for the incoming branch. Defaults to `"Incoming"`. */
  incomingLabel?: string;
  /** Called after `applyDiff` finishes on `editor`. */
  onApplied?: (outcome: ApplyDiffResult) => void;
  /** Called when the user clicks refresh after a stale apply refusal. */
  onRefresh?: () => void;
  /** Called whenever a new `MergeResult` finishes computing. */
  onResultChange?: (result: MergeResult) => void;
  /** Plugins used to render the read-only merged preview and schema fallback. */
  plugins?: readonly PluginReference[];
  /** Pass `"drafting"` while an incoming AI or remote draft is still streaming. */
  status?: 'drafting' | 'ready';
}>;

export function MergeView({
  base,
  className,
  current,
  currentLabel = 'Current',
  editor,
  incoming,
  incomingLabel = 'Incoming',
  onApplied,
  onRefresh,
  onResultChange,
  plugins = emptyPlugins,
  status = 'ready',
}: MergeViewProps) {
  const fallbackSchemaEditor = useCreateEditor({
    initialValue: current,
    plugins,
  });
  const schema = editor ? editor.read.schema : fallbackSchemaEditor.read.schema;

  const [resolutions, setResolutions] = React.useState<
    readonly MergeResolution[]
  >([]);
  const [knownConflicts, setKnownConflicts] = React.useState<
    readonly MergeConflict[]
  >([]);
  const [result, setResult] = React.useState<MergeResult | null>(null);
  const [computing, setComputing] = React.useState(false);
  const [applying, setApplying] = React.useState(false);
  const [applyNotice, setApplyNotice] = React.useState<Readonly<{
    kind: ApplyDiffResult['kind'];
    message: string;
  }> | null>(null);
  const [customOpenId, setCustomOpenId] = React.useState<string | null>(null);
  const [customDrafts, setCustomDrafts] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [refreshNonce, setRefreshNonce] = React.useState(0);

  const resolutionsRef = React.useRef(resolutions);
  const onResultChangeRef = React.useRef(onResultChange);
  const preserveAppliedNoticeRef = React.useRef(false);

  React.useEffect(() => {
    resolutionsRef.current = resolutions;
  }, [resolutions]);

  React.useEffect(() => {
    onResultChangeRef.current = onResultChange;
  }, [onResultChange]);

  const mergeControllerRef = React.useRef<AbortController | null>(null);
  const isDrafting = status === 'drafting' || incoming === null;

  // Discover the base conflict set whenever the three snapshots change and
  // preserve any prior choices whose deterministic conflict IDs still match.
  React.useEffect(() => {
    if (isDrafting || incoming === null) {
      mergeControllerRef.current?.abort();
      mergeControllerRef.current = null;
      preserveAppliedNoticeRef.current = false;
      return undefined;
    }

    mergeControllerRef.current?.abort();
    const controller = new AbortController();
    mergeControllerRef.current = controller;
    let active = true;

    const run = async () => {
      setComputing(true);
      if (preserveAppliedNoticeRef.current) {
        preserveAppliedNoticeRef.current = false;
      } else {
        setApplyNotice(null);
      }

      try {
        const baselineResult = await merge({
          base,
          current,
          editor,
          incoming,
          schema,
          signal: controller.signal,
        });

        if (!active || controller.signal.aborted) return;

        if (baselineResult.kind !== 'conflicts') {
          setKnownConflicts([]);
          setResolutions([]);
          setResult(baselineResult);
          setComputing(false);
          onResultChangeRef.current?.(baselineResult);
          return;
        }

        const activeIds = new Set(baselineResult.conflicts.map(({ id }) => id));
        const keptResolutions = resolutionsRef.current.filter(
          ({ conflictId }) => activeIds.has(conflictId)
        );

        setKnownConflicts(baselineResult.conflicts);

        if (keptResolutions.length !== resolutionsRef.current.length) {
          setResolutions(keptResolutions);
        }

        if (keptResolutions.length === 0) {
          setResult(baselineResult);
          setComputing(false);
          onResultChangeRef.current?.(baselineResult);
          return;
        }

        const resolvedResult = await merge({
          base,
          current,
          editor,
          incoming,
          resolutions: keptResolutions,
          schema,
          signal: controller.signal,
        });

        if (!active || controller.signal.aborted) return;

        if (resolvedResult.kind === 'conflicts') {
          const mergedKnown = [...baselineResult.conflicts];
          const seen = new Set(mergedKnown.map(({ id }) => id));

          for (const conflict of resolvedResult.conflicts) {
            if (!seen.has(conflict.id)) {
              mergedKnown.push(conflict);
              seen.add(conflict.id);
            }
          }
          setKnownConflicts(mergedKnown);
        }

        setResult(resolvedResult);
        setComputing(false);
        onResultChangeRef.current?.(resolvedResult);
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        setComputing(false);
      }
    };

    void run();

    return () => {
      active = false;
      controller.abort();
      if (mergeControllerRef.current === controller) {
        mergeControllerRef.current = null;
      }
    };
  }, [base, current, editor, incoming, isDrafting, refreshNonce, schema]);

  // Re-evaluate merge when the user picks or updates a conflict choice.
  const applyResolutions = async (
    nextResolutions: readonly MergeResolution[]
  ) => {
    if (isDrafting || incoming === null) return;

    mergeControllerRef.current?.abort();
    const controller = new AbortController();
    mergeControllerRef.current = controller;

    setResolutions(nextResolutions);
    setApplyNotice(null);
    setComputing(true);

    try {
      const nextResult = await merge({
        base,
        current,
        editor,
        incoming,
        resolutions: nextResolutions,
        schema,
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      if (nextResult.kind === 'conflicts') {
        setKnownConflicts((prev) => {
          const merged = [...prev];
          const seen = new Set(merged.map(({ id }) => id));

          for (const conflict of nextResult.conflicts) {
            if (!seen.has(conflict.id)) {
              merged.push(conflict);
              seen.add(conflict.id);
            }
          }

          return merged;
        });
      }

      setResult(nextResult);
      onResultChangeRef.current?.(nextResult);
    } catch (error) {
      if (
        !controller.signal.aborted &&
        !(error instanceof DOMException && error.name === 'AbortError')
      ) {
        setApplyNotice({
          kind: 'blocked',
          message: 'Could not evaluate this merge safely.',
        });
      }
    } finally {
      if (mergeControllerRef.current === controller) {
        mergeControllerRef.current = null;
        setComputing(false);
      }
    }
  };

  const handleChoose = (
    conflict: MergeConflict,
    choice: 'both' | 'current' | 'incoming'
  ) => {
    if (applying) return;
    setCustomOpenId((prev) => (prev === conflict.id ? null : prev));
    const next = [
      ...resolutions.filter(({ conflictId }) => conflictId !== conflict.id),
      { choice, conflictId: conflict.id },
    ];

    void applyResolutions(next);
  };

  const handleOpenCustom = (conflict: MergeConflict) => {
    if (applying) return;
    setCustomOpenId(conflict.id);
    setCustomDrafts((prev) => {
      if (conflict.id in prev) return prev;
      const seed =
        extractRegionsText(conflict.incoming) ||
        extractRegionsText(conflict.current);

      return { ...prev, [conflict.id]: seed };
    });
  };

  const handleApplyCustom = (conflict: MergeConflict) => {
    if (applying) return;
    const text = customDrafts[conflict.id] ?? '';
    const slice = buildCustomSlice(conflict, text);
    const next: MergeResolution[] = [
      ...resolutions.filter(({ conflictId }) => conflictId !== conflict.id),
      { choice: 'custom', conflictId: conflict.id, content: slice },
    ];

    setCustomOpenId(null);
    void applyResolutions(next);
  };

  const handleClearChoice = (conflictId: string) => {
    if (applying) return;
    const next = resolutions.filter((item) => item.conflictId !== conflictId);

    void applyResolutions(next);
  };

  const handleApplyMerge = async () => {
    if (!editor || result?.kind !== 'ready' || applying) return;

    setApplying(true);
    setApplyNotice(null);

    try {
      const outcome = await applyDiff({ diff: result.diff, editor });
      const notice = describeApplyOutcome(outcome);

      setApplyNotice(notice);
      if (outcome.kind === 'applied') {
        preserveAppliedNoticeRef.current = true;
        setResolutions([]);
      }
      onApplied?.(outcome);
    } finally {
      setApplying(false);
    }
  };

  const handleRefresh = () => {
    setApplyNotice(null);
    setRefreshNonce((n) => n + 1);
    onRefresh?.();
  };

  const resolutionById = new Map(
    resolutions.map((item) => [item.conflictId, item] as const)
  );
  const unresolvedConflicts =
    result?.kind === 'conflicts' ? result.conflicts : noConflicts;
  const unresolvedCount = unresolvedConflicts.length;

  const handleChooseAll = (choice: 'current' | 'incoming') => {
    if (applying) return;
    const picked = new Set(
      unresolvedConflicts
        .filter(({ choices }) => choices.includes(choice))
        .map(({ id }) => id)
    );

    if (picked.size === 0) return;
    setCustomOpenId((prev) => (prev && picked.has(prev) ? null : prev));
    void applyResolutions([
      ...resolutions.filter(({ conflictId }) => !picked.has(conflictId)),
      ...[...picked].map((conflictId) => ({ choice, conflictId })),
    ]);
  };

  // The first unresolved conflict is active until the user picks or steps.
  const [pickedConflictId, setPickedConflictId] = React.useState<string | null>(
    null
  );
  const activeConflictId = knownConflicts.some(
    ({ id }) => id === pickedConflictId
  )
    ? pickedConflictId
    : (unresolvedConflicts[0]?.id ?? knownConflicts[0]?.id ?? null);
  const activeIndex = knownConflicts.findIndex(
    ({ id }) => id === activeConflictId
  );
  const previewRef = React.useRef<HTMLElement>(null);
  const listRef = React.useRef<HTMLElement>(null);

  const activateConflict = (conflictId: string) => {
    setPickedConflictId(conflictId);
    requestAnimationFrame(() => {
      scrollToConflict(
        previewRef.current,
        'data-merge-conflict-id',
        conflictId
      );
    });
  };

  const stepConflict = (direction: -1 | 1) => {
    const count = knownConflicts.length;

    if (isDrafting || count < 2) return;

    const next =
      knownConflicts[(Math.max(0, activeIndex) + direction + count) % count];

    activateConflict(next.id);
    requestAnimationFrame(() => {
      scrollToConflict(listRef.current, 'data-conflict-id', next.id);
    });
  };

  const canStepConflicts = !isDrafting && knownConflicts.length > 1;
  const containerRef = React.useRef<HTMLDivElement>(null);
  const keyStateRef = React.useRef({
    activateConflict,
    canStepConflicts,
    stepConflict,
  });

  React.useEffect(() => {
    keyStateRef.current = { activateConflict, canStepConflicts, stepConflict };
  });

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !keyStateRef.current.canStepConflicts ||
        event.defaultPrevented ||
        isComposingKeyEvent(event)
      ) {
        return;
      }
      if (isHotkey(['shift+f7', 'mod+alt+bracketleft', 'mod+alt+['], event)) {
        event.preventDefault();
        event.stopPropagation();
        keyStateRef.current.stepConflict(-1);
      } else if (isHotkey(['f7', 'mod+alt+bracketright', 'mod+alt+]'], event)) {
        event.preventDefault();
        event.stopPropagation();
        keyStateRef.current.stepConflict(1);
      }
    };

    // A press anywhere on a conflict card makes it the active conflict.
    const handlePointerDown = (event: PointerEvent) => {
      const card =
        event.target instanceof Element
          ? event.target.closest('[data-slot="merge-conflict"]')
          : null;
      const conflictId = card?.getAttribute('data-conflict-id');

      if (conflictId) keyStateRef.current.activateConflict(conflictId);
      focusMergeView(event);
    };

    container.addEventListener('keydown', handleKeyDown);
    container.addEventListener('pointerdown', handlePointerDown);
    return () => {
      container.removeEventListener('keydown', handleKeyDown);
      container.removeEventListener('pointerdown', handlePointerDown);
    };
  }, []);

  const previewDocument =
    result?.kind === 'ready'
      ? result.diff.after
      : result?.kind === 'conflicts'
        ? result.preview
        : current;

  const viewState = isDrafting
    ? 'drafting'
    : applyNotice?.kind === 'stale'
      ? 'stale'
      : result?.kind === 'conflicts'
        ? 'conflicts'
        : result?.kind === 'blocked'
          ? 'blocked'
          : 'ready';

  return (
    <div
      className={cn('min-w-0 space-y-4 outline-none', className)}
      data-slot="merge-view"
      data-state={viewState}
      ref={containerRef}
      tabIndex={-1}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          aria-live="polite"
          className="flex items-center gap-2 text-xs text-muted-foreground"
          data-slot="merge-status"
        >
          {isDrafting ? (
            <>
              <span
                aria-hidden="true"
                className="inline-block size-2 animate-pulse rounded-full bg-primary"
              />
              <span>
                {incomingLabel} is drafting changes. You can keep editing the
                live document.
              </span>
            </>
          ) : computing ? (
            <span>Computing three-way merge…</span>
          ) : result?.kind === 'ready' ? (
            <span className="font-medium text-foreground">
              {knownConflicts.length > 0
                ? `All ${knownConflicts.length} ${knownConflicts.length === 1 ? 'conflict' : 'conflicts'} resolved. Ready to merge.`
                : 'Clean merge. No conflicts.'}
            </span>
          ) : result?.kind === 'conflicts' ? (
            <span className="font-medium text-foreground">
              {unresolvedCount}{' '}
              {unresolvedCount === 1 ? 'conflict' : 'conflicts'} remaining
            </span>
          ) : result?.kind === 'blocked' ? (
            <span className="font-medium text-destructive">
              {describeBlockedMerge(result.reason)}
            </span>
          ) : null}
        </div>

        {editor && !isDrafting && (
          <div className="flex items-center gap-2">
            {(applyNotice?.kind === 'stale' ||
              (result?.kind === 'blocked' &&
                result.reason === 'resolution')) && (
              <Button
                disabled={applying || computing}
                onClick={handleRefresh}
                size="sm"
                variant="outline"
              >
                Refresh merge
              </Button>
            )}
            <Button
              disabled={applying || computing || result?.kind !== 'ready'}
              onClick={() => void handleApplyMerge()}
              size="sm"
            >
              {applying ? 'Merging…' : 'Merge directly'}
            </Button>
          </div>
        )}
      </div>

      {applyNotice && (
        <div
          aria-live="polite"
          className={cn(
            'flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs text-foreground',
            applyNotice.kind === 'applied'
              ? 'border-editor-insert/30 bg-editor-insert/10'
              : 'border-amber-500/40 bg-amber-500/10'
          )}
          data-state={applyNotice.kind}
          role="status"
        >
          <span>{applyNotice.message}</span>
          {applyNotice.kind === 'stale' && (
            <Button
              disabled={applying || computing}
              onClick={handleRefresh}
              size="sm"
              variant="outline"
            >
              Refresh merge
            </Button>
          )}
        </div>
      )}

      {isDrafting ? (
        <div className="rounded-md border border-dashed bg-muted/20 p-4 text-sm text-muted-foreground">
          Preparing {incomingLabel.toLowerCase()} against the captured base
          snapshot…
        </div>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <section ref={previewRef} className="min-w-0 space-y-2">
            <h3 className="flex min-h-7 items-center text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Merged preview
            </h3>
            <MergePreview
              activeConflictId={activeConflictId}
              conflicts={unresolvedConflicts}
              document={previewDocument}
              plugins={plugins}
            />
          </section>

          <section
            ref={listRef}
            aria-label="Merge conflicts"
            className="min-w-0 space-y-3"
            data-slot="merge-conflict-list"
          >
            <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                Conflicts ({unresolvedCount} unresolved)
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {unresolvedCount > 1 && (
                  <>
                    <Button
                      disabled={applying}
                      onClick={() => handleChooseAll('current')}
                      size="xs"
                      variant="outline"
                    >
                      Keep all current
                    </Button>
                    <Button
                      disabled={applying}
                      onClick={() => handleChooseAll('incoming')}
                      size="xs"
                      variant="outline"
                    >
                      Take all incoming
                    </Button>
                  </>
                )}
                {knownConflicts.length > 1 && (
                  <div className="flex items-center gap-1">
                    <Button
                      aria-label="Previous conflict"
                      onClick={() => stepConflict(-1)}
                      size="xs"
                      variant="ghost"
                    >
                      Previous
                    </Button>
                    <span className="min-w-10 text-center text-xs text-muted-foreground tabular-nums">
                      {activeIndex + 1} / {knownConflicts.length}
                    </span>
                    <Button
                      aria-label="Next conflict"
                      onClick={() => stepConflict(1)}
                      size="xs"
                      variant="ghost"
                    >
                      Next
                    </Button>
                  </div>
                )}
              </div>
            </div>

            {knownConflicts.length === 0 ? (
              <p className="rounded-md border bg-muted/20 p-3 text-sm text-muted-foreground">
                Disjoint edits merged automatically with no conflicts.
              </p>
            ) : (
              <div className="space-y-3">
                {knownConflicts.map((conflict, index) => {
                  const chosen = resolutionById.get(conflict.id);
                  const words = diffWords(
                    extractRegionsText(conflict.current),
                    extractRegionsText(conflict.incoming)
                  );
                  const isCustomOpen = customOpenId === conflict.id;
                  const isActive = conflict.id === activeConflictId;

                  return (
                    <article
                      key={conflict.id}
                      aria-label={`Conflict ${index + 1}: ${reasonLabels[conflict.reason]}`}
                      className={cn(
                        'scroll-m-3 space-y-3 rounded-md border p-3 text-sm',
                        chosen
                          ? 'border-editor-insert/30 bg-editor-insert/5'
                          : 'border-amber-500/40 bg-card',
                        isActive && 'ring-1 ring-primary'
                      )}
                      data-active={isActive || undefined}
                      data-conflict-id={conflict.id}
                      data-conflict-reason={conflict.reason}
                      data-slot="merge-conflict"
                      data-state={chosen ? 'resolved' : 'unresolved'}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <button
                            aria-current={isActive || undefined}
                            className="cursor-pointer text-xs font-medium text-foreground hover:underline"
                            onClick={() => activateConflict(conflict.id)}
                            type="button"
                          >
                            Conflict {index + 1}
                          </button>
                          <span className="rounded-xs bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                            {reasonLabels[conflict.reason]}
                          </span>
                        </div>
                        {chosen ? (
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium text-foreground">
                              {choiceLabels[chosen.choice]}
                            </span>
                            <Button
                              disabled={applying}
                              onClick={() => handleClearChoice(conflict.id)}
                              size="sm"
                              variant="ghost"
                            >
                              Reset
                            </Button>
                          </div>
                        ) : (
                          <span className="text-xs text-amber-600 dark:text-amber-400">
                            Needs choice
                          </span>
                        )}
                      </div>

                      {conflict.properties &&
                        conflict.properties.length > 0 && (
                          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-sm border bg-muted/30 p-2 text-xs">
                            {conflict.properties.map((prop) => (
                              <React.Fragment key={prop.key}>
                                <dt className="font-mono text-muted-foreground">
                                  {prop.key}
                                </dt>
                                <dd className="text-foreground">
                                  {currentLabel}:{' '}
                                  <code>
                                    {formatPropertyValue(prop.current)}
                                  </code>{' '}
                                  vs {incomingLabel}:{' '}
                                  <code>
                                    {formatPropertyValue(prop.incoming)}
                                  </code>
                                </dd>
                              </React.Fragment>
                            ))}
                          </dl>
                        )}

                      <div className="grid gap-2 sm:grid-cols-2">
                        <ConflictSide
                          label={currentLabel}
                          parts={words.current}
                          side="current"
                        />
                        <ConflictSide
                          label={incomingLabel}
                          parts={words.incoming}
                          side="incoming"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {conflict.choices.map((choice) => {
                          if (choice === 'custom') {
                            return (
                              <Button
                                key={choice}
                                aria-pressed={
                                  chosen?.choice === 'custom' || isCustomOpen
                                }
                                disabled={applying}
                                onClick={() => handleOpenCustom(conflict)}
                                size="sm"
                                variant={
                                  chosen?.choice === 'custom'
                                    ? 'default'
                                    : 'outline'
                                }
                              >
                                {choiceLabels.custom}
                              </Button>
                            );
                          }

                          return (
                            <Button
                              key={choice}
                              aria-pressed={chosen?.choice === choice}
                              disabled={applying}
                              onClick={() => handleChoose(conflict, choice)}
                              size="sm"
                              variant={
                                chosen?.choice === choice
                                  ? 'default'
                                  : 'outline'
                              }
                            >
                              {choiceLabels[choice]}
                            </Button>
                          );
                        })}
                      </div>

                      {isCustomOpen && (
                        <div className="space-y-2 rounded-sm border bg-muted/20 p-2">
                          <label
                            className="block text-xs font-medium text-muted-foreground"
                            htmlFor={`merge-custom-${conflict.id}`}
                          >
                            Custom merged text
                          </label>
                          <textarea
                            className="min-h-16 w-full rounded-sm border bg-background p-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            disabled={applying}
                            id={`merge-custom-${conflict.id}`}
                            onChange={(event) => {
                              const { value } = event.target;

                              setCustomDrafts((prev) => ({
                                ...prev,
                                [conflict.id]: value,
                              }));
                            }}
                            value={customDrafts[conflict.id] ?? ''}
                          />
                          <div className="flex items-center gap-2">
                            <Button
                              disabled={applying}
                              onClick={() => handleApplyCustom(conflict)}
                              size="sm"
                            >
                              Apply custom
                            </Button>
                            <Button
                              disabled={applying}
                              onClick={() => setCustomOpenId(null)}
                              size="sm"
                              variant="ghost"
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
