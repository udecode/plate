'use client';

import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';
import releaseIndexData from '@/generated/release-index.json';
import {
  formatReleaseDate,
  getCurrentReleaseMajorGroups,
  getReleaseAnchor,
  getReleaseNotes,
  INITIAL_RELEASE_COUNT,
  type ReleaseIndexRelease,
} from '@/lib/releases';
import { cn } from '@/lib/utils';

import { releaseLinkClassName, ReleaseMarkdown } from './release-markdown';

export type {
  PlateUiReleaseChange,
  PlateUiReleaseChangesByTag,
} from './release-plate-ui';

export type ReleaseIndexMessage = ReleaseIndexRelease & {
  compareUrl?: string;
  expandable: boolean;
  notes: string;
};

const expandableLineThreshold = 15;

function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange);

  return () => {
    window.removeEventListener('hashchange', onChange);
  };
}

export function ReleaseIndex({
  releases = getCurrentReleaseMajorGroups(releaseIndexData).flatMap(
    (group) => group.releases
  ),
}: {
  releases?: ReleaseIndexRelease[];
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const hash = useSyncExternalStore(
    subscribeToHash,
    () => window.location.hash.slice(1),
    () => ''
  );
  const linkedOlderAnchor = releases
    .slice(INITIAL_RELEASE_COUNT)
    .map(getReleaseAnchor)
    .find((anchor) => anchor === hash);
  const visibleReleases =
    isExpanded || linkedOlderAnchor
      ? releases
      : releases.slice(0, INITIAL_RELEASE_COUNT);

  // The browser resolves the hash before a linked older release renders.
  useEffect(() => {
    if (linkedOlderAnchor) {
      document.getElementById(linkedOlderAnchor)?.scrollIntoView();
    }
  }, [linkedOlderAnchor]);

  return (
    <section aria-label="Package releases" className="not-prose">
      {visibleReleases.map((release) => (
        <ReleaseRow key={release.tag} release={toReleaseMessage(release)} />
      ))}

      {visibleReleases.length < releases.length ? (
        <Button
          className="extend-touch-target shadow-none lg:ml-52"
          onClick={() => {
            setIsExpanded(true);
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

function toReleaseMessage(release: ReleaseIndexRelease): ReleaseIndexMessage {
  const { compareUrl, notes } = getReleaseNotes(release);
  const lines = notes.split('\n').filter((line) => line.trim().length > 0);

  return {
    ...release,
    compareUrl,
    expandable: lines.length > expandableLineThreshold,
    notes,
  };
}

function ReleaseRow({ release }: { release: ReleaseIndexMessage }) {
  const articleRef = useRef<HTMLElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const isCollapsed = release.expandable && !isExpanded;

  return (
    <article
      ref={articleRef}
      className="grid scroll-mt-20 gap-x-8 gap-y-3 border-t border-border/70 py-6 first:border-t-0 lg:grid-cols-[11rem_minmax(0,1fr)]"
      id={getReleaseAnchor(release)}
    >
      <header className="space-y-1 text-xs leading-5 text-muted-foreground lg:sticky lg:top-20 lg:self-start pointer-coarse:space-y-3">
        <div className="flex items-baseline justify-between gap-x-3 lg:block lg:space-y-1">
          <h2 className="text-base leading-6 font-semibold tracking-tight text-foreground tabular-nums">
            <a
              className="extend-touch-target rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
              href={release.url}
              rel="noreferrer"
              target="_blank"
            >
              {release.tag}
            </a>
          </h2>
          <time className="block tabular-nums" dateTime={release.date}>
            {formatReleaseDate(release.date)}
          </time>
        </div>
        <p className="flex flex-wrap gap-x-3 pointer-coarse:gap-4">
          {release.compareUrl ? (
            <a
              className={releaseLinkClassName}
              href={release.compareUrl}
              rel="noreferrer"
              target="_blank"
            >
              Compare
            </a>
          ) : null}
          <a
            className={releaseLinkClassName}
            href={release.versionPackagePrUrl}
            rel="noreferrer"
            target="_blank"
          >
            #{release.versionPackagePrUrl.split('/').at(-1)}
          </a>
          {release.contributors.map(({ url, username }) => (
            <a
              key={username}
              className={releaseLinkClassName}
              href={url}
              rel="noreferrer"
              target="_blank"
            >
              {username.replaceAll('\\', '')}
            </a>
          ))}
        </p>
      </header>

      <div className="max-w-3xl min-w-0">
        <div
          className={cn(
            isCollapsed && 'mask-b-from-60% max-h-[340px] overflow-hidden'
          )}
        >
          <ReleaseMarkdown content={release.notes} />
        </div>
        {release.expandable ? (
          <Button
            aria-expanded={isExpanded}
            className="extend-touch-target mt-3 -ml-2.5 text-muted-foreground"
            onClick={() => {
              setIsExpanded(!isExpanded);
              if (isExpanded) articleRef.current?.scrollIntoView();
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            <ChevronDown
              aria-hidden
              className={cn('transition-transform', isExpanded && 'rotate-180')}
            />
            {isExpanded ? 'Show less' : 'Show full notes'}
          </Button>
        ) : null}
      </div>
    </article>
  );
}
