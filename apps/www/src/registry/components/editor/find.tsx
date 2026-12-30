'use client';

import { cn } from 'cn';
import { ChevronDown, ChevronRight, ChevronUp, Search, X } from 'lucide-react';
import {
  decorationFacet,
  editOnlyFacet,
  findMatchAt,
  findMove,
  type FindOptions,
  FindPlugin,
  findReplace,
  findReplaceAll,
  findSearch,
  findSelect,
  findSetActiveIndex,
  focusEditor,
  fragmentGet,
  getEditableElement,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  lifecycleFacet,
  nodeText,
  pluginStoreFacet,
  type Point,
  provide,
  type Range,
  rangeIsCollapsed,
  rangeStart,
  resolveEventRange,
  revealEditorTarget,
  scrollEditorIntoView,
  selectionGet,
  selectionIsCollapsed,
  selectionRoot,
  slotFacet,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import {
  isComposingKeyEvent,
  isHotkey,
  usesAppleDOMHotkeys,
} from 'platejs/dom';
import {
  type Editor,
  type EditorRootAreas,
  type WrapRootProps,
  definePlugin,
  useEditor,
  useEditorReadOnly,
  useEditorRootAreas,
  useEditorSelector,
  usePluginStore,
  useViewStore,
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
} | null>(null);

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

const FindBarPlugin = definePlugin({
  key: 'findBar',
  build() {
    return [
      provide(editOnlyFacet, { key: 'findBar', policy: false }),
      provide(pluginStoreFacet, {
        key: 'findBar',
        initialState: () => ({ documentKey: {} }),
        initialViewState: () => {
          nextPresentationId += 1;

          return {
            focused: null as string | null,
            open: null as string | null,
            preserveCase: false,
            presentationId: nextPresentationId,
            replacement: '',
            request: null as {
              options?: FindOpenOptions;
              root: string;
              seedSelection?: boolean;
              type: 'close' | 'open';
            } | null,
            roots: [] as string[],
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

type MountedPresentation = {
  barEditor: Editor;
  editables: Map<string, HTMLElement>;
  lastActive: number;
  views: Map<Editor, number>;
};

const MOUNTED_PRESENTATIONS = new WeakMap<
  object,
  Map<number, MountedPresentation>
>();
let activityClock = 0;

const getMountedPresentations = (editor: Editor) =>
  MOUNTED_PRESENTATIONS.get(
    getPluginStore(editor, FindBarPlugin).get('documentKey')
  );

const touchPresentation = (view: Editor) => {
  const presentation = getMountedPresentations(view)?.get(
    getPluginViewStore(view, FindBarPlugin).get('presentationId')
  );

  if (presentation) {
    activityClock += 1;
    presentation.lastActive = activityClock;
  }
};

// A view inside <EditorRoot> targets its own presentation (walking nested view
// parents up to the mounted frame); the document owner from useCreateEditor()
// falls back to the last-active presentation.
const resolveFindViewStore = (editor: Editor) => {
  let current: Editor | undefined = editor;
  const seen = new Set<Editor>();

  while (current && !seen.has(current)) {
    seen.add(current);
    if (getPluginViewStore(current, FindBarPlugin).get('roots').length > 0) {
      return getPluginViewStore(current, FindBarPlugin);
    }

    const parent: Editor | undefined = (current as { readonly editor?: Editor })
      .editor;

    if (!parent || parent === current || DOCUMENT_OWNERS.has(parent)) break;
    current = parent;
  }

  if (!DOCUMENT_OWNERS.has(editor)) return null;

  let latest: MountedPresentation | undefined;
  for (const presentation of getMountedPresentations(editor)?.values() ?? []) {
    if (!latest || presentation.lastActive > latest.lastActive) {
      latest = presentation;
    }
  }
  const view = latest?.barEditor ?? latest?.views.keys().next().value;

  return view ? getPluginViewStore(view, FindBarPlugin) : null;
};

/**
 * Opens Find, or Find & Replace when the view is writable, in `editor`'s
 * mounted presentation. Without a query it seeds from the selected text.
 * Returns `false` when FindKit is not installed or nothing is mounted.
 */
export function openFind(
  editor: Editor,
  options?: FindOpenOptions & { seedSelection?: boolean }
): boolean {
  if (!hasPlugin(editor, FindBarPlugin)) return false;

  const viewStore = resolveFindViewStore(editor);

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
export function closeFind(editor: Editor): boolean {
  if (!hasPlugin(editor, FindBarPlugin)) return false;

  const viewStore = resolveFindViewStore(editor);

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
  if (view.state.readOnly) return true;
  return hasPlugin(view, AuthoredPlugin) && 'preview' in authoredView(view);
};

type FindBarState = {
  draft: { query: string } | null;
  focus: { field: 'find' | 'replace' } | null;
  replace: boolean;
};

const revealMatchInDetails = (view: Editor | null | undefined, range: Range) =>
  Boolean(view ? revealEditorTarget(view, range) : undefined);

const scrollMatchIntoView = ({
  areas,
  barEditor,
  editor,
  range,
  scrollMarginTop,
  viewRoot,
}: {
  areas: EditorRootAreas<Editor>;
  barEditor: Editor;
  editor: Editor;
  range: Range;
  scrollMarginTop?: number;
  viewRoot: string | undefined;
}) => {
  const matchRoot = selectionRoot(range) ?? 'main';
  const local = matchRoot === (viewRoot ?? 'main');
  const presentation = getMountedPresentations(barEditor)?.get(
    getPluginViewStore(barEditor, FindBarPlugin).get('presentationId')
  );
  const target = local
    ? editor
    : (Array.from(presentation?.views.keys() ?? []).find(
        (view) =>
          (view.state.root ?? 'main') === matchRoot && getEditableElement(view)
      ) ??
      areas.nestedView(matchRoot) ??
      editor);
  // Find ranges without a root belong to the document's main area.
  const location = { ...range, root: matchRoot };
  const revealedInEditor = revealMatchInDetails(editor, location);
  const revealedInNested =
    target !== editor && revealMatchInDetails(target, location);
  const scrollToMatch = () =>
    scrollEditorIntoView(target, location, {
      block: 'nearest',
      inline: 'nearest',
      ...(scrollMarginTop !== undefined
        ? { scrollMargin: { top: scrollMarginTop } }
        : {}),
      scrollMode: 'if-needed',
    });

  if (!revealedInEditor && !revealedInNested) {
    return scrollToMatch();
  }

  let cancelled = false;
  let scrollCleanup: (() => void) | undefined;
  const frame = requestAnimationFrame(() => {
    if (cancelled) return;

    scrollCleanup = scrollToMatch();
  });

  return () => {
    cancelled = true;
    cancelAnimationFrame(frame);
    scrollCleanup?.();
  };
};

const getSelectedText = (editor: Editor) => {
  const selection = selectionGet(editor);

  if (!selection || selectionIsCollapsed(editor)) return undefined;

  return fragmentGet(editor, selection)
    .map((node) => nodeText(node))
    .join('\n');
};

const FIND_HOTKEY = 'mod+f';

const getFindShortcut = (event: KeyboardEvent) => {
  if (isHotkey(FIND_HOTKEY, event)) return 'find';
  if (isHotkey(usesAppleDOMHotkeys(event) ? 'mod+shift+h' : 'ctrl+h', event)) {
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

function FindRoot({
  children,
  editableRef: externalEditableRef,
}: {
  children: React.ReactNode;
  editableRef?: WrapRootProps['editableRef'];
}) {
  const editor = useEditor();
  const findPresentation = React.useContext(FindPresentationContext);
  const barEditor = findPresentation?.editor ?? editor;
  const presentationEditables = findPresentation?.editables ?? null;
  const areas = useEditorRootAreas(editor);
  const id = React.useId();
  const localEditableRef = React.useRef<HTMLDivElement | null>(null);
  const editableRef = localEditableRef;
  const [state, setState] = React.useState<FindBarState | null>(null);
  const originRef = React.useRef<{ element: Element; view: Editor } | null>(
    null
  );
  const closedScrollCleanupRef = React.useRef<(() => void) | undefined>(
    undefined
  );
  const request = useViewStore(barEditor, FindBarPlugin, (current) =>
    current.request?.root === id ? current.request : null
  );
  const activeOpenRoot = useViewStore(
    barEditor,
    FindBarPlugin,
    (current) => current.open
  );
  const hasToolbarOpener = useViewStore(
    barEditor,
    FindBarPlugin,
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
  const isNestedContentRoot = Boolean(
    editableElement?.hasAttribute('data-editor-owner-root')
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
        externalEditableRef?.current ??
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
    [externalEditableRef]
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

      const nested = areas.nestedView(rootName);

      if (
        nested &&
        typeof nested.update === 'function' &&
        getEditableElement(nested) === rootElement
      ) {
        return { element: rootElement, view: nested };
      }

      if (areas.standaloneRoots.includes(rootName)) {
        return { element: rootElement, view: editor };
      }

      return null;
    },
    [areas, editableRef, editor]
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
      touchPresentation(barEditor);
      const wasOpenHere =
        getPluginViewStore(barEditor, FindBarPlugin).get('open') === id;
      if (!wasOpenHere) {
        getPluginViewStore(barEditor, FindBarPlugin).set({ open: id });
      }
      if (preserveCase !== undefined) {
        getPluginViewStore(barEditor, FindBarPlugin).set({ preserveCase });
      }
      if (replacement !== undefined) {
        getPluginViewStore(barEditor, FindBarPlugin).set({ replacement });
      }
      const findQuery = getPluginStore(editor, FindPlugin).get('query');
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
    [barEditor, editor, id]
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
        if (getPluginViewStore(barEditor, FindBarPlugin).get('open') !== id) {
          setState(null);

          return;
        }
        const activeMatch = getPluginStore(editor, FindPlugin).get(
          'activeMatch'
        );
        const { caseSensitive, regexp, wholeWord } = getPluginStore(
          editor,
          FindPlugin
        ).get();
        const origin = originRef.current;
        originRef.current = null;
        getPluginViewStore(barEditor, FindBarPlugin).set({ open: null });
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
          const matchRoot = selectionRoot(activeMatch.range);
          const targetRootAttr = matchRoot ?? 'main';
          const localRootAttr =
            editableRef.current?.getAttribute('data-editor-root') ?? 'main';
          if (targetRootAttr === localRootAttr) {
            matchView = getEditableElement(editor) ? editor : null;
            focusElement = editableRef.current?.isConnected
              ? editableRef.current
              : null;
          } else {
            const nested = matchRoot ? areas.nestedView(matchRoot) : null;
            if (
              nested &&
              typeof nested.update === 'function' &&
              getEditableElement(nested)
            ) {
              matchView = nested;
              focusElement = null;
            } else {
              const pres = getMountedPresentations(barEditor)?.get(
                getPluginViewStore(barEditor, FindBarPlugin).get(
                  'presentationId'
                )
              );
              const views = pres?.views;
              const expectedRoot = matchRoot ?? 'main';
              if (views) {
                for (const view of views.keys()) {
                  const viewRoot = view.state.root ?? 'main';
                  if (viewRoot === expectedRoot && getEditableElement(view)) {
                    matchView = view;
                    focusElement = null;
                    break;
                  }
                }
              }
              const presEditables = pres?.editables;
              let rootDom: HTMLElement | null =
                editableRef.current?.querySelector<HTMLElement>(
                  `[data-editor-root="${CSS.escape(targetRootAttr)}"]`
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
                if (!matchView) matchView = editor;
                focusElement = rootDom;
              }
            }
          }

          if (matchView) {
            focusTarget = matchView;
            revealMatchInDetails(editor, activeMatch.range);
            if (matchView !== editor) {
              revealMatchInDetails(matchView, activeMatch.range);
            }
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
        if (matchView && !isViewNonWritable(matchView)) {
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
      areas,
      barEditor,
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
    const presentationId = getPluginViewStore(barEditor, FindBarPlugin).get(
      'presentationId'
    );
    const documentKey = getPluginStore(barEditor, FindBarPlugin).get(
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
        barEditor,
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
    touchPresentation(barEditor);

    getPluginViewStore(barEditor, FindBarPlugin).set((current) => ({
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
      getPluginViewStore(barEditor, FindBarPlugin).set((current) => ({
        focused: current.focused === id ? null : current.focused,
        open: current.open === id ? null : current.open,
        request: current.request?.root === id ? null : current.request,
        roots: (current.roots as string[]).filter((root) => root !== id),
      }));
    };
  }, [
    barEditor,
    editableElement,
    editor,
    id,
    isNestedContentRoot,
    presentationEditables,
  ]);

  React.useEffect(() => {
    if (!request) return;

    getPluginViewStore(barEditor, FindBarPlugin).set({ request: null });
    if (request.type === 'close') {
      commands.close();
    } else {
      openFromActive(request.options, request.seedSelection ?? true);
    }
  }, [barEditor, commands, openFromActive, request]);

  const handleNativeKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isComposingKeyEvent(event)) {
      return;
    }

    if (isOpen && event.key === 'Escape') {
      const origin = resolveOrigin(
        event.target instanceof Node ? event.target : null
      );

      if (origin) {
        event.preventDefault();
        commands.close();
      }

      return;
    }

    const shortcut = getFindShortcut(event);

    if (!shortcut) return;

    const origin = resolveOrigin(
      event.target instanceof Node ? event.target : null
    );

    if (!origin) return;
    if (shortcut === 'next' || shortcut === 'previous') {
      if (getPluginStore(editor, FindPlugin).get('query') === '') return;

      event.preventDefault();
      findMove(editor, shortcut === 'next' ? 1 : -1);
      if (isOpen) {
        getPluginViewStore(barEditor, FindBarPlugin).set((current) => ({
          scrollToken: current.scrollToken + 1,
        }));
      } else {
        closedScrollCleanupRef.current?.();
        const activeMatch = getPluginStore(editor, FindPlugin).get(
          'activeMatch'
        );
        closedScrollCleanupRef.current = activeMatch
          ? scrollMatchIntoView({
              areas,
              barEditor,
              editor,
              range: activeMatch.range,
              viewRoot: editor.state.root,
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
  });

  React.useEffect(() => {
    if (!editableElement) return undefined;
    const listener = (event: KeyboardEvent) => {
      handleNativeKeyDown(event);
    };
    editableElement.addEventListener('keydown', listener);
    return () => {
      editableElement.removeEventListener('keydown', listener);
    };
  }, [editableElement]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.isDefaultPrevented() ||
      event.nativeEvent.defaultPrevented ||
      isComposingKeyEvent(event)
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
      if (getPluginStore(editor, FindPlugin).get('query') === '') return;

      event.preventDefault();
      findMove(editor, shortcut === 'next' ? 1 : -1);
      if (isOpen) {
        getPluginViewStore(barEditor, FindBarPlugin).set((current) => ({
          scrollToken: current.scrollToken + 1,
        }));
      } else {
        closedScrollCleanupRef.current?.();
        const activeMatch = getPluginStore(editor, FindPlugin).get(
          'activeMatch'
        );
        closedScrollCleanupRef.current = activeMatch
          ? scrollMatchIntoView({
              areas,
              barEditor,
              editor,
              range: activeMatch.range,
              viewRoot: editor.state.root,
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
    if (!isOpen || event.button !== 0 || event.detail > 1) return;
    if (getPluginStore(editor, FindPlugin).get('count') === 0) return;

    const target = getEventTarget(event);
    const origin = resolveOrigin(target);

    if (
      !origin ||
      target?.ownerDocument?.getSelection()?.isCollapsed === false
    ) {
      return;
    }

    const range = resolveEventRange(origin.view, event.nativeEvent);
    const selection = selectionGet(origin.view);
    let point: Point | null = null;

    if (range) {
      point = rangeStart(range);
    } else if (selection && rangeIsCollapsed(selection)) {
      point = selection.anchor;
    }
    if (!point) return;

    const { root } = origin.view.state;
    const hit = findMatchAt(
      editor,
      point.root === undefined && root ? { ...point, root } : point
    );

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
        {openState && <FindBar setState={setState} state={openState} />}
        {showFindButton && hasInlineSurface && (
          <FindButton onOpen={() => openFromActive()} />
        )}
      </>
    ) : null;

  return (
    <FindContext.Provider value={commands}>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Catches find shortcuts and match clicks bubbling from the mounted Editable and its nested content roots, which own the textbox role. */}
      <div
        ref={wrapperRef}
        className="contents"
        onClick={onClick}
        onFocus={() => {
          touchPresentation(barEditor);
          if (
            getPluginViewStore(barEditor, FindBarPlugin).get('focused') !== id
          ) {
            getPluginViewStore(barEditor, FindBarPlugin).set({ focused: id });
          }
        }}
        onKeyDown={onKeyDown}
      >
        {inlineChrome &&
          (inlineHost ? createPortal(inlineChrome, inlineHost) : inlineChrome)}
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
  const { editor: barEditor } = useFindPresentation();
  const open = useViewStore(
    barEditor,
    FindBarPlugin,
    (state) => state.open !== null
  );

  React.useEffect(() => {
    getPluginViewStore(barEditor, FindBarPlugin).set((state) => ({
      toolbarOpeners: state.toolbarOpeners + 1,
    }));

    return () => {
      getPluginViewStore(barEditor, FindBarPlugin).set((state) => ({
        toolbarOpeners: Math.max(0, state.toolbarOpeners - 1),
      }));
    };
  }, [barEditor]);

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

        if (open) closeFind(barEditor);
        else openFind(barEditor);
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
  isPortaled = false,
  onHeightChange,
  setState,
  state,
}: {
  isPortaled?: boolean;
  onHeightChange?: (height: number) => void;
  setState: React.Dispatch<React.SetStateAction<FindBarState | null>>;
  state: FindBarState;
}) {
  const editor = useEditor();
  const presentation = React.useContext(FindPresentationContext);
  const barEditor = presentation?.editor ?? editor;
  const viewRoot = useEditorSelector((current) => current.state.root);
  const areas = useEditorRootAreas(editor);
  const isPreview = useEditorSelector(
    (current) =>
      hasPlugin(current, AuthoredPlugin) && 'preview' in authoredView(current),
    { dependsOn: 'authored' }
  );
  const readOnly = useEditorReadOnly() || isPreview;
  const findStore = getPluginStore(editor, FindPlugin);
  const { close } = useFind();
  const query = usePluginStore(FindPlugin, 'query');
  const count = usePluginStore(FindPlugin, 'count');
  const activeIndex = usePluginStore(FindPlugin, 'activeIndex');
  const error = usePluginStore(FindPlugin, 'error');
  const activeMatch = usePluginStore(FindPlugin, 'activeMatch');
  const caseSensitive = usePluginStore(FindPlugin, 'caseSensitive');
  const wholeWord = usePluginStore(FindPlugin, 'wholeWord');
  const regexp = usePluginStore(FindPlugin, 'regexp');
  const options = React.useMemo<FindOptions>(
    () => ({ caseSensitive, regexp, wholeWord }),
    [caseSensitive, regexp, wholeWord]
  );
  const scrollToken = useViewStore(
    barEditor,
    FindBarPlugin,
    (current) => current.scrollToken
  );
  const replacement = useViewStore(
    barEditor,
    FindBarPlugin,
    (current) => current.replacement
  );
  const preserveCase = useViewStore(
    barEditor,
    FindBarPlugin,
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
    getPluginViewStore(barEditor, FindBarPlugin).set((current) => ({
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
      areas,
      barEditor,
      editor,
      range: activeMatch.range,
      scrollMarginTop: (barRef.current?.offsetHeight || 56) + 12,
      viewRoot,
    });
  }, [
    activeMatch,
    areas,
    barEditor,
    editor,
    focused,
    scrollToken,
    showReplace,
    viewRoot,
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
          if (isComposingKeyEvent(event)) return;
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
                  if (event.key !== 'Enter' || isComposingKeyEvent(event)) {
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
                    getPluginViewStore(barEditor, FindBarPlugin).set({
                      replacement: event.target.value,
                    });
                  }}
                  onKeyDown={(event) => {
                    if (isComposingKeyEvent(event)) return;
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
                            getPluginViewStore(barEditor, FindBarPlugin).set({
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

const findPresentations = new WeakMap<
  object,
  NonNullable<React.ContextType<typeof FindPresentationContext>>
>();

function useFindPresentation() {
  const editor = useEditor();
  const { presentation } = useEditorRootAreas(editor);
  const key = presentation ?? editor;
  let current = findPresentations.get(key);
  if (!current) {
    current = { editables: new Map(), editor };
    findPresentations.set(key, current);
  }
  return current;
}

function FindRootContextProvider({ children }: { children: React.ReactNode }) {
  const presentation = useFindPresentation();
  const barEditor = presentation.editor;
  const commands = React.useMemo<FindContextValue>(
    () => ({
      close: () => {
        closeFind(barEditor);
      },
      open: (options) => {
        openFind(
          barEditor,
          typeof options === 'string'
            ? { query: options, seedSelection: false }
            : { ...options, seedSelection: false }
        );
      },
    }),
    [barEditor]
  );

  return (
    <FindPresentationContext.Provider value={presentation}>
      <FindContext.Provider value={commands}>{children}</FindContext.Provider>
    </FindPresentationContext.Provider>
  );
}

export const FindKit = [
  FindPlugin,
  provide(editOnlyFacet, { key: FindPlugin.key, policy: false }),
  provide(decorationFacet, {
    decorate: {
      attributes: {
        className:
          'rounded-[2px] bg-yellow-200 text-inherit dark:bg-yellow-500/35 data-find-active:bg-orange-400! dark:data-find-active:bg-orange-500/50! data-find-active:ring-1 data-find-active:ring-orange-600 dark:data-find-active:ring-orange-400',
      },
    },
    pluginKey: FindPlugin.key,
  }),
  provide(slotFacet, {
    component: FindRoot,
    name: 'wrapContent',
    pluginKey: FindPlugin.key,
  }),
  provide(slotFacet, {
    component: FindRootContextProvider,
    name: 'wrapRoot',
    pluginKey: FindPlugin.key,
  }),
  FindBarPlugin,
] as const;
