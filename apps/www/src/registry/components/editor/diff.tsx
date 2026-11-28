'use client';

import { cn } from 'cn';
import type {
  ComparedChange,
  Comparison,
  ComparisonEffect,
  ComparisonEvidence,
  ComparisonSpan,
} from 'platejs/diff';
import * as React from 'react';

import { Button } from '@/components/ui/button';

export type DiffGranularity = 'grapheme' | 'line' | 'section' | 'word';

export const inlineDiffClassName = [
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=insert]]:bg-editor-insert/22',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=insert]]:text-foreground',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=delete]]:bg-editor-delete/22',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=delete]]:text-foreground',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=delete]]:line-through',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=format]]:underline',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=format]]:decoration-dotted',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=format]]:decoration-editor-insert',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=format]]:underline-offset-4',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:bg-editor-insert/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:bg-editor-delete/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=delete]]:line-through',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:bg-editor-insert/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:px-0.5',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:text-primary!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=wrap]]:decoration-editor-insert',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:bg-editor-delete/22!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:px-0.5',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:text-foreground!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:decoration-editor-delete',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=unwrap]]:decoration-dashed',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:rounded-xs',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:bg-editor-insert/12!',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:underline',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:decoration-dotted',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:decoration-editor-insert',
  '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=format]]:underline-offset-4',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:ml-1',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:inline-block',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:rounded-xs',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:bg-muted',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:px-1',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:text-xs',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:font-normal',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:text-muted-foreground',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:no-underline',
  '[&_[data-editor-authored-url-before][data-editor-authored-url-after]]:after:content-[attr(data-editor-authored-url-before)_"_→_"_attr(data-editor-authored-url-after)]',
].join(' ');

const effectLabels: Record<ComparisonEffect['kind'], string> = {
  delete: 'Deletion',
  insert: 'Insertion',
  join: 'Join',
  'node-type': 'Type change',
  placement: 'Move',
  property: 'Properties',
  'root-create': 'Root created',
  'root-delete': 'Root deleted',
  split: 'Split',
  structure: 'Structure',
  text: 'Text',
  wrapper: 'Wrapper',
};

const segmentText = (
  text: string,
  granularity: DiffGranularity,
  locale?: string
): ReadonlyArray<Readonly<{ index: number; segment: string }>> => {
  if (granularity === 'section' || text.length === 0) {
    return [{ index: 0, segment: text }];
  }
  if (granularity === 'line') {
    return Array.from(
      text.matchAll(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/gu),
      ({ 0: segment, index }) => ({ index, segment })
    );
  }

  return Array.from(
    new Intl.Segmenter(locale, { granularity }).segment(text),
    ({ index, segment }) => ({ index, segment })
  );
};

const evidenceLabel = (evidence: ComparisonEvidence) =>
  evidence.kind === 'recorded'
    ? `Recorded · ${evidence.operationIds.length} operation${
        evidence.operationIds.length === 1 ? '' : 's'
      }`
    : `Inferred · ${evidence.basis}`;

const formatSpan = ({ from, root, to }: ComparisonSpan) =>
  `${root ?? 'document'}:${from}–${to}`;

const closeOverRequired = (
  changesById: ReadonlyMap<string, ComparedChange>,
  picks: Iterable<string>
): ReadonlySet<string> => {
  const selected = new Set(picks);

  for (const id of selected) {
    for (const required of changesById.get(id)?.requiredChangeIds ?? []) {
      selected.add(required);
    }
  }

  return selected;
};

const textSides = {
  after: {
    label: 'After',
    mark: 'bg-editor-insert/22',
    panel: 'border-editor-insert/25 bg-editor-insert/10',
    text: 'text-foreground',
    title:
      'text-[color-mix(in_oklab,var(--editor-insert)_85%,var(--foreground))]',
  },
  before: {
    label: 'Before',
    mark: 'bg-editor-delete/22',
    panel: 'border-editor-delete/25 bg-editor-delete/10',
    text: 'text-foreground',
    title:
      'text-[color-mix(in_oklab,var(--editor-delete,_var(--destructive))_85%,var(--foreground))]',
  },
};

