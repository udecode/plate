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

const OPEN_OVERLAY_SELECTOR =
  '[role="menu"][data-open], [data-slot="menu-content"][data-open], [data-slot="popover-content"][data-open], [data-slot="select-content"][data-open]';

function hasExternalOpenOverlay(triggerEl: Element | null) {
  const doc =
    triggerEl?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);
  if (!doc) return false;

  for (const overlay of doc.querySelectorAll(OPEN_OVERLAY_SELECTOR)) {
    if (!triggerEl || !overlay.contains(triggerEl)) {
      return true;
    }
  }

  return false;
}

export function Tooltip({
  children,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof ShadcnTooltip>) {
  const [triggerEl, setTriggerElState] = React.useState<Element | null>(null);
  const triggerElRef = React.useRef<Element | null>(null);
  const setTriggerEl = React.useCallback((el: Element | null) => {
    triggerElRef.current = el;
    setTriggerElState(el);
  }, []);
  const value = React.useMemo(
    () => ({ setTriggerEl, triggerEl }),
    [setTriggerEl, triggerEl]
  );

  return (
    <TooltipAnchorContext.Provider value={value}>
      <ShadcnTooltip
        {...props}
        onOpenChange={(nextOpen, details) => {
          if (
            nextOpen &&
            (details.reason === 'trigger-hover' ||
              details.reason === 'trigger-focus') &&
            hasExternalOpenOverlay(triggerElRef.current)
          ) {
            details.cancel();

            return;
          }

          onOpenChange?.(nextOpen, details);
        }}
      >
        {children}
      </ShadcnTooltip>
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
