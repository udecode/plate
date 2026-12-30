'use client';

import { cn } from 'cn';
import { ChevronDown, ChevronRight, ChevronUp, Search, X } from 'lucide-react';
import {
  definePlugin,
  ends,
  findMatchAt,
  findMove,
  type FindOptions,
  FindPlugin,
  type FindPluginState,
  findReplace,
  findReplaceAll,
  findSearch,
  findSelect,
  findSetActiveIndex,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  isCollapsed,
  lifecycleFacet,
  pluginStoreFacet,
  point,
  type Point,
  provide,
  rangeOf,
  selectionOf,
  type Span,
  type StateStore,
  textOf,
  type ViewScope,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import { useAuthoredView } from 'platejs/authored/react';
import {
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
  isHotkey,
  mountedOf,
  scrollEditorIntoView,
  usesAppleDOMHotkeys,
} from 'platejs/dom';
import {
  slotView,
  type Editor,
  type SlotProps,
  useEditor,
  useEditorReadOnly,
  usePluginStore,
  useScope,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';
import { observeResize } from '@/registry/lib/resize-observer';

/**
 * What `openFind` puts in the bar: a query to search, whether to show Replace,
 * a replacement and Preserve Case. `focus: false` opens without moving focus
 * or scrolling, such as a bar shown on mount.
 */
export type FindOpenOptions = {
  focus?: boolean;
  preserveCase?: boolean;
  query?: string;
  replace?: boolean;
  replacement?: string;
};

type FindContextValue = {
  close: () => void;
  open: (options?: string | FindOpenOptions) => void;
};

const FindContext = React.createContext<FindContextValue | null>(null);

const FindPresentationContext = React.createContext<{
  editables: Map<string, HTMLElement>;
  editor: Editor;
  scope: ViewScope;
} | null>(null);

const FindRootActiveContext = React.createContext(false);

/** Commands for the Find UI in the current Editable's slots. */
export function useFind() {
  const find = React.useContext(FindContext);

  if (!find) throw new Error('useFind requires an Editable with FindKit');

  return find;
}

/**
 * Links the toolbar opener with the Find bars of one presentation. Each
 * `EditorContent` mounts its own `FindRoot`, so the toolbar targets one of them
 * by id.
 */
let nextPresentationId = 0;

const DOCUMENT_OWNERS = new WeakSet<Editor>();

type FindBarStoreState = {
  documentKey: object;
};

type FindBarViewState = {
  focused: string | null;
  open: string | null;
  preserveCase: boolean;
  presentationId: number;
  replacement: string;
  request: {
    options?: FindOpenOptions;
    root: string;
    seedSelection?: boolean;
    type: 'close' | 'open';
  } | null;
  roots: string[];
  scrollToken: number;
  toolbarOpeners: number;
};

const BaseFindBarPlugin = definePlugin({
  key: 'findBar',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'findBar',
        initialState: (): FindBarStoreState => ({ documentKey: {} }),
        initialViewState: (): FindBarViewState => {
          nextPresentationId += 1;

          return {
            focused: null,
            open: null,
            preserveCase: false,
            presentationId: nextPresentationId,
            replacement: '',
            request: null,
            roots: [],
            scrollToken: 0,
            toolbarOpeners: 0,
          };
        },
      }),
      provide(lifecycleFacet, {
        mount: ({ editor }) => {
          const parent = (editor as { readonly editor?: Editor }).editor;
          if (!parent || parent === editor) {
            DOCUMENT_OWNERS.add(editor);
          }
        },
      }),
    ];
  },
});

const FindBarPlugin = BaseFindBarPlugin as typeof BaseFindBarPlugin & {
  readonly __store?: FindBarStoreState;
  readonly __viewStore?: FindBarViewState;
};

type MountedPresentation = {
  barScope: Editor | ViewScope;
  editables: Map<string, HTMLElement>;
  lastActive: number;
  views: Map<Editor, number>;
};

const MOUNTED_PRESENTATIONS = new WeakMap<
  object,
  Map<number, MountedPresentation>
>();
let activityClock = 0;

const editorOfTarget = (target: Editor | ViewScope): Editor =>
  'editor' in target ? target.editor : target;

