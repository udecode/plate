import { cn } from 'cn';

import type {
  DocCommentTaskRecord,
  DocMemberRecord,
  DocSharePolicy,
  DocShareLinkRecord,
  DocShareRole,
  DocVersionRecord,
} from '@/registry/lib/doc-share-engine';

export const DOC_SHARE_ROLE_LABELS: Readonly<Record<DocShareRole, string>> = {
  commenter: 'Commenter',
  editor: 'Editor',
  none: 'No access',
  owner: 'Owner',
  viewer: 'Viewer',
};

const ROLE_ORDER = ['owner', 'editor', 'commenter', 'viewer'] as const;

const RELATIVE_UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

const RELATIVE_FORMAT = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** `in 6 days`, `2 hours ago`, `now`. */
export function formatDocShareRelative(targetMs: number, nowMs: number) {
  const delta = targetMs - nowMs;

  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(delta) >= size) {
      return RELATIVE_FORMAT.format(Math.round(delta / size), unit);
    }
  }

  return 'now';
}

export function describeExportPosture(policy: DocSharePolicy) {
  if (policy.lockDisableExport) return 'Blocked for everyone';
  if (policy.disableExportForViewerCommenter) {
    return 'Blocked for Viewer & Commenter';
  }

  return 'Allowed';
}

/**
 * Server-rendered share posture for a document: guest links, export, roles,
 * open comment tasks, and named versions. It never renders link tokens or
 * token hashes.
 */
export function DocumentShareSummaryStatic({
  className,
  links,
  members,
  nowMs,
  policy,
  tasks,
  title,
  versions,
}: {
  className?: string;
  links: readonly DocShareLinkRecord[];
  members: readonly DocMemberRecord[];
  nowMs: number;
  policy: DocSharePolicy;
  tasks: readonly DocCommentTaskRecord[];
  title: string;
  versions: readonly DocVersionRecord[];
}) {
  const activeMembers = members.filter((m) => m.revokedAtMs === undefined);
  const activeLinks = policy.allowGuestLinks
    ? links.filter((l) => l.revokedAtMs === undefined && l.expiresAtMs > nowMs)
    : [];
  const openTasks = tasks.filter((t) => t.status === 'open');
  const milestones = versions
    .filter((v) => v.isNamed)
    .toSorted((a, b) => b.createdAtMs - a.createdAtMs);

  return (
    <section
      aria-label={`Sharing for ${title}`}
      className={cn(
        'flex w-full max-w-sm flex-col gap-4 rounded-xl border bg-background p-4 text-sm',
        className
      )}
      data-slot="document-share-summary"
    >
      <header className="flex flex-col gap-0.5">
        <h3 className="font-semibold">{title}</h3>
        <p className="text-xs text-muted-foreground">
          {activeMembers.length} people with access
        </p>
      </header>

      <ul className="flex flex-wrap gap-1.5" data-slot="document-share-roles">
        {ROLE_ORDER.map((role) => {
          const count = activeMembers.filter((m) => m.role === role).length;

          return count === 0 ? null : (
            <li
              className="rounded-md border bg-muted/60 px-2 py-0.5 text-xs font-medium"
              key={role}
            >
              {count} {DOC_SHARE_ROLE_LABELS[role]}
            </li>
          );
        })}
      </ul>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground">Guest links</dt>
        <dd>
          {policy.allowGuestLinks
            ? `On · ${activeLinks.length} active, up to ${DOC_SHARE_ROLE_LABELS[policy.maxGuestRole]}`
            : 'Off'}
        </dd>
        <dt className="text-muted-foreground">Export</dt>
        <dd>{describeExportPosture(policy)}</dd>
      </dl>

      <section
        className="flex flex-col gap-1.5"
        data-slot="document-share-tasks"
      >
        <h4 className="text-xs font-medium text-muted-foreground">
          Open tasks · {openTasks.length}
        </h4>
        {openTasks.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nothing assigned.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {openTasks.map((task) => (
              <li className="text-xs" key={task.taskId}>
                <span className="font-medium">
                  @{task.assigneeName ?? task.assigneeId}
                </span>{' '}
                {task.summary}
              </li>
            ))}
          </ul>
        )}
      </section>

      {milestones.length > 0 && (
        <section
          className="flex flex-col gap-1.5"
          data-slot="document-share-milestones"
        >
          <h4 className="text-xs font-medium text-muted-foreground">
            Named versions
          </h4>
          <ol className="flex flex-col gap-1">
            {milestones.map((version) => (
              <li
                className="flex items-baseline justify-between gap-2 text-xs"
                key={version.versionId}
              >
                <span className="font-medium">{version.name}</span>
                <span className="shrink-0 text-muted-foreground">
                  {formatDocShareRelative(version.createdAtMs, nowMs)}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </section>
  );
}
