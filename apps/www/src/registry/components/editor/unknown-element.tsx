'use client';

import { cn } from 'cn';
import { LockIcon, RefreshCwIcon } from 'lucide-react';
import {
  EditorElement,
  type EditorElementProps,
  useOptionalEditor,
} from 'platejs/react';

import { Button } from '@/components/ui/button';

export type UnknownElementProps = EditorElementProps &
  Readonly<{
    className?: string;
    inline?: boolean;
    onRefresh?: () => void;
  }>;

const hasAttachedChildRoots = (
  element: EditorElementProps['element']
): boolean => {
  const childRoots = 'childRoots' in element ? element.childRoots : undefined;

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
 * under `unknown: 'preserve'`. Keeps unknown interiors read-only until
 * the client refreshes to a newer build that owns the element type.
 */
export function UnknownElement({
  className,
  element,
  inline: inlineProp,
  onRefresh,
  ...props
}: UnknownElementProps) {
  const editor = useOptionalEditor();
  const inline =
    inlineProp ?? editor?.state.schema.nodes[element.type]?.inline === true;
  const hasChildRoots = hasAttachedChildRoots(element);
  const actionHint = hasChildRoots ? 'Refresh to delete' : 'Refresh to edit';
  const handleRefresh = onRefresh ?? reloadPage;

  if (inline) {
    return (
      <EditorElement
        {...props}
        as="span"
        element={element}
        className={cn(
          'mx-0.5 inline-flex items-center gap-1 rounded-sm border border-border bg-muted/70 px-1.5 py-0.5 align-baseline text-xs text-muted-foreground select-none',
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
      </EditorElement>
    );
  }

  return (
    <EditorElement
      {...props}
      as="div"
      element={element}
      className={cn(
        'my-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground select-none',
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
    </EditorElement>
  );
}

/** `EditorRoot` / `PlateView` `unknownWidget` adapter for `UnknownElement`. */
export const renderUnknownElement = (props: EditorElementProps) => (
  <UnknownElement {...props} />
);