function useBarViewStore<T>(
  barScope: Editor | ViewScope,
  selector: (state: Readonly<FindBarViewState>) => T
): T {
  const store = getPluginViewStore(barScope, FindBarPlugin);
  const getSnapshot = () => selector(store.get());

  return React.useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

const getMountedPresentations = (target: Editor | ViewScope) =>
  MOUNTED_PRESENTATIONS.get(
    getPluginStore(editorOfTarget(target), FindBarPlugin).get('documentKey')
  );

const touchPresentation = (target: Editor | ViewScope) => {
  const presentation = getMountedPresentations(target)?.get(
    getPluginViewStore(target, FindBarPlugin).get('presentationId')
  );

  if (presentation) {
    activityClock += 1;
    presentation.lastActive = activityClock;
  }
};

// A ViewScope inside <EditorRoot> targets its own presentation; the document
// owner Editor falls back to the last-active mounted presentation.
const resolveFindViewStore = (target: Editor | ViewScope) => {
  if ('editor' in target) {
    const store = getPluginViewStore(target, FindBarPlugin);
    return store.get('roots').length > 0 ? store : null;
  }

  let latest: MountedPresentation | undefined;
  for (const presentation of getMountedPresentations(target)?.values() ?? []) {
    if (!latest || presentation.lastActive > latest.lastActive) {
      latest = presentation;
    }
  }
  if (latest) {
    return getPluginViewStore(latest.barScope, FindBarPlugin);
  }

  const ownStore = getPluginViewStore(target, FindBarPlugin);
  return ownStore.get('roots').length > 0 ? ownStore : null;
};

/**
 * Opens Find, or Find & Replace when the view is writable, in `editor`'s
 * mounted presentation. Without a query it seeds from the selected text.
 * Returns `false` when FindKit is not installed or nothing is mounted.
 */
export function openFind(
  target: Editor | ViewScope,
  options?: FindOpenOptions & { seedSelection?: boolean }
): boolean {
  const editor = editorOfTarget(target);
  if (!hasPlugin(editor, FindBarPlugin)) return false;

  const viewStore = resolveFindViewStore(target);

  if (!viewStore) return false;

  const { focused, open, roots } = viewStore.get();
  const root =
    open ?? (focused !== null && roots.includes(focused) ? focused : roots[0]);

  if (root === undefined) return false;

  const { seedSelection, ...findOptions } = options ?? {};

  viewStore.set({
    request: {
      options: options ? findOptions : undefined,
      root,
      seedSelection,
      type: 'open',
    },
  });

  return true;
}

/**
 * Closes the open Find bar like Escape does, or cancels an `openFind` that has
 * not rendered yet. Returns `false` when nothing is open or pending.
 */
export function closeFind(target: Editor | ViewScope): boolean {
  const editor = editorOfTarget(target);
  if (!hasPlugin(editor, FindBarPlugin)) return false;

  const viewStore = resolveFindViewStore(target);

  if (!viewStore) return false;

  const { open, request } = viewStore.get();

  if (open === null) {
    if (request?.type !== 'open') return false;

    viewStore.set({ request: null });

    return true;
  }

  viewStore.set({ request: { root: open, type: 'close' } });

  return true;
}

const isViewNonWritable = (view: Editor): boolean => {
  if (view.readOnly) return true;
  if (!hasPlugin(view, AuthoredPlugin)) return false;
  const v = authoredView(view);
  return v.mode === 'accepted' || v.mode === 'original';
};

type FindBarState = {
  draft: { query: string } | null;
  focus: { field: 'find' | 'replace' } | null;
  replace: boolean;
};

const findScrollableAncestor = (el: HTMLElement): HTMLElement | null => {
  const doc = el.ownerDocument;
  const view = doc.defaultView;
  let current = el.parentElement;
  while (current && current !== doc.documentElement) {
    const overflowY =
      view?.getComputedStyle?.(current)?.overflowY || current.style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      current.scrollHeight > current.clientHeight
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
};

const scrollMatchIntoView = ({
  barScope,
  editable: preferredEditable,
  editor,
  range,
  scrollMarginTop = 0,
}: {
  barScope?: Editor | ViewScope;
  editable?: HTMLElement | null;
  editor: Editor;
  range: Span;
  scrollMarginTop?: number;
  viewRoot?: string | undefined;
}): (() => void) | undefined => {
  const matchRoot = ends(range).root;
  const rootKey = matchRoot ?? 'main';
  const targetScope = barScope ?? editor;
  const presentation = getMountedPresentations(targetScope)?.get(
    getPluginViewStore(targetScope, FindBarPlugin).get('presentationId')
  );
  const findEditableForRoot = (
    map: Map<string, HTMLElement> | undefined
  ): HTMLElement | null => {
    if (!map) return null;
    for (const el of map.values()) {
      if (!el.isConnected) continue;
      if (el.getAttribute('data-editor-root') === rootKey) return el;
      const nested = el.querySelector<HTMLElement>(
        `[data-editor-root="${rootKey.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`
      );
      if (nested) return nested;
    }
    return null;
  };
  const editable =
    (preferredEditable &&
    (preferredEditable.getAttribute('data-editor-root') === rootKey ||
      preferredEditable.querySelector(
        `[data-editor-root="${rootKey.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`
      ))
      ? preferredEditable.getAttribute('data-editor-root') === rootKey
        ? preferredEditable
        : preferredEditable.querySelector<HTMLElement>(
            `[data-editor-root="${rootKey.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`
          )
      : null) ??
    findEditableForRoot(presentation?.editables) ??
    mountedOf(editor, { root: matchRoot })?.host ??
    null;

  if (editable) {
    const scroller = findScrollableAncestor(editable);
    if (scroller) {
      const targetEl =
        editable.querySelector<HTMLElement>('[data-find-active]') ??
        editable.querySelector<HTMLElement>('[data-editor-node="text"]');
      const rawRect = targetEl ? targetEl.getBoundingClientRect() : null;
      let targetRect: DOMRect | null =
        rawRect &&
        (rawRect.height > 0 ||
          rawRect.width > 0 ||
          rawRect.top !== 0 ||
          rawRect.bottom !== 0)
          ? rawRect
          : null;
      if (!targetRect) {
        const doc = editable.ownerDocument;
        const walker = doc.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
        const textNode = walker.nextNode();
        if (textNode) {
          const domRange = doc.createRange();
          domRange.selectNodeContents(textNode);
          targetRect = domRange.getBoundingClientRect();
        }
      }
      if (targetRect) {
        const scrollerRect = scroller.getBoundingClientRect();
        const visibleTop = scrollerRect.top + scrollMarginTop;
        const visibleBottom = scrollerRect.bottom;
        if (targetRect.top < visibleTop || targetRect.bottom > visibleBottom) {
          const nextTop = Math.max(
            0,
            scroller.scrollTop + targetRect.top - visibleTop
          );
          scroller.scroll({ behavior: 'auto', top: nextTop });
          return undefined;
        }
      }
    }
  }

  void scrollEditorIntoView(editor, point(range.anchor.pos, matchRoot));
  return undefined;
};

const getSelectedText = (editor: Editor) => {
  const range = rangeOf(selectionOf(editor));

  if (!range || isCollapsed(range)) return undefined;

  return textOf(editor, range);
};

const TypedFindPlugin = FindPlugin as typeof FindPlugin & {
  readonly __store?: FindPluginState;
};

const getFindStore = (editor: Editor): StateStore<FindPluginState> =>
  getPluginStore(editor, TypedFindPlugin);

const FIND_HOTKEY = 'mod+f';

const getFindShortcut = (event: KeyboardEvent) => {
  if (isHotkey(FIND_HOTKEY, event)) return 'find';
  if (
    isHotkey(
      usesAppleDOMHotkeys(event.view ?? undefined) ? 'mod+shift+h' : 'ctrl+h',
      event
    )
  ) {
    return 'replace';
  }
  if (isHotkey('mod+g', event) || isHotkey('f3', event)) return 'next';
  if (isHotkey('mod+shift+g', event) || isHotkey('shift+f3', event)) {
    return 'previous';
  }

  return null;
};

const FORM_CONTROL_TAGS = new Set(['INPUT', 'OPTION', 'SELECT', 'TEXTAREA']);

const getParentShadowAware = (node: Node): Node | null =>
  node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);

const containsShadowAware = (container: Node, target: Node): boolean => {
  let current: Node | null = target;

  while (current) {
    if (current === container) return true;
    current = getParentShadowAware(current);
  }

  return false;
};

const isIgnoredKeyTarget = (target: Node, rootElement: Element): boolean => {
  let current: Node | null = target;

  while (current && current !== rootElement) {
    if (current instanceof Element) {
      if (FORM_CONTROL_TAGS.has(current.tagName)) return true;
      if (current.hasAttribute('data-editor-root')) return false;
      const contentEditable = current
        .getAttribute('contenteditable')
        ?.toLowerCase();
      if (
        contentEditable === '' ||
        contentEditable === 'true' ||
        contentEditable === 'plaintext-only'
      ) {
        return true;
      }
    }
    current = getParentShadowAware(current);
  }

  return false;
};

const closestEditorRoot = (target: Node): Element | null => {
  let current: Node | null = target;

  while (current) {
    if (
      current instanceof Element &&
      current.hasAttribute('data-editor-root')
    ) {
      return current;
    }
    current = getParentShadowAware(current);
  }

  return null;
};

const getDeepActiveElement = (
  doc: Document | null | undefined
): Element | null => {
  let active = doc?.activeElement ?? null;

  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }

  return active;
};

const getEventTarget = (event: React.SyntheticEvent) => {
  const target = event.nativeEvent.composedPath?.()[0] ?? event.target;

  return target instanceof Node ? target : null;
};

type FindOverlayRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

type FindPortalState = Readonly<{
  rect: FindOverlayRect | null;
  scaleY: number;
  target: Element | DocumentFragment;
}>;

const FIXED_CONTAIN_RE = /\b(?:content|layout|paint|strict)\b/;
const FIXED_WILL_CHANGE_RE =
  /\b(?:backdrop-filter|filter|perspective|transform)\b/;
const OVERFLOW_CLIP_RE = /\b(?:auto|clip|hidden|scroll)\b/;

