'use client';

import { cn } from 'cn';
import { LockIcon, RefreshCwIcon } from 'lucide-react';
import type { RenderUnknownElementProps } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

export type UnknownElementProps = RenderUnknownElementProps &
  Readonly<{
    className?: string;
    onRefresh?: () => void;
  }>;

const hasAttachedChildRoots = (
  element: RenderUnknownElementProps['element']
): boolean => {
  const { childRoots } = element as Readonly<{ childRoots?: unknown }>;

  return (
    typeof childRoots === 'object' &&
    childRoots !== null &&
    Object.keys(childRoots).length > 0
  );
};

const reloadPage = () => {
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
};

/**
 * Locked fallback component for unknown block or inline elements preserved
 * under `unknown: 'preserve-remote'`. Keeps unknown interiors read-only until
 * the client refreshes to a newer build that owns the element type.
 */
export function UnknownElement({
  attributes,
  className,
  element,
  inline,
  onRefresh,
}: UnknownElementProps) {
  const hasChildRoots = hasAttachedChildRoots(element);
  const actionHint = hasChildRoots ? 'Refresh to delete' : 'Refresh to edit';
  const handleRefresh = onRefresh ?? reloadPage;
  const { className: attrClassName, ...restAttributes } = attributes as Record<
    string,
    unknown
  > & { className?: string };

  if (inline) {
    return (
      <span
        {...restAttributes}
        className={cn(
          'mx-0.5 inline-flex items-center gap-1 rounded-sm border border-border bg-muted/70 px-1.5 py-0.5 align-baseline text-xs text-muted-foreground select-none',
          attrClassName,
          className
        )}
        contentEditable={false}
        data-slot="unknown-element"
        data-unknown-element={element.type}
        data-unknown-has-child-roots={hasChildRoots ? 'true' : undefined}
        data-unknown-inline="true"
      >
        <LockIcon aria-hidden="true" className="size-3 shrink-0" />
        <span className="font-medium text-foreground/80">{element.type}</span>
        <span aria-hidden="true">·</span>
        <button
          className="inline-flex cursor-pointer items-center gap-0.5 underline decoration-muted-foreground/50 underline-offset-2 hover:text-foreground"
          data-unknown-action="refresh"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            handleRefresh();
          }}
          type="button"
        >
          {actionHint}
        </button>
      </span>
    );
  }

  return (
    <div
      {...restAttributes}
      className={cn(
        'my-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground select-none',
        attrClassName,
        className
      )}
      contentEditable={false}
      data-slot="unknown-element"
      data-unknown-element={element.type}
      data-unknown-has-child-roots={hasChildRoots ? 'true' : undefined}
      data-unknown-inline="false"
    >
      <div className="flex min-w-0 items-center gap-2">
        <LockIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">
          <span className="font-medium text-foreground">{element.type}</span>{' '}
          requires a newer version. {actionHint}.
        </span>
      </div>
      <Button
        data-unknown-action="refresh"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          handleRefresh();
        }}
        size="xs"
        type="button"
        variant="outline"
      >
        <RefreshCwIcon data-icon="inline-start" />
        Refresh
      </Button>
    </div>
  );
}

/** `EditorRoot` / `EditorContent` `renderUnknownElement` adapter for `UnknownElement`. */
export const renderUnknownElement = (props: RenderUnknownElementProps) => (
  <UnknownElement {...props} />
);
