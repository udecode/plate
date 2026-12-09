'use client';

import { cn } from 'cn';
import * as React from 'react';

import {
  Tooltip as ShadcnTooltip,
  TooltipContent as ShadcnTooltipContent,
  TooltipTrigger as ShadcnTooltipTrigger,
} from '@/registry/bases/ui-sdk/ui/tooltip';

const TooltipAnchorContext = React.createContext<{
  setTriggerEl: (el: Element | null) => void;
  triggerEl: Element | null;
} | null>(null);

export function Tooltip({
  children,
  ...props
}: React.ComponentProps<typeof ShadcnTooltip>) {
  const [triggerEl, setTriggerEl] = React.useState<Element | null>(null);
  const value = React.useMemo(() => ({ setTriggerEl, triggerEl }), [triggerEl]);

  return (
    <TooltipAnchorContext.Provider value={value}>
      <ShadcnTooltip {...props}>{children}</ShadcnTooltip>
    </TooltipAnchorContext.Provider>
  );
}

export function TooltipTrigger({
  ref,
  ...props
}: React.ComponentProps<typeof ShadcnTooltipTrigger>) {
  const anchor = React.useContext(TooltipAnchorContext);
  const composedRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      anchor?.setTriggerEl(node);
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [anchor, ref]
  );

  return <ShadcnTooltipTrigger {...props} ref={composedRef} />;
}

export function TooltipProvider({ children }: { children?: React.ReactNode }) {
  return children;
}

const noopSubscribe = () => () => {};
const getClientBody = () =>
  globalThis.document === undefined ? null : globalThis.document.body;
const getServerBody = () => null;

function resolveTooltipPortalContainer(
  anchor: Element | null | undefined
): Element | DocumentFragment | null {
  if (!anchor) return null;

  const doc = anchor.ownerDocument;
  const view = doc?.defaultView;
  const modalDialog = anchor.closest(
    'dialog[open], [role="dialog"][aria-modal="true"], [data-slot="dialog-content"]'
  );

  if (modalDialog) return modalDialog;

  const root = anchor.getRootNode();

  if (view && root instanceof view.ShadowRoot) {
    let top: Element | null = anchor;

    while (top?.parentElement && top.parentNode !== root) {
      top = top.parentElement;
    }

    return top && top.parentNode === root && top !== anchor ? top : root;
  }

  return doc?.body ?? null;
}

export function TooltipContent({
  className,
  container,
  ...props
}: React.ComponentProps<typeof ShadcnTooltipContent>) {
  const anchor = React.useContext(TooltipAnchorContext);
  const clientBody = React.useSyncExternalStore(
    noopSubscribe,
    getClientBody,
    getServerBody
  );
  const resolvedContainer =
    container ?? resolveTooltipPortalContainer(anchor?.triggerEl) ?? clientBody;

  return (
    <ShadcnTooltipContent
      className={cn(
        'pointer-events-none data-closed:invisible data-closed:animate-none! data-instant:animate-none!',
        className
      )}
      container={resolvedContainer}
      {...props}
    />
  );
}
