import { createHash } from 'node:crypto';

import type { RegistryChangelogEvent } from '@/lib/registry-changelog';

export const newTabLinkProps = {
  rel: 'noopener noreferrer',
  target: '_blank',
} as const;
const dateFormatter = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});

export function formatDate(date: string) {
  return dateFormatter.format(new Date(date));
}

export function getEventTitleHref(event: RegistryChangelogEvent) {
  return (
    event.change.pullRequest?.url ?? `/registry/changelog/${event.id}.json`
  );
}

export function getTargetDiffHref(
  event: RegistryChangelogEvent,
  target: RegistryChangelogEvent['targets'][number]
) {
  const pullRequestUrl = event.change.pullRequest?.url;
  const file = target.files[0];

  if (!pullRequestUrl || !file) return null;

  return `${pullRequestUrl}/files#diff-${hashGitHubDiffPath(file)}`;
}

export function getVisibleMigrationNotes(
  entry: RegistryChangelogEvent['entries'][number]
) {
  const summary = normalizeDuplicateText(entry.summary);

  return entry.migrationNotes.filter(
    (note) => !summary.includes(normalizeDuplicateText(note))
  );
}

function hashGitHubDiffPath(filePath: string) {
  return createHash('sha256').update(filePath).digest('hex');
}

function normalizeDuplicateText(value: string) {
  return value.replaceAll('`', '').replace(/\s+/g, ' ').trim().toLowerCase();
}
