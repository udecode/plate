'use client';

import { cn } from 'cn';
import {
  CheckCheckIcon,
  FileTextIcon,
  LockIcon,
  RotateCcwIcon,
  TableIcon,
} from 'lucide-react';
import type {
  PortalAccessRule,
  PortalDefinition,
} from 'platejs/database/records';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DatabasePortalView,
  PortalViewAsBar,
} from '@/registry/components/editor/records-portal';
import {
  PORTAL_PERSONAS,
  PORTAL_PRESETS,
  PORTAL_WORKSPACE,
} from '@/registry/examples/values/portal-presets';

function PortalKindIcon({ kind }: { kind: PortalDefinition['kind'] }) {
  if (kind === 'approval-dashboard') {
    return <CheckCheckIcon className="size-3.5" />;
  }
  if (kind === 'intake-form') {
    return <FileTextIcon className="size-3.5" />;
  }
  return <TableIcon className="size-3.5" />;
}

const PERMISSION_FLAGS = [
  ['R', 'Read'],
  ['U', 'Update'],
  ['C', 'Create'],
  ['D', 'Delete'],
  ['S', 'Schema'],
] as const;

function RuleScope({
  portal,
  rule,
}: {
  portal: PortalDefinition;
  rule: PortalAccessRule;
}) {
  if (rule.scope === 'structure') return <>Structure</>;
  if (rule.scope === 'table') return <>All columns</>;
  const names = new Map(
    PORTAL_WORKSPACE.tables
      .find((table) => table.schema.id === portal.tableId)
      ?.schema.columns.map((column) => [column.id, column.name])
  );
  return (
    <>{(rule.columns ?? []).map((id) => names.get(id) ?? id).join(', ')}</>
  );
}

function AccessRules({ portal }: { portal: PortalDefinition }) {
  return (
    <aside
      aria-label="Access rules"
      className="flex flex-col gap-2 border-t border-border bg-muted/20 p-4 @5xl:border-t-0 @5xl:border-l"
      data-slot="database-portal-rules"
    >
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <LockIcon className="size-3.5 text-muted-foreground" />
        Access rules
      </div>
      <ol className="flex flex-col gap-1.5">
        {portal.rules.map((rule) => (
          <li
            key={rule.id}
            className="rounded-md border border-border bg-background px-2.5 py-2 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-muted-foreground">
                <RuleScope portal={portal} rule={rule} />
              </span>
              <span className="flex shrink-0 gap-0.5">
                {PERMISSION_FLAGS.map(([flag, label]) => {
                  const allowed = rule.permissions[flag];
                  if (allowed === undefined) return null;
                  return (
                    <span
                      key={flag}
                      className={cn(
                        'rounded px-1 py-px font-mono text-[10px] font-semibold',
                        allowed
                          ? 'bg-primary/10 text-primary'
                          : 'bg-destructive/10 text-destructive'
                      )}
                      title={`${allowed ? 'Allow' : 'Deny'} ${label}`}
                    >
                      {flag}
                    </span>
                  );
                })}
              </span>
            </div>
            <code className="mt-1 block font-mono text-[11px] leading-snug break-words text-foreground">
              {rule.condition ?? 'Everyone'}
            </code>
            {rule.memo && (
              <p className="mt-1 text-xs text-muted-foreground">{rule.memo}</p>
            )}
          </li>
        ))}
      </ol>
    </aside>
  );
}

export function RecordsPortalsPanel() {
  const [workspace, setWorkspace] = React.useState(PORTAL_WORKSPACE);
  const [portalId, setPortalId] = React.useState<string>(PORTAL_PRESETS[0].id);
  const [actorId, setActorId] = React.useState(PORTAL_PERSONAS[1].actor.id);
  const [wirePayloadOpen, setWirePayloadOpen] = React.useState(false);

  const portal =
    PORTAL_PRESETS.find((item) => item.id === portalId) ?? PORTAL_PRESETS[0];
  const persona =
    PORTAL_PERSONAS.find((item) => item.actor.id === actorId) ??
    PORTAL_PERSONAS[0];
  const suggestedPersona =
    portal.kind === 'approval-dashboard'
      ? (PORTAL_PERSONAS.find((item) => item.actor.role === 'approver') ??
        PORTAL_PERSONAS[0])
      : PORTAL_PERSONAS[0];
  const edited = workspace !== PORTAL_WORKSPACE;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-slot="database-portal-demo"
    >
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5">
        <div
          aria-label="Portals"
          className="flex flex-wrap items-center gap-1"
          role="tablist"
        >
          {PORTAL_PRESETS.map((item) => {
            const selected = item.id === portal.id;
            return (
              <Button
                key={item.id}
                aria-selected={selected}
                className={
                  selected
                    ? 'h-7 gap-1.5 px-2.5 text-xs'
                    : 'h-7 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground'
                }
                role="tab"
                size="sm"
                type="button"
                variant={selected ? 'secondary' : 'ghost'}
                onClick={() => setPortalId(item.id)}
              >
                <PortalKindIcon kind={item.kind} />
                {item.name}
              </Button>
            );
          })}
        </div>
        {edited && (
          <Button
            className="h-7 gap-1.5 px-2 text-xs"
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => setWorkspace(PORTAL_WORKSPACE)}
          >
            <RotateCcwIcon className="size-3.5" />
            Restore requests
          </Button>
        )}
      </div>

      <PortalViewAsBar
        actorId={persona.actor.id}
        personas={PORTAL_PERSONAS}
        portal={portal}
        wirePayloadOpen={wirePayloadOpen}
        workspace={workspace}
        onActorChange={setActorId}
        onWirePayloadOpenChange={setWirePayloadOpen}
      />

      <div className="grid min-h-0 flex-1 @5xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0" role="tabpanel">
          <div className="px-4 pt-4 pb-2">
            <h3 className="text-sm font-semibold text-foreground">
              {portal.name}
            </h3>
            <p className="text-xs text-muted-foreground">
              {portal.description}
            </p>
          </div>
          <DatabasePortalView
            key={`${portal.id}:${persona.actor.id}`}
            actor={persona.actor}
            emptyAction={
              suggestedPersona &&
              suggestedPersona.actor.id !== persona.actor.id ? (
                <Button
                  className="mt-1 h-7 px-2.5 text-xs"
                  data-portal-switch-persona={suggestedPersona.actor.id}
                  size="sm"
                  type="button"
                  variant="secondary"
                  onClick={() => setActorId(suggestedPersona.actor.id)}
                >
                  View as {suggestedPersona.label}
                </Button>
              ) : undefined
            }
            portal={portal}
            wirePayloadOpen={wirePayloadOpen}
            workspace={workspace}
            onWorkspaceChange={setWorkspace}
          />
        </div>
        <AccessRules portal={portal} />
      </div>
    </div>
  );
}
