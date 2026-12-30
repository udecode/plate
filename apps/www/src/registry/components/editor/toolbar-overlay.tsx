'use client';

import { cn } from 'cn';
import {
  focusEditor,
  getEditableElement,
  isEditorFocused as plateIsEditorFocused,
  resolveWindow,
} from 'platejs/dom';
import {
  type Editor,
  Plate,
  useEditorFocused,
  useEditorReadOnly,
  useOptionalEditor,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

export function getOwnerWindow(
  node?: Node | null
): (Window & typeof globalThis) | null {
  if (node) {
    const doc = node.nodeType === 9 ? (node as Document) : node.ownerDocument;

    if (doc?.defaultView) return doc.defaultView;
  }

  return typeof window === 'undefined' ? null : window;
}

export function resolveOverlayPortalContainer(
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

const noopSubscribe = () => () => {};
const getClientBody = () =>
  typeof document === 'undefined' ? null : document.body;
const getServerBody = () => null;

function resolveNodeOverlayContainer(
  node: Node | null | undefined
): Element | DocumentFragment | null {
  if (!node) return null;

  if (node.nodeType === 9) return (node as Document).body ?? null;

  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;

  return (
    resolveOverlayPortalContainer(element) ?? node.ownerDocument?.body ?? null
  );
}

export function useOverlayPortalContainer(
  node: Node | null | undefined,
  container?: Element | DocumentFragment | null,
  fallbackNode?: Node | null
): Element | DocumentFragment | null {
  const editor = useOptionalEditor();
  const clientBody = React.useSyncExternalStore(
    noopSubscribe,
    getClientBody,
    getServerBody
  );

  return (
    container ??
    resolveNodeOverlayContainer(node) ??
    resolveNodeOverlayContainer(fallbackNode) ??
    resolveNodeOverlayContainer(
      editor ? getEditableElement(editor) : undefined
    ) ??
    (editor ? resolveWindow(editor) : undefined)?.document.body ??
    clientBody
  );
}

export function useFocusWithin(
  ref: React.RefObject<HTMLElement | null>,
  options?: { doc?: Document | null; enabled?: boolean }
): boolean {
  const enabled = options?.enabled ?? true;
  const docOverride = options?.doc;
  const [focused, setFocused] = React.useState(false);

  React.useEffect(() => {
    if (!enabled) return undefined;

    const doc =
      docOverride ??
      ref.current?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);

    if (!doc) return undefined;

    const NodeCtor = doc.defaultView?.Node ?? Node;
    // When focus moves into a portaled toolbar, React renders the editor blur before the button focus arrives. Capture-phase document listeners see relatedTarget first.
    const trackFocus = (event: FocusEvent) => {
      const next =
        event.type === 'focusin' ? event.target : event.relatedTarget;

      setFocused(next instanceof NodeCtor && !!ref.current?.contains(next));
    };

    doc.addEventListener('focusin', trackFocus, true);
    doc.addEventListener('focusout', trackFocus, true);

    return () => {
      doc.removeEventListener('focusin', trackFocus, true);
      doc.removeEventListener('focusout', trackFocus, true);
      setFocused(false);
    };
  }, [docOverride, enabled, ref]);

  return enabled && focused;
}

export type FloatingToolbarYieldMode = 'all' | 'desktop';
export type FloatingToolbarSurface = 'desktop' | 'keyboard';
export type FloatingToolbarYieldSnapshot = {
  dismissActive: boolean;
  dismissSeq: number;
  yielded: boolean;
};

type FloatingToolbarYieldEntry = {
  dismissOnClose: boolean;
  mode: FloatingToolbarYieldMode;
};

type FloatingToolbarYieldRecord = {
  dismissSeq: number;
  entries: Map<symbol, FloatingToolbarYieldEntry>;
  listeners: Set<() => void>;
  snapshots: Record<FloatingToolbarSurface, FloatingToolbarYieldSnapshot>;
};

const EMPTY_YIELD_SNAPSHOT: FloatingToolbarYieldSnapshot = {
  dismissActive: false,
  dismissSeq: 0,
  yielded: false,
};

const floatingToolbarYields = new WeakMap<object, FloatingToolbarYieldRecord>();

function getYieldOwner(editor: object): object {
  return editor;
}

function getYieldRecord(editor: object): FloatingToolbarYieldRecord {
  const owner = getYieldOwner(editor);
  let record = floatingToolbarYields.get(owner);

  if (!record) {
    record = {
      dismissSeq: 0,
      entries: new Map(),
      listeners: new Set(),
      snapshots: {
        desktop: EMPTY_YIELD_SNAPSHOT,
        keyboard: EMPTY_YIELD_SNAPSHOT,
      },
    };
    floatingToolbarYields.set(owner, record);
  }

  return record;
}

function countDismissYields(
  entries: ReadonlyMap<symbol, FloatingToolbarYieldEntry>
) {
  let count = 0;

  for (const entry of entries.values()) {
    if (entry.dismissOnClose) count += 1;
  }

  return count;
}

function syncYieldSnapshots(
  record: FloatingToolbarYieldRecord,
  prevDismissCount: number
) {
  const nextDismissCount = countDismissYields(record.entries);

  if (prevDismissCount > 0 && nextDismissCount === 0) {
    record.dismissSeq += 1;
  }

  const dismissActive = nextDismissCount > 0;
  let keyboardYielded = false;

  for (const entry of record.entries.values()) {
    if (entry.mode === 'all') {
      keyboardYielded = true;
      break;
    }
  }

  const nextDesktopYielded = record.entries.size > 0;
  const surfaces: Array<[FloatingToolbarSurface, boolean]> = [
    ['desktop', nextDesktopYielded],
    ['keyboard', keyboardYielded],
  ];
  let changed = false;

  for (const [surface, yielded] of surfaces) {
    const prev = record.snapshots[surface];

    if (
      prev.yielded !== yielded ||
      prev.dismissActive !== dismissActive ||
      prev.dismissSeq !== record.dismissSeq
    ) {
      record.snapshots[surface] = {
        dismissActive,
        dismissSeq: record.dismissSeq,
        yielded,
      };
      changed = true;
    }
  }

  if (changed) {
    for (const listener of record.listeners) {
      listener();
    }
  }
}

function deleteYieldEntry(editor: object, token: symbol) {
  const record = floatingToolbarYields.get(getYieldOwner(editor));

  if (!record?.entries.has(token)) return;

  const prevDismissCount = countDismissYields(record.entries);

  record.entries.delete(token);
  syncYieldSnapshots(record, prevDismissCount);
}

export function useYieldFloatingToolbar(
  active: boolean,
  options?: {
    dismissOnClose?: boolean;
    mode?: FloatingToolbarYieldMode;
  }
) {
  const editor = useOptionalEditor();
  const [token] = React.useState(() => Symbol('floating-toolbar-yield'));
  const registeredEditorRef = React.useRef<object | null>(null);
  const mode = options?.mode ?? 'all';
  const dismissOnClose = options?.dismissOnClose ?? false;
  useIsomorphicLayoutEffect(() => {
    const prevEditor = registeredEditorRef.current;

    if (prevEditor && prevEditor !== editor) {
      registeredEditorRef.current = null;
      deleteYieldEntry(prevEditor, token);
    }

    if (editor && active) {
      registeredEditorRef.current = editor;
      const record = getYieldRecord(editor);
      const prevDismissCount = countDismissYields(record.entries);

      record.entries.set(token, { dismissOnClose, mode });
      syncYieldSnapshots(record, prevDismissCount);
    } else if (registeredEditorRef.current) {
      const target = registeredEditorRef.current;

      registeredEditorRef.current = null;
      deleteYieldEntry(target, token);
    }
  }, [active, dismissOnClose, editor, mode, token]);

  useIsomorphicLayoutEffect(
    () => () => {
      if (registeredEditorRef.current) {
        const target = registeredEditorRef.current;

        registeredEditorRef.current = null;
        deleteYieldEntry(target, token);
      }
    },
    [token]
  );
}

type EditorOverlayRecord = {
  listeners: Set<() => void>;
  tokens: Set<symbol>;
};

const editorOverlayRecords = new WeakMap<object, EditorOverlayRecord>();

function getEditorOverlayRecord(editor: object): EditorOverlayRecord {
  const owner = getYieldOwner(editor);
  let record = editorOverlayRecords.get(owner);

  if (!record) {
    record = {
      listeners: new Set(),
      tokens: new Set(),
    };
    editorOverlayRecords.set(owner, record);
  }

  return record;
}

function notifyEditorOverlay(record: EditorOverlayRecord) {
  for (const listener of record.listeners) {
    listener();
  }
}

export function useEditorOverlay(active: boolean) {
  const editor = useOptionalEditor();
  const [token] = React.useState(() => Symbol('editor-overlay'));
  const registeredEditorRef = React.useRef<object | null>(null);

  useIsomorphicLayoutEffect(() => {
    const prevEditor = registeredEditorRef.current;

    if (prevEditor && prevEditor !== editor) {
      registeredEditorRef.current = null;
      const prevRecord = editorOverlayRecords.get(getYieldOwner(prevEditor));
      if (prevRecord?.tokens.delete(token)) {
        notifyEditorOverlay(prevRecord);
      }
    }

    if (editor && active) {
      registeredEditorRef.current = editor;
      const record = getEditorOverlayRecord(editor);
      if (!record.tokens.has(token)) {
        record.tokens.add(token);
        notifyEditorOverlay(record);
      }
    } else if (registeredEditorRef.current) {
      const target = registeredEditorRef.current;
      registeredEditorRef.current = null;
      const record = editorOverlayRecords.get(getYieldOwner(target));
      if (record?.tokens.delete(token)) {
        notifyEditorOverlay(record);
      }
    }
  }, [active, editor, token]);

  useIsomorphicLayoutEffect(
    () => () => {
      if (registeredEditorRef.current) {
        const target = registeredEditorRef.current;
        registeredEditorRef.current = null;
        const record = editorOverlayRecords.get(getYieldOwner(target));
        if (record?.tokens.delete(token)) {
          notifyEditorOverlay(record);
        }
      }
    },
    [token]
  );
}

export function useEditorOverlayOpen(): boolean {
  const editor = useOptionalEditor();

  return React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        if (!editor) return () => {};

        const record = getEditorOverlayRecord(editor);

        record.listeners.add(onChange);

        return () => {
          record.listeners.delete(onChange);
        };
      },
      [editor]
    ),
    () =>
      editor
        ? (editorOverlayRecords.get(getYieldOwner(editor))?.tokens.size ?? 0) >
          0
        : false,
    () => false
  );
}

