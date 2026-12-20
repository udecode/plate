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

export type WireEntry = Readonly<{
  event: AgUiEvent;
  id: number;
  refusal: string | null;
}>;

const TONES: Partial<Record<AgUiEvent['type'], string>> = {
  CUSTOM: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  RUN_FINISHED: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  RUN_STARTED: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  STATE_DELTA: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  STATE_SNAPSHOT: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
};
const MUTED = 'bg-muted text-muted-foreground';
const ERR_CLS = 'bg-rose-500/10 text-rose-700 dark:text-rose-300';
const BTN = 'h-7 gap-1.5 rounded-full px-2.5 text-xs';
const BADGE =
  'inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 font-mono text-xs font-medium';
const fmtVal = (v: unknown) =>
  typeof v === 'object' && v !== null ? Object.keys(v).join(', ') : String(v);
const detailOf = (e: AgUiEvent): string => {
  if (e.type === 'CUSTOM') {
    const v = e.value;
    if ('updateComponents' in v) {
      return v.updateComponents.components.map((c) => c.component).join(' · ');
    }
    if ('createSurface' in v) {
      return `${v.createSurface.surfaceId} · ${v.createSurface.catalogId}`;
    }
    return `${v.updateDataModel.path} · ${fmtVal(v.updateDataModel.value)}`;
  }
  if (e.type === 'STATE_SNAPSHOT') {
    const { annual, seats, tier } = e.snapshot.quote;
    return `${seats} ${tier} seats · ${annual ? 'annual' : 'monthly'}`;
  }
  if ('runId' in e) return e.runId;
  if (e.type === 'TOOL_CALL_ARGS') return e.delta;
  return e.type === 'STATE_DELTA' ? '' : e.toolCallId;
};

/** AG-UI 1.0 inspector: streamed events as rows plus a blocked policy probe. */
export function DocCanvasMorphWireDrawer({
  entries,
  onPolicyCheck,
}: {
  entries: readonly WireEntry[];
  onPolicyCheck: () => void;
}) {
  const [canScrollDown, setCanScrollDown] = React.useState(false);
  const listRef = React.useRef<HTMLOListElement>(null);

  const syncScrollFade = React.useCallback((el: HTMLOListElement | null) => {
    if (!el) return;
    setCanScrollDown(el.scrollHeight - el.scrollTop - el.clientHeight > 2);
  }, []);

  const attachList = React.useCallback(
    (el: HTMLOListElement | null) => {
      listRef.current = el;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
      syncScrollFade(el);
    },
    [syncScrollFade]
  );

  React.useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    syncScrollFade(el);
  }, [entries.length, syncScrollFade]);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label={`AG-UI stream, ${entries.length} events`}
          className={cn(
            BTN,
            'group hover:border-transparent data-[state=open]:border-transparent data-[state=open]:bg-accent data-[state=open]:text-accent-foreground'
          )}
          size="sm"
          type="button"
          variant="outline"
        >
          <RadioTowerIcon className="size-3.5" />
          <span className="hidden sm:inline">AG-UI</span>
          <span className="inline-flex min-w-7 items-center justify-center rounded-full bg-muted px-1.5 text-xs tracking-normal tabular-nums group-hover:bg-background group-data-[state=open]:bg-background">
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
            className={cn(BTN, 'shrink-0')}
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
          <div className="relative">
            <ol
              ref={attachList}
              className="max-h-[min(70vh,42rem)] overflow-y-auto overscroll-contain py-1.5"
              onScroll={(e) => syncScrollFade(e.currentTarget)}
            >
              {entries.map(({ event, id, refusal }) => (
                <li key={id} className="flex flex-col gap-1 px-3 py-1.5">
                  <span
                    className={cn(
                      BADGE,
                      refusal ? ERR_CLS : (TONES[event.type] ?? MUTED)
                    )}
                  >
                    {refusal && <ShieldAlertIcon className="size-3" />}
                    {refusal
                      ? 'Policy guard · Blocked'
                      : describeAgUiEvent(event)}
                  </span>
                  <span className="font-mono text-xs leading-4 break-words text-muted-foreground">
                    {event.type === 'STATE_DELTA'
                      ? event.delta.map((op, i) => (
                          <span
                            key={`${i}:${op.op}:${op.path}`}
                            className="block"
                          >
                            {op.op} {op.path}
                            {'value' in op ? ` = ${fmtVal(op.value)}` : ''}
                          </span>
                        ))
                      : detailOf(event)}
                    {refusal && (
                      <span className="block text-rose-700 dark:text-rose-300">
                        {refusal}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ol>
            {canScrollDown && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-linear-to-t from-popover to-transparent"
              />
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
