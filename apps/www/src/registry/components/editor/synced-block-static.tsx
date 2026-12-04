import { EditorElement, type EditorElementProps } from 'platejs/static';
import * as React from 'react';

import {
  isStatusTrackerData,
  isValidSyncedTransclusionRole,
  isValidSyncedTransclusionScope,
  isVotingTableData,
  parseSyncedDocUrl,
  parseSyncedRootKey,
  type StatusTrackerStatus,
  summarizeStatusTracker,
  summarizeVotingTable,
  type SyncedTransclusionScope,
} from './synced-block-engine';
import {
  BaseSyncedBlockPlugin,
  BaseSyncedComponentStatePlugin,
} from './synced-block-plugin';

const StaticRootStackContext = React.createContext<readonly string[]>([]);

const STATUS_BADGE_LABELS: Record<StatusTrackerStatus, string> = {
  blocked: 'Blocked',
  completed: 'Completed',
  in_progress: 'In progress',
  not_started: 'Not started',
};

export function SyncedComponentStateElementStatic(
  props: EditorElementProps<typeof BaseSyncedComponentStatePlugin>
) {
  const kind = (props.element as Record<string, unknown>).componentKind;
  const data = (props.element as Record<string, unknown>).componentData;

  if (kind === 'voting_table' && isVotingTableData(data)) {
    const summary = summarizeVotingTable(data);
    return (
      <EditorElement
        {...props}
        className="rounded-md border border-border bg-card p-3 text-sm"
        data-slot="synced-voting-table-static"
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="font-medium text-foreground">{data.title}</span>
          <span className="text-xs text-muted-foreground">
            Quorum {summary.uniqueVoters.length}/{summary.quorum}
            {summary.closed ? ' · Closed' : ''}
          </span>
        </div>
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="py-1.5 pr-2 font-medium">Option</th>
              <th className="py-1.5 pr-2 font-medium">Owner</th>
              <th className="py-1.5 text-right font-medium">Votes</th>
            </tr>
          </thead>
          <tbody>
            {data.options.map((option) => {
              const optionSummary = summary.options.find(
                (o) => o.id === option.id
              );
              return (
                <tr
                  className="border-b border-border/60 last:border-b-0"
                  key={option.id}
                >
                  <td className="py-1.5 pr-2 font-medium text-foreground">
                    {option.label}
                  </td>
                  <td className="py-1.5 pr-2 text-muted-foreground">
                    {option.owner ?? '—'}
                  </td>
                  <td className="py-1.5 text-right font-mono text-foreground">
                    {optionSummary?.count ?? 0}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {props.children}
      </EditorElement>
    );
  }

  if (kind === 'status_tracker' && isStatusTrackerData(data)) {
    const summary = summarizeStatusTracker(data);
    return (
      <EditorElement
        {...props}
        className="rounded-md border border-border bg-card p-3 text-sm"
        data-slot="synced-status-tracker-static"
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="font-medium text-foreground">{data.title}</span>
          <span className="text-xs text-muted-foreground">
            {summary.completedCount}/{summary.totalItems} completed (
            {summary.completionPercent}%)
          </span>
        </div>
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="py-1.5 pr-2 font-medium">Deliverable</th>
              <th className="py-1.5 pr-2 font-medium">Owner</th>
              <th className="py-1.5 pr-2 font-medium">Status</th>
              <th className="py-1.5 text-right font-medium">Due</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr
                className="border-b border-border/60 last:border-b-0"
                key={item.id}
              >
                <td className="py-1.5 pr-2 font-medium text-foreground">
                  {item.title}
                </td>
                <td className="py-1.5 pr-2 text-muted-foreground">
                  {item.owner || 'Unassigned'}
                </td>
                <td className="py-1.5 pr-2 text-foreground">
                  {STATUS_BADGE_LABELS[item.status]}
                </td>
                <td className="py-1.5 text-right text-muted-foreground">
                  {item.dueDate ?? ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {props.children}
      </EditorElement>
    );
  }

  return (
    <EditorElement
      {...props}
      className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
      data-slot="synced-component-state-unavailable"
    >
      Synced component unavailable.
      {props.children}
    </EditorElement>
  );
}

const SCOPE_LABELS: Record<SyncedTransclusionScope, string> = {
  block: 'Block',
  document: 'Document',
  section: 'Section',
};

export function SyncedBlockElementStatic(
  props: EditorElementProps<typeof BaseSyncedBlockPlugin>
) {
  const visitedRoots = React.useContext(StaticRootStackContext);
  const record = props.element as Record<string, unknown>;
  const bodyKey = props.element.childRoots?.body;
  const nextVisitedRoots = React.useMemo(
    () =>
      typeof bodyKey === 'string' ? [...visitedRoots, bodyKey] : visitedRoots,
    [bodyKey, visitedRoots]
  );
  const syncedId =
    typeof bodyKey === 'string' ? parseSyncedRootKey(bodyKey) : null;
  const docUrl =
    typeof record.docUrl === 'string' && parseSyncedDocUrl(record.docUrl)
      ? record.docUrl
      : undefined;
  const parsedUrl = docUrl ? parseSyncedDocUrl(docUrl) : null;
  const role = isValidSyncedTransclusionRole(record.transclusionRole)
    ? record.transclusionRole
    : undefined;
  const scope = isValidSyncedTransclusionScope(record.transclusionScope)
    ? record.transclusionScope
    : undefined;
  const sourceTitle =
    typeof record.sourceTitle === 'string' && record.sourceTitle.length > 0
      ? record.sourceTitle
      : parsedUrl?.docId;

  if (typeof bodyKey === 'string' && visitedRoots.includes(bodyKey)) {
    return (
      <EditorElement
        {...props}
        className="my-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200"
        data-slot="synced-block-cycle-static"
      >
        Cycle detected in synced component ({syncedId ?? bodyKey}).
        {props.children}
      </EditorElement>
    );
  }

  let content: React.ReactNode = null;
  let failed = false;

  try {
    content = props.slots.contentRoot('body');
  } catch {
    failed = true;
  }

  const showTransclusionMeta = Boolean(scope || role || docUrl);

  return (
    <EditorElement
      {...props}
      className={
        showTransclusionMeta
          ? 'my-2 rounded-lg border border-border/80 px-3.5 py-2.5'
          : 'my-2'
      }
      data-slot="synced-block-static"
      data-synced-block-doc-url={docUrl}
      data-synced-block-id={syncedId ?? undefined}
      data-synced-block-scope={scope}
    >
      {showTransclusionMeta && (
        <div
          className="mb-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
          data-slot="synced-block-static-meta"
        >
          {scope && (
            <span className="rounded-full border border-border bg-muted px-2 py-0.5 font-medium text-foreground">
              {SCOPE_LABELS[scope]}
            </span>
          )}
          {role === 'source' ? (
            <span>Synced source</span>
          ) : sourceTitle ? (
            <span>Transcluded from {sourceTitle}</span>
          ) : null}
        </div>
      )}
      {failed ? (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          Synced component unavailable.
        </div>
      ) : typeof bodyKey === 'string' ? (
        <StaticRootStackContext.Provider value={nextVisitedRoots}>
          {content}
        </StaticRootStackContext.Provider>
      ) : (
        content
      )}
      {props.children}
    </EditorElement>
  );
}

export const BaseSyncedBlockKit = [
  BaseSyncedComponentStatePlugin.configure({
    component: SyncedComponentStateElementStatic,
  }),
  BaseSyncedBlockPlugin.configure({
    component: SyncedBlockElementStatic,
  }),
] as const;
