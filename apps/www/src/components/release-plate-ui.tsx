'use client';

import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { InlineMarkdown, releaseLinkClassName } from './release-markdown';

export type PlateUiReleaseChange = {
  date: string;
  id: string;
  kind: string;
  pullRequest?: {
    number: number;
    url: string;
  };
  summary: string;
  tag?: string;
  targets: Array<{
    href?: string;
    name: string;
  }>;
};

export type PlateUiReleaseChangesByTag = Record<string, PlateUiReleaseChange[]>;

const initialChangeCount = 25;
const olderChangeCount = 100;
const visibleTargetCount = 3;

const defaultKindClassName = 'text-foreground/75';
const kindClassNames: Partial<Record<string, string>> = {
  behavior:
    'border-amber-600/25 bg-amber-500/10 text-amber-800 dark:text-amber-300',
  fix: 'border-transparent bg-muted text-foreground/80',
  new: 'border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
};

const targetClassName =
  'inline-flex max-w-full items-center rounded-md border bg-muted/40 px-1.5 font-mono text-xs leading-5 [overflow-wrap:anywhere] text-foreground/75 pointer-coarse:leading-7';

const monthFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  timeZone: 'UTC',
  year: 'numeric',
});
const dayFormatter = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** Lists registry changes newest first, grouped by release tag or by month. */
export function PlateUiReleases({
  changes,
}: {
  changes: PlateUiReleaseChange[];
}) {
  const [visibleCount, setVisibleCount] = useState(initialChangeCount);
  const groups = new Map<string, PlateUiReleaseChange[]>();

  for (const change of changes.slice(0, visibleCount)) {
    const label = change.tag ?? monthFormatter.format(new Date(change.date));

    groups.set(label, [...(groups.get(label) ?? []), change]);
  }

  return (
    <section aria-label="Plate UI updates" className="not-prose">
      {[...groups].map(([label, groupChanges]) => (
        <section
          key={label}
          className="grid gap-x-8 gap-y-2.5 border-t border-border/70 py-6 first:border-t-0 lg:grid-cols-[11rem_minmax(0,1fr)]"
        >
          <h2 className="text-base leading-6 font-semibold tracking-tight tabular-nums lg:sticky lg:top-20 lg:self-start">
            {label}
          </h2>
          <ul className="min-w-0 divide-y divide-border/70">
            {groupChanges.map((change) => (
              <PlateUiReleaseRow key={change.id} change={change} />
            ))}
          </ul>
        </section>
      ))}

      {changes.length > visibleCount ? (
        <Button
          className="extend-touch-target shadow-none lg:ml-52"
          onClick={() => {
            setVisibleCount((count) => count + olderChangeCount);
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Show older
        </Button>
      ) : null}
    </section>
  );
}

function PlateUiReleaseRow({ change }: { change: PlateUiReleaseChange }) {
  const hiddenTargets = change.targets.slice(visibleTargetCount);

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[5rem_minmax(0,1fr)_auto]">
      <Badge
        className={cn(
          'mt-0.5',
          kindClassNames[change.kind] ?? defaultKindClassName
        )}
        variant="outline"
      >
        {change.kind}
      </Badge>
      <div className="col-span-2 row-start-2 min-w-0 sm:col-span-1 sm:row-start-auto">
        <p className="text-sm leading-6 text-pretty text-foreground">
          <InlineMarkdown content={change.summary} />
        </p>
        <ul className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {change.targets.slice(0, visibleTargetCount).map(({ href, name }) => (
            <li key={name} className="flex max-w-full min-w-0">
              {href ? (
                <a
                  className={cn(
                    targetClassName,
                    'transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
                  )}
                  href={href}
                  rel="noreferrer"
                  target="_blank"
                >
                  {name}
                </a>
              ) : (
                <span className={targetClassName}>{name}</span>
              )}
            </li>
          ))}
          {hiddenTargets.length > 0 ? (
            <li
              className="text-xs leading-5 text-muted-foreground tabular-nums"
              title={hiddenTargets.map(({ name }) => name).join(', ')}
            >
              +{hiddenTargets.length} more
            </li>
          ) : null}
        </ul>
      </div>
      <p className="flex items-center gap-x-2 text-xs leading-6 text-muted-foreground tabular-nums">
        <time dateTime={change.date}>
          {dayFormatter.format(new Date(change.date))}
        </time>
        {change.pullRequest ? (
          <a
            className={releaseLinkClassName}
            href={change.pullRequest.url}
            rel="noreferrer"
            target="_blank"
          >
            #{change.pullRequest.number}
          </a>
        ) : null}
        <a
          aria-label={`JSON for ${change.id}`}
          className={releaseLinkClassName}
          href={`/registry/changelog/${change.id}.json`}
          rel="noreferrer"
          target="_blank"
        >
          JSON
        </a>
      </p>
    </li>
  );
}
