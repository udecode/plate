'use client';

import { cn } from 'cn';
import { FileTextIcon, ScrollTextIcon, SearchIcon } from 'lucide-react';
import {
  evaluatePageAgentAccessSettingsUpdate,
  evaluatePageAgentGrantRequest,
  type PageAgentAccessSettings,
  type PageAgentGrant,
  type WorkspaceAgentAccessLevel,
} from 'platejs/agent/policy';
import {
  evaluateSearchOrAskQuery,
  type WorkspaceContextPage,
  type WorkspaceContextPageKind,
} from 'platejs/agent/runs';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ConnectionsPanel } from '@/registry/components/editor/workspace-ai-connections-panel';
import { MenuSelect } from '@/registry/components/editor/workspace-ai-controls';
import {
  GRANT_LEVELS,
  type WorkspaceAiMember,
  type WorkspaceEntityLabel,
  allowAll,
  getKindFilters,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  ACCESS_LABELS,
  findActivePageGrant,
  formatUtcRun,
  GRANTOR_POLICY_LABELS,
} from '@/registry/components/editor/workspace-ai-drawer-shell';
import { sanitizePlainSnippet } from '@/registry/components/editor/workspace-ai-formatting';

export { ConnectionsPanel };

export function WorkspaceSearchOrAsk({
  activePageId,
  canReadPage = allowAll,
  entityLabel = 'page',
  onAsk,
  onOpenChange,
  onOpenPage,
  open,
  pages,
  resolvePageAgentAccess,
  shortcut = 'mod+shift+k',
  spaceId,
}: {
  activePageId?: string | null;
  canReadPage?: (pageId: string) => boolean;
  entityLabel?: WorkspaceEntityLabel;
  onAsk: (query: string, matchedPageIds: readonly string[]) => void;
  onOpenChange: (open: boolean) => void;
  onOpenPage?: (pageId: string) => void;
  open: boolean;
  pages: readonly WorkspaceContextPage[];
  resolvePageAgentAccess?: (pageId: string) => WorkspaceAgentAccessLevel;
  shortcut?: string;
  spaceId?: string;
}) {
  const terms = workspaceEntityTerms(entityLabel);
  const kindFilters = getKindFilters(entityLabel);
  const [query, setQuery] = React.useState('');
  const [titleOnly, setTitleOnly] = React.useState(false);
  const [kind, setKind] = React.useState<'all' | WorkspaceContextPageKind>(
    'all'
  );
  const [highlight, setHighlight] = React.useState(0);

  const openFromShortcut = React.useEffectEvent(() => onOpenChange(true));

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        isComposingKeyEvent(event) ||
        !isHotkey(shortcut, event)
      ) {
        return;
      }
      event.preventDefault();
      openFromShortcut();
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcut]);

  const { askAction, hits } = evaluateSearchOrAskQuery({
    activePageId,
    canReadPage,
    expectedSpaceId: spaceId,
    kindFilter: kind,
    limit: 8,
    pages,
    query,
    resolvePageAgentAccess,
    titleOnly,
  });

  const close = () => {
    onOpenChange(false);
    setQuery('');
    setHighlight(0);
  };

  const ask = () => {
    if (!askAction.query) return;
    onAsk(askAction.query, askAction.matchedPageIds);
    close();
  };

  const openHit = (pageId: string) => {
    onOpenPage?.(pageId);
    close();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlight(Math.min(highlight + 1, hits.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight(Math.max(highlight - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const hit = hits[highlight - 1];

      if (hit) openHit(hit.pageId);
      else ask();
    }
  };

  return (
    <Dialog
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      open={open}
    >
      <DialogContent
        className="gap-0 overflow-hidden p-0 sm:max-w-xl"
        data-workspace-ai-search=""
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">Search or ask</DialogTitle>
        <DialogDescription className="sr-only">
          Search workspace {terms.plural} or hand the question to Workspace AI.
        </DialogDescription>
        <div className="flex items-center gap-2 border-b px-3">
          <SearchIcon className="size-4 text-muted-foreground" />
          <input
            aria-label="Search or ask"
            className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            data-workspace-ai-search-input=""
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlight(0);
            }}
            onKeyDown={onKeyDown}
            placeholder={`Search ${terms.plural} or ask Workspace AI…`}
            value={query}
          />
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Switch
              aria-label="Title only"
              checked={titleOnly}
              data-workspace-ai-title-only=""
              onCheckedChange={setTitleOnly}
              size="sm"
            />
            Title only
          </span>
        </div>
        <div className="flex gap-1 border-b px-3 py-2">
          {kindFilters.map((filter) => (
            <button
              aria-pressed={kind === filter.value}
              className={cn(
                'rounded-full border px-2.5 py-0.5 text-xs',
                kind === filter.value
                  ? 'border-foreground bg-foreground text-background'
                  : 'text-muted-foreground hover:bg-muted'
              )}
              data-workspace-ai-kind={filter.value}
              key={filter.value}
              onClick={() => {
                setKind(filter.value);
                setHighlight(0);
              }}
              type="button"
            >
              {filter.label}
            </button>
          ))}
        </div>
        <ul className="max-h-80 overflow-y-auto p-1.5">
          <li>
            <button
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-start text-sm',
                highlight === 0 && 'bg-muted'
              )}
              data-workspace-ai-ask=""
              disabled={!askAction.query}
              onClick={ask}
              onMouseEnter={() => setHighlight(0)}
              type="button"
            >
              <PlateAiIcon className="size-4 text-muted-foreground" />
              <span className="flex-1 truncate">{askAction.label}</span>
              <kbd className="text-[11px] text-muted-foreground">Enter</kbd>
            </button>
          </li>
          {hits.map((hit, index) => (
            <li key={hit.pageId}>
              <button
                className={cn(
                  'flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-start',
                  highlight === index + 1 && 'bg-muted'
                )}
                data-workspace-ai-hit={hit.pageId}
                onClick={() => openHit(hit.pageId)}
                onMouseEnter={() => setHighlight(index + 1)}
                type="button"
              >
                {hit.kind === 'document' ? (
                  <FileTextIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <ScrollTextIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {hit.title}
                    {hit.trigger && (
                      <span className="ms-1.5 font-mono text-xs text-muted-foreground">
                        {hit.trigger}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {sanitizePlainSnippet(hit.snippet)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

/** Share-modal panel that edits page agent access and per-page agent grants. */
export function AgentAccessSettingsPanel({
  actor,
  agentId,
  agentName = 'Workspace AI',
  disabled = false,
  entityLabel = 'page',
  grantTtlMs = 14 * 24 * 60 * 60 * 1000,
  grants,
  nowMs,
  onGrantsChange,
  onSettingsChange,
  settings,
}: {
  actor: Readonly<{ id: string } & WorkspaceAiMember>;
  agentId: string;
  agentName?: string;
  disabled?: boolean;
  entityLabel?: WorkspaceEntityLabel;
  grantTtlMs?: number;
  grants: readonly PageAgentGrant[];
  nowMs: number;
  onGrantsChange: (grants: readonly PageAgentGrant[]) => void;
  onSettingsChange: (settings: PageAgentAccessSettings) => void;
  settings: PageAgentAccessSettings;
}) {
  const terms = workspaceEntityTerms(entityLabel);
  const grantorSelectId = React.useId();
  const maxAccessSelectId = React.useId();
  const [requested, setRequested] =
    React.useState<WorkspaceAgentAccessLevel>('suggest');
  const [error, setError] = React.useState<string | null>(null);
  const pageGrants = grants.filter((grant) => grant.pageId === settings.pageId);

  const update = (
    patch: Partial<
      Pick<
        PageAgentAccessSettings,
        'allowScheduledRuns' | 'grantorPolicy' | 'maxAccess'
      >
    >
  ) => {
    const next = {
      allowScheduledRuns: settings.allowScheduledRuns,
      defaultAccess: settings.defaultAccess,
      grantorPolicy: settings.grantorPolicy,
      maxAccess: settings.maxAccess,
      ...patch,
    };
    const verdict = evaluatePageAgentAccessSettingsUpdate({
      actorId: actor.id,
      actorRole: actor.role,
      current: settings,
      expectedRevision: settings.revision,
      next,
    });

    if (!verdict.allowed) {
      setError(verdict.reason);
      return;
    }
    setError(null);
    onSettingsChange({
      ...settings,
      ...next,
      revision: settings.revision + 1,
      updatedAtMs: nowMs,
      updatedBy: actor.id,
    });
  };

  const grant = () => {
    const verdict = evaluatePageAgentGrantRequest({
      agentId,
      allowScheduledRuns: settings.allowScheduledRuns,
      grantorActorId: actor.id,
      grantorPageAccess: actor.pageAccess,
      grantorRole: actor.role,
      nowMs,
      requestedAccess: requested,
      settings,
      ttlMs: grantTtlMs,
    });

    if (!verdict.allowed) {
      setError(verdict.reason);
      return;
    }
    setError(null);

    const previous = findActivePageGrant(
      { agentId, grants, nowMs, settingsByPage: {}, spaceId: settings.spaceId },
      settings.pageId
    );

    onGrantsChange([
      ...grants.map((item) =>
        item === previous
          ? { ...item, revokedAtMs: nowMs, revokedBy: actor.id }
          : item
      ),
      {
        access: verdict.effectiveAccess,
        agentId,
        allowScheduledRuns: settings.allowScheduledRuns,
        createdAtMs: nowMs + grants.length,
        expiresAtMs: verdict.expiresAtMs,
        grantId: `${settings.pageId}:grant-${grants.length + 1}`,
        grantedBy: actor.id,
        grantorRole: actor.role,
        pageId: settings.pageId,
        spaceId: settings.spaceId,
      },
    ]);
  };

  const revoke = (target: PageAgentGrant) =>
    onGrantsChange(
      grants.map((item) =>
        item === target
          ? { ...item, revokedAtMs: nowMs, revokedBy: actor.id }
          : item
      )
    );

  return (
    <div className="flex flex-col text-sm" data-workspace-ai-agent-access="">
      <div className="flex items-start gap-2.5 pb-3">
        <span className="flex size-8 shrink-0 items-center justify-center text-foreground">
          <PlateAiIcon className="size-6" />
        </span>
        <div className="min-w-0">
          <h3 className="leading-tight font-semibold">Agent access settings</h3>
          <p className="text-xs text-muted-foreground">
            Controls what {agentName} can do on this {terms.singular}.
          </p>
        </div>
      </div>
      <section className="flex flex-col gap-3 border-t border-border/60 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <span className="block" id={`${grantorSelectId}-label`}>
              Who can grant access
            </span>
            <span
              className="block text-xs text-muted-foreground"
              id={`${grantorSelectId}-description`}
            >
              Members allowed to give {agentName} {terms.singular} access.
            </span>
          </div>
          <div className="w-44 shrink-0">
            <MenuSelect
              aria-describedby={`${grantorSelectId}-description`}
              aria-labelledby={`${grantorSelectId}-label`}
              data-workspace-ai-grantor-policy=""
              disabled={disabled}
              labels={GRANTOR_POLICY_LABELS}
              onValueChange={(grantorPolicy) => update({ grantorPolicy })}
              options={[
                'disabled',
                'editors-and-owners',
                'owners-only',
                'workspace-members',
              ]}
              value={settings.grantorPolicy}
            />
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <span className="block" id={`${maxAccessSelectId}-label`}>
              Max access
            </span>
            <span
              className="block text-xs text-muted-foreground"
              id={`${maxAccessSelectId}-description`}
            >
              The most any grant can allow here.
            </span>
          </div>
          <div className="w-44 shrink-0">
            <MenuSelect
              aria-describedby={`${maxAccessSelectId}-description`}
              aria-labelledby={`${maxAccessSelectId}-label`}
              data-workspace-ai-max-access=""
              disabled={disabled}
              labels={ACCESS_LABELS}
              onValueChange={(maxAccess) => update({ maxAccess })}
              options={GRANT_LEVELS}
              value={settings.maxAccess}
            />
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0">
            <span className="block">Allow scheduled AI runs</span>
            <span className="block text-xs text-muted-foreground">
              Lets tasks run on this {terms.singular} without you.
            </span>
          </span>
          <Switch
            aria-label="Allow scheduled AI runs"
            checked={settings.allowScheduledRuns}
            data-workspace-ai-allow-scheduled=""
            disabled={disabled}
            onCheckedChange={(checked) =>
              update({ allowScheduledRuns: checked })
            }
          />
        </div>
      </section>
      <section className="flex flex-col gap-2 border-t border-border/60 pt-3">
        <span className="text-xs font-medium text-muted-foreground">
          {terms.Singular} grants
        </span>
        {pageGrants.length === 0 && (
          <span className="rounded-md bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
            No grants yet.
          </span>
        )}
        {pageGrants.length > 0 && (
          <div className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
            {pageGrants.map((item) => {
              const live =
                item.revokedAtMs === undefined && item.expiresAtMs > nowMs;

              return (
                <div
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                  data-workspace-ai-grant={item.grantId}
                  data-state={live ? 'active' : 'revoked'}
                  key={item.grantId}
                >
                  <span
                    className={cn(
                      'min-w-0 truncate',
                      !live && 'text-muted-foreground line-through'
                    )}
                  >
                    {agentName} · {ACCESS_LABELS[item.access]} · until{' '}
                    {formatUtcRun(item.expiresAtMs).slice(0, 10)}
                  </span>
                  {live && (
                    <Button
                      onClick={() => revoke(item)}
                      size="xs"
                      variant="ghost"
                    >
                      Revoke
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <div className="flex items-center gap-2">
          <MenuSelect
            aria-label="Grant access level"
            className="w-28"
            labels={ACCESS_LABELS}
            onValueChange={setRequested}
            options={GRANT_LEVELS}
            value={requested}
          />
          <Button data-workspace-ai-grant-submit="" onClick={grant} size="sm">
            Grant {agentName}
          </Button>
        </div>
      </section>
      {error && (
        <p
          className="mt-3 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
          data-workspace-ai-access-error=""
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}
