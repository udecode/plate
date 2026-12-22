'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from './ui/collapsible';
import { Separator } from './ui/separator';

const COLLAPSED_CODE_OVERLAY_CLASSNAME =
  'absolute inset-x-0 flex h-20 items-center justify-center bg-gradient-to-b from-code/70 to-code text-sm text-muted-foreground';

const COLLAPSIBLE_BUTTON_CLASSNAME =
  'h-7 rounded-md px-2 text-muted-foreground';

function useCollapsibleCodeState({
  onOpenChange,
  open = false,
}: {
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
}) {
  const [internalOpen, setInternalOpen] = React.useState<boolean | null>(null);
  const isOpened = internalOpen ?? open;

  const setOpen = React.useCallback(
    (nextOpen: boolean) => {
      setInternalOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [onOpenChange]
  );

  return { isOpened, setOpen };
}

export function CodeBlockWrapper({
  children,
  className,
  expandButtonTitle = 'Expand',
  full = false,
  onOpenChange,
  open = false,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  expandButtonTitle?: string;
  full?: boolean;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
}) {
  const { isOpened, setOpen } = useCollapsibleCodeState({ onOpenChange, open });
  const triggerTitle = isOpened ? 'Collapse' : expandButtonTitle;

  if (full) {
    return (
      <div className={cn('md:-mx-1 relative', className)} {...props}>
        <div className="[&_pre]:my-0 [&>figure]:mt-0 [&>figure]:md:mx-0! [&>pre]:my-0">
          {children}
        </div>
      </div>
    );
  }

  return (
    <Collapsible
      open={isOpened}
      onOpenChange={setOpen}
      className={cn('group/collapsible md:-mx-1 relative', className)}
      {...props}
    >
      <CollapsibleTrigger asChild>
        <div className="absolute top-1.5 right-9 z-10 flex items-center">
          <Button
            size="sm"
            variant="ghost"
            className={COLLAPSIBLE_BUTTON_CLASSNAME}
          >
            {triggerTitle}
          </Button>
          <Separator orientation="vertical" className="mx-1.5 h-4!" />
        </div>
      </CollapsibleTrigger>
      <CollapsibleContent
        forceMount
        className={cn(
          'relative mt-6 overflow-hidden data-[state=closed]:max-h-64 data-[state=closed]:[content-visibility:auto]',
          '[&>figure]:mt-0 [&>figure]:md:mx-0! [&>pre]:my-0 [&_pre]:my-0 group-data-[state=open]/collapsible:[&_pre]:max-h-[650px]'
        )}
      >
        {children}
      </CollapsibleContent>
      <CollapsibleTrigger
        className={cn(
          '-bottom-2 rounded-b-lg group-data-[state=open]/collapsible:hidden',
          COLLAPSED_CODE_OVERLAY_CLASSNAME
        )}
      >
        {expandButtonTitle}
      </CollapsibleTrigger>
    </Collapsible>
  );
}

export function CodeCollapsiblePre({
  children,
  className,
  ...props
}: React.ComponentProps<'pre'>) {
  const id = React.useId();
  const { isOpened, setOpen } = useCollapsibleCodeState({});

  return (
    <pre
      id={id}
      data-state={isOpened ? 'open' : 'closed'}
      className={cn(
        className,
        'relative data-[state=closed]:max-h-64 data-[state=closed]:overflow-y-hidden'
      )}
      {...props}
    >
      <span aria-hidden className="float-right h-6 w-20" />
      {children}
      <Button
        aria-controls={id}
        aria-expanded={isOpened}
        className={cn('absolute top-3 right-10', COLLAPSIBLE_BUTTON_CLASSNAME)}
        size="sm"
        variant="ghost"
        onClick={() => setOpen(!isOpened)}
      >
        {isOpened ? 'Collapse' : 'Expand'}
      </Button>
      {!isOpened && (
        <button
          aria-hidden
          className={cn('bottom-0', COLLAPSED_CODE_OVERLAY_CLASSNAME)}
          tabIndex={-1}
          type="button"
          onClick={() => setOpen(true)}
        >
          Expand
        </button>
      )}
    </pre>
  );
}