export function useFloatingToolbarYielded(
  surface: FloatingToolbarSurface
): FloatingToolbarYieldSnapshot {
  const editor = useOptionalEditor();

  return React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        if (!editor) return () => {};

        const record = getYieldRecord(editor);

        record.listeners.add(onChange);

        return () => {
          record.listeners.delete(onChange);
        };
      },
      [editor]
    ),
    () =>
      editor
        ? (floatingToolbarYields.get(getYieldOwner(editor))?.snapshots[
            surface
          ] ?? EMPTY_YIELD_SNAPSHOT)
        : EMPTY_YIELD_SNAPSHOT,
    () => EMPTY_YIELD_SNAPSHOT
  );
}

export function useFloatingToolbarVisibility<
  T extends HTMLElement = HTMLDivElement,
>({
  active = true,
  allowReadOnly = false,
  focusMode = 'focused',
  holdOnBarFocusWhenYielded = false,
  holdOpen = false,
  surface = 'desktop',
}: {
  active?: boolean;
  allowReadOnly?: boolean;
  focusMode?: 'focused' | 'focusedLast';
  holdOnBarFocusWhenYielded?: boolean;
  holdOpen?: boolean;
  surface?: FloatingToolbarSurface;
} = {}) {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const isEditorFocused = useEditorFocused();
  const isFocusedLast = isEditorFocused;
  const { yielded } = useFloatingToolbarYielded(surface);
  const [ownedOverlayOpen, setOwnedOverlayOpen] = React.useState(false);
  const barRef = React.useRef<T | null>(null);
  const eligible = active && (allowReadOnly || !readOnly);
  const barFocused = useFocusWithin(barRef, {
    doc:
      (editor ? getEditableElement(editor) : undefined)?.ownerDocument ?? null,
    enabled: eligible,
  });
  const editorFocused =
    focusMode === 'focusedLast' ? isFocusedLast : isEditorFocused;
  const hasFocus = editorFocused || barFocused || ownedOverlayOpen;
  const open =
    eligible &&
    (holdOpen ||
      (holdOnBarFocusWhenYielded && (barFocused || ownedOverlayOpen)) ||
      (!yielded && hasFocus));
  return {
    barFocused,
    barRef,
    editorFocused,
    hasFocus,
    onOverlayOpenChange: setOwnedOverlayOpen,
    open,
    ownedOverlayOpen,
    readOnly,
    yielded,
  };
}

