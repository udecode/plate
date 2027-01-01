'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Loader2Icon,
  LockIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  byId,
  contributionFacet,
  type Editor,
  elementOf,
  facet,
  point,
} from 'platejs';
import { scrollEditorIntoView } from 'platejs/dom';
import { useOptionalEditor } from 'platejs/react';
import React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { resolveRemoteCursorStyle } from '@/registry/components/editor/remote-cursor-overlay';
import { useUser } from '@/registry/components/editor/user-directory';

type AgentTraceStatus = 'denied' | 'done' | 'error' | 'running';

type AgentTraceEvent = Readonly<{
  actor: string;
  affectedBlockIds?: readonly string[];
  durationMs?: number;
  errorCode?: string;
  inputKeys: readonly string[];
  policyCode?: string;
  reason?: string;
  status: AgentTraceStatus;
  summary?: string;
  tool: string;
  ts: number;
}>;

/** One live or completed agent tool trace entry displayed in `<AgentTraceDrawer />`. */
type AgentTraceEntry = AgentTraceEvent &
  Readonly<{
    id: string;
    label?: string;
  }>;

/** Props for `<AgentTraceDrawer />`. */
type AgentTraceDrawerProps = Readonly<{
  className?: string;
  defaultOpen?: boolean;
  editor?: Editor | null;
  maxEntries?: number;
  order?: 'chronological' | 'newest';
  traces?: readonly AgentTraceEntry[];
}>;

const DEFAULT_MAX_ENTRIES = 50;

type SyncRoomEvent = Readonly<{
  name: string;
  payload: unknown;
}>;

type SyncEventSubscriber = (
  editor: Editor,
  listener: (event: SyncRoomEvent) => void
) => () => void;

const VALID_TRACE_STATUSES = new Set<AgentTraceStatus>([
  'running',
  'done',
  'denied',
  'error',
]);

/** Reads the `AITraceEvent` that document rooms broadcast. */
function parseRoomTraceEvent(
  record: Record<string, unknown>
): AgentTraceEvent | null {
  const { authorId, blockIds, code, ms, status, tool } = record;
  if (typeof authorId !== 'string' || typeof tool !== 'string') return null;
  if (status !== 'started' && status !== 'done' && status !== 'refused') {
    return null;
  }
  const isDenied = code === 'denied' || code === 'locked';
  return {
    actor: authorId,
    ...(Array.isArray(blockIds)
      ? {
          affectedBlockIds: blockIds.filter(
            (id): id is string => typeof id === 'string'
          ),
        }
      : {}),
    ...(typeof ms === 'number' ? { durationMs: Math.round(ms) } : {}),
    ...(typeof code === 'string' ? { errorCode: code } : {}),
    inputKeys: [],
    status:
      status === 'started'
        ? 'running'
        : status === 'done'
          ? 'done'
          : isDenied
            ? 'denied'
            : 'error',
    tool,
    ts: Date.now(),
  };
}

function parseAgentTraceEvent(payload: unknown): AgentTraceEvent | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  if ('authorId' in record) return parseRoomTraceEvent(record);
  if (
    typeof record.actor !== 'string' ||
    typeof record.tool !== 'string' ||
    typeof record.status !== 'string' ||
    !VALID_TRACE_STATUSES.has(record.status as AgentTraceStatus) ||
    typeof record.ts !== 'number'
  ) {
    return null;
  }

  return {
    actor: record.actor,
    ...(Array.isArray(record.affectedBlockIds)
      ? {
          affectedBlockIds: record.affectedBlockIds.filter(
            (id): id is string => typeof id === 'string'
          ),
        }
      : {}),
    ...(typeof record.durationMs === 'number'
      ? { durationMs: record.durationMs }
      : {}),
    ...(typeof record.errorCode === 'string'
      ? { errorCode: record.errorCode }
      : {}),
    inputKeys: Array.isArray(record.inputKeys)
      ? record.inputKeys.filter((key): key is string => typeof key === 'string')
      : [],
    ...(typeof record.policyCode === 'string'
      ? { policyCode: record.policyCode }
      : {}),
    ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
    status: record.status as AgentTraceStatus,
    ...(typeof record.summary === 'string' ? { summary: record.summary } : {}),
    tool: record.tool,
    ts: record.ts,
  };
}