const isFixedContainingBlock = (element: HTMLElement): boolean => {
  const view = element.ownerDocument.defaultView;
  const computed = view?.getComputedStyle?.(element);
  const transform = computed?.transform || element.style.transform;

  if (transform && transform !== 'none') return true;

  const perspective = computed?.perspective || element.style.perspective;

  if (perspective && perspective !== 'none') return true;

  const filter = computed?.filter || element.style.filter;

  if (filter && filter !== 'none') return true;

  const backdropFilter =
    computed?.backdropFilter || element.style.backdropFilter;

  if (backdropFilter && backdropFilter !== 'none') return true;

  const contain = computed?.contain || element.style.contain;

  if (contain && FIXED_CONTAIN_RE.test(contain)) return true;

  const willChange = computed?.willChange || element.style.willChange;

  return Boolean(willChange && FIXED_WILL_CHANGE_RE.test(willChange));
};

const isOverflowClipped = (element: HTMLElement): boolean => {
  const computed =
    element.ownerDocument.defaultView?.getComputedStyle?.(element);
  const overflow = computed?.overflow || element.style.overflow;
  const overflowX = computed?.overflowX || element.style.overflowX;
  const overflowY = computed?.overflowY || element.style.overflowY;

  return (
    (Boolean(overflow) && OVERFLOW_CLIP_RE.test(overflow)) ||
    (Boolean(overflowX) && OVERFLOW_CLIP_RE.test(overflowX)) ||
    (Boolean(overflowY) && OVERFLOW_CLIP_RE.test(overflowY))
  );
};

const findOutermostFixedTrap = (
  element: HTMLElement | null
): HTMLElement | null => {
  if (!element) return null;

  const doc = element.ownerDocument;
  let trap: HTMLElement | null = null;

  for (
    let parent = element.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    if (isFixedContainingBlock(parent)) {
      trap = parent;
    }
  }

  return trap;
};

const resolvePortalTarget = (
  element: HTMLElement
): Element | DocumentFragment | null => {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  const root = element.getRootNode();

  if (view && root instanceof view.ShadowRoot) {
    return root;
  }

  return doc.body ?? null;
};

const measureFindOverlayRect = (trap: HTMLElement): FindOverlayRect | null => {
  const doc = trap.ownerDocument;
  const view = doc.defaultView;
  const viewportWidth =
    doc.documentElement.clientWidth || view?.innerWidth || 0;
  const viewportHeight =
    doc.documentElement.clientHeight || view?.innerHeight || 0;

  if (viewportWidth <= 0 || viewportHeight <= 0) return null;

  const trapRect = trap.getBoundingClientRect();

  if (trapRect.width <= 0 || trapRect.height <= 0) return null;

  let clipLeft = 0;
  let clipTop = 0;
  let clipRight = viewportWidth;
  let clipBottom = viewportHeight;

  for (
    let parent = trap.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    if (!isOverflowClipped(parent)) continue;

    const rect = parent.getBoundingClientRect();
    clipLeft = Math.max(clipLeft, rect.left);
    clipTop = Math.max(clipTop, rect.top);
    clipRight = Math.min(clipRight, rect.right);
    clipBottom = Math.min(clipBottom, rect.bottom);
  }

  const left = Math.max(clipLeft, trapRect.left);
  const right = Math.min(clipRight, trapRect.right);
  const top = Math.max(clipTop, trapRect.top);
  const bottom = Math.min(clipBottom, trapRect.bottom);

  if (right - left <= 0 || bottom - top <= 0) return null;

  return {
    height: bottom - top,
    left,
    top,
    width: right - left,
  };
};

const isSameOverlayRect = (
  a: FindOverlayRect | null,
  b: FindOverlayRect | null
): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height);

const useFindPortalOverlay = (
  editable: HTMLElement | null,
  enabled: boolean
): FindPortalState | null => {
  const [portalState, setPortalState] = React.useState<FindPortalState | null>(
    null
  );

  React.useLayoutEffect(() => {
    const element = editable;

    if (!element || !enabled) {
      return undefined;
    }

    const activeElement = element;
    const doc = activeElement.ownerDocument;
    const view = doc.defaultView;
    let listening = false;
    let stopResize: (() => void) | null = null;
    let observedTrap: HTMLElement | null = null;

    const detachViewportListeners = () => {
      if (!listening || !view) return;
      listening = false;
      view.removeEventListener('resize', sync);
      view.removeEventListener('scroll', sync, true);
    };

    const disconnectResize = () => {
      stopResize?.();
      stopResize = null;
      observedTrap = null;
    };

    const attachResize = (trap: HTMLElement) => {
      if (observedTrap === trap) return;
      disconnectResize();
      observedTrap = trap;

      const targets: Element[] = [activeElement, trap];

      for (
        let parent = trap.parentElement;
        parent && parent !== doc.body && parent !== doc.documentElement;
        parent = parent.parentElement
      ) {
        if (isOverflowClipped(parent)) {
          targets.push(parent);
        }
      }

      stopResize = observeResize(targets, sync);
    };

    function sync() {
      const trap = findOutermostFixedTrap(activeElement);
      const target = trap ? resolvePortalTarget(activeElement) : null;

      if (!trap || !target) {
        detachViewportListeners();
        disconnectResize();
        setPortalState((current) => (current === null ? current : null));

        return;
      }

      if (!listening && view) {
        listening = true;
        view.addEventListener('resize', sync);
        view.addEventListener('scroll', sync, { capture: true, passive: true });
      }
      attachResize(trap);

      const rect = measureFindOverlayRect(trap);
      const trapRect = trap.getBoundingClientRect();
      const rawScaleY =
        trap.offsetHeight > 0 && trapRect.height > 0
          ? trapRect.height / trap.offsetHeight
          : 1;
      const scaleY = Number.isFinite(rawScaleY)
        ? Math.max(0.1, Math.round(rawScaleY * 10_000) / 10_000)
        : 1;

      setPortalState((current) =>
        current &&
        current.target === target &&
        current.scaleY === scaleY &&
        isSameOverlayRect(current.rect, rect)
          ? current
          : { rect, scaleY, target }
      );
    }

    sync();

    // Ancestor transforms (such as zoom wrappers) trap `position: fixed` and scale descendants without resizing `element`.
    const mutationObserver =
      typeof MutationObserver === 'function'
        ? new MutationObserver(sync)
        : null;

    if (mutationObserver) {
      for (
        let parent = element.parentElement;
        parent && parent !== doc.body && parent !== doc.documentElement;
        parent = parent.parentElement
      ) {
        mutationObserver.observe(parent, {
          attributeFilter: ['class', 'style'],
          attributes: true,
        });
      }
    }

    return () => {
      mutationObserver?.disconnect();
      disconnectResize();
      detachViewportListeners();
    };
  }, [editable, enabled]);

  return enabled ? portalState : null;
};

