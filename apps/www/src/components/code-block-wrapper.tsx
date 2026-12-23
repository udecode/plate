'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from './ui/collapsible';

const COLLAPSED_CODE_OVERLAY_CLASSNAME =
  'absolute inset-x-0 flex h-20 items-center justify-center bg-gradient-to-b from-code/70 to-code text-sm text-muted-foreground';

const COLLAPSIBLE_BUTTON_CLASSNAME =
  'h-7 rounded-md bg-code/90 px-2 text-muted-foreground hover:bg-muted hover:text-code-foreground';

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
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = React.useState(true);
  const triggerTitle = isOpened ? 'Collapse' : expandButtonTitle;

  React.useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el || full) return;
    setIsOverflowing(el.scrollHeight > 264);
  }, [children, full]);

  if (full) {
    return (
      <div className={cn('relative', className)} {...props}>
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
      className={cn('group/collapsible relative', className)}
      {...props}
    >
      {isOverflowing && (
        <CollapsibleTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            className={cn(
              'absolute top-3 right-11 z-10',
              COLLAPSIBLE_BUTTON_CLASSNAME
            )}
          >
            {triggerTitle}
          </Button>
        </CollapsibleTrigger>
      )}
      <CollapsibleContent
        ref={contentRef}
        forceMount
        className={cn(
          'relative overflow-hidden data-[state=closed]:max-h-64',
          '[&>figure]:mt-0 [&>figure]:md:mx-0! [&>pre]:my-0 [&_pre]:my-0 group-data-[state=open]/collapsible:[&_pre]:max-h-[650px] group-data-[state=open]/collapsible:[&_pre]:overflow-y-auto'
        )}
      >
        {children}
      </CollapsibleContent>
      {isOverflowing && (
        <CollapsibleTrigger
          className={cn(
            'bottom-0 rounded-b-md group-data-[state=open]/collapsible:hidden',
            COLLAPSED_CODE_OVERLAY_CLASSNAME
          )}
        >
          {expandButtonTitle}
        </CollapsibleTrigger>
      )}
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