const ToolbarOverlayContext = React.createContext<
  (id: symbol, open: boolean) => void
>(() => {});
const ToolbarElementContext = React.createContext<HTMLElement | null>(null);
export type ToolbarTooltipSide = 'bottom' | 'left' | 'right' | 'top';
const ToolbarTooltipSideContext = React.createContext<
  ToolbarTooltipSide | undefined
>(undefined);

export const KeyboardToolbarContext = React.createContext(false);
export const KeyboardToolbarMenuSideContext = React.createContext<
  'bottom' | 'top'
>('top');

export function useIsKeyboardToolbar() {
  return React.useContext(KeyboardToolbarContext);
}

export function useKeyboardToolbarMenuSide(): 'bottom' | 'top' {
  return React.useContext(KeyboardToolbarMenuSideContext);
}

export function useToolbarTooltipSide(): ToolbarTooltipSide | undefined {
  return React.useContext(ToolbarTooltipSideContext);
}

export function ToolbarSplitButton({
  className,
  pressed,
  ...props
}: React.ComponentPropsWithoutRef<'div'> & { pressed?: boolean }) {
  return (
    <div
      className={cn('group flex gap-0 px-0 hover:bg-transparent', className)}
      data-pressed={pressed || undefined}
      data-slot="toolbar-split-button"
      role="group"
      {...props}
    />
  );
}

export type FixedToolbarOverflow = {
  lastVisibleGroupId: string | null;
  /** The open overflow tray, or null while it is closed. */
  overflowContainer: HTMLElement | null;
  overflowItems: ReadonlyMap<
    string,
    { order: number; rowBreakBefore?: boolean; separatorBefore: boolean }
  >;
  /** Marks presses and focus inside portaled tray items as inside the tray. */
  overflowTreeProps: Pick<
    React.DOMAttributes<HTMLElement>,
    'onFocusCapture' | 'onPointerDownCapture' | 'onTouchStartCapture'
  >;
};

export const FixedToolbarOverflowContext =
  React.createContext<FixedToolbarOverflow | null>(null);

const FixedToolbarInOverflowContext = React.createContext(false);

export function useIsInFixedToolbarOverflow() {
  return React.useContext(FixedToolbarInOverflowContext);
}

function flattenToolbarItems(
  children: React.ReactNode,
  prefix = ''
): Array<{ key: string; node: React.ReactNode }> {
  return React.Children.toArray(children).flatMap((child, index) => {
    const key = `${prefix}${React.isValidElement(child) && child.key !== null ? child.key : index}`;

    if (
      React.isValidElement<{ children?: React.ReactNode }>(child) &&
      child.type === React.Fragment
    ) {
      return flattenToolbarItems(child.props.children, `${key}/`);
    }

    return [{ key, node: child }];
  });
}

