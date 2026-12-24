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
import type { Editor } from 'platejs';
import {
  nodesById,
  pointsStart,
  revealEditorTarget,
  scrollEditorIntoView,
} from 'platejs';
import type { EditorAgentTraceEvent } from 'platejs/ai';
import { useOptionalEditor } from 'platejs/react';
import { useSyncApi } from 'platejs/sync/react';
import React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { resolveRemoteCursorStyle } from '@/registry/components/editor/remote-cursor-overlay';
import { useUser } from '@/registry/components/editor/user-directory';

/** One live or completed agent tool trace entry displayed in `<AgentTraceDrawer />`. */
type AgentTraceEntry = EditorAgentTraceEvent &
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

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** Validate an incoming `server.broadcast` `agent-trace` payload. */
const parseAgentTraceEvent = (
  payload: unknown
): EditorAgentTraceEvent | null => {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return null;
  }

  const record = payload as Readonly<Record<string, unknown>>;
  const { actor, status, tool, ts } = record;

  if (
    typeof actor !== 'string' ||
    actor.length === 0 ||
    typeof tool !== 'string' ||
    tool.length === 0 ||
    typeof ts !== 'number' ||
    !Number.isFinite(ts)
  ) {
    return null;
  }

  if (
    status !== 'running' &&
    status !== 'done' &&
    status !== 'denied' &&
    status !== 'error'
  ) {
    return null;
  }

  return {
    actor,
    ...(isStringArray(record.affectedBlockIds)
      ? { affectedBlockIds: record.affectedBlockIds }
      : {}),
    ...(typeof record.changeId === 'string'
      ? { changeId: record.changeId }
      : {}),
    ...(typeof record.durationMs === 'number' &&
    Number.isFinite(record.durationMs)
      ? { durationMs: record.durationMs }
      : {}),
    ...(typeof record.errorCode === 'string'
      ? { errorCode: record.errorCode as EditorAgentTraceEvent['errorCode'] }
      : {}),
    inputKeys: isStringArray(record.inputKeys) ? record.inputKeys : [],
    ...(typeof record.policyCode === 'string'
      ? { policyCode: record.policyCode }
      : {}),
    ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
    status,
    ...(typeof record.summary === 'string' ? { summary: record.summary } : {}),
    ...(typeof record.threadId === 'string'
      ? { threadId: record.threadId }
      : {}),
    tool,
    ts,
  };
};

const mergeTraceEntry = (
  prev: readonly AgentTraceEntry[],
  incoming: EditorAgentTraceEvent,
  nextId: string,
  maxEntries: number
): readonly AgentTraceEntry[] => {
  if (incoming.status !== 'running') {
    for (let index = prev.length - 1; index >= 0; index -= 1) {
      const candidate = prev[index];

      if (
        candidate &&
        candidate.status === 'running' &&
        candidate.actor === incoming.actor &&
        candidate.tool === incoming.tool
      ) {
        const updated = [...prev];

        updated[index] = { ...incoming, id: candidate.id };

        return updated;
      }
    }
  }

  const next = [...prev, { ...incoming, id: nextId }];

  return next.length > maxEntries ? next.slice(next.length - maxEntries) : next;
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

function TraceStatusIcon({
  status,
}: {
  readonly status: EditorAgentTraceEvent['status'];
}) {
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
  const syncApi = useSyncApi(editor);
  const [liveTraces, setLiveTraces] = React.useState<
    readonly AgentTraceEntry[]
  >([]);
  const [open, setOpen] = React.useState(defaultOpen);
  const [selectedActor, setSelectedActor] = React.useState<string | null>(null);
  const nextIdRef = React.useRef(1);

  React.useEffect(() => {
    if (controlledTraces !== undefined || !syncApi) return undefined;

    return syncApi.subscribeEvent((event) => {
      if (event.name !== 'agent-trace') return;

      const parsed = parseAgentTraceEvent(event.payload);

      if (!parsed) return;

      nextIdRef.current += 1;
      const id = `trace-${nextIdRef.current}`;

      setLiveTraces((current) =>
        mergeTraceEntry(current, parsed, id, maxEntries)
      );
    });
  }, [controlledTraces, maxEntries, syncApi]);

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

      const target = nodesById(editor, blockId);

      if (!target) return;

      const scrollTarget =
        pointsStart(editor, target.key) ??
        (target.root && target.root !== 'main' ? null : target.path);
      const scroll = () => {
        if (!scrollTarget) return;
        scrollEditorIntoView(editor, scrollTarget, {
          scrollMode: 'if-needed',
        });
      };

      if (
        revealEditorTarget(editor, target.key) &&
        typeof requestAnimationFrame === 'function'
      ) {
        requestAnimationFrame(scroll);
      } else {
        scroll();
      }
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
