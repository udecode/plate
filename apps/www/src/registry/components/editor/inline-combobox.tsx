'use client';

import { cn } from 'cn';
import {
  focusEditor as plateFocusEditor,
  getEditableElement,
} from 'platejs/dom';
import {
  type ComboboxCompletion,
  type UseComboboxOptions,
  useCombobox,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import {
  createTimer,
  listen,
  watchViewport,
} from '@/registry/components/editor/keyboard-bar';
import {
  type OverlayAlign,
  OverlayHost,
  type OverlaySide,
  useOverlayPortalContainer,
} from '@/registry/components/editor/overlay-host';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import { readCanvasLimits } from '@/registry/hooks/use-floating-rect';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  type ComboboxMenu,
  createComboboxMenu,
  useTriggerAnchor,
} from './inline-combobox-menu';
import { type RankedOption, rankOptions } from './rank-options';

const InlineComboboxContext = React.createContext<ReturnType<
  typeof useInlineCombobox
> | null>(null);

function useInlineComboboxContext() {
  const context = React.useContext(InlineComboboxContext);
  if (!context) {
    throw new Error('Inline combobox components require InlineCombobox');
  }

  return context;
}

/**
 * Where combobox menus portal: the editable's `body` by default, or a
 * container that moves with the editor, such as a transformed canvas. `null`
 * holds the menu until that container mounts.
 */
const InlineComboboxPortalRootContext = React.createContext<
  HTMLElement | null | undefined
>(undefined);
const InlineComboboxPortalRoot = InlineComboboxPortalRootContext.Provider;

const useInlineComboboxMatch = () => useInlineComboboxContext().match;
const useInlineComboboxDismiss = () => useInlineComboboxContext().dismiss;
/** The text typed after the trigger, or `''` when no trigger is active. */
const useInlineComboboxQuery = () => useInlineComboboxMatch()?.query ?? '';

type InlineComboboxOptions = Omit<UseComboboxOptions, 'onKeyDown'> & {
  /** Apply an early Enter or Tab once the same query has options. */
  deferPick?: boolean;
  hideWhenNoValue?: boolean;
  /** Options are still loading: Enter and Tab do nothing. */
  loading?: boolean;
  /** Runs before the default list key handler; return true to claim the key (e.g. Escape to pop a submenu). */
  onKeyDown?: UseComboboxOptions['onKeyDown'];
};

function useInlineCombobox({
  deferPick,
  editableRef,
  hideWhenNoValue = false,
  loading = false,
  onKeyDown,
  ...options
}: InlineComboboxOptions) {
  const [menu] = React.useState(createComboboxMenu);
  const isConfirmingRef = React.useRef(false);
  const pendingPick = React.useRef<string | null>(null);
  const box = useCombobox({
    ...options,
    editableRef,
    onKeyDown: (event) => {
      if (onKeyDown?.(event)) return true;
      const isPick = event.key === 'Enter' || event.key === 'Tab';
      if (isPick && isConfirmingRef.current) return true;
      if (deferPick && isPick && loading) pendingPick.current = event.key;

      return menu.onKeyDown(event, loading);
    },
  });
  const { complete, dismiss, listboxId, match, syncPopup } = box;
  const query = match?.query ?? '';
  const isActive = !!match && (!hideWhenNoValue || query.length > 0);
  const isProse = !!match && !match.composing && !loading && /\s$/.test(query);
  const anchor = useTriggerAnchor(editableRef, match, menu);
  const lastQueryRef = React.useRef('');
  const hasMatch = !!match;

  React.useLayoutEffect(() => {
    const queryChanged = lastQueryRef.current !== query;
    if (!isActive || queryChanged) pendingPick.current = null;
    lastQueryRef.current = query;
    menu.update(
      { dismiss, isActive, isLoading: loading, isProse, syncPopup },
      queryChanged
    );
  }, [dismiss, isActive, isProse, loading, menu, query, syncPopup]);
  React.useEffect(() => {
    const key = pendingPick.current;
    if (!key || loading) return;
    pendingPick.current = null;
    if (editableRef.current?.matches(':focus')) menu.onKeyDown({ key }, false);
  }, [editableRef, loading, menu]);
  React.useEffect(() => {
    if (isProse) menu.dismissProse();
  }, [isProse, menu, query]);
  // Safari ends a composition before it sends the key that confirmed it, and that key must not pick an option.
  React.useEffect(() => {
    const editable = editableRef.current;
    if (!hasMatch || !editable) return undefined;

    const timer = createTimer();
    const settle = () => {
      timer.stop();
      isConfirmingRef.current = false;
    };
    const stop = listen([editable], 'compositionend keyup', ({ type }) => {
      settle();
      if (type === 'keyup') return;
      isConfirmingRef.current = true;
      timer.start(settle, 0);
    });

    return () => {
      stop();
      settle();
    };
  }, [editableRef, hasMatch]);

  return {
    ...{ anchor, complete, dismiss, editableRef, isActive },
    ...{ listboxId, loading, match, menu },
  };
}