export function ToolbarGroup({
  children,
  className,
}: React.ComponentProps<'div'>) {
  const overflow = React.useContext(FixedToolbarOverflowContext);
  const groupId = React.useId();

  return (
    <div
      className={cn(
        'group/toolbar-group',
        'relative hidden shrink-0 items-center has-[button]:flex',
        className
      )}
    >
      <div className="flex shrink-0 items-center">
        {overflow
          ? flattenToolbarItems(children).map(({ key, node }) => {
              const itemId = `${groupId}${key}`;
              const overflowItem = overflow.overflowItems.get(itemId);

              if (!overflowItem) {
                return (
                  <div
                    key={key}
                    className="inline-flex shrink-0 items-center"
                    data-fixed-toolbar-group={groupId}
                    data-fixed-toolbar-item={itemId}
                  >
                    {node}
                  </div>
                );
              }

              return (
                <React.Fragment key={key}>
                  <span
                    data-fixed-toolbar-group={groupId}
                    data-fixed-toolbar-item={itemId}
                    hidden
                  />
                  {overflow.overflowContainer &&
                    createPortal(
                      <FixedToolbarInOverflowContext.Provider value>
                        {overflowItem.rowBreakBefore ? (
                          <div
                            aria-hidden="true"
                            className="my-0.5 h-px w-full bg-border/70"
                            data-slot="fixed-toolbar-overflow-separator"
                            style={{ order: overflowItem.order * 2 - 1 }}
                          />
                        ) : overflowItem.separatorBefore ? (
                          <div
                            aria-hidden="true"
                            className="mx-0.5 h-5 w-px shrink-0 bg-border"
                            data-slot="fixed-toolbar-overflow-separator"
                            style={{ order: overflowItem.order * 2 - 1 }}
                          />
                        ) : null}
                        <div
                          {...overflow.overflowTreeProps}
                          className="flex shrink-0 items-center"
                          style={{ order: overflowItem.order * 2 }}
                        >
                          {node}
                        </div>
                      </FixedToolbarInOverflowContext.Provider>,
                      overflow.overflowContainer
                    )}
                </React.Fragment>
              );
            })
          : children}
      </div>

      <div
        className={cn(
          'mx-1.5 h-5 w-px bg-border group-last/toolbar-group:hidden!',
          overflow?.lastVisibleGroupId === groupId && 'hidden'
        )}
        aria-hidden="true"
        data-slot="toolbar-group-separator"
      />
    </div>
  );
}

export function ToolbarMenuGroup({
  children,
  className,
  label,
  ...props
}: React.ComponentProps<'div'> & { label?: string }) {
  return (
    <div
      role="group"
      {...props}
      className={cn(
        'hidden',
        'group/menu-group my-1.5 border-border',
        'has-[[data-slot=color-picker-swatch-item]]:block has-[[role=gridcell]]:block has-[[role=menuitem]]:block has-[[role=menuitemcheckbox]]:block has-[[role=menuitemradio]]:block has-[[role=option]]:block',
        '[[role=group]:has([role=gridcell],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[data-slot=color-picker-swatch-item])~&]:border-t',
        '[[role=group]:has([role=gridcell],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[data-slot=color-picker-swatch-item])~&]:border-solid',
        '[[role=group]:has([role=gridcell],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[data-slot=color-picker-swatch-item])~&]:pt-1.5',
        className
      )}
    >
      {label && (
        <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground select-none">
          {label}
        </div>
      )}
      {children}
    </div>
  );
}

const CLIPPING_OVERFLOW_PATTERN = /^(auto|clip|hidden|overlay|scroll)$/;
const POSITIONED_PATTERN = /^(absolute|fixed|relative|sticky)$/;
const CONTAINING_CONTAIN_PATTERN = /\b(content|layout|paint|strict)\b/;
const CONTAINING_WILL_CHANGE_PATTERN = /\b(filter|perspective|transform)\b/;
export const TOUCH_SWIPE_SLOP_PX = 8;

export const TOOLBAR_DISABLED_CLASS =
  'aria-disabled:pointer-events-none aria-disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50';

type ViewportState = {
  heightWithoutKeyboard: number;
  listener: () => void;
  viewportWidth: number;
  watchers: number;
};

const viewportStates = new WeakMap<Window, ViewportState>();

const unzoomedHeight = (viewport: VisualViewport) =>
  viewport.height * viewport.scale;

// A 6:5 foldable's rotation moves the width by 20%.
const rotated = (width: number, prevWidth: number) =>
  Math.abs(width - prevWidth) > prevWidth * 0.1;

function getViewportState(view: Window): ViewportState {
  let state = viewportStates.get(view);

  if (!state) {
    state = {
      heightWithoutKeyboard: 0,
      listener: () => measureViewport(view),
      viewportWidth: 0,
      watchers: 0,
    };
    viewportStates.set(view, state);
  }

  return state;
}

function measureViewport(view: Window) {
  const viewport = view.visualViewport;

  if (!viewport) return;

  const state = getViewportState(view);
  const width =
    viewport.width > 0 ? viewport.width * viewport.scale : view.innerWidth;

  if (rotated(width, state.viewportWidth)) {
    state.viewportWidth = width;
    state.heightWithoutKeyboard = 0;
  }

  state.heightWithoutKeyboard = Math.max(
    state.heightWithoutKeyboard,
    unzoomedHeight(viewport)
  );
}

export function watchViewport(doc?: Document) {
  const view =
    doc?.defaultView ?? (typeof window === 'undefined' ? null : window);

  if (!view) return undefined;

  const state = getViewportState(view);

  state.watchers += 1;

  if (state.watchers === 1) {
    measureViewport(view);
    view.visualViewport?.addEventListener('resize', state.listener);
  }

  return () => {
    state.watchers -= 1;

    if (state.watchers > 0) return;

    view.visualViewport?.removeEventListener('resize', state.listener);
    state.heightWithoutKeyboard = 0;
    state.viewportWidth = 0;
  };
}

/**
 * While no `ToolbarOverlayProvider` is mounted, this misses a keyboard that
 * shrinks the layout viewport too.
 */
export function softKeyboardUp(doc?: Document) {
  const view =
    doc?.defaultView ?? (typeof window === 'undefined' ? null : window);

  if (!view) return false;

  const { virtualKeyboard } = view.navigator as Navigator & {
    virtualKeyboard?: { boundingRect: DOMRectReadOnly };
  };

  if (virtualKeyboard && virtualKeyboard.boundingRect.height > 0) return true;

  const viewport = view.visualViewport;

  if (!viewport) return false;

  measureViewport(view);
  const state = getViewportState(view);

  // 150 px is more than a URL bar hides and less than any keyboard covers.
  return (
    Math.max(state.heightWithoutKeyboard, view.innerHeight) -
      unzoomedHeight(viewport) >
    150
  );
}