function TextSide({
  granularity,
  locale,
  side,
  text,
}: {
  granularity: DiffGranularity;
  locale?: string;
  side: keyof typeof textSides;
  text: string;
}) {
  const style = textSides[side];

  return (
    <div className={cn('rounded-md border p-2 text-sm', style.panel)}>
      <div className={cn('mb-1 text-xs font-medium', style.title)}>
        {style.label}
      </div>
      <div className={cn('whitespace-pre-wrap', style.text)}>
        {segmentText(text, granularity, locale).map(({ index, segment }) => (
          <mark
            key={index}
            className={cn('text-inherit', style.mark)}
            data-diff-segment={granularity}
          >
            {segment}
          </mark>
        ))}
      </div>
    </div>
  );
}

function EffectDetails({
  effect,
  granularity,
  locale,
}: {
  effect: ComparisonEffect;
  granularity: DiffGranularity;
  locale?: string;
}) {
  if (effect.kind === 'text') {
    if (effect.beforeText.length === 0) {
      return (
        <TextSide
          granularity={granularity}
          locale={locale}
          side="after"
          text={effect.afterText}
        />
      );
    }
    if (effect.afterText.length === 0) {
      return (
        <TextSide
          granularity={granularity}
          locale={locale}
          side="before"
          text={effect.beforeText}
        />
      );
    }

    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <TextSide
          granularity={granularity}
          locale={locale}
          side="before"
          text={effect.beforeText}
        />
        <TextSide
          granularity={granularity}
          locale={locale}
          side="after"
          text={effect.afterText}
        />
      </div>
    );
  }
  if (effect.kind === 'insert') {
    return (
      <TextSide
        granularity={granularity}
        locale={locale}
        side="after"
        text={effect.afterText}
      />
    );
  }
  if (effect.kind === 'delete') {
    return (
      <TextSide
        granularity={granularity}
        locale={locale}
        side="before"
        text={effect.beforeText}
      />
    );
  }
  if (effect.kind === 'placement') {
    return (
      <p className="text-sm text-muted-foreground">
        {effect.sourceRoot ?? 'document'}:{effect.sourcePath.join('.')} →{' '}
        {effect.targetRoot ?? 'document'}:{effect.targetPath.join('.')}
      </p>
    );
  }
  if (effect.kind === 'property') {
    return (
      <div className="grid gap-2 text-xs sm:grid-cols-2">
        <pre className="overflow-x-auto rounded-md border border-editor-delete/25 bg-editor-delete/10 p-2 text-foreground">
          {JSON.stringify(effect.beforeProperties, null, 2)}
        </pre>
        <pre className="overflow-x-auto rounded-md border border-editor-insert/25 bg-editor-insert/10 p-2 text-foreground">
          {JSON.stringify(effect.afterProperties, null, 2)}
        </pre>
      </div>
    );
  }
  if (effect.kind === 'split' || effect.kind === 'join') {
    return (
      <p className="text-sm text-muted-foreground">
        {effect.parts} {effect.parts === 1 ? 'part' : 'parts'}
      </p>
    );
  }
  if (effect.kind === 'node-type') {
    return (
      <p className="text-sm text-muted-foreground">
        {effect.beforeType ?? 'none'} → {effect.afterType ?? 'none'}
      </p>
    );
  }
  if (effect.kind === 'wrapper') {
    return (
      <p className="text-sm text-muted-foreground">
        {effect.action === 'add' ? 'Add' : 'Remove'} {effect.type ?? 'wrapper'}
      </p>
    );
  }
  if (effect.kind === 'root-create' || effect.kind === 'root-delete') {
    return <p className="text-sm text-muted-foreground">Root: {effect.root}</p>;
  }

  return null;
}