function FindRoot({ children, mounted }: SlotProps) {
  const editor = useEditor();
  const scope = useScope();
  const findPresentation = React.useContext(FindPresentationContext);
  const barScope: ViewScope =
    findPresentation && findPresentation.scope.editor === editor
      ? findPresentation.scope
      : scope;
  const presentationEditables = findPresentation?.editables ?? null;
  const id = React.useId();
  const localEditableRef = React.useRef<HTMLDivElement | null>(null);
  const editableRef = localEditableRef;
  const externalEditable =
    typeof HTMLDivElement !== 'undefined' &&
    mounted?.host instanceof HTMLDivElement
      ? mounted.host
      : null;
  const [state, setState] = React.useState<FindBarState | null>(null);
  const originRef = React.useRef<{ element: Element; view: Editor } | null>(
    null
  );
  const closedScrollCleanupRef = React.useRef<(() => void) | undefined>(
    undefined
  );
  const request = useBarViewStore(barScope, (current) =>
    current.request?.root === id ? current.request : null
  );
  const activeOpenRoot = useBarViewStore(barScope, (current) => current.open);
  const hasToolbarOpener = useBarViewStore(
    barScope,
    (current) => current.toolbarOpeners > 0
  );
  const [portaledBarHeight, setPortaledBarHeight] = React.useState(84);
  const [wrapperEl, setWrapperEl] = React.useState<HTMLDivElement | null>(null);
  const [inlineHost, setInlineHost] = React.useState<HTMLDivElement | null>(
    null
  );
  const [editableElement, setEditableElement] =
    React.useState<HTMLElement | null>(null);
  const [hasInlineSurface, setHasInlineSurface] = React.useState(true);
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  const hasParentFindRoot = React.useContext(FindRootActiveContext);
  const isNestedContentRoot = Boolean(
    hasParentFindRoot || editableElement?.hasAttribute('data-editor-owner-root')
  );
  const openState =
    !isNestedContentRoot && activeOpenRoot === id ? state : null;
  const isOpen = openState !== null;
  const showFindButton =
    !isNestedContentRoot && !openState && !hasToolbarOpener;
  const portalOverlay = useFindPortalOverlay(
    editableElement,
    isOpen || showFindButton
  );

  const attachSurface = React.useCallback(
    (node: HTMLDivElement) => {
      const editable =
        node.querySelector<HTMLDivElement>('[data-editor="true"]') ??
        externalEditable ??
        null;
      localEditableRef.current = editable;
      if (editable) {
        setEditableElement((current) =>
          current === editable ? current : editable
        );
      }
      if (!hostRef.current) {
        const container =
          (editable
            ? (editable.closest<HTMLElement>(
                '[data-editor-container="true"], [data-slot="editor-container"]'
              ) ?? editable.parentElement)
            : null) ??
          node.querySelector<HTMLElement>(
            '[data-editor-container="true"], [data-slot="editor-container"]'
          );
        if (container && container !== node && node.contains(container)) {
          const host = container.ownerDocument.createElement('div');
          host.className = 'contents';
          host.setAttribute('data-slot', 'find-inline-host');
          container.prepend(host);
          hostRef.current = host;
          setInlineHost(host);
          setHasInlineSurface(true);
        } else if (editable) {
          setHasInlineSurface(true);
        }
      }
      return Boolean(
        editable && (hostRef.current || editable.parentElement === node)
      );
    },
    [externalEditable]
  );

  const wrapperRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      hostRef.current?.remove();
      hostRef.current = null;
      setWrapperEl(node);
      if (!node) {
        setInlineHost(null);
        setEditableElement(null);
        setHasInlineSurface(false);
        return;
      }
      if (!attachSurface(node) && !hostRef.current) {
        setInlineHost(null);
        setHasInlineSurface(false);
      }
    },
    [attachSurface]
  );

  const isSurfaceAttached = Boolean(
    wrapperEl &&
    editableElement &&
    (inlineHost || editableElement.parentElement === wrapperEl)
  );

  React.useLayoutEffect(() => {
    if (!wrapperEl || isSurfaceAttached) return undefined;
    const observer = new MutationObserver(() => {
      if (attachSurface(wrapperEl)) {
        observer.disconnect();
      }
    });
    observer.observe(wrapperEl, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, [attachSurface, isSurfaceAttached, wrapperEl]);

  const resolveOrigin = React.useCallback(
    (target: Node | null): { element: Element; view: Editor } | null => {
      const element = editableRef.current;

      if (
        !element ||
        !target ||
        !containsShadowAware(element, target) ||
        isIgnoredKeyTarget(target, element)
      ) {
        return null;
      }

      const rootElement = closestEditorRoot(target);

      if (!rootElement) return null;
      if (rootElement === element) return { element, view: editor };

      const rootName = rootElement.getAttribute('data-editor-root');

      if (!rootName || rootName === 'main') return null;

      return { element: rootElement, view: editor };
    },
    [editableRef, editor]
  );

  const openFromOrigin = React.useCallback(
    (
      origin: { element: Element; view: Editor } | null,
      {
        focus = true,
        preserveCase,
        query,
        replace = false,
        replacement,
      }: FindOpenOptions
    ) => {
      originRef.current = origin;
      touchPresentation(barScope);
      const wasOpenHere =
        getPluginViewStore(barScope, FindBarPlugin).get('open') === id;
      if (!wasOpenHere) {
        getPluginViewStore(barScope, FindBarPlugin).set({ open: id });
      }
      if (preserveCase !== undefined) {
        getPluginViewStore(barScope, FindBarPlugin).set({ preserveCase });
      }
      if (replacement !== undefined) {
        getPluginViewStore(barScope, FindBarPlugin).set({ replacement });
      }
      const findQuery = getFindStore(editor).get('query');
      const allowReplace =
        replace && !isViewNonWritable(origin?.view ?? editor);

      setState((current) => {
        const activeCurrent = wasOpenHere ? current : null;
        const draft =
          query === undefined ? (activeCurrent?.draft ?? null) : { query };
        const inputQuery = draft?.query ?? findQuery;

        return {
          draft,
          focus: focus
            ? { field: allowReplace && inputQuery !== '' ? 'replace' : 'find' }
            : null,
          replace: allowReplace || (activeCurrent?.replace ?? false),
        };
      });
    },
    [barScope, editor, id]
  );

  const openFromActive = React.useCallback(
    (options?: FindOpenOptions, seedSelection = true) => {
      const origin = resolveOrigin(
        getDeepActiveElement(editableRef.current?.ownerDocument)
      );
      const view = origin?.view ?? editor;

      openFromOrigin(origin, {
        ...options,
        query:
          options?.query ?? (seedSelection ? getSelectedText(view) : undefined),
        replace: Boolean(options?.replace) && !isViewNonWritable(view),
      });
    },
    [editableRef, editor, openFromOrigin, resolveOrigin]
  );

  const commands = React.useMemo(
    () => ({
      close: () => {
        if (getPluginViewStore(barScope, FindBarPlugin).get('open') !== id) {
          setState(null);

          return;
        }
        const activeMatch = getFindStore(editor).get('activeMatch');
        const { caseSensitive, regexp, wholeWord } = getFindStore(editor).get();
        const origin = originRef.current;
        originRef.current = null;
        getPluginViewStore(barScope, FindBarPlugin).set({ open: null });
        setState(null);

        let focusElement: HTMLElement | null =
          origin &&
          origin.element.isConnected &&
          origin.element instanceof HTMLElement
            ? origin.element
            : null;
        let focusTarget =
          origin &&
          origin.element.isConnected &&
          getEditableElement(origin.view) === origin.element
            ? origin.view
            : editor;

        let matchView: Editor | null = null;
        if (activeMatch) {
          const matchRoot = ends(activeMatch.range).root;
          const targetRootAttr = matchRoot ?? 'main';
          const localRootAttr =
            editableRef.current?.getAttribute('data-editor-root') ?? 'main';
          if (targetRootAttr === localRootAttr) {
            matchView = getEditableElement(editor) ? editor : null;
            focusElement = editableRef.current?.isConnected
              ? editableRef.current
              : null;
          } else {
            const pres = getMountedPresentations(barScope)?.get(
              getPluginViewStore(barScope, FindBarPlugin).get('presentationId')
            );
            const presEditables = pres?.editables;
            let rootDom: HTMLElement | null =
              editableRef.current?.querySelector<HTMLElement>(
                `[data-editor-root="${targetRootAttr.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`
              ) ?? null;
            if (!rootDom && presentationEditables) {
              for (const el of presentationEditables.values()) {
                if (
                  el.isConnected &&
                  el.getAttribute('data-editor-root') === targetRootAttr
                ) {
                  rootDom = el;
                  break;
                }
              }
            }
            if (!rootDom && presEditables) {
              for (const el of presEditables.values()) {
                if (
                  el.isConnected &&
                  el.getAttribute('data-editor-root') === targetRootAttr
                ) {
                  rootDom = el;
                  break;
                }
              }
            }
            if (rootDom) {
              matchView = editor;
              focusElement = rootDom;
            }
          }

          if (matchView) {
            focusTarget = matchView;
          }
        }

        const resolvedFocusElement =
          focusElement ??
          (focusTarget === editor && editableRef.current?.isConnected
            ? editableRef.current
            : null);
        if (resolvedFocusElement) {
          resolvedFocusElement.focus();
        } else if (getEditableElement(focusTarget)) {
          focusEditor(focusTarget);
        }
        // Focusing a sibling editable can restore its previous native selection.
        const targetReadOnly =
          resolvedFocusElement?.getAttribute('aria-readonly') === 'true' ||
          resolvedFocusElement?.getAttribute('contenteditable') === 'false';
        if (matchView && !isViewNonWritable(matchView) && !targetReadOnly) {
          findSelect(matchView);
        }
        findSearch(editor, '', { caseSensitive, regexp, wholeWord });
      },
      open: (options?: string | FindOpenOptions) => {
        const active = getDeepActiveElement(editableRef.current?.ownerDocument);

        openFromOrigin(
          resolveOrigin(active),
          typeof options === 'string' ? { query: options } : (options ?? {})
        );
      },
    }),
    [
      barScope,
      editableRef,
      editor,
      id,
      openFromOrigin,
      presentationEditables,
      resolveOrigin,
    ]
  );

  React.useEffect(() => {
    if (isNestedContentRoot) return undefined;
    const presentationId = getPluginViewStore(barScope, FindBarPlugin).get(
      'presentationId'
    );
    const documentKey = getPluginStore(editor, FindBarPlugin).get(
      'documentKey'
    );
    let presentations = MOUNTED_PRESENTATIONS.get(documentKey);
    if (!presentations) {
      presentations = new Map();
      MOUNTED_PRESENTATIONS.set(documentKey, presentations);
    }
    let presentation = presentations.get(presentationId);
    if (!presentation) {
      presentation = {
        barScope,
        editables: new Map(),
        lastActive: 0,
        views: new Map(),
      };
      presentations.set(presentationId, presentation);
    }
    const { editables, views } = presentation;
    views.set(editor, (views.get(editor) ?? 0) + 1);
    if (editableElement) {
      editables.set(id, editableElement);
      presentationEditables?.set(id, editableElement);
    }
    touchPresentation(barScope);

    getPluginViewStore(barScope, FindBarPlugin).set((current) => ({
      roots: current.roots.includes(id)
        ? current.roots
        : [...current.roots, id],
    }));

    return () => {
      closedScrollCleanupRef.current?.();
      closedScrollCleanupRef.current = undefined;
      editables.delete(id);
      presentationEditables?.delete(id);
      const nextCount = (views.get(editor) ?? 1) - 1;
      if (nextCount <= 0) views.delete(editor);
      else views.set(editor, nextCount);
      if (views.size === 0) presentations.delete(presentationId);
      getPluginViewStore(barScope, FindBarPlugin).set((current) => ({
        focused: current.focused === id ? null : current.focused,
        open: current.open === id ? null : current.open,
        request: current.request?.root === id ? null : current.request,
        roots: current.roots.filter((root) => root !== id),
      }));
    };
  }, [
    barScope,
    editableElement,
    editor,
    id,
    isNestedContentRoot,
    presentationEditables,
  ]);

  React.useEffect(() => {
    if (!request) return;

    getPluginViewStore(barScope, FindBarPlugin).set({ request: null });
    if (request.type === 'close') {
      commands.close();
    } else {
      openFromActive(request.options, request.seedSelection ?? true);
    }
  }, [barScope, commands, openFromActive, request]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      isNestedContentRoot ||
      event.isDefaultPrevented() ||
      event.nativeEvent.defaultPrevented ||
      isComposingKeyEvent(event.nativeEvent)
    ) {
      return;
    }

    if (isOpen && event.key === 'Escape') {
      const origin = resolveOrigin(getEventTarget(event));

      if (origin) {
        event.preventDefault();
        commands.close();
      }

      return;
    }

    const shortcut = getFindShortcut(event.nativeEvent);

    if (!shortcut) return;

    const origin = resolveOrigin(getEventTarget(event));

    if (!origin) return;
    if (shortcut === 'next' || shortcut === 'previous') {
      if (getFindStore(editor).get('query') === '') return;

      event.preventDefault();
      findMove(editor, shortcut === 'next' ? 1 : -1);
      if (isOpen) {
        getPluginViewStore(barScope, FindBarPlugin).set((current) => ({
          scrollToken: current.scrollToken + 1,
        }));
      } else {
        closedScrollCleanupRef.current?.();
        const activeMatch = getFindStore(editor).get('activeMatch');
        closedScrollCleanupRef.current = activeMatch
          ? scrollMatchIntoView({
              barScope,
              editable: editableRef.current,
              editor,
              range: activeMatch.range,
            })
          : undefined;
      }

      return;
    }
    if (shortcut === 'replace' && isViewNonWritable(origin.view)) return;

    event.preventDefault();
    openFromOrigin(origin, {
      query: getSelectedText(origin.view),
      replace: shortcut === 'replace',
    });
  };

  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (
      isNestedContentRoot ||
      !isOpen ||
      event.button !== 0 ||
      event.detail > 1
    ) {
      return;
    }
    if (getFindStore(editor).get('count') === 0) return;

    const target = getEventTarget(event);
    const origin = resolveOrigin(target);

    if (
      !origin ||
      target?.ownerDocument?.getSelection()?.isCollapsed === false
    ) {
      return;
    }

    const hitPoint = mountedOf(origin.view)?.view.hit(
      event.clientX,
      event.clientY
    );
    const range = rangeOf(selectionOf(origin.view));
    let targetPoint: Point | null = hitPoint ?? null;

    if (!targetPoint && range && isCollapsed(range)) {
      targetPoint = range.anchor;
    }
    if (!targetPoint) return;

    const hit = findMatchAt(editor, targetPoint);

    if (hit) findSetActiveIndex(editor, hit.index);
  };

  const portaledOverlay =
    portalOverlay?.rect &&
    createPortal(
      <div
        className="pointer-events-none fixed z-30 print:hidden"
        data-slot="find-overlay"
        style={{
          height: portalOverlay.rect.height,
          left: portalOverlay.rect.left,
          top: portalOverlay.rect.top,
          width: portalOverlay.rect.width,
        }}
      >
        {openState && (
          <FindBar
            editableRef={editableRef}
            isPortaled
            onHeightChange={setPortaledBarHeight}
            setState={setState}
            state={openState}
          />
        )}
        {showFindButton && (
          <FindButton isPortaled onOpen={() => openFromActive()} />
        )}
      </div>,
      portalOverlay.target
    );

  const inlineChrome =
    !portalOverlay && (openState || (showFindButton && hasInlineSurface)) ? (
      <>
        {openState && (
          <FindBar
            editableRef={editableRef}
            setState={setState}
            state={openState}
          />
        )}
        {showFindButton && hasInlineSurface && (
          <FindButton onOpen={() => openFromActive()} />
        )}
      </>
    ) : null;

  return (
    <FindContext.Provider value={commands}>
      <FindRootActiveContext.Provider value={true}>
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Catches find shortcuts and match clicks bubbling from the mounted Editable and its nested content roots, which own the textbox role. */}
        <div
          ref={wrapperRef}
          className="contents"
          onClick={onClick}
          onFocus={() => {
            if (isNestedContentRoot) return;
            touchPresentation(barScope);
            if (
              getPluginViewStore(barScope, FindBarPlugin).get('focused') !== id
            ) {
              getPluginViewStore(barScope, FindBarPlugin).set({ focused: id });
            }
          }}
          onKeyDown={onKeyDown}
        >
          {inlineChrome &&
            (inlineHost
              ? createPortal(inlineChrome, inlineHost)
              : inlineChrome)}
          {portalOverlay?.rect && openState && (
            <div
              aria-hidden="true"
              className="sm:hidden print:hidden"
              data-slot="find-bar-spacer"
              style={{
                height: Math.ceil(
                  (portaledBarHeight + 12) / portalOverlay.scaleY
                ),
              }}
            />
          )}
          {children}
          {portalOverlay ? portaledOverlay : null}
        </div>
      </FindRootActiveContext.Provider>
    </FindContext.Provider>
  );
}