const InlineCombobox = ({
  children,
  ...options
}: InlineComboboxOptions & { children: React.ReactNode }) => {
  const combobox = useInlineCombobox(options);

  return (
    <InlineComboboxContext value={combobox}>
      {combobox.isActive ? children : null}
    </InlineComboboxContext>
  );
};

const getFalse = () => false;

/** Whether a list has more options below the ones that show. */
function useHasMoreBelow(
  listRef: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  menu: ComboboxMenu
) {
  const [hasMore, setHasMore] = React.useState(false);

  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!enabled || !list) return undefined;

    const sync = () =>
      setHasMore(list.scrollHeight - list.clientHeight - list.scrollTop > 2);
    sync();
    const stopScroll = listen([list], 'scroll', sync, { passive: true });
    const stopResize = observeResize(list, sync);
    const unsubscribe = menu.subscribe(sync);

    return () => {
      stopScroll();
      stopResize();
      unsubscribe();
      setHasMore(false);
    };
  }, [enabled, listRef, menu]);

  return hasMore;
}

const InlineComboboxContent = ({
  className,
  footer,
  placement = 'bottom-start',
  sideOffset = 4,
  onMouseDown,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  /** Pinned below the scrolling list, so it never covers an option. */
  footer?: React.ReactNode;
  /** Preferred side and alignment for the popover. Defaults to `'bottom-start'`. */
  placement?: OverlaySide | `${OverlaySide}-${Exclude<OverlayAlign, 'center'>}`;
  /** Gap in px between the trigger text and the popover. */
  sideOffset?: number;
}) => {
  const editor = useEditor();
  const editable = getEditableElement(editor);
  const { anchor, dismiss, editableRef, listboxId, loading, match, menu } =
    useInlineComboboxContext();
  const open = React.useSyncExternalStore(
    menu.subscribe,
    menu.isOpen,
    getFalse
  );
  const isBusy = `${props['aria-busy']}` === 'true';
  const hasFooter = footer != null;
  const listRef = React.useRef<HTMLDivElement>(null);
  // The card when a footer sits beside the list, and the list otherwise.
  const surfaceRef = React.useRef<HTMLDivElement>(null);
  const hasMoreBelow = useHasMoreBelow(listRef, open && hasFooter, menu);
  const portalRoot = React.useContext(InlineComboboxPortalRootContext);
  const bodyRoot = useOverlayPortalContainer(editable);
  const container = portalRoot === undefined ? bodyRoot : portalRoot;
  const [side, align = 'center'] = placement.split('-') as [
    OverlaySide,
    OverlayAlign?,
  ];

  useYieldFloatingToolbar(open, { mode: 'all' });
  React.useLayoutEffect(() => {
    menu.setBusy(isBusy);

    return () => menu.setBusy(false);
  }, [isBusy, menu]);
  React.useEffect(() => watchViewport(editable?.ownerDocument), [editable]);

  React.useEffect(() => {
    const root = editableRef.current;
    if (!open || !root) return undefined;

    const onOutside = (event: Event) => {
      const path = event.composedPath();
      const isOwn = [editableRef.current, surfaceRef.current].some(
        (element) => element && path.includes(element)
      );
      if (!isOwn) dismiss();
    };
    const doc = root.ownerDocument;
    // Focus that moves inside of one shadow tree never reaches the document.
    const roots: Node[] = [root.getRootNode()];
    for (let [each] = roots; 'host' in each; roots.push(each)) {
      each = (each.host as Element).getRootNode();
    }
    const stopFocus = listen(roots, 'focusin', onOutside);
    const stopPress = listen([doc], 'pointerdown', onOutside, {
      capture: true,
    });

    return () => {
      stopFocus();
      stopPress();
    };
  }, [dismiss, editableRef, open]);

  if (!container) return null;

  // Keep the editor focused unless an IME is composing: the blur ends it.
  const keepFocus = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!match?.composing) event.preventDefault();
    onMouseDown?.(event);
  };
  const list = (
    <div
      {...props}
      id={listboxId}
      ref={(node) => {
        listRef.current = node;
        if (!hasFooter) surfaceRef.current = node;
        menu.setList(node);
      }}
      aria-busy={loading || props['aria-busy'] || undefined}
      className={
        hasFooter
          ? cn(
              'no-scrollbar min-h-0 flex-1 scroll-pt-8 scroll-pb-8 overflow-x-hidden overflow-y-auto px-1 pb-1.5 outline-none',
              hasMoreBelow &&
                'mask-[linear-gradient(to_bottom,black_calc(100%-28px),transparent)]'
            )
          : cn(
              'cn-menu-target cn-menu-translucent no-scrollbar max-h-[min(24rem,var(--popover-available-height,24rem))] w-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none',
              className
            )
      }
      data-has-more-below={hasMoreBelow ? 'true' : undefined}
      data-loading={loading || isBusy ? 'true' : undefined}
      role="listbox"
      tabIndex={-1}
      onMouseDown={hasFooter ? undefined : keepFocus}
      onTouchMoveCapture={menu.onUserScroll}
      onWheelCapture={menu.onUserScroll}
    />
  );

  return (
    <OverlayHost
      align={align}
      anchor={anchor}
      className="z-500 bg-transparent data-clipped:transition-none data-clipped:**:transition-none! print:hidden"
      container={container}
      hidden={!open}
      keyboard="clamp"
      limits={() => readCanvasLimits(editable)}
      offset={sideOffset}
      open={open}
      repositionKey={match}
      side={side}
      onClip={menu.setClipped}
    >
      {hasFooter ? (
        <div
          ref={surfaceRef}
          className={cn(
            'cn-menu-target cn-menu-translucent flex max-h-[min(25rem,var(--popover-available-height,25rem))] w-[300px] flex-col overflow-hidden rounded-xl bg-popover p-0 text-popover-foreground shadow-md ring-1 ring-foreground/10',
            className
          )}
          role="presentation"
          onMouseDown={keepFocus}
        >
          {list}
          {footer}
        </div>
      ) : (
        list
      )}
    </OverlayHost>
  );
};

