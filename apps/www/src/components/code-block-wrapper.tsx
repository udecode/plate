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
  'absolute inset-x-0 bottom-0 flex h-24 cursor-pointer items-end justify-center bg-gradient-to-b from-transparent via-code/80 to-code pb-3 text-sm font-medium text-foreground/70 transition-colors hover:text-code-foreground dark:text-muted-foreground';

const COLLAPSIBLE_BUTTON_CLASSNAME =
  'h-7 rounded-md bg-code/90 px-2 text-foreground/70 hover:bg-muted hover:text-code-foreground dark:text-muted-foreground';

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
  headerActions,
  onOpenChange,
  open = false,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  expandButtonTitle?: string;
  full?: boolean;
  headerActions?: React.ReactNode;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
}) {
  const { isOpened, setOpen } = useCollapsibleCodeState({ onOpenChange, open });
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = React.useState(true);

  React.useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el || full) return;
    setIsOverflowing(el.scrollHeight > 264);
  }, [children, full]);

  const showCollapse = !full && isOverflowing && isOpened;
  const titlePaddingClass =
    headerActions && showCollapse
      ? '[&_[data-rehype-pretty-code-title]]:pr-40 sm:[&_[data-rehype-pretty-code-title]]:pr-48'
      : showCollapse
        ? '[&_[data-rehype-pretty-code-title]]:pr-32'
        : headerActions
          ? '[&_[data-rehype-pretty-code-title]]:pr-20 sm:[&_[data-rehype-pretty-code-title]]:pr-28'
          : undefined;

  if (full) {
    return (
      <div className={cn('relative', titlePaddingClass, className)} {...props}>
        {headerActions && (
          <div className="absolute top-1.5 right-10 z-10 flex items-center gap-1">
            {headerActions}
          </div>
        )}
        <div className="[&_pre]:my-0 [&>[data-rehype-pretty-code-fragment]]:my-0 [&>figure]:mt-0 [&>figure]:md:mx-0! [&>pre]:my-0">
          {children}
        </div>
      </div>
    );
  }

  return (
    <Collapsible
      open={isOpened}
      onOpenChange={setOpen}
      className={cn('group/collapsible relative', titlePaddingClass, className)}
      {...props}
    >
      {(headerActions || (isOverflowing && isOpened)) && (
        <div className="absolute top-1.5 right-10 z-10 flex items-center gap-1">
          {headerActions}
          {isOverflowing && isOpened && (
            <CollapsibleTrigger asChild>
              <Button
                size="sm"
                variant="ghost"
                className={COLLAPSIBLE_BUTTON_CLASSNAME}
              >
                Collapse
              </Button>
            </CollapsibleTrigger>
          )}
        </div>
      )}
      <CollapsibleContent
        ref={contentRef}
        forceMount
        className={cn(
          'relative overflow-hidden data-[state=closed]:max-h-64',
          '[&>[data-rehype-pretty-code-fragment]]:my-0 [&>figure]:mt-0 [&>figure]:md:mx-0! [&>pre]:my-0 [&_pre]:my-0 group-data-[state=open]/collapsible:[&_pre]:max-h-[650px] group-data-[state=open]/collapsible:[&_pre]:overflow-y-auto'
        )}
      >
        {children}
      </CollapsibleContent>
      {isOverflowing && !isOpened && (
        <CollapsibleTrigger
          className={cn('rounded-b-lg', COLLAPSED_CODE_OVERLAY_CLASSNAME)}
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
      {isOpened ? (
        <Button
          aria-controls={id}
          aria-expanded
          className={cn(
            'absolute top-3 right-10',
            COLLAPSIBLE_BUTTON_CLASSNAME
          )}
          size="sm"
          variant="ghost"
          onClick={() => setOpen(false)}
        >
          Collapse
        </Button>
      ) : (
        <button
          aria-controls={id}
          aria-expanded={false}
          className={COLLAPSED_CODE_OVERLAY_CLASSNAME}
          type="button"
          onClick={() => setOpen(true)}
        >
          Expand
        </button>
      )}
    </pre>
  );
}
