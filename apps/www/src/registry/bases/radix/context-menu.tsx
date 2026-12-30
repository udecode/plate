'use client';

import { cn } from 'cn';
import * as React from 'react';

import {
  ContextMenu as ShadcnContextMenu,
  ContextMenuCheckboxItem as ShadcnContextMenuCheckboxItem,
  ContextMenuContent as ShadcnContextMenuContent,
  ContextMenuItem as ShadcnContextMenuItem,
  ContextMenuRadioItem as ShadcnContextMenuRadioItem,
  ContextMenuSubContent as ShadcnContextMenuSubContent,
  ContextMenuTrigger as ShadcnContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  armMenuItemFinalFocus,
  type FinalFocus,
  FinalFocusContext,
  type FinalFocusRef,
  handleRadixMenuCloseAutoFocus,
  outsideFinalFocus,
} from '@/registry/components/editor/menu-close-focus';

function useComposedRef<T>(
  ...refs: Array<React.Ref<T> | undefined>
): React.RefCallback<T> {
  return React.useCallback(
    (node: T | null) => {
      for (const ref of refs) {
        if (!ref) continue;
        if (typeof ref === 'function') ref(node);
        else ref.current = node;
      }
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- refs tuple matches caller arity
    refs
  );
}

export {
  ContextMenuGroup,
  ContextMenuLabel,
  ContextMenuPortal,
  ContextMenuRadioGroup,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu';

type OpeningPress = {
  end: () => void;
  releasedInPlace: (event: { clientX: number; clientY: number }) => boolean;
  start: (event: { clientX: number; clientY: number }) => void;
};

// The press that opens the menu can still be down when the menu appears, and
// the menu can land under the pointer. Radix items click on a release whose
// press began elsewhere, so that press's release in place must not reach them.
const createOpeningPress = (): OpeningPress => {
  let point: { x: number; y: number } | null = null;

  return {
    end: () => {
      point = null;
    },
    releasedInPlace: (event) => {
      const start = point;
      point = null;

      return (
        !!start &&
        Math.abs(event.clientX - start.x) <= 1 &&
        Math.abs(event.clientY - start.y) <= 1
      );
    },
    start: (event) => {
      point = { x: event.clientX, y: event.clientY };
    },
  };
};

const ContextMenuDisabledContext = React.createContext(false);
const ContextMenuOpeningPressContext = React.createContext<OpeningPress | null>(
  null
);
const ContextMenuRootContext = React.createContext<{
  finalFocusRef: FinalFocusRef;
  modal: boolean;
} | null>(null);

export function ContextMenu({
  disabled = false,
  modal = true,
  onOpenChange,
  ...props
}: React.PropsWithChildren<{
  disabled?: boolean;
  modal?: boolean;
  onOpenChange?: (open: boolean) => void;
}>) {
  const [openingPress] = React.useState(createOpeningPress);
  const finalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const root = React.useMemo(() => ({ finalFocusRef, modal }), [modal]);

  return (
    <ContextMenuDisabledContext value={disabled}>
      <ContextMenuOpeningPressContext value={openingPress}>
        <ContextMenuRootContext value={root}>
          <ShadcnContextMenu
            {...props}
            modal={modal}
            onOpenChange={(open) => {
              if (open) finalFocusRef.current = undefined;
              onOpenChange?.(open);
            }}
          />
        </ContextMenuRootContext>
      </ContextMenuOpeningPressContext>
    </ContextMenuDisabledContext>
  );
}

export function ContextMenuItem({
  finalFocus,
  onSelect,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuItem> & {
  finalFocus?: FinalFocus;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <ShadcnContextMenuItem
      {...props}
      onSelect={(event) => {
        onSelect?.(event);
        armMenuItemFinalFocus(event, finalFocus, finalFocusRef);
      }}
    />
  );
}

export function ContextMenuCheckboxItem({
  finalFocus,
  onSelect,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuCheckboxItem> & {
  finalFocus?: FinalFocus;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <ShadcnContextMenuCheckboxItem
      {...props}
      onSelect={(event) => {
        onSelect?.(event);
        armMenuItemFinalFocus(event, finalFocus, finalFocusRef);
      }}
    />
  );
}

export function ContextMenuRadioItem({
  finalFocus,
  onSelect,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuRadioItem> & {
  finalFocus?: FinalFocus;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <ShadcnContextMenuRadioItem
      {...props}
      onSelect={(event) => {
        onSelect?.(event);
        armMenuItemFinalFocus(event, finalFocus, finalFocusRef);
      }}
    />
  );
}

export function ContextMenuContent({
  children,
  className,
  collisionPadding = 8,
  onFinalFocus,
  onPointerDownCapture,
  onPointerUpCapture,
  ref,
  sideOffset,
  style,
  ...props
}: Omit<React.ComponentPropsWithoutRef<'div'>, 'onAbort'> & {
  align?: 'center' | 'end' | 'start';
  alignOffset?: number;
  collisionPadding?: number;
  onFinalFocus?: (event: Event) => void;
  ref?: React.Ref<HTMLDivElement>;
  side?: 'bottom' | 'left' | 'right' | 'top';
  sideOffset?: number;
}) {
  const openingPress = React.useContext(ContextMenuOpeningPressContext);
  const root = React.useContext(ContextMenuRootContext);
  const contentFinalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const finalFocusRef = root?.finalFocusRef ?? contentFinalFocusRef;
  const ownerDocumentRef = React.useRef<Document | undefined>(undefined);
  const trackOwnerDocument = React.useCallback(
    (node: HTMLDivElement | null) => {
      if (node) ownerDocumentRef.current = node.ownerDocument;
    },
    []
  );
  const composedRef = useComposedRef(ref, trackOwnerDocument);
  // Radix ContextMenu.Content hardcodes sideOffset: 2 after spreading props,
  // so shift along the physical popper side to honor caller-supplied sideOffset.
  const contentStyle =
    sideOffset === undefined
      ? style
      : ({
          ...style,
          '--context-menu-side-offset-delta': `${sideOffset - 2}px`,
        } as React.CSSProperties);

  return (
    <FinalFocusContext.Provider value={finalFocusRef}>
      <ShadcnContextMenuContent
        {...props}
        ref={composedRef}
        className={cn(
          'data-[state=closed]:animate-none!',
          sideOffset !== undefined &&
            'data-[side=left]:mr-[var(--context-menu-side-offset-delta)] data-[side=right]:ml-[var(--context-menu-side-offset-delta)]',
          className
        )}
        collisionPadding={collisionPadding}
        style={contentStyle}
        onEscapeKeyDown={() => {
          finalFocusRef.current = undefined;
        }}
        onInteractOutside={(event) => {
          if (!event.defaultPrevented) {
            finalFocusRef.current = outsideFinalFocus(
              event.detail.originalEvent,
              { modal: root?.modal ?? true }
            );
          }
        }}
        onCloseAutoFocus={(event) => {
          handleRadixMenuCloseAutoFocus({
            doc: ownerDocumentRef.current,
            event,
            finalFocusRef,
            onFinalFocus,
            shouldCheckClaimed: true,
            trigger: null,
          });
        }}
        onPointerDownCapture={(event) => {
          openingPress?.end();
          onPointerDownCapture?.(event);
        }}
        onPointerUpCapture={(event) => {
          if (openingPress?.releasedInPlace(event)) {
            event.preventDefault();
            event.stopPropagation();
          }
          onPointerUpCapture?.(event);
        }}
      >
        {children}
      </ShadcnContextMenuContent>
    </FinalFocusContext.Provider>
  );
}

export function ContextMenuSubContent({
  className,
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuSubContent>) {
  return (
    <ShadcnContextMenuSubContent
      {...props}
      // Upstream shadcn Radix SubContent uses overflow-hidden with no max-height; clamp tall submenus to available viewport height.
      className={cn(
        'max-h-(--radix-context-menu-content-available-height) overflow-x-hidden overflow-y-auto data-[state=closed]:animate-none! data-[state=closed]:overflow-hidden',
        className
      )}
      collisionPadding={collisionPadding}
    />
  );
}

export function ContextMenuTrigger({
  children,
  onContextMenu,
  ...props
}: Omit<React.ComponentPropsWithoutRef<'div'>, 'children'> & {
  children: React.ReactElement;
}) {
  const disabled = React.useContext(ContextMenuDisabledContext);
  const openingPress = React.useContext(ContextMenuOpeningPressContext);

  return (
    <ShadcnContextMenuTrigger
      {...props}
      asChild
      disabled={disabled}
      onContextMenu={(event: React.MouseEvent<HTMLDivElement>) => {
        openingPress?.start(event);
        onContextMenu?.(event);
      }}
    >
      {children}
    </ShadcnContextMenuTrigger>
  );
}
