'use client';

import { Terminal, Trash2 } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type ExampleConsoleEntry = {
  detail?: string;
  id: number;
  label: string;
  time: string;
};

type ExampleConsoleContextValue = {
  clear: () => void;
  entries: ExampleConsoleEntry[];
  log: (label: string, detail?: string) => void;
};

const MAX_CONSOLE_ENTRIES = 50;

const ExampleConsoleContext =
  React.createContext<ExampleConsoleContextValue | null>(null);

function formatTimestamp(date: Date) {
  return date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    hour12: false,
    minute: '2-digit',
    second: '2-digit',
  });
}

export function ExampleConsoleProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [entries, setEntries] = React.useState<ExampleConsoleEntry[]>([]);
  const nextIdRef = React.useRef(1);

  const log = React.useCallback((label: string, detail?: string) => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    const time = formatTimestamp(new Date());

    setEntries((prev) => {
      const next = [...prev, { detail, id, label, time }];

      return next.length > MAX_CONSOLE_ENTRIES
        ? next.slice(next.length - MAX_CONSOLE_ENTRIES)
        : next;
    });
  }, []);

  const clear = React.useCallback(() => {
    setEntries([]);
  }, []);

  const value = React.useMemo(
    () => ({ clear, entries, log }),
    [clear, entries, log]
  );

  return (
    <ExampleConsoleContext.Provider value={value}>
      {children}
    </ExampleConsoleContext.Provider>
  );
}

export function useExampleConsole() {
  return React.useContext(ExampleConsoleContext);
}

const TRACKED_SPECIAL_KEYS = new Set([
  'Backspace',
  'Delete',
  'Enter',
  'Escape',
  'Tab',
]);

function formatKeyEvent(event: KeyboardEvent) {
  const parts: string[] = [];

  if (event.metaKey) parts.push('Cmd');
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (
    event.shiftKey &&
    (parts.length > 0 || TRACKED_SPECIAL_KEYS.has(event.key))
  ) {
    parts.push('Shift');
  }

  const hasShortcutModifier = event.metaKey || event.ctrlKey || event.altKey;

  if (
    typeof event.key !== 'string' ||
    (!hasShortcutModifier && !TRACKED_SPECIAL_KEYS.has(event.key))
  ) {
    return null;
  }

  const keyLabel = event.key.length === 1 ? event.key.toUpperCase() : event.key;

  parts.push(keyLabel);

  return parts.join('+');
}

export function usePreviewEventConsole(
  containerRef: React.RefObject<HTMLElement | null>,
  enabled: boolean
) {
  const consoleCtx = useExampleConsole();

  React.useEffect(() => {
    if (!enabled || !consoleCtx) return undefined;

    const element = containerRef.current;

    if (!element) return undefined;

    const handleBeforeInput = (event: Event) => {
      const inputEvent = event as InputEvent;
      const data = inputEvent.data
        ? JSON.stringify(inputEvent.data.slice(0, 48))
        : undefined;

      consoleCtx.log(
        'beforeinput',
        data ? `${inputEvent.inputType} ${data}` : inputEvent.inputType
      );
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const formatted = formatKeyEvent(event);

      if (formatted) {
        consoleCtx.log('keydown', formatted);
      }
    };

    const handlePaste = (event: ClipboardEvent) => {
      const types = [...(event.clipboardData?.types ?? [])];

      consoleCtx.log(
        'paste',
        types.length > 0 ? types.join(', ') : 'clipboard'
      );
    };

    element.addEventListener('beforeinput', handleBeforeInput, {
      passive: true,
    });
    element.addEventListener('keydown', handleKeyDown, { passive: true });
    element.addEventListener('paste', handlePaste, { passive: true });

    return () => {
      element.removeEventListener('beforeinput', handleBeforeInput);
      element.removeEventListener('keydown', handleKeyDown);
      element.removeEventListener('paste', handlePaste);
    };
  }, [consoleCtx, containerRef, enabled]);
}

export function ExampleConsole({
  className,
  emptyLabel = 'Interact with the editor above to inspect live events.',
}: {
  className?: string;
  emptyLabel?: string;
}) {
  const consoleCtx = useExampleConsole();
  const listRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const list = listRef.current;

    if (list) {
      list.scrollTop = list.scrollHeight;
    }
  }, [consoleCtx?.entries.length]);

  if (!consoleCtx) return null;

  const { clear, entries } = consoleCtx;

  return (
    <div
      className={cn(
        'mt-2 overflow-hidden rounded-lg border bg-code text-code-foreground',
        className
      )}
      data-slot="example-console"
    >
      <div className="flex items-center justify-between border-b px-3 py-1.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Terminal className="size-3.5" />
          Console
          {entries.length > 0 && (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
              {entries.length}
            </span>
          )}
        </span>
        {entries.length > 0 && (
          <Button
            className="h-6 gap-1 px-1.5 text-xs text-muted-foreground"
            size="sm"
            type="button"
            variant="ghost"
            onClick={clear}
          >
            <Trash2 className="size-3" />
            Clear
          </Button>
        )}
      </div>
      <div
        ref={listRef}
        className="h-32 overflow-y-auto px-3 py-2 font-mono text-xs"
      >
        {entries.length === 0 ? (
          <p className="text-muted-foreground">{emptyLabel}</p>
        ) : (
          <ul className="space-y-1">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="flex items-baseline gap-2 leading-relaxed"
              >
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {entry.time}
                </span>
                <span className="shrink-0 font-semibold text-foreground">
                  {entry.label}
                </span>
                {entry.detail && (
                  <span className="truncate text-muted-foreground">
                    {entry.detail}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