const TRACE_TOOL_LABELS: Readonly<Record<string, string>> = {
  comment: 'Comment',
  debug_inspect: 'Inspect document',
  edit: 'Edit document',
  find: 'Find text',
  list_comments: 'Read comments',
  list_suggestions: 'Check suggestions',
  read: 'Read document',
  read_ink: 'Review ink',
  research_fetch: 'Fetch source',
  research_publish: 'Publish report',
  research_search: 'Search sources',
  research_spotlight: 'Extract quotes',
  research_synthesize: 'Draft findings',
  research_verify: 'Verify citations',
  research_workspace_read: 'Read workspace doc',
  set_ink_digitized: 'Mark ink addressed',
  withdraw: 'Withdraw suggestion',
  withdraw_suggestion: 'Withdraw suggestion',
};

const TRACE_TOOL_SUFFIXES = Object.keys(TRACE_TOOL_LABELS).sort(
  (a, b) => b.length - a.length
);

const formatToolLabel = (tool: string): string => {
  if (TRACE_TOOL_LABELS[tool]) return TRACE_TOOL_LABELS[tool];

  for (const suffix of TRACE_TOOL_SUFFIXES) {
    if (tool.endsWith(`_${suffix}`)) {
      return TRACE_TOOL_LABELS[suffix] ?? tool;
    }
  }

  return tool;
};

function TraceActorBadge({
  active,
  actor,
  onClick,
}: {
  readonly active?: boolean;
  readonly actor: string;
  readonly onClick?: () => void;
}) {
  const user = useUser(actor);
  const name =
    user?.name?.trim() ||
    (actor.startsWith('agent:research') ? 'Research agent' : actor);
  const { color } = resolveRemoteCursorStyle(actor);

  if (onClick) {
    return (
      <button
        className={cn(
          'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors',
          active
            ? 'border-foreground/30 bg-accent text-foreground'
            : 'border-border bg-background text-muted-foreground hover:text-foreground'
        )}
        data-trace-actor-filter={actor}
        onClick={onClick}
        type="button"
      >
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: color }}
        />
        <span>{name}</span>
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium">
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <span>{name}</span>
    </span>
  );
}

function TraceStatusIcon({ status }: { readonly status: AgentTraceStatus }) {
  if (status === 'running') {
    return <Loader2Icon className="size-3.5 shrink-0 animate-spin" />;
  }
  if (status === 'done') {
    return <CheckIcon className="size-3.5 shrink-0 text-emerald-600" />;
  }
  if (status === 'denied') {
    return <LockIcon className="size-3.5 shrink-0 text-amber-600" />;
  }

  return <TriangleAlertIcon className="size-3.5 shrink-0 text-destructive" />;
}

/**
 * Collapsible inline trace drawer for live synced-room and local editor agents.
 * Subscribes to ephemeral `agent-trace` room broadcasts via `useSyncApi` with
 * zero document schema storage.
 */
