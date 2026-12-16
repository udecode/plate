'use client';

import { cn } from 'cn';
import {
  FileTextIcon,
  LayoutGridIcon,
  Loader2Icon,
  PlusIcon,
  ScrollTextIcon,
  SearchIcon,
  Trash2Icon,
} from 'lucide-react';
import type { AgentConnectorManifest } from 'platejs/ai/automations';
import {
  evaluatePageAgentAccessSettingsUpdate,
  evaluatePageAgentGrantRequest,
  evaluateSearchOrAskQuery,
  type PageAgentAccessSettings,
  type PageAgentGrant,
  type WorkspaceAgentAccessLevel,
  type WorkspaceContextPage,
  type WorkspaceContextPageKind,
} from 'platejs/ai/workspace';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { MenuSelect } from '@/registry/components/editor/workspace-ai-controls';
import {
  AUTH_KIND_LABELS,
  CUSTOM_CONNECTOR_ACCOUNT,
  type ConnectorDraft,
  EMPTY_CONNECTOR_DRAFT,
  GRANT_LEVELS,
  type WorkspaceAiConnectorTestResult,
  type WorkspaceAiMember,
  type WorkspaceEntityLabel,
  allowAll,
  buildConnector,
  getKindFilters,
  originOf,
  sanitizePlainSnippet,
  slugify,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  ACCESS_LABELS,
  findActivePageGrant,
  formatUtcRun,
  GRANTOR_POLICY_LABELS,
} from '@/registry/components/editor/workspace-ai-drawer-static';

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