function FindButton({
  isPortaled = false,
  onOpen,
}: {
  isPortaled?: boolean;
  onOpen: () => void;
}) {
  const button = (
    <div
      className={cn(
        isPortaled
          ? 'pointer-events-auto absolute end-2 top-2 print:hidden'
          : 'pointer-events-auto'
      )}
      data-slot="find-button"
    >
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label="Find"
              className="extend-touch-target size-10 bg-background/95 shadow-xs md:size-8 pointer-coarse:size-10"
              onClick={onOpen}
              onMouseDown={(event) => event.preventDefault()}
              size="icon-sm"
              variant="outline"
            >
              <Search aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Find</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );

  if (isPortaled) return button;

  return (
    <div
      className="pointer-events-none sticky top-2 z-[60] flex h-0 justify-end overflow-visible pe-2 print:hidden"
      data-slot="find-button-anchor"
    >
      {button}
    </div>
  );
}

/** Opens or closes Find for the presentation's last-focused Editable. */
export function FindToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();

  if (!hasPlugin(editor, FindBarPlugin)) return null;

  return <MountedFindToolbarButton {...props} />;
}

function MountedFindToolbarButton({
  children,
  ...props
}: React.ComponentProps<typeof ToolbarButton>) {
  const { scope: barScope } = useFindPresentation();
  const open = useBarViewStore(barScope, (state) => state.open !== null);

  React.useEffect(() => {
    getPluginViewStore(barScope, FindBarPlugin).set((state) => ({
      toolbarOpeners: state.toolbarOpeners + 1,
    }));

    return () => {
      getPluginViewStore(barScope, FindBarPlugin).set((state) => ({
        toolbarOpeners: Math.max(0, state.toolbarOpeners - 1),
      }));
    };
  }, [barScope]);

  const buttonProps = { 'aria-label': 'Find', tooltip: 'Find', ...props };
  const shortcutProps = useShortcutProps(buttonProps, FIND_HOTKEY);

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      pressed={open}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented) return;

        if (open) closeFind(barScope);
        else openFind(barScope);
      }}
    >
      {children ?? <Search />}
    </ToolbarButton>
  );
}