export function AgentTraceDrawer({
  className,
  defaultOpen = false,
  editor: explicitEditor,
  maxEntries = DEFAULT_MAX_ENTRIES,
  order = 'newest',
  traces: controlledTraces,
}: AgentTraceDrawerProps): React.ReactNode {
  const contextEditor = useOptionalEditor();
  const editor = explicitEditor ?? contextEditor;
  const [liveTraces, setLiveTraces] = React.useState<
    readonly AgentTraceEntry[]
  >([]);
  const nextIdRef = React.useRef(0);
  const [open, setOpen] = React.useState(defaultOpen);
  const [selectedActor, setSelectedActor] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (controlledTraces || !editor) return undefined;

    const subscribe = facet(editor, contributionFacet).find(
      (entry) => entry.id === 'sync.events'
    )?.value as SyncEventSubscriber | undefined;
    if (typeof subscribe !== 'function') return undefined;

    return subscribe(editor, (event) => {
      if (event.name !== 'agent-trace') return;
      const trace = parseAgentTraceEvent(event.payload);
      if (!trace) return;

      setLiveTraces((current) => {
        if (trace.status !== 'running') {
          for (let i = current.length - 1; i >= 0; i -= 1) {
            const existing = current[i];
            if (
              existing.status === 'running' &&
              existing.actor === trace.actor &&
              existing.tool === trace.tool
            ) {
              const updated = [...current];
              updated[i] = { ...trace, id: existing.id };
              return updated;
            }
          }
        }

        nextIdRef.current += 1;
        const appended: AgentTraceEntry = {
          ...trace,
          id: `${trace.actor}:${trace.tool}:${trace.ts}:${nextIdRef.current}`,
        };
        const next = [...current, appended];
        return next.length > maxEntries
          ? next.slice(next.length - maxEntries)
          : next;
      });
    });
  }, [controlledTraces, editor, maxEntries]);

  const allTraces = controlledTraces ?? liveTraces;

  const actors = React.useMemo(() => {
    const seen: string[] = [];

    for (const trace of allTraces) {
      if (!seen.includes(trace.actor)) {
        seen.push(trace.actor);
      }
    }

    return seen;
  }, [allTraces]);

  const soleActor = actors.length === 1 ? actors[0] : undefined;
  const activeActor =
    selectedActor && actors.includes(selectedActor) ? selectedActor : null;
  const visibleTraces = activeActor
    ? allTraces.filter((trace) => trace.actor === activeActor)
    : allTraces;

  const jumpToBlock = React.useCallback(
    (blockId: string) => {
      if (!editor) return;

      const targetKey = byId(editor, blockId);
      const target = targetKey ? elementOf(editor, targetKey) : null;
      if (!target) return;

      void scrollEditorIntoView(editor, point(target.at, target.root));
    },
    [editor]
  );

  if (allTraces.length === 0) {
    return null;
  }

  const runningCount = allTraces.filter(
    (trace) => trace.status === 'running'
  ).length;

  return (
    <div
      className={cn(
        'rounded-lg border bg-card text-card-foreground shadow-xs',
        className
      )}
      data-slot="agent-trace-drawer"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <button
          aria-expanded={open}
          className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-foreground"
          data-slot="agent-trace-toggle"
          onClick={() => setOpen((current) => !current)}
          type="button"
        >
          {open ? (
            <ChevronDownIcon className="size-3.5 text-muted-foreground" />
          ) : (
            <ChevronRightIcon className="size-3.5 text-muted-foreground" />
          )}
          <PlateAiIcon className="size-3.5 text-muted-foreground" />
          <span>Agent traces</span>
          <Badge className="px-1.5 py-0 text-[11px]" variant="secondary">
            {allTraces.length}
          </Badge>
          {runningCount > 0 && (
            <span className="text-muted-foreground">
              · {runningCount} active
            </span>
          )}
        </button>

        {soleActor && <TraceActorBadge actor={soleActor} />}

        {actors.length > 1 && (
          <div className="flex flex-wrap items-center gap-1">
            <button
              className={cn(
                'cursor-pointer rounded-full border px-2 py-0.5 text-xs transition-colors',
                activeActor === null
                  ? 'border-foreground/30 bg-accent text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              )}
              data-trace-actor-filter="all"
              onClick={() => setSelectedActor(null)}
              type="button"
            >
              All ({actors.length})
            </button>
            {actors.map((actor) => (
              <TraceActorBadge
                active={activeActor === actor}
                actor={actor}
                key={actor}
                onClick={() =>
                  setSelectedActor((current) =>
                    current === actor ? null : actor
                  )
                }
              />
            ))}
          </div>
        )}
      </div>

      {open && (
        <div
          className="flex max-h-64 flex-col divide-y overflow-y-auto border-t"
          data-slot="agent-trace-list"
        >
          {(order === 'chronological'
            ? visibleTraces
            : [...visibleTraces].reverse()
          ).map((trace) => {
            const targetBlockId = trace.affectedBlockIds?.[0];

            return (
              <div
                className="flex flex-col gap-1 px-3 py-2 text-xs"
                data-trace-actor={trace.actor}
                data-trace-status={trace.status}
                data-trace-tool={trace.tool}
                key={trace.id}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <TraceStatusIcon status={trace.status} />
                    {!soleActor && <TraceActorBadge actor={trace.actor} />}
                    <span className="font-medium text-foreground">
                      {trace.label ?? formatToolLabel(trace.tool)}
                    </span>
                    {trace.policyCode && (
                      <Badge
                        className="px-1.5 py-0 font-mono text-[10px]"
                        variant="outline"
                      >
                        {trace.policyCode}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    {trace.durationMs !== undefined && (
                      <span className="tabular-nums">{trace.durationMs}ms</span>
                    )}
                    {targetBlockId && editor && (
                      <Button
                        className="h-5 px-1.5 text-[11px]"
                        data-slot="agent-trace-jump"
                        onClick={() => jumpToBlock(targetBlockId)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        Jump
                      </Button>
                    )}
                  </div>
                </div>
                {trace.summary && (
                  <p className="text-muted-foreground">{trace.summary}</p>
                )}
                {trace.reason && (
                  <p className="text-destructive">{trace.reason}</p>
                )}
                {trace.inputKeys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                    <span>args:</span>
                    <span className="font-mono">
                      {trace.inputKeys.join(', ')}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