const COARSE_POINTER_QUERY = '(pointer: coarse)';

export function useCoarsePointer(doc?: Document) {
  const view =
    doc?.defaultView ?? (typeof window === 'undefined' ? null : window);

  return React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        if (!view?.matchMedia) return () => {};

        const media = view.matchMedia(COARSE_POINTER_QUERY);

        media.addEventListener('change', onChange);

        return () => media.removeEventListener('change', onChange);
      },
      [view]
    ),
    () => view?.matchMedia?.(COARSE_POINTER_QUERY).matches ?? false,
    () => false
  );
}

function isSet(value: string | undefined) {
  return !!value && value !== 'none';
}

function isContainingBlock(style: CSSStyleDeclaration) {
  return (
    isSet(style.transform) ||
    isSet(style.perspective) ||
    isSet(style.filter) ||
    isSet(style.getPropertyValue('backdrop-filter')) ||
    CONTAINING_CONTAIN_PATTERN.test(style.contain ?? '') ||
    CONTAINING_WILL_CHANGE_PATTERN.test(style.willChange ?? '')
  );
}

function getFlatTreeParent(element: Element): Element | null {
  if (element.assignedSlot) return element.assignedSlot;

  const parent = element.parentNode;

  if (!parent) return null;

  const view = element.ownerDocument?.defaultView;

  if (view && parent instanceof view.ShadowRoot) return parent.host;
  if (view && parent instanceof view.Element) return parent;

  return parent instanceof Element ? parent : null;
}

function clippingBoxes(toolbar: HTMLElement, host?: Element | null) {
  const boxes: Element[] = [];
  const doc = toolbar.ownerDocument;
  const view = doc?.defaultView;

  if (!view) return [toolbar];

  if (host) {
    let { position } = view.getComputedStyle(host);

    for (
      let element = getFlatTreeParent(host);
      element &&
      element !== toolbar &&
      element !== doc.body &&
      element !== doc.documentElement;
      element = getFlatTreeParent(element)
    ) {
      const style = view.getComputedStyle(element);
      const escapes =
        (position === 'fixed' ||
          (position === 'absolute' &&
            !POSITIONED_PATTERN.test(style.position))) &&
        !isContainingBlock(style);

      if (escapes) continue;

      ({ position } = style);

      if (
        style.display !== 'contents' &&
        style.display !== 'inline' &&
        CLIPPING_OVERFLOW_PATTERN.test(style.overflowX)
      ) {
        boxes.push(element);
      }
    }
  }

  boxes.push(toolbar);

  let { position } = view.getComputedStyle(toolbar);

  for (
    let element = getFlatTreeParent(toolbar);
    element && element !== doc.body && element !== doc.documentElement;
    element = getFlatTreeParent(element)
  ) {
    const style = view.getComputedStyle(element);
    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' &&
          !POSITIONED_PATTERN.test(style.position))) &&
      !isContainingBlock(style);

    if (escapes) continue;

    ({ position } = style);

    if (
      style.display !== 'contents' &&
      style.display !== 'inline' &&
      CLIPPING_OVERFLOW_PATTERN.test(style.overflowX)
    ) {
      boxes.push(element);
    }
  }

  return boxes;
}

function findHorizontalScroller(
  toolbar: HTMLElement,
  target: EventTarget | null
): HTMLElement {
  if (!isNodeTarget(toolbar, target)) return toolbar;

  const HTMLElementCtor =
    toolbar.ownerDocument?.defaultView?.HTMLElement ?? HTMLElement;
  let element: Element | null =
    target.nodeType === 1 ? (target as Element) : target.parentElement;

  while (element && element !== toolbar) {
    if (
      element instanceof HTMLElementCtor &&
      element.scrollWidth > element.clientWidth + 1
    ) {
      return element;
    }

    element = getFlatTreeParent(element);
  }

  return toolbar;
}

function shownShare(boxes: Element[], host: Element | null) {
  const box = host?.getBoundingClientRect();

  if (!box?.width) return 1;

  let left = 0;
  let right = host?.ownerDocument.documentElement.clientWidth ?? 0;

  for (const element of boxes) {
    const clip = element.getBoundingClientRect();
    const { offsetWidth } = element as Partial<HTMLElement>;
    const scaleX = offsetWidth ? clip.width / offsetWidth : 1;
    const edge = clip.left + element.clientLeft * scaleX;

    left = Math.max(left, edge);
    right = Math.min(right, edge + element.clientWidth * scaleX);
  }

  return (
    Math.max(Math.min(box.right, right) - Math.max(box.left, left), 0) /
    box.width
  );
}

function isNodeTarget(
  owner: Element,
  target: EventTarget | null
): target is Node {
  const NodeClass = owner.ownerDocument?.defaultView?.Node ?? Node;

  return target instanceof NodeClass;
}

export function isToolbarSwipe(toolbar: HTMLElement | null, event?: Event) {
  return (
    !!toolbar &&
    (event?.type === 'touchmove' || event?.type === 'touchend') &&
    isNodeTarget(toolbar, event.target) &&
    toolbar.contains(event.target)
  );
}

export function isToolbarTouchPointerDown(
  toolbar: HTMLElement | null,
  event?: Event
) {
  if (!toolbar || !event || event.type !== 'pointerdown') return false;

  const view = toolbar.ownerDocument?.defaultView;
  const isTouch =
    view && event instanceof view.PointerEvent
      ? event.pointerType === 'touch'
      : (event as { pointerType?: string }).pointerType === 'touch';

  return (
    isTouch &&
    isNodeTarget(toolbar, event.target) &&
    toolbar.contains(event.target)
  );
}

