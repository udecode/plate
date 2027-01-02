'use client';

import { Check, Copy, Terminal } from 'lucide-react';
import * as React from 'react';

import { buttonVariants } from '@/components/ui/button';
import {
  getPlateCreateCommand,
  getPlateCreatePreset,
  PLATE_CREATE_EDITORS,
  type PlateCreateConfig,
} from '@/lib/plate-create';
import { cn } from '@/lib/utils';

export type CopyState = 'copied' | 'failed' | 'idle';

export const focusRing =
  'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background focus-visible:outline-none';

export function CopyButton({
  children,
  text,
  ...props
}: Omit<React.ComponentProps<'button'>, 'children'> & {
  children: (state: CopyState) => React.ReactNode;
  text: string;
}) {
  const [state, setState] = React.useState<CopyState>('idle');
  const resetTimer = React.useRef<number | undefined>(undefined);

  React.useEffect(() => () => window.clearTimeout(resetTimer.current), []);

  return (
    <>
      <button
        data-state={state}
        type="button"
        onClick={async () => {
          window.clearTimeout(resetTimer.current);

          let next: CopyState = 'copied';

          try {
            await navigator.clipboard.writeText(text);
          } catch {
            next = 'failed';
          }

          setState(next);
          resetTimer.current = window.setTimeout(() => setState('idle'), 2000);
        }}
        {...props}
      >
        {children(state)}
      </button>
      <span aria-live="polite" className="sr-only">
        {state === 'copied'
          ? 'Copied'
          : state === 'failed'
            ? 'Copy failed'
            : ''}
      </span>
    </>
  );
}

export function CliBar({
  className,
  config,
}: {
  className?: string;
  config: PlateCreateConfig;
}) {
  const editor =
    PLATE_CREATE_EDITORS.find((item) => item.name === config.editor) ??
    PLATE_CREATE_EDITORS[0];
  const preset = getPlateCreatePreset(config);
  const command = getPlateCreateCommand(config);

  return (
    <div
      className={cn('flex min-w-0 items-center gap-3 px-2 ps-4', className)}
      data-slot="cli-bar"
    >
      <span className="flex shrink-0 items-center gap-2">
        <span className="text-sm font-medium">{editor.shortTitle}</span>
        <span
          className="inline-flex h-5 items-center rounded-md border bg-background px-1.5 font-mono text-[11px] text-foreground/80"
          title={`Preset ${preset}`}
        >
          {preset}
        </span>
      </span>
      <CopyButton
        aria-label="Copy command"
        className={cn(
          'group flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border bg-muted/50 ps-3 pe-1 text-start transition-colors hover:border-foreground/25 hover:bg-muted pointer-coarse:h-11',
          focusRing
        )}
        text={command}
        title={command}
      >
        {(state) => (
          <>
            <Terminal
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground/90">
              {command}
            </code>
            <span
              className={cn(
                buttonVariants({ size: 'sm', variant: 'outline' }),
                'h-7 px-2.5 text-xs shadow-none group-data-[state=failed]:text-destructive pointer-coarse:h-9'
              )}
            >
              <span className="grid place-items-center *:col-start-1 *:row-start-1 *:inline-flex *:items-center *:gap-1.5">
                <span className={cn(state !== 'idle' && 'invisible')}>
                  <Copy aria-hidden="true" className="size-3.5" />
                  Copy
                </span>
                <span className={cn(state !== 'copied' && 'invisible')}>
                  <Check aria-hidden="true" className="size-3.5" />
                  Copied
                </span>
                {state === 'failed' && (
                  <span>
                    <Copy aria-hidden="true" className="size-3.5" />
                    Copy failed
                  </span>
                )}
              </span>
            </span>
          </>
        )}
      </CopyButton>
    </div>
  );
}
