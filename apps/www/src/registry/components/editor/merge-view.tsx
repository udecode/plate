'use client';

import { cn } from 'cn';
import {
  type ContentSlice,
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
import {
  type Editor,
  EditorContent,
  EditorRoot,
  useCreateEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

const emptyPlugins: readonly PluginReference[] = [];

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
        'The live document changed before the merge completed. Refresh to review against the latest text.',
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
        'Direct merge is unavailable while attached to a live sync room.',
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

type MergePreviewProps = Readonly<{
  document: EditorDocumentValue | InitialValue;
  plugins: readonly PluginReference[];
}>;

function MergePreview({ document, plugins }: MergePreviewProps) {
  const previewEditor = useCreateEditor({
    initialValue: document,
    plugins,
  });

  React.useEffect(() => {
    previewEditor.update({ history: 'skip' }).value.replace(document);
  }, [document, previewEditor]);

  return (
    <div data-slot="merge-preview">
      <EditorRoot editor={previewEditor} readOnly>
        <EditorContent
          aria-label="Merged preview"
          className="min-h-28 rounded-md border bg-muted/20 p-3 text-sm outline-none"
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

  const isDrafting = status === 'drafting' || incoming === null;

  // Discover the base conflict set whenever the three snapshots change and
  // preserve any prior choices whose deterministic conflict IDs still match.
  React.useEffect(() => {
    if (isDrafting || incoming === null) {
      preserveAppliedNoticeRef.current = false;
      return undefined;
    }

    const controller = new AbortController();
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
    };
  }, [base, current, editor, incoming, isDrafting, refreshNonce, schema]);

  // Re-evaluate merge when the user picks or updates a conflict choice.
  const applyResolutions = async (
    nextResolutions: readonly MergeResolution[]
  ) => {
    if (isDrafting || incoming === null) return;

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
      });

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
    } finally {
      setComputing(false);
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
  const unresolvedCount =
    result?.kind === 'conflicts' ? result.conflicts.length : 0;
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
      className={cn('min-w-0 space-y-4', className)}
      data-slot="merge-view"
      data-state={viewState}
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
            {applyNotice?.kind === 'stale' && (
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
          <section className="min-w-0 space-y-2">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Merged preview
            </h3>
            <MergePreview document={previewDocument} plugins={plugins} />
          </section>

          <section
            aria-label="Merge conflicts"
            className="min-w-0 space-y-3"
            data-slot="merge-conflict-list"
          >
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Conflicts ({unresolvedCount} unresolved)
            </h3>

            {knownConflicts.length === 0 ? (
              <p className="rounded-md border bg-muted/20 p-3 text-sm text-muted-foreground">
                Disjoint edits merged automatically with no conflicts.
              </p>
            ) : (
              <div className="space-y-3">
                {knownConflicts.map((conflict, index) => {
                  const chosen = resolutionById.get(conflict.id);
                  const currentText = extractRegionsText(conflict.current);
                  const incomingText = extractRegionsText(conflict.incoming);
                  const isCustomOpen = customOpenId === conflict.id;

                  return (
                    <article
                      key={conflict.id}
                      aria-label={`Conflict ${index + 1}: ${reasonLabels[conflict.reason]}`}
                      className={cn(
                        'space-y-3 rounded-md border p-3 text-sm',
                        chosen
                          ? 'border-editor-insert/30 bg-editor-insert/5'
                          : 'border-amber-500/40 bg-card'
                      )}
                      data-conflict-id={conflict.id}
                      data-conflict-reason={conflict.reason}
                      data-slot="merge-conflict"
                      data-state={chosen ? 'resolved' : 'unresolved'}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-foreground">
                            Conflict {index + 1}
                          </span>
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
                        <div className="rounded-sm border bg-muted/20 p-2 text-xs">
                          <div className="mb-1 font-medium text-muted-foreground">
                            {currentLabel}
                          </div>
                          <div className="whitespace-pre-wrap text-foreground">
                            {currentText || (
                              <span className="text-muted-foreground italic">
                                (deleted)
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="rounded-sm border border-editor-insert/25 bg-editor-insert/10 p-2 text-xs">
                          <div className="mb-1 font-medium text-muted-foreground">
                            {incomingLabel}
                          </div>
                          <div className="whitespace-pre-wrap text-foreground">
                            {incomingText || (
                              <span className="text-muted-foreground italic">
                                (deleted)
                              </span>
                            )}
                          </div>
                        </div>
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