const OPTION_TOGGLES = [
  { glyph: 'Aa', key: 'caseSensitive', label: 'Match case' },
  { glyph: 'Ab', key: 'wholeWord', label: 'Match whole word' },
  { glyph: '.*', key: 'regexp', label: 'Use regular expression' },
] as const;

const OPTION_TOGGLE_CLASS =
  'extend-touch-target text-muted-foreground aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-accent-foreground aria-pressed:ring-1 aria-pressed:ring-border';

// Captured text is inserted as matched, so Preserve case has nothing to do.
const hasDynamicCaptureReference = (template: string) => {
  for (let index = 0; index < template.length - 1; index += 1) {
    if (template[index] !== '$') continue;

    const next = template[index + 1];

    if (next === '$') {
      index += 1;
    } else if (
      next === '&' ||
      (next >= '1' && next <= '9') ||
      (next === '0' &&
        index + 2 < template.length &&
        template[index + 2] >= '1' &&
        template[index + 2] <= '9') ||
      (next === '<' && template.includes('>', index + 2))
    ) {
      return true;
    }
  }

  return false;
};

function FindBar({
  editableRef,
  isPortaled = false,
  onHeightChange,
  setState,
  state,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
  isPortaled?: boolean;
  onHeightChange?: (height: number) => void;
  setState: React.Dispatch<React.SetStateAction<FindBarState | null>>;
  state: FindBarState;
}) {
  const editor = useEditor();
  const scope = useScope();
  const presentation = React.useContext(FindPresentationContext);
  const barScope: ViewScope =
    presentation && presentation.scope.editor === editor
      ? presentation.scope
      : scope;
  const authored = useAuthoredView();
  const isPreview =
    authored !== null &&
    (authored.mode === 'accepted' || authored.mode === 'original');
  const readOnly = useEditorReadOnly() || isPreview;
  const findStore = getFindStore(editor);
  const { close } = useFind();
  const query = usePluginStore(TypedFindPlugin, 'query');
  const count = usePluginStore(TypedFindPlugin, 'count');
  const activeIndex = usePluginStore(TypedFindPlugin, 'activeIndex');
  const error = usePluginStore(TypedFindPlugin, 'error');
  const activeMatch = usePluginStore(TypedFindPlugin, 'activeMatch');
  const caseSensitive = usePluginStore(TypedFindPlugin, 'caseSensitive');
  const wholeWord = usePluginStore(TypedFindPlugin, 'wholeWord');
  const regexp = usePluginStore(TypedFindPlugin, 'regexp');
  const options = React.useMemo<FindOptions>(
    () => ({ caseSensitive, regexp, wholeWord }),
    [caseSensitive, regexp, wholeWord]
  );
  const scrollToken = useBarViewStore(
    barScope,
    (current) => current.scrollToken
  );
  const replacement = useBarViewStore(
    barScope,
    (current) => current.replacement
  );
  const preserveCase = useBarViewStore(
    barScope,
    (current) => current.preserveCase
  );
  const { draft, focus } = state;
  const deferredDraft = React.useDeferredValue(draft);
  const [focused, setFocused] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const barRef = React.useRef<HTMLDivElement>(null);
  const findInputRef = React.useRef<HTMLInputElement>(null);
  const replaceInputRef = React.useRef<HTMLInputElement>(null);
  const lastScrollTokenRef = React.useRef(scrollToken);
  const inputQuery = draft?.query ?? query;
  const showReplace = state.replace && !readOnly;
  const canNavigate =
    !error && inputQuery !== '' && (inputQuery !== query || count > 0);
  const canReplace = canNavigate;
  const capturesOverrideCase =
    regexp && hasDynamicCaptureReference(replacement);
  const replaceOptions = {
    expandCaptures: regexp,
    preserveCase: preserveCase && !capturesOverrideCase,
  };

  const requestScroll = () => {
    getPluginViewStore(barScope, FindBarPlugin).set((current) => ({
      scrollToken: current.scrollToken + 1,
    }));
  };

  React.useEffect(() => {
    if (!focus) return;

    const input =
      focus.field === 'replace' && replaceInputRef.current
        ? replaceInputRef.current
        : findInputRef.current;

    input?.focus();
    input?.select();
  }, [focus]);

  React.useLayoutEffect(() => {
    if (!isPortaled || !onHeightChange) return undefined;

    const bar = barRef.current;

    if (!bar) return undefined;

    const syncHeight = () => {
      const next = Math.ceil(bar.offsetHeight);

      if (next > 0) onHeightChange(next);
    };

    syncHeight();

    return observeResize(bar, syncHeight);
  }, [isPortaled, onHeightChange, showReplace]);

  React.useEffect(() => {
    if (!deferredDraft || deferredDraft !== draft) return;

    const findState = findStore.get();
    findSearch(editor, deferredDraft.query, {
      caseSensitive: findState.caseSensitive,
      regexp: findState.regexp,
      wholeWord: findState.wholeWord,
    });
    setState((current) =>
      current?.draft === deferredDraft ? { ...current, draft: null } : current
    );
  }, [deferredDraft, draft, editor, findStore, setState]);

  React.useEffect(() => {
    const requestedScroll = scrollToken !== lastScrollTokenRef.current;
    lastScrollTokenRef.current = scrollToken;

    if (!activeMatch || (!focused && !requestedScroll)) return undefined;

    return scrollMatchIntoView({
      barScope,
      editable: editableRef.current,
      editor,
      range: activeMatch.range,
      scrollMarginTop: (barRef.current?.offsetHeight || 56) + 12,
    });
  }, [
    activeMatch,
    barScope,
    editableRef,
    editor,
    focused,
    scrollToken,
    showReplace,
  ]);

  // Applies a typed query that the deferred search has not run yet.
  const flush = (nextOptions?: FindOptions) => {
    if (!draft && !nextOptions) return;

    const resolvedOptions = nextOptions ?? options;
    findSearch(editor, inputQuery, resolvedOptions);
    setState((current) => current && { ...current, draft: null });
    if (nextOptions) {
      setStatus('');
      requestScroll();
    }
  };

  const move = (delta: -1 | 1) => {
    flush();
    setStatus('');
    findMove(editor, delta);
    requestScroll();
  };

  const replaceCurrent = () => {
    flush();
    const beforeIndex = findStore.get('activeIndex');
    const hadMatch = findStore.get('activeMatch') !== null;
    const replaced = findReplace(editor, replacement, replaceOptions);
    setStatus(!replaced && hadMatch ? 'Skipped (locked or unchanged)' : '');
    if (replaced || findStore.get('activeIndex') !== beforeIndex) {
      requestScroll();
    }
    if (findStore.get('count') === 0) replaceInputRef.current?.focus();
  };

  const replaceAll = () => {
    flush();
    const beforeCount = findStore.get('count');
    const replaced = findReplaceAll(editor, replacement, replaceOptions) ?? 0;
    let nextStatus = '';
    if (replaced < beforeCount) {
      nextStatus =
        replaced > 0
          ? `Replaced ${replaced}, skipped ${beforeCount - replaced}`
          : 'No matches replaced';
    }
    setStatus(nextStatus);
    if (findStore.get('count') === 0) replaceInputRef.current?.focus();
  };

  const countLabel = error
    ? error.message
    : count > 0
      ? `${activeIndex + 1} of ${count}`
      : inputQuery !== '' && query === inputQuery
        ? 'No results'
        : '';

  return (
    <div
      className={cn(
        isPortaled
          ? 'pointer-events-none pt-2'
          : 'sticky top-0 z-[60] shrink-0 sm:top-2 sm:h-0 sm:overflow-visible',
        'print:hidden'
      )}
      data-slot="find-bar-anchor"
    >
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Find shortcuts work from every control inside the bar. */}
      <div
        ref={barRef}
        aria-busy={inputQuery !== query}
        aria-label="Find in document"
        className={cn(
          'pointer-events-auto ms-auto me-2 grid w-[min(30rem,calc(100%-1rem))] items-center gap-1 rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-lg',
          readOnly
            ? 'grid-cols-[minmax(0,1fr)_auto]'
            : 'grid-cols-[auto_minmax(0,1fr)_auto]',
          !isPortaled && 'mt-2 sm:mt-0'
        )}
        data-slot="find-bar"
        data-state={showReplace ? 'replace' : 'find'}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setFocused(false);
          }
        }}
        onFocusCapture={() => setFocused(true)}
        onKeyDown={(event) => {
          if (isComposingKeyEvent(event.nativeEvent)) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            close();

            return;
          }

          const shortcut = getFindShortcut(event.nativeEvent);

          if (!shortcut || (shortcut === 'replace' && readOnly)) return;

          event.preventDefault();
          if (shortcut === 'next') move(1);
          else if (shortcut === 'previous') move(-1);
          else {
            setState(
              (current) =>
                current && {
                  ...current,
                  focus: {
                    field:
                      shortcut === 'replace' && inputQuery !== ''
                        ? 'replace'
                        : 'find',
                  },
                  replace: current.replace || shortcut === 'replace',
                }
            );
          }
        }}
        role="search"
      >
        <TooltipProvider>
          <div
            className="col-span-full grid grid-cols-subgrid items-center"
            data-slot="find-bar-row"
          >
            {!readOnly && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-expanded={showReplace}
                    aria-label="Toggle replace"
                    className="extend-touch-target h-8 w-7 shrink-0 text-muted-foreground sm:w-8 pointer-coarse:h-9"
                    onClick={() =>
                      setState(
                        (current) =>
                          current && {
                            ...current,
                            focus: {
                              field: current.replace ? 'find' : 'replace',
                            },
                            replace: !current.replace,
                          }
                      )
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <ChevronRight
                      aria-hidden
                      className="transition-transform data-[state=open]:rotate-90 rtl:rotate-180"
                      data-state={showReplace ? 'open' : 'closed'}
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Toggle replace</TooltipContent>
              </Tooltip>
            )}
            <InputGroup className="h-8 min-w-0 pointer-coarse:h-9">
              <InputGroupAddon className="py-0 pl-2 sm:pl-3">
                <Search aria-hidden data-icon="inline-start" />
              </InputGroupAddon>
              <InputGroupInput
                ref={findInputRef}
                aria-invalid={Boolean(error)}
                aria-label="Find text"
                className="h-6 min-w-0 px-1 py-0 sm:px-2 pointer-coarse:h-8 pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                onChange={(event) => {
                  const { value } = event.target;

                  setStatus('');
                  setState(
                    (current) =>
                      current && { ...current, draft: { query: value } }
                  );
                }}
                onKeyDown={(event) => {
                  if (
                    event.key !== 'Enter' ||
                    isComposingKeyEvent(event.nativeEvent)
                  ) {
                    return;
                  }

                  event.preventDefault();
                  move(event.shiftKey ? -1 : 1);
                }}
                placeholder="Find"
                type="search"
                value={inputQuery}
              />
              <InputGroupAddon
                align="inline-end"
                className="gap-0 py-0 pr-1.5 sm:gap-0.5 sm:pr-3"
              >
                {OPTION_TOGGLES.map(({ glyph, key, label }) => (
                  <Tooltip key={key}>
                    <TooltipTrigger asChild>
                      <InputGroupButton
                        aria-label={label}
                        aria-pressed={Boolean(options[key])}
                        className={OPTION_TOGGLE_CLASS}
                        onClick={() =>
                          flush({ ...options, [key]: !options[key] })
                        }
                        onMouseDown={(event) => event.preventDefault()}
                        size="icon-xs"
                      >
                        <span
                          aria-hidden
                          className="font-mono text-[11px] leading-none font-medium"
                        >
                          {glyph}
                        </span>
                      </InputGroupButton>
                    </TooltipTrigger>
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>
                ))}
              </InputGroupAddon>
            </InputGroup>
            <div className="flex shrink-0 items-center justify-end gap-0.5 sm:gap-1">
              <span
                aria-live="polite"
                className={cn(
                  'shrink-0 text-center text-xs whitespace-nowrap text-muted-foreground tabular-nums data-[error=true]:max-w-20 data-[error=true]:truncate data-[error=true]:text-destructive sm:data-[error=true]:max-w-28',
                  countLabel ? 'min-w-10 px-1 sm:min-w-14' : 'sr-only'
                )}
                data-error={Boolean(error)}
                data-slot="find-count"
              >
                {countLabel}
              </span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label="Previous match"
                    className="extend-touch-target h-8 w-7 sm:w-8 pointer-coarse:h-9"
                    disabled={!canNavigate}
                    onClick={() => move(-1)}
                    onMouseDown={(event) => event.preventDefault()}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <ChevronUp aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Previous match</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label="Next match"
                    className="extend-touch-target h-8 w-7 sm:w-8 pointer-coarse:h-9"
                    disabled={!canNavigate}
                    onClick={() => move(1)}
                    onMouseDown={(event) => event.preventDefault()}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <ChevronDown aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Next match</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label="Close find"
                    className="extend-touch-target h-8 w-7 sm:w-8 pointer-coarse:h-9"
                    onClick={close}
                    onMouseDown={(event) => event.preventDefault()}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <X aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Close find</TooltipContent>
              </Tooltip>
            </div>
          </div>
          {showReplace && (
            <div
              className="col-span-full grid grid-cols-subgrid items-center"
              data-slot="find-replace-row"
            >
              <InputGroup className="col-start-2 h-8 min-w-0 pointer-coarse:h-9">
                <InputGroupInput
                  ref={replaceInputRef}
                  aria-label="Replace text"
                  className="ms-1 h-6 px-2 py-0 pointer-coarse:h-8 pointer-coarse:text-base"
                  onChange={(event) => {
                    setStatus('');
                    getPluginViewStore(barScope, FindBarPlugin).set({
                      replacement: event.target.value,
                    });
                  }}
                  onKeyDown={(event) => {
                    if (isComposingKeyEvent(event.nativeEvent)) return;
                    if (isHotkey('mod+enter', event.nativeEvent)) {
                      event.preventDefault();
                      if (canReplace) replaceAll();

                      return;
                    }
                    if (isHotkey('enter', event.nativeEvent)) {
                      event.preventDefault();
                      if (canReplace) replaceCurrent();
                    }
                  }}
                  placeholder="Replace"
                  value={replacement}
                />
                <InputGroupAddon
                  align="inline-end"
                  className="mr-[-0.45rem] gap-0.5 py-0"
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      {/* Disabled buttons swallow hover, so the wrapper keeps the tooltip reachable. */}
                      <span className="inline-flex">
                        <InputGroupButton
                          aria-label="Preserve case"
                          aria-pressed={preserveCase}
                          className={OPTION_TOGGLE_CLASS}
                          disabled={capturesOverrideCase}
                          onClick={() => {
                            setStatus('');
                            getPluginViewStore(barScope, FindBarPlugin).set({
                              preserveCase: !preserveCase,
                            });
                          }}
                          onMouseDown={(event) => event.preventDefault()}
                          size="icon-xs"
                        >
                          <span
                            aria-hidden
                            className="font-mono text-[11px] leading-none font-medium"
                          >
                            AB
                          </span>
                        </InputGroupButton>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {capturesOverrideCase
                        ? 'Preserve case (disabled with regex captures)'
                        : 'Preserve case'}
                    </TooltipContent>
                  </Tooltip>
                </InputGroupAddon>
              </InputGroup>
              <div className="flex shrink-0 items-center justify-end gap-1">
                <Button
                  className="extend-touch-target h-8 shrink-0 px-2 text-xs sm:px-3 sm:text-sm pointer-coarse:h-9"
                  disabled={!canReplace}
                  onClick={replaceCurrent}
                  onMouseDown={(event) => event.preventDefault()}
                  size="sm"
                  variant="outline"
                >
                  Replace
                </Button>
                <Button
                  className="extend-touch-target h-8 shrink-0 px-2 text-xs sm:px-3 sm:text-sm pointer-coarse:h-9"
                  disabled={!canReplace}
                  onClick={replaceAll}
                  onMouseDown={(event) => event.preventDefault()}
                  size="sm"
                  variant="outline"
                >
                  Replace all
                </Button>
              </div>
            </div>
          )}
          {showReplace && status && (
            <p
              aria-live="polite"
              className="col-span-2 col-start-2 truncate px-1 text-xs text-muted-foreground"
              data-slot="find-status"
            >
              {status}
            </p>
          )}
        </TooltipProvider>
      </div>
    </div>
  );
}

function useFindPresentation() {
  const editor = useEditor();
  const scope = useScope();
  const inherited = React.useContext(FindPresentationContext);
  return React.useMemo(() => {
    if (inherited && inherited.scope.editor === editor) return inherited;
    return { editables: new Map<string, HTMLElement>(), editor, scope };
  }, [editor, inherited, scope]);
}

function FindRootContextProvider({ children }: SlotProps) {
  const presentation = useFindPresentation();
  const barScope = presentation.scope;
  const commands = React.useMemo<FindContextValue>(
    () => ({
      close: () => {
        closeFind(barScope);
      },
      open: (options) => {
        openFind(
          barScope,
          typeof options === 'string'
            ? { query: options, seedSelection: false }
            : { ...options, seedSelection: false }
        );
      },
    }),
    [barScope]
  );

  return (
    <FindPresentationContext.Provider value={presentation}>
      <FindContext.Provider value={commands}>{children}</FindContext.Provider>
    </FindPresentationContext.Provider>
  );
}

export const FindKit = [
  FindPlugin,
  slotView('wrapRoot', FindRootContextProvider),
  slotView('wrapRoot', FindRoot),
  FindBarPlugin,
] as const;