/**
 * Defers dismissal for a touch press inside a toolbar until the gesture
 * resolves: a clean tap dismisses via `onTapDismiss`, while a horizontal swipe
 * stays open so `useToolbarScrollDismiss` owns closing once the trigger hides.
 */
export function useToolbarTouchDismiss(
  open: boolean,
  toolbar: HTMLElement | null,
  hostRef: React.RefObject<Element | null>,
  onTapDismiss: (event: Event) => void
) {
  const onTapDismissRef = React.useRef(onTapDismiss);
  const cleanupRef = React.useRef<(() => void) | null>(null);

  React.useInsertionEffect(() => {
    onTapDismissRef.current = onTapDismiss;
  });

  React.useEffect(() => {
    if (open) return undefined;

    cleanupRef.current?.();
    cleanupRef.current = null;

    return undefined;
  }, [open]);

  React.useEffect(
    () => () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    },
    []
  );

  return React.useCallback(
    (event: Event) => {
      if (!open || !toolbar || !isToolbarTouchPointerDown(toolbar, event)) {
        return false;
      }

      cleanupRef.current?.();
      cleanupRef.current = null;

      // Let the overlay's own trigger handle its tap/click toggle without
      // closing prematurely on touchstart.
      if (
        hostRef.current &&
        isNodeTarget(hostRef.current, event.target) &&
        hostRef.current.contains(event.target)
      ) {
        return true;
      }

      const doc = toolbar.ownerDocument;
      const scroller = findHorizontalScroller(toolbar, event.target);
      const startX = 'clientX' in event ? Number(event.clientX) : 0;
      const startY = 'clientY' in event ? Number(event.clientY) : 0;
      const startScrollLeft = scroller.scrollLeft;
      const startToolbarScrollLeft = toolbar.scrollLeft;
      let moved = false;

      const stop = () => {
        doc.removeEventListener('touchmove', onTouchMove, true);
        doc.removeEventListener('touchend', onTouchEnd, true);
        doc.removeEventListener('touchcancel', onTouchCancel, true);
        toolbar.removeEventListener('scroll', onScroll, true);
        if (cleanupRef.current === stop) cleanupRef.current = null;
      };

      const onScroll = () => {
        if (
          scroller.scrollLeft !== startScrollLeft ||
          toolbar.scrollLeft !== startToolbarScrollLeft
        ) {
          moved = true;
        }
      };

      const onTouchMove = (moveEvent: TouchEvent) => {
        const touch = moveEvent.touches[0] ?? moveEvent.changedTouches[0];

        if (!touch) return;
        if (
          Math.hypot(touch.clientX - startX, touch.clientY - startY) >
          TOUCH_SWIPE_SLOP_PX
        ) {
          moved = true;
        }
      };

      const onTouchEnd = (endEvent: TouchEvent) => {
        const didMove =
          moved ||
          scroller.scrollLeft !== startScrollLeft ||
          toolbar.scrollLeft !== startToolbarScrollLeft;

        stop();
        if (!didMove) onTapDismissRef.current(endEvent);
      };

      const onTouchCancel = () => {
        stop();
      };

      doc.addEventListener('touchmove', onTouchMove, {
        capture: true,
        passive: true,
      });
      doc.addEventListener('touchend', onTouchEnd, true);
      doc.addEventListener('touchcancel', onTouchCancel, true);
      toolbar.addEventListener('scroll', onScroll, {
        capture: true,
        passive: true,
      });
      cleanupRef.current = stop;

      return true;
    },
    [hostRef, open, toolbar]
  );
}

export function useToolbarScrollDismiss(
  open: boolean,
  hostRef: React.RefObject<Element | null>,
  closeWithoutFocus: () => void
) {
  const toolbar = React.useContext(ToolbarElementContext);
  const closeRef = React.useRef(closeWithoutFocus);

  React.useInsertionEffect(() => {
    closeRef.current = closeWithoutFocus;
  });

  React.useEffect(() => {
    if (!open || !toolbar) return undefined;

    const boxes = clippingBoxes(toolbar, hostRef.current);
    const ElementCtor = toolbar.ownerDocument?.defaultView?.Element ?? Element;
    let lastShare = shownShare(boxes, hostRef.current);
    const onScroll = (event: Event) => {
      const host = hostRef.current;
      const { target } = event;

      if (
        target !== toolbar &&
        (!host || !(target instanceof ElementCtor) || !target.contains(host))
      ) {
        return;
      }

      const activeBoxes =
        target instanceof ElementCtor &&
        target !== toolbar &&
        !boxes.includes(target)
          ? [target, ...boxes]
          : boxes;
      const share = shownShare(activeBoxes, host);

      if (share < 0.5 && share < lastShare) {
        toolbar.removeEventListener('scroll', onScroll, true);
        closeRef.current();

        return;
      }

      lastShare = share;
    };

    toolbar.addEventListener('scroll', onScroll, {
      capture: true,
      passive: true,
    });

    return () => toolbar.removeEventListener('scroll', onScroll, true);
  }, [hostRef, open, toolbar]);

  return toolbar;
}