export function Diff({
  className,
  comparison,
  locale,
  onSelectionChange,
}: {
  className?: string;
  comparison: Comparison;
  locale?: string;
  onSelectionChange?: (changeIds: readonly string[]) => void;
}) {
  const [filter, setFilter] = React.useState<'all' | ComparisonEffect['kind']>(
    'all'
  );
  const [granularity, setGranularity] = React.useState<DiffGranularity>('word');
  const [selectionDraft, setSelectionDraft] = React.useState<{
    comparisonId: string;
    picks: ReadonlySet<string>;
  }>(() => ({ comparisonId: comparison.id, picks: new Set() }));
  const picks =
    selectionDraft.comparisonId === comparison.id
      ? selectionDraft.picks
      : new Set<string>();
  const effectKinds = React.useMemo(
    () =>
      Array.from(
        new Set(
          comparison.changes.flatMap(({ effects }) =>
            effects.map(({ kind }) => kind)
          )
        )
      ).sort(),
    [comparison]
  );
  const visibleChanges = React.useMemo(
    () =>
      comparison.changes.filter(
        ({ effects }) =>
          filter === 'all' || effects.some(({ kind }) => kind === filter)
      ),
    [comparison, filter]
  );
  const [selectedChangeId, setSelectedChangeId] = React.useState<string | null>(
    null
  );
  const activeChangeId = visibleChanges.some(
    ({ id }) => id === selectedChangeId
  )
    ? selectedChangeId
    : (visibleChanges[0]?.id ?? null);
  const activeIndex = Math.max(
    0,
    visibleChanges.findIndex(({ id }) => id === activeChangeId)
  );
  const totalEffects = comparison.changes.reduce(
    (total, { effects }) => total + effects.length,
    0
  );
  const visibleEffects = visibleChanges.reduce(
    (total, { effects }) =>
      total +
      (filter === 'all'
        ? effects.length
        : effects.filter(({ kind }) => kind === filter).length),
    0
  );
  const changesById = React.useMemo(
    () => new Map(comparison.changes.map((change) => [change.id, change])),
    [comparison]
  );
  const selectedChangeIds = closeOverRequired(changesById, picks);

  const publishPicks = (nextPicks: ReadonlySet<string>) => {
    const selected = closeOverRequired(changesById, nextPicks);

    setSelectionDraft({ comparisonId: comparison.id, picks: nextPicks });
    onSelectionChange?.(
      comparison.changes
        .filter(({ id }) => selected.has(id))
        .map(({ id }) => id)
    );
  };

  const uncheck = (changeId: string) => {
    publishPicks(
      new Set(
        [...picks].filter(
          (pick) => !closeOverRequired(changesById, [pick]).has(changeId)
        )
      )
    );
  };

  const navigate = (direction: -1 | 1) => {
    if (visibleChanges.length === 0) return;
    const nextIndex =
      (activeIndex + direction + visibleChanges.length) % visibleChanges.length;
    const next = visibleChanges[nextIndex];

    setSelectedChangeId(next.id);
    requestAnimationFrame(() => {
      document.getElementById(`diff-${next.id}`)?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
        block: 'nearest',
      });
    });
  };

  const selectable = onSelectionChange !== undefined;

  return (
    <section
      aria-label="Document comparison"
      className={cn('space-y-3 rounded-md border p-3', className)}
      data-comparison-id={comparison.id}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div aria-live="polite" className="text-sm font-medium">
          {visibleChanges.length} of {comparison.changes.length} groups ·{' '}
          {visibleEffects} of {totalEffects} effects
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-muted-foreground">
            Effect{' '}
            <select
              aria-label="Filter comparison effects"
              className="rounded-md border bg-background px-2 py-1 text-foreground"
              value={filter}
              onChange={(event) =>
                setFilter(
                  event.target.value as 'all' | ComparisonEffect['kind']
                )
              }
            >
              <option value="all">All</option>
              {effectKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {effectLabels[kind]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-muted-foreground">
            Detail{' '}
            <select
              aria-label="Comparison text granularity"
              className="rounded-md border bg-background px-2 py-1 text-foreground"
              value={granularity}
              onChange={(event) =>
                setGranularity(event.target.value as DiffGranularity)
              }
            >
              <option value="section">Section</option>
              <option value="line">Line</option>
              <option value="word">Word</option>
              <option value="grapheme">Character</option>
            </select>
          </label>
          <Button
            aria-label="Previous comparison group"
            disabled={visibleChanges.length === 0}
            onClick={() => navigate(-1)}
            size="sm"
            variant="outline"
          >
            Previous
          </Button>
          <Button
            aria-label="Next comparison group"
            disabled={visibleChanges.length === 0}
            onClick={() => navigate(1)}
            size="sm"
            variant="outline"
          >
            Next
          </Button>
          {selectable && (
            <>
              <Button
                aria-label="Select filtered comparison groups"
                disabled={visibleChanges.length === 0}
                onClick={() =>
                  publishPicks(
                    new Set([...picks, ...visibleChanges.map(({ id }) => id)])
                  )
                }
                size="sm"
                variant="outline"
              >
                Select filtered
              </Button>
              <Button
                aria-label="Clear comparison group selection"
                disabled={selectedChangeIds.size === 0}
                onClick={() => publishPicks(new Set())}
                size="sm"
                variant="outline"
              >
                Clear
              </Button>
            </>
          )}
        </div>
      </div>

      {comparison.diagnostics.length > 0 && (
        <div aria-label="Comparison diagnostics" className="space-y-1">
          {comparison.diagnostics.map((diagnostic, index) => (
            <p
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Diagnostics are immutable and ordered within one comparison result.
              key={index}
              className={cn(
                'rounded-md border px-2 py-1 text-xs',
                diagnostic.severity === 'warning'
                  ? 'border-amber-500/40 bg-amber-500/12 text-foreground'
                  : 'bg-muted text-muted-foreground'
              )}
              data-diagnostic={diagnostic.code}
            >
              {diagnostic.message}
            </p>
          ))}
        </div>
      )}

      {visibleChanges.length === 0 ? (
        <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
          {comparison.changes.length === 0
            ? 'No visible changes.'
            : 'No changes match this filter.'}
        </p>
      ) : (
        <ol className="space-y-3">
          {visibleChanges.map((change, index) => {
            const visibleChangeEffects =
              filter === 'all'
                ? change.effects
                : change.effects.filter(({ kind }) => kind === filter);

            return (
              <li
                id={`diff-${change.id}`}
                key={change.id}
                className={cn(
                  'scroll-m-3 rounded-md border p-3',
                  change.id === activeChangeId &&
                    'border-primary ring-1 ring-primary'
                )}
                data-comparison-change={change.id}
              >
                <div className="mb-2 flex w-full flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium">
                    {selectable && (
                      <input
                        aria-label={`Select change ${index + 1}`}
                        checked={selectedChangeIds.has(change.id)}
                        onChange={(event) =>
                          event.target.checked
                            ? publishPicks(new Set([...picks, change.id]))
                            : uncheck(change.id)
                        }
                        type="checkbox"
                      />
                    )}
                    <button
                      onClick={() => setSelectedChangeId(change.id)}
                      type="button"
                    >
                      Change {index + 1}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                      {evidenceLabel(change.evidence)}
                    </span>
                  </div>
                </div>
                <div className="mb-3 flex flex-wrap gap-1 text-xs text-muted-foreground">
                  <span>
                    Before: {change.before.map(formatSpan).join(', ')}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>After: {change.after.map(formatSpan).join(', ')}</span>
                </div>
                <div className="space-y-3">
                  {visibleChangeEffects.map((effect) => (
                    <article
                      key={effect.id}
                      aria-label={effectLabels[effect.kind]}
                      className="space-y-2 rounded-md bg-muted/40 p-2"
                      data-comparison-effect={effect.id}
                      data-effect-kind={effect.kind}
                    >
                      <h3 className="text-sm font-medium">
                        {effectLabels[effect.kind]}
                      </h3>
                      <EffectDetails
                        effect={effect}
                        granularity={granularity}
                        locale={locale}
                      />
                    </article>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
