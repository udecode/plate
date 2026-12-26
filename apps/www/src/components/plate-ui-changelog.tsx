import { FileJsonIcon, TerminalIcon } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { getAbsoluteUrl } from '@/lib/llm';
import {
  getRegistryChangelogEvent,
  getRegistryChangelogIndex,
  type RegistryChangelogEvent,
  type RegistryChangelogIndex,
} from '@/lib/registry-changelog';
import { cn } from '@/lib/utils';

import { ChangelogEventArticle } from './plate-ui-changelog-event';
import { formatDate, newTabLinkProps } from './plate-ui-changelog-helpers';
import { Step, Steps } from './typography';

const latestEventCount = 5;
const indexHref = '/registry/changelog/index.json';
const componentsHref = '/registry/changelog/components.json';

export function PlateUiChangelog() {
  const index = getRegistryChangelogIndex();
  const events = index.events
    .map((event) => getRegistryChangelogEvent(event.id))
    .filter((event): event is RegistryChangelogEvent => Boolean(event));

  return (
    <div className="not-prose mt-10 w-full flex-1 pb-16 sm:pb-0">
      <AgentSyncSection index={index} />
      <PlateUiReleaseUpdates events={events} index={index} />
    </div>
  );
}

export function PlateUiReleaseUpdates({
  className,
  events,
  index,
}: {
  className?: string;
  events?: RegistryChangelogEvent[];
  index?: RegistryChangelogIndex;
}) {
  const changelogIndex = index ?? getRegistryChangelogIndex();
  const changelogEvents =
    events ??
    changelogIndex.events
      .map((event) => getRegistryChangelogEvent(event.id))
      .filter((event): event is RegistryChangelogEvent => Boolean(event));
  const latestEvents = changelogEvents.slice(0, latestEventCount);
  const olderEvents = changelogEvents.slice(latestEventCount);

  return (
    <div className={cn('not-prose w-full flex-1 pb-16 sm:pb-0', className)}>
      <section className="space-y-6" id="latest-updates">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div>
            <h2 className="font-heading text-2xl font-semibold tracking-tight">
              Plate UI updates
            </h2>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
              Registry component changes for copied Plate UI files. Each entry
              links to the raw JSON agents can use for scoped syncs.
            </p>
          </div>
          <JsonActions latestEvent={changelogIndex.events[0]} showSyncGuide />
        </div>
        <div>
          {latestEvents.map((event) => (
            <ChangelogEventArticle key={event.id} event={event} />
          ))}
        </div>
      </section>
      {olderEvents.length > 0 ? (
        <section className="border-t border-border pt-8" id="older-updates">
          <h2 className="font-heading text-2xl font-semibold tracking-tight">
            More updates
          </h2>
          <div className="mt-4 grid auto-rows-fr gap-3 sm:grid-cols-2">
            {olderEvents.map((event) => (
              <Link
                key={event.id}
                className="flex flex-col rounded-xl bg-surface px-4 py-3 text-surface-foreground no-underline transition-colors hover:bg-surface/80"
                href={`#${event.id}`}
              >
                <span className="text-xs text-muted-foreground">
                  {formatDate(event.change.date)}
                </span>
                <span className="mt-1 text-sm font-medium">
                  {event.summary}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function AgentSyncSection({ index }: { index: RegistryChangelogIndex }) {
  const latestEvent = index.events[0];
  const latestTarget = latestEvent?.targets[0] ?? 'code-block';
  const latestHref = latestEvent?.href ?? indexHref;
  const prompt = `Use the plate skill to sync \`${latestTarget}\` from:\n${getAbsoluteUrl(latestHref)}`;

  return (
    <section
      className="mb-12 scroll-mt-24 border-b pb-12"
      id="sync-with-an-agent"
    >
      <div className="space-y-3">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-2">
            <TerminalIcon className="size-4 text-muted-foreground" />
            <h2 className="font-heading text-xl font-semibold tracking-tight">
              Sync with an agent
            </h2>
          </div>
          <JsonActions latestEvent={latestEvent} />
        </div>
        <p className="max-w-none text-sm text-muted-foreground">
          Use this when your app copied Plate UI registry files and you want an
          agent to merge only the affected components.
        </p>
      </div>
      <div className="mt-6">
        <Steps>
          <Step>Install the skill</Step>
          <pre className="mt-2 overflow-x-auto rounded-lg border bg-muted/40 px-4 py-3 text-foreground">
            <code className="font-mono text-sm">
              npx skills add udecode/plate --skill plate
            </code>
          </pre>

          <Step>Prompt your agent</Step>
          <pre className="mt-2 overflow-x-auto rounded-lg border bg-muted/40 px-4 py-3 break-words whitespace-pre-wrap text-foreground">
            <code className="font-mono text-sm">{prompt}</code>
          </pre>
        </Steps>
      </div>
    </section>
  );
}

function JsonActions({
  latestEvent,
  showSyncGuide = false,
}: {
  latestEvent?: RegistryChangelogIndex['events'][number];
  showSyncGuide?: boolean;
}) {
  return (
    <div className="flex shrink-0 flex-wrap gap-2">
      {showSyncGuide ? (
        <Button asChild size="sm" variant="secondary">
          <Link href="/docs/installation/plate-ui#sync-copied-files">
            <TerminalIcon />
            Sync guide
          </Link>
        </Button>
      ) : null}
      <Button asChild size="sm" variant="secondary">
        <a href={indexHref} {...newTabLinkProps}>
          <FileJsonIcon />
          Index JSON
        </a>
      </Button>
      <Button asChild size="sm" variant="secondary">
        <a href={componentsHref} {...newTabLinkProps}>
          <FileJsonIcon />
          Components JSON
        </a>
      </Button>
      {latestEvent ? (
        <Button asChild size="sm" variant="secondary">
          <a href={latestEvent.href} {...newTabLinkProps}>
            <FileJsonIcon />
            Latest JSON
          </a>
        </Button>
      ) : null}
    </div>
  );
}
