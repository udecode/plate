'use client';

import { cn } from 'cn';
import {
  LayoutGridIcon,
  Loader2Icon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import type { AgentConnectorManifest } from 'platejs/ai/automations';
import * as React from 'react';

import { Button } from '@/components/ui/button';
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
import type { WorkspaceAiConnectorTestResult } from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  AUTH_KIND_LABELS,
  buildConnector,
  type ConnectorDraft,
  CUSTOM_CONNECTOR_ACCOUNT,
  EMPTY_CONNECTOR_DRAFT,
  originOf,
  slugify,
} from '@/registry/components/editor/workspace-ai-formatting';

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
