import { FileJsonIcon, GitPullRequestIcon, PackageIcon } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { RegistryChangelogEvent } from '@/lib/registry-changelog';
import { cn } from '@/lib/utils';

import {
  formatDate,
  getEventTitleHref,
  getTargetDiffHref,
  getVisibleMigrationNotes,
  newTabLinkProps,
} from './plate-ui-changelog-helpers';

export function ChangelogEventArticle({
  event,
}: {
  event: RegistryChangelogEvent;
}) {
  const { pullRequest } = event.change;

  return (
    <article
      className="mb-12 scroll-mt-24 border-b pb-12 last:border-b-0"
      id={event.id}
    >
      <header className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{event.kind}</Badge>
            <ReleaseBadge event={event} />
            <span className="font-mono text-xs text-muted-foreground">
              {formatDate(event.change.date)}
            </span>
          </div>
          <h3 className="mt-3 font-heading text-xl font-semibold tracking-tight">
            <a
              className="underline-offset-4 hover:underline"
              href={getEventTitleHref(event)}
              {...newTabLinkProps}
            >
              {event.summary}
            </a>
          </h3>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {pullRequest ? (
            <Button asChild size="sm" variant="secondary">
              <a href={pullRequest.url} {...newTabLinkProps}>
                <GitPullRequestIcon />
                PR {pullRequest.number}
              </a>
            </Button>
          ) : null}
          <Button asChild size="sm" variant="secondary">
            <a
              href={`/registry/changelog/${event.id}.json`}
              {...newTabLinkProps}
            >
              <FileJsonIcon />
              View JSON
            </a>
          </Button>
        </div>
      </header>

      <TargetList event={event} />
      <EntryList event={event} />
    </article>
  );
}

function ReleaseBadge({ event }: { event: RegistryChangelogEvent }) {
  const isReleased = event.release.status === 'released';
  const releaseHref =
    event.release.url ?? event.release.versionPackagePullRequest?.url ?? null;

  const badge = (
    <Badge
      asChild={Boolean(releaseHref)}
      className={cn(
        isReleased
          ? 'border-transparent bg-primary text-primary-foreground'
          : 'border-dashed text-muted-foreground'
      )}
      variant={isReleased ? 'default' : 'outline'}
    >
      {releaseHref ? (
        <a href={releaseHref} {...newTabLinkProps}>
          <PackageIcon />
          {event.release.tag}
        </a>
      ) : (
        <>
          <PackageIcon />
          {event.release.tag ?? event.release.status}
        </>
      )}
    </Badge>
  );

  return badge;
}

function TargetList({ event }: { event: RegistryChangelogEvent }) {
  return (
    <div className="mt-6">
      <div className="mb-2 text-sm font-medium">Affected registry files</div>
      <div className="flex flex-wrap gap-2">
        {event.targets.map((target) => (
          <TargetChip event={event} key={target.name} target={target} />
        ))}
      </div>
    </div>
  );
}

function EntryList({ event }: { event: RegistryChangelogEvent }) {
  return (
    <div className="mt-6 space-y-5">
      {event.entries.map((entry) => {
        const migrationNotes = getVisibleMigrationNotes(entry);

        return (
          <div key={entry.id}>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">{entry.kind}</Badge>
              <span className="font-mono text-xs text-muted-foreground">
                {entry.targets.join(', ')}
              </span>
            </div>
            <p className="mt-2 text-sm leading-6">{entry.summary}</p>
            {migrationNotes.length > 0 ? (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {migrationNotes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function TargetChip({
  event,
  target,
}: {
  event: RegistryChangelogEvent;
  target: RegistryChangelogEvent['targets'][number];
}) {
  const href = getTargetDiffHref(event, target);
  const className =
    'flex items-center gap-2 rounded-md bg-muted/50 px-2 py-1 text-sm';
  const content = <code className="font-mono text-xs">{target.name}</code>;

  if (!href) {
    return <div className={className}>{content}</div>;
  }

  return (
    <a
      className={cn(className, 'no-underline hover:bg-muted')}
      href={href}
      title={target.files[0]}
      {...newTabLinkProps}
    >
      {content}
    </a>
  );
}
