import { createHash } from 'node:crypto';

import type {
  PlateUiReleaseChange,
  PlateUiReleaseChangesByTag,
} from '@/components/release-index';
import {
  getRegistryChangelogEvent,
  getRegistryChangelogIndex,
  type RegistryChangelogEvent,
  type RegistryChangelogTarget,
} from '@/lib/registry-changelog';

export function getPlateUiReleaseChanges() {
  const byTag: PlateUiReleaseChangesByTag = {};
  const untagged: PlateUiReleaseChange[] = [];

  for (const { id } of getRegistryChangelogIndex().events) {
    const event = getRegistryChangelogEvent(id);

    if (!event) continue;

    const change = toPlateUiReleaseChange(event);

    if (change.tag) {
      byTag[change.tag] ??= [];
      byTag[change.tag].push(change);
    } else {
      untagged.push(change);
    }
  }

  return { byTag, untagged };
}

function toPlateUiReleaseChange(
  event: RegistryChangelogEvent
): PlateUiReleaseChange {
  const { pullRequest } = event.change;

  return {
    date: event.change.date,
    id: event.id,
    kind: event.kind,
    pullRequest: pullRequest
      ? { number: pullRequest.number, url: pullRequest.url }
      : undefined,
    summary: event.summary,
    tag: event.release.status === 'released' ? event.release.tag : undefined,
    targets: event.targets.map((target) => ({
      href: getTargetDiffHref(event, target),
      name: target.name,
    })),
  };
}

function getTargetDiffHref(
  event: RegistryChangelogEvent,
  target: RegistryChangelogTarget
) {
  const pullRequestUrl = event.change.pullRequest?.url;
  const file = target.files[0];

  if (!pullRequestUrl || !file) return undefined;

  return `${pullRequestUrl}/files#diff-${hashGitHubDiffPath(file)}`;
}

function hashGitHubDiffPath(filePath: string) {
  return createHash('sha256').update(filePath).digest('hex');
}