export function ConnectionsPanel({
  activeIds,
  connectors,
  onChange,
  onTest,
  onToggle,
}: {
  activeIds: readonly string[];
  connectors: readonly AgentConnectorManifest[];
  onChange: (connectors: readonly AgentConnectorManifest[]) => void;
  onTest?: (
    connector: AgentConnectorManifest
  ) => Promise<WorkspaceAiConnectorTestResult>;
  onToggle: (connectorId: string, active: boolean) => void;
}) {
  const [form, setForm] = React.useState<ConnectorDraft>(EMPTY_CONNECTOR_DRAFT);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [tests, setTests] = React.useState<
    Readonly<
      Record<
        string,
        WorkspaceAiConnectorTestResult | Readonly<{ running: true }>
      >
    >
  >({});
  const formId = React.useId();

  const test = async (connector: AgentConnectorManifest) => {
    if (!onTest) return;

    const id = connector.connectorId;

    setTests((current) => ({ ...current, [id]: { running: true } }));
    try {
      const result = await onTest(connector);

      setTests((current) => ({ ...current, [id]: result }));
    } catch {
      setTests((current) => ({
        ...current,
        [id]: { detail: 'The test could not run. Try again.', ok: false },
      }));
    }
  };

  const add = () => {
    const built = buildConnector(form, connectors);

    if (typeof built === 'string') {
      setFormError(built);
      return;
    }
    onChange([...connectors, built]);
    setForm(EMPTY_CONNECTOR_DRAFT);
    setFormError(null);
  };

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-3"
      data-workspace-ai-view="connections"
    >
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-semibold">Connections</span>
        <span className="text-xs text-muted-foreground">
          Connected tools the agent may call in this chat. Calls follow your
          tool rules.
        </span>
      </div>
      {connectors.length === 0 && (
        <p
          className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground"
          data-workspace-ai-connectors-empty=""
        >
          No connectors yet. Add an MCP server below.
        </p>
      )}
      <ul className="flex min-w-0 flex-col gap-2">
        {connectors.map((connector) => {
          const id = connector.connectorId;
          const connected = connector.status === 'connected';
          const active = connected && activeIds.includes(id);
          const result = tests[id];
          const running = result !== undefined && 'running' in result;
          const finished = result && !('running' in result) ? result : null;
          const tools =
            finished?.tools ?? connector.tools.map((tool) => tool.name);

          return (
            <li
              className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/80 bg-background p-3 text-sm"
              data-state={active ? 'active' : 'inactive'}
              data-workspace-ai-connector={id}
              key={id}
            >
              <div className="flex min-w-0 items-start gap-2">
                <LayoutGridIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 truncate font-medium">
                      {connector.label}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 rounded-sm px-1 text-xs font-medium',
                        connected
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'bg-muted text-muted-foreground'
                      )}
                      data-workspace-ai-connector-status={
                        connected ? 'connected' : 'disconnected'
                      }
                    >
                      {connected ? 'Connected' : 'Disconnected'}
                    </span>
                  </span>
                  <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                    <MiddleTruncate className="min-w-0">
                      {originOf(connector.endpointOrigin)}
                    </MiddleTruncate>
                    <span aria-hidden>·</span>
                    <span className="shrink-0">
                      {AUTH_KIND_LABELS[connector.authKind]}
                    </span>
                  </span>
                </div>
                <Switch
                  aria-label={`Use ${connector.label} in this chat`}
                  checked={active}
                  data-workspace-ai-connector-toggle={id}
                  disabled={!connected}
                  onCheckedChange={(next) => onToggle(id, next)}
                  size="sm"
                />
              </div>
              {connector.grantedScopes.length > 0 && (
                <div className="flex min-w-0 flex-wrap gap-1">
                  {connector.grantedScopes.map((scope) => (
                    <code
                      className="max-w-full truncate rounded-sm bg-muted px-1 font-mono text-xs text-muted-foreground"
                      key={scope}
                    >
                      {scope}
                    </code>
                  ))}
                </div>
              )}
              {tools.length > 0 && (
                <div
                  className="flex min-w-0 flex-wrap gap-1"
                  data-workspace-ai-connector-tools=""
                >
                  {tools.map((name) => (
                    <span
                      className="max-w-full truncate rounded-md border border-border/80 px-1.5 py-0.5 text-xs text-foreground/80"
                      key={name}
                    >
                      {name}
                    </span>
                  ))}
                </div>
              )}
              {finished && (
                <p
                  className={cn(
                    'text-xs',
                    finished.ok
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-destructive'
                  )}
                  data-workspace-ai-connector-test-result={
                    finished.ok ? 'ok' : 'error'
                  }
                  role="status"
                >
                  {finished.detail}
                </p>
              )}
              {(onTest ||
                connector.providerAccountId === CUSTOM_CONNECTOR_ACCOUNT) && (
                <div className="flex flex-wrap gap-1.5">
                  {onTest && (
                    <Button
                      data-workspace-ai-connector-test={id}
                      disabled={running}
                      onClick={() => void test(connector)}
                      size="xs"
                      variant="outline"
                    >
                      {running ? (
                        <Loader2Icon className="animate-spin" />
                      ) : null}
                      {running ? 'Testing…' : 'Test'}
                    </Button>
                  )}
                  {connector.providerAccountId === CUSTOM_CONNECTOR_ACCOUNT && (
                    <Button
                      className="text-muted-foreground"
                      data-workspace-ai-connector-remove={id}
                      onClick={() =>
                        onChange(
                          connectors.filter((item) => item.connectorId !== id)
                        )
                      }
                      size="xs"
                      variant="ghost"
                    >
                      <Trash2Icon />
                      Remove
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <form
        aria-label="Add MCP connector"
        className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/80 p-3"
        data-workspace-ai-connector-form=""
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <span className="text-sm font-medium">Add MCP connector</span>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${formId}-label`}>Label</Label>
          <Input
            className="h-8 [@media(pointer:coarse)]:text-base"
            id={`${formId}-label`}
            onChange={(event) => {
              const label = event.target.value;

              setForm((current) => ({
                ...current,
                connectorId: current.idEdited
                  ? current.connectorId
                  : slugify(label),
                label,
              }));
            }}
            placeholder="Team wiki"
            value={form.label}
          />
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${formId}-id`}>Connector ID</Label>
          <Input
            className="h-8 font-mono [@media(pointer:coarse)]:text-base"
            id={`${formId}-id`}
            onChange={(event) =>
              setForm((current) => ({
                ...current,
                connectorId: event.target.value,
                idEdited: true,
              }))
            }
            placeholder="team-wiki"
            value={form.connectorId}
          />
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${formId}-endpoint`}>Endpoint URL</Label>
          <Input
            className="h-8 [@media(pointer:coarse)]:text-base"
            id={`${formId}-endpoint`}
            inputMode="url"
            onChange={(event) =>
              setForm((current) => ({
                ...current,
                endpoint: event.target.value,
              }))
            }
            placeholder="https://mcp.example.com"
            type="url"
            value={form.endpoint}
          />
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${formId}-auth`}>Auth</Label>
          <Select
            onValueChange={(next) => {
              if (next === 'bearer-mcp' || next === 'oauth2') {
                setForm((current) => ({ ...current, authKind: next }));
              }
            }}
            value={form.authKind}
          >
            <SelectTrigger
              className="h-8 w-full"
              data-workspace-ai-connector-auth=""
              id={`${formId}-auth`}
            >
              <SelectValue>{AUTH_KIND_LABELS[form.authKind]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="bearer-mcp">
                {AUTH_KIND_LABELS['bearer-mcp']}
              </SelectItem>
              <SelectItem value="oauth2">{AUTH_KIND_LABELS.oauth2}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${formId}-scopes`}>Scopes</Label>
          <Input
            className="h-8 font-mono [@media(pointer:coarse)]:text-base"
            id={`${formId}-scopes`}
            onChange={(event) =>
              setForm((current) => ({ ...current, scopes: event.target.value }))
            }
            placeholder="wiki:read, search:read"
            value={form.scopes}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          The workspace stores the bearer token on the server; it never goes
          into this form.
        </p>
        {formError && (
          <p
            className="text-xs text-destructive"
            data-workspace-ai-connector-error=""
            role="alert"
          >
            {formError}
          </p>
        )}
        <Button
          className="self-start"
          data-workspace-ai-connector-add=""
          size="xs"
          type="submit"
        >
          <PlusIcon />
          Add connector
        </Button>
      </form>
    </div>
  );
}