export function useToolbarOverlayTrigger(
  props: Pick<React.AriaAttributes, 'aria-expanded' | 'aria-haspopup'>
) {
  const [overlayId] = React.useState(() => Symbol('toolbar-overlay'));
  const reportOverlayOpen = React.useContext(ToolbarOverlayContext);
  const ownsOverlay =
    props['aria-haspopup'] !== undefined && props['aria-haspopup'] !== false;
  const open =
    props['aria-expanded'] === true || props['aria-expanded'] === 'true';
  const openRef = React.useRef(open);
  const registeredRef = React.useRef(false);
  const releaseCleanupRef = React.useRef<(() => void) | null>(null);

  React.useInsertionEffect(() => {
    openRef.current = open;
  });

  const clearPendingRelease = React.useCallback(() => {
    releaseCleanupRef.current?.();
    releaseCleanupRef.current = null;
  }, []);

  React.useEffect(() => {
    clearPendingRelease();
    if (ownsOverlay) {
      registeredRef.current = true;
      reportOverlayOpen(overlayId, open);
    } else if (registeredRef.current) {
      registeredRef.current = false;
      reportOverlayOpen(overlayId, false);
    }
  }, [clearPendingRelease, open, overlayId, ownsOverlay, reportOverlayOpen]);

  React.useEffect(
    () => () => {
      clearPendingRelease();
      if (registeredRef.current) reportOverlayOpen(overlayId, false);
    },
    [clearPendingRelease, overlayId, reportOverlayOpen]
  );

  return {
    cancelled: () => {
      clearPendingRelease();
      if (ownsOverlay && !openRef.current) reportOverlayOpen(overlayId, false);
    },
    opening: (view?: Window | null) => {
      if (!ownsOverlay || openRef.current) return;

      registeredRef.current = true;
      reportOverlayOpen(overlayId, true);
      clearPendingRelease();

      const targetView =
        view ?? (typeof window === 'undefined' ? null : window);
      let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
      const releaseNow = () => {
        clearPendingRelease();
        if (!openRef.current) reportOverlayOpen(overlayId, false);
      };
      const onPointerUp = (event: PointerEvent) => {
        globalThis.clearTimeout(timer);
        // iOS Safari dispatches touch `click` asynchronously after `pointerup` while the editor has already blurred; hold the toolbar open long enough for `click` to open the menu.
        timer = globalThis.setTimeout(
          releaseNow,
          event.pointerType === 'touch' ? 180 : 0
        );
      };
      const onPointerCancel = () => {
        globalThis.clearTimeout(timer);
        timer = globalThis.setTimeout(releaseNow, 0);
      };

      // Release optimistic hold after pointerup (or fallback timeout) if the press aborted without opening.
      timer = globalThis.setTimeout(releaseNow, 600);
      targetView?.addEventListener('pointerup', onPointerUp, true);
      targetView?.addEventListener('pointercancel', onPointerCancel, true);
      releaseCleanupRef.current = () => {
        globalThis.clearTimeout(timer);
        targetView?.removeEventListener('pointerup', onPointerUp, true);
        targetView?.removeEventListener('pointercancel', onPointerCancel, true);
      };
    },
  };
}

export function useToolbarOverlayButtonProps<
  TKey extends React.KeyboardEvent = React.KeyboardEvent,
  TMouse extends React.MouseEvent = React.MouseEvent,
  TPointer extends React.PointerEvent = React.PointerEvent,
>({
  'aria-expanded': ariaExpanded,
  'aria-haspopup': ariaHaspopup,
  disabled,
  onKeyDown,
  onMouseDown,
  onPointerCancel,
  onPointerDown,
}: {
  'aria-expanded'?: React.AriaAttributes['aria-expanded'];
  'aria-haspopup'?: React.AriaAttributes['aria-haspopup'];
  disabled?: boolean;
  onKeyDown?: (event: TKey) => void;
  onMouseDown?: (event: TMouse) => void;
  onPointerCancel?: (event: TPointer) => void;
  onPointerDown?: (event: TPointer) => void;
}) {
  const overlayTrigger = useToolbarOverlayTrigger({
    'aria-expanded': ariaExpanded,
    'aria-haspopup': ariaHaspopup,
  });

  return {
    onKeyDown: (event: TKey) => {
      if (!disabled && ['Enter', ' ', 'ArrowDown'].includes(event.key)) {
        overlayTrigger.opening(getOwnerWindow(event.currentTarget));
      }

      onKeyDown?.(event);
    },
    onMouseDown: (event: TMouse) => {
      event.preventDefault();
      onMouseDown?.(event);
    },
    onPointerCancel: (event: TPointer) => {
      overlayTrigger.cancelled();
      onPointerCancel?.(event);
    },
    onPointerDown: (event: TPointer) => {
      if (!disabled && event.button === 0 && !event.ctrlKey) {
        overlayTrigger.opening(getOwnerWindow(event.currentTarget));
      }

      onPointerDown?.(event);
    },
  };
}

export function useToolbarOverlayHold(open: boolean) {
  const [overlayId] = React.useState(() => Symbol('toolbar-overlay'));
  const reportOverlayOpen = React.useContext(ToolbarOverlayContext);

  React.useEffect(() => {
    if (!open) return undefined;

    reportOverlayOpen(overlayId, true);

    return () => reportOverlayOpen(overlayId, false);
  }, [open, overlayId, reportOverlayOpen]);
}

export function useToolbarOverlayHoldPastUnmount() {
  const [overlayId] = React.useState(() => Symbol('toolbar-overlay'));
  const reportOverlayOpen = React.useContext(ToolbarOverlayContext);
  const mountedRef = React.useRef(false);

  React.useEffect(() => {
    mountedRef.current = true;
    reportOverlayOpen(overlayId, true);

    return () => {
      mountedRef.current = false;
      // Radix runs a menu's close focus from a timer it starts at unmount, so the hold outlasts that timer.
      setTimeout(
        () =>
          setTimeout(() => {
            if (!mountedRef.current) reportOverlayOpen(overlayId, false);
          }, 0),
        0
      );
    };
  }, [overlayId, reportOverlayOpen]);
}