const InlineComboboxItem = ({
  className,
  complete = true,
  focusEditor = true,
  id: providedId,
  onClick,
  onPointerMove,
  onSelect,
  value,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> & {
  /**
   * When false, clicking or pressing Enter invokes `onClick` without deleting
   * the trigger/query or closing the combobox (for submenu drill-down or
   * deferred anchor-backed actions). Defaults to `true`.
   */
  complete?: boolean;
  focusEditor?: boolean;
  /** Insert the completion. Return false to refuse and keep the query. */
  onSelect?: ComboboxCompletion;
  /** Optional typed identifier mirrored to `getActiveCombobox(editor).activeValue` while active. */
  value?: string;
}) => {
  const editor = useEditor();
  const generatedId = React.useId();
  const id = providedId ?? generatedId;
  const {
    complete: finish,
    editableRef,
    match,
    menu,
  } = useInlineComboboxContext();
  const isActive = React.useSyncExternalStore(
    menu.subscribe,
    () => menu.getActiveId() === id,
    getFalse
  );

  React.useLayoutEffect(() => menu.register({ id, value }), [id, menu, value]);

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- Keyboard selection stays on the combobox editor root via aria-activedescendant.
    <div
      {...props}
      id={id}
      aria-selected={isActive}
      className={cn(
        "relative mx-1 flex h-auto min-h-7 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-sm text-foreground outline-hidden select-none data-[active-item=true]:bg-accent data-[active-item=true]:text-accent-foreground [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      data-active-item={isActive ? 'true' : undefined}
      role="option"
      tabIndex={-1}
      onClick={(event) => {
        if (complete) {
          if (!match || !finish(match, (tx) => onSelect?.(tx))) return;
          const editable = editableRef.current;
          if (
            editor.readOnly ||
            editable?.matches(
              '[aria-readonly="true"], [contenteditable="false"]'
            )
          ) {
            return;
          }
          if (focusEditor) plateFocusEditor(editor);
        }
        onClick?.(event);
      }}
      onPointerMove={(event) => {
        menu.onPointerMove(event);
        onPointerMove?.(event);
      }}
    />
  );
};

const InlineComboboxEmpty = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => {
  const { menu } = useInlineComboboxContext();
  const hasItems = React.useSyncExternalStore(
    menu.subscribe,
    () => menu.getCount() > 0,
    getFalse
  );

  React.useLayoutEffect(() => {
    menu.setEmpty(true);

    return () => menu.setEmpty(false);
  }, [menu]);

  if (hasItems) return null;

  return (
    <div
      className={cn(
        'py-6 text-center text-sm text-muted-foreground',
        className
      )}
      {...props}
    />
  );
};

const InlineComboboxGroupContext = React.createContext<{
  labelId: string;
  setHasLabel: (hasLabel: boolean) => void;
} | null>(null);

function InlineComboboxGroup({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  const labelId = React.useId();
  const [hasLabel, setHasLabel] = React.useState(false);
  const group = React.useMemo(() => ({ labelId, setHasLabel }), [labelId]);

  return (
    <InlineComboboxGroupContext value={group}>
      <div
        {...props}
        aria-labelledby={hasLabel ? labelId : undefined}
        className={cn(
          'hidden space-y-0.5 overflow-x-clip p-1 text-foreground [&:has([role=option])]:block [[role=group]:has([role=option])~&]:border-t [[role=group]:has([role=option])~&]:border-border/70',
          className
        )}
        role="group"
      />
    </InlineComboboxGroupContext>
  );
}

function InlineComboboxGroupLabel({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const { labelId, setHasLabel } =
    React.useContext(InlineComboboxGroupContext) ?? {};

  React.useLayoutEffect(() => {
    setHasLabel?.(true);

    return () => setHasLabel?.(false);
  }, [setHasLabel]);

  return (
    <div
      {...props}
      id={labelId}
      className={cn(
        'sticky top-0 z-10 -mx-1 bg-popover px-3.5 py-1.5 text-xs font-medium text-muted-foreground',
        className
      )}
    />
  );
}

export {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  InlineComboboxPortalRoot,
  type RankedOption,
  rankOptions,
  useInlineComboboxDismiss,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
};
