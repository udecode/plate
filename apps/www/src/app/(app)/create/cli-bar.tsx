'use client';

import { Check, Copy } from 'lucide-react';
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
      className={cn('flex min-w-0 items-center gap-2 px-2', className)}
      data-slot="cli-bar"
    >
      <span className="flex shrink-0 items-center gap-1.5 ps-1">
        <span className="text-sm font-medium">{editor.shortTitle}</span>
        <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px]/none text-muted-foreground ring-1 ring-border">
          {preset}
        </span>
      </span>
      <code
        className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
        title={command}
      >
        {command}
      </code>
      <CopyButton
        aria-label="Copy command"
        className={cn(
          buttonVariants({ size: 'sm', variant: 'ghost' }),
          'h-7 shrink-0 gap-1.5 px-2 text-xs data-[state=failed]:text-destructive pointer-coarse:min-h-11 pointer-coarse:px-3',
          focusRing
        )}
        text={command}
      >
        {(state) => (
          <span className="grid place-items-center *:col-start-1 *:row-start-1">
            <span
              className={cn(
                'inline-flex items-center gap-1.5',
                state !== 'idle' && 'invisible'
              )}
            >
              <Copy aria-hidden="true" className="size-3.5" />
              Copy
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1.5',
                state !== 'copied' && 'invisible'
              )}
            >
              <Check aria-hidden="true" className="size-3.5" />
              Copied
            </span>
            {state === 'failed' && (
              <span className="inline-flex items-center gap-1.5">
                <Copy aria-hidden="true" className="size-3.5" />
                Copy failed
              </span>
            )}
          </span>
        )}
      </CopyButton>
    </div>
  );
}