export function ToolbarOverlayProvider({
  children,
  element,
  onOpenChange,
  tooltipSide,
}: {
  children: React.ReactNode;
  element: HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
  tooltipSide?: ToolbarTooltipSide;
}) {
  const editor = useOptionalEditor();
  const liveRef = React.useRef({ editor, onOpenChange });
  const [capturedEditor, setCapturedEditor] = React.useState<
    typeof editor | undefined
  >(undefined);
  React.useInsertionEffect(() => {
    liveRef.current = { editor, onOpenChange };
  }, [editor, onOpenChange]);
  const openOverlayIdsRef = React.useRef(new Set<symbol>());
  const overlayOpenRef = React.useRef(false);

  React.useEffect(() => watchViewport(element?.ownerDocument), [element]);
  const reportOverlayOpen = React.useCallback((id: symbol, open: boolean) => {
    if (open) {
      openOverlayIdsRef.current.add(id);
    } else {
      openOverlayIdsRef.current.delete(id);
    }

    const nextOpen = openOverlayIdsRef.current.size > 0;

    if (overlayOpenRef.current !== nextOpen) {
      overlayOpenRef.current = nextOpen;
      setCapturedEditor(nextOpen ? liveRef.current.editor : undefined);
      liveRef.current.onOpenChange?.(nextOpen);
    }
  }, []);

  const activeEditor = capturedEditor === undefined ? editor : capturedEditor;

  return (
    <ToolbarTooltipSideContext.Provider value={tooltipSide}>
      <ToolbarOverlayContext.Provider value={reportOverlayOpen}>
        <ToolbarElementContext.Provider value={element}>
          {activeEditor && activeEditor !== editor ? (
            <Plate editor={activeEditor}>{children}</Plate>
          ) : (
            children
          )}
        </ToolbarElementContext.Provider>
      </ToolbarOverlayContext.Provider>
    </ToolbarTooltipSideContext.Provider>
  );
}

type RegisteredToolbars = {
  fixed: Set<HTMLElement>;
  floating: Set<HTMLElement>;
};

const editorToolbars = new WeakMap<object, RegisteredToolbars>();

function getToolbarOwner(editor: Editor): object {
  return editor;
}

function getRegisteredToolbars(editor: Editor): RegisteredToolbars {
  const owner = getToolbarOwner(editor);
  let entry = editorToolbars.get(owner);

  if (!entry) {
    entry = { fixed: new Set(), floating: new Set() };
    editorToolbars.set(owner, entry);
  }

  return entry;
}

function getPreferredToolbar(editor: Editor): HTMLElement | null {
  const entry = editorToolbars.get(getToolbarOwner(editor));

  if (!entry) return null;

  for (const el of entry.floating) {
    if (el.isConnected) return el;
  }
  for (const el of entry.fixed) {
    if (el.isConnected) return el;
  }

  return null;
}

function isToolbarControlVisible(element: HTMLElement): boolean {
  if (element.hidden || element.closest('[hidden], [aria-hidden="true"]')) {
    return false;
  }

  const style = element.ownerDocument.defaultView?.getComputedStyle(element);

  return style?.display !== 'none' && style?.visibility !== 'hidden';
}

function findFirstFocusableToolbarControl(
  toolbar: HTMLElement
): HTMLElement | null {
  const buttons = toolbar.querySelectorAll<HTMLElement>(
    'button:not([disabled]):not([aria-disabled="true"]):not([data-disabled]), [role="button"]:not([aria-disabled="true"]):not([data-disabled])'
  );
  let fallbackButton: HTMLElement | null = null;

  for (const button of buttons) {
    if (!isToolbarControlVisible(button)) continue;
    if (button.tabIndex === 0) return button;
    if (!fallbackButton) fallbackButton = button;
  }

  if (fallbackButton) return fallbackButton;

  for (const input of toolbar.querySelectorAll<HTMLElement>(
    'input:not([disabled]):not([aria-disabled="true"]):not([data-disabled])'
  )) {
    if (isToolbarControlVisible(input)) return input;
  }

  return null;
}

export function useToolbarKeyboardShortcut(
  element: HTMLElement | null,
  kind: 'fixed' | 'floating',
  options?: { onEscape?: () => void; overlayOpen?: boolean }
) {
  const editor = useOptionalEditor();
  const overlayOpenRef = React.useRef(options?.overlayOpen ?? false);
  const onEscapeRef = React.useRef(options?.onEscape);

  React.useInsertionEffect(() => {
    overlayOpenRef.current = options?.overlayOpen ?? false;
    onEscapeRef.current = options?.onEscape;
  }, [options?.onEscape, options?.overlayOpen]);

  React.useEffect(() => {
    if (!editor || !element) return undefined;

    const entry = getRegisteredToolbars(editor);

    entry[kind].add(element);

    const doc = element.ownerDocument;
    const NodeCtor = doc.defaultView?.Node ?? Node;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      if (
        event.key === 'F10' &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        if (getPreferredToolbar(editor) !== element) return;
        if (!plateIsEditorFocused(editor)) return;

        const target = findFirstFocusableToolbarControl(element);

        if (!target) return;

        event.preventDefault();
        target.focus();

        return;
      }

      if (
        event.key === 'Escape' &&
        !overlayOpenRef.current &&
        doc.activeElement instanceof NodeCtor &&
        element.contains(doc.activeElement)
      ) {
        const tag = doc.activeElement.tagName;

        if (tag === 'INPUT' || tag === 'TEXTAREA') return;

        event.preventDefault();
        onEscapeRef.current?.();
        focusEditor(editor);
      }
    };

    doc.addEventListener('keydown', onKeyDown);

    return () => {
      doc.removeEventListener('keydown', onKeyDown);
      entry[kind].delete(element);
    };
  }, [editor, element, kind]);
}
