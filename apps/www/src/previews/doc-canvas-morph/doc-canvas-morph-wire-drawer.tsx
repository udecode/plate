'use client';

import { cn } from 'cn';
import { RadioTowerIcon, ShieldAlertIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

import {
  AGENT_WIRE_POLICY,
  type AgUiEvent,
  describeAgUiEvent,
} from './doc-canvas-morph-protocol';

/** One row of the wire log: the event and whether the policy let it through. */
export type WireEntry = Readonly<{
  event: AgUiEvent;
  id: number;
  refusal: string | null;
}>;

const TONES: Readonly<Record<AgUiEvent['type'], string>> = {
  CUSTOM: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  RUN_ERROR: 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
  RUN_FINISHED: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  RUN_STARTED: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  STATE_DELTA: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  STATE_SNAPSHOT: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  TOOL_CALL_ARGS: 'bg-muted text-muted-foreground',
  TOOL_CALL_END: 'bg-muted text-muted-foreground',
  TOOL_CALL_START: 'bg-muted text-muted-foreground',
};

const formatValue = (value: unknown) =>
  typeof value === 'object' && value !== null
    ? Object.keys(value).join(', ')
    : String(value);

function EventDetail({ event }: { event: AgUiEvent }) {
  switch (event.type) {
    case 'CUSTOM': {
      const { value } = event;

      if ('updateComponents' in value) {
        return (
          <>
            {value.updateComponents.components
              .map((component) => component.component)
              .join(' · ')}
          </>
        );
      }
      if ('createSurface' in value) {
        return (
          <>
            {value.createSurface.surfaceId} · {value.createSurface.catalogId}
          </>
        );
      }
      if ('updateDataModel' in value) {
        return (
          <>
            {value.updateDataModel.path} ·{' '}
            {formatValue(value.updateDataModel.value)}
          </>
        );
      }

      return <>{value.deleteSurface.surfaceId}</>;
    }
    case 'RUN_ERROR': {
      return <>{event.message}</>;
    }
    case 'RUN_FINISHED':
    case 'RUN_STARTED': {
      return <>{event.runId}</>;
    }
    case 'STATE_DELTA': {
      return (
        <>
          {event.delta.map((operation) => (
            <span key={`${operation.op}:${operation.path}`} className="block">
              {operation.op} {operation.path}
              {'value' in operation ? ` = ${formatValue(operation.value)}` : ''}
            </span>
          ))}
        </>
      );
    }
    case 'STATE_SNAPSHOT': {
      return (
        <>
          {event.snapshot.quote.seats} {event.snapshot.quote.tier} seats ·{' '}
          {event.snapshot.quote.annual ? 'annual' : 'monthly'}
        </>
      );
    }
    case 'TOOL_CALL_ARGS': {
      return <>{event.delta}</>;
    }
    default: {
      return <>{event.toolCallId}</>;
    }
  }
}

/** AG-UI 1.0 inspector: the streamed events as rows, plus a policy check. */
export function DocCanvasMorphWireDrawer({
  entries,
  onPolicyCheck,
}: {
  entries: readonly WireEntry[];
  onPolicyCheck: () => void;
}) {
  const listRef = React.useRef<HTMLOListElement>(null);

  React.useEffect(() => {
    listRef.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [entries.length]);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label={`AG-UI stream, ${entries.length} events`}
          className="h-7 gap-1.5 rounded-full px-2.5 text-xs"
          size="sm"
          type="button"
          variant="outline"
        >
          <RadioTowerIcon className="size-3.5" />
          <span className="hidden sm:inline">AG-UI</span>
          <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">
            {entries.length}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(22rem,calc(100vw-1.5rem))] p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold tracking-tight">
              AG-UI 1.0 wire
            </div>
            <div className="truncate text-xs text-muted-foreground">
              {AGENT_WIRE_POLICY.name} · writes{' '}
              {AGENT_WIRE_POLICY.allowedPathPrefixes.join(' ')}
            </div>
          </div>
          <Button
            className="h-7 shrink-0 rounded-full px-2.5 text-xs"
            size="sm"
            type="button"
            variant="outline"
            onClick={onPolicyCheck}
          >
            Policy check
          </Button>
        </div>
        {entries.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            Stream A2UI to watch the agent build the quote surface.
          </p>
        ) : (
          <ol
            ref={listRef}
            className="max-h-80 overflow-y-auto overscroll-contain py-1"
          >
            {entries.map(({ event, id, refusal }) => (
              <li key={id} className="flex flex-col gap-1 px-3 py-1.5">
                <span
                  className={cn(
                    'inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 font-mono text-xs font-medium',
                    refusal
                      ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      : TONES[event.type]
                  )}
                >
                  {refusal && <ShieldAlertIcon className="size-3" />}
                  {refusal
                    ? 'Policy guard · Blocked'
                    : describeAgUiEvent(event)}
                </span>
                <span className="font-mono text-xs leading-4 break-words text-muted-foreground">
                  <EventDetail event={event} />
                  {refusal && (
                    <span className="block text-rose-700 dark:text-rose-300">
                      {refusal}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ol>
        )}
      </PopoverContent>
    </Popover>
  );
}
