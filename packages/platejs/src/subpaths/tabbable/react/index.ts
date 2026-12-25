import React from 'react';

import {
  definePlugin,
  type Descendant,
  type Editor,
  getPluginStore,
  isElementNode,
  type Path,
  pluginStoreFacet,
  type Point,
  provide,
  slotFacet,
  isNode,
  pathCompare,
  pathEquals,
  pathIsAfter,
  pathIsBefore,
  rangeEnd,
  rangeStart,
  focusEditor,
  getEditableElement,
  nodeGet,
  nodesIsVoid,
  nodesPath,
  pointsAfter,
  pointsBefore,
  pointsStart,
  resolveNode,
  selectionGet,
  selectionNodeEntries,
} from '../../../core';
import { getActiveElement } from '../../../dom';
import { useEditor, useEditorReadOnly } from '../../../react/primitives';
import { usePluginStore } from '../../store/react/hooks';

type FocusableElement = HTMLElement | SVGElement;

const TABBABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'summary',
  '[tabindex]',
  '[contenteditable]:not([contenteditable="false" i])',
].join(',');

const isElementHiddenForTab = (el: Element): boolean => {
  if (el.hasAttribute('hidden') || el.hasAttribute('inert')) return true;
  if (el instanceof HTMLElement && el.getAttribute('aria-hidden') === 'true') {
    return true;
  }
  const win = el.ownerDocument?.defaultView;
  if (win) {
    const cs = win.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return true;
  }
  return false;
};

const isTabbableElement = (
  el: FocusableElement,
  _opts?: { readonly getShadowRoot?: boolean }
): boolean => {
  if (!el.isConnected) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  const rawTabIndex = el.getAttribute('tabindex');
  if (rawTabIndex !== null) {
    const parsed = Number.parseInt(rawTabIndex, 10);
    if (Number.isNaN(parsed) || parsed < 0) return false;
  }
  if (!el.matches(TABBABLE_SELECTOR)) return false;
  let cur: Element | null = el;
  while (cur) {
    if (isElementHiddenForTab(cur)) return false;
    cur = cur.parentElement;
  }
  return true;
};

const tabbable = (
  root: Element,
  opts?: { readonly getShadowRoot?: boolean }
): FocusableElement[] => {
  const regular: FocusableElement[] = [];
  const ordered: Array<{ el: FocusableElement; index: number; order: number }> =
    [];
  let seq = 0;
  const collect = (container: Element | ShadowRoot) => {
    const nodes = container.querySelectorAll('*');
    for (const node of nodes) {
      if (
        (node instanceof HTMLElement || node instanceof SVGElement) &&
        isTabbableElement(node, opts)
      ) {
        const raw = node.getAttribute('tabindex');
        const parsed = raw !== null ? Number.parseInt(raw, 10) : 0;
        if (parsed > 0) {
          ordered.push({ el: node, index: parsed, order: seq });
          seq += 1;
        } else {
          regular.push(node);
        }
      }
      const { shadowRoot } = node as HTMLElement;
      if (opts?.getShadowRoot && shadowRoot) {
        collect(shadowRoot);
      }
    }
  };
  collect(root);
  ordered.sort((a, b) => a.index - b.index || a.order - b.order);
  return [...ordered.map((entry) => entry.el), ...regular];
};

/** Focusable DOM element compatible with `tabbable`'s `FocusableElement`. */
export type TabbableFocusableElement = HTMLElement | SVGElement;

/** A focusable DOM stop and its owning editor node and path. */
export type TabbableEntry = {
  domNode: TabbableFocusableElement;
  node: Descendant;
  path: Path;
};

/** The Tab keydown and the editor of the view Tabbable runs in. */
export type TabbableEventContext = Readonly<{
  editor: Editor;
  event: KeyboardEvent;
}>;

/** Configuration state for `TabbablePlugin`. */
export type TabbablePluginState = {
  globalEventListener: boolean;
  insertTabbableEntries: (
    context: TabbableEventContext
  ) => Array<{ domNode: TabbableFocusableElement; path: Path }>;
  isTabbable: (
    context: TabbableEventContext & { entry: TabbableEntry }
  ) => boolean;
  query: (context: TabbableEventContext) => boolean;
};

const FOREIGN_CONTENTEDITABLE_SELECTOR =
  '[contenteditable]:not([contenteditable="false" i]):not([contenteditable="inherit" i]):not([data-editor="true"])';

type TabbableStop = {
  domNode: FocusableElement;
  path: Path;
};

type TabbableDOMNode = ReturnType<typeof tabbable>[number];

const DOCUMENT_POSITION_DISCONNECTED = 1;
const DOCUMENT_POSITION_PRECEDING = 2;
const DOCUMENT_POSITION_FOLLOWING = 4;

const isDOMNode = (value: unknown): value is Node =>
  typeof Node !== 'undefined' && value instanceof Node;

const isDOMElement = (value: unknown): value is Element =>
  typeof Element !== 'undefined' && value instanceof Element;

const isFocusableDOMElement = (
  node: Element | null
): node is FocusableElement =>
  isDOMElement(node) && typeof (node as FocusableElement).focus === 'function';

const containsShadowAware = (container: Node, target: Node | null): boolean => {
  if (!target) return false;
  if (container.contains(target)) return true;
  let current: Node | null = target;
  while (current) {
    if (current === container) return true;
    const root = current.getRootNode();
    if (root === current) return false;
    if (root.nodeType === 11 && 'host' in root) {
      current = (root as ShadowRoot).host;
      if (container.contains(current)) return true;
    } else {
      return false;
    }
  }
  return false;
};

const closestShadowAware = (
  element: Element,
  selector: string
): Element | null => {
  let current: Element | null = element;
  while (current) {
    const match = current.closest(selector);
    if (match) return match;
    const root = current.getRootNode();
    current =
      root.nodeType === 11 && 'host' in root ? (root as ShadowRoot).host : null;
  }
  return null;
};

const compareShadowAwareDOMOrder = (a: Element, b: Element): number => {
  if (a === b) return 0;

  const chain = (el: Element) => {
    const nodes: Element[] = [];
    let current: Element | null = el;

    while (current) {
      nodes.push(current);
      const root = current.getRootNode();
      current =
        root.nodeType === 11 && 'host' in root
          ? (root as ShadowRoot).host
          : null;
    }

    return nodes;
  };

  const chainA = chain(a);
  const chainB = chain(b);
  let ia = chainA.length - 1;
  let ib = chainB.length - 1;

  while (ia > 0 && ib > 0 && chainA[ia] === chainB[ib]) {
    ia -= 1;
    ib -= 1;
  }

  const nodeA = chainA[ia];
  const nodeB = chainB[ib];

  if (!nodeA || !nodeB) return 0;
  if (nodeA === nodeB) {
    return chainA.length - chainB.length;
  }

  const pos = nodeA.compareDocumentPosition(nodeB);

  if (pos & DOCUMENT_POSITION_DISCONNECTED) return 0;
  if (pos & DOCUMENT_POSITION_FOLLOWING) return -1;
  if (pos & DOCUMENT_POSITION_PRECEDING) return 1;

  return 0;
};

function findEnclosingVoid(
  editor: Editor,
  point: Point
): readonly [Descendant, Path] | undefined {
  for (let len = point.path.length; len >= 1; len -= 1) {
    const ancestorPath = point.path.slice(0, len);
    const node = nodeGet(editor, ancestorPath, point.root);
    if (node && isElementNode(node) && nodesIsVoid(editor, node)) {
      return [node, ancestorPath];
    }
  }
  return undefined;
}

function caretPointOutsideVoids(
  editor: Editor,
  path: Path,
  direction: 'backward' | 'forward'
): Point | null {
  const forward = direction === 'forward';
  let point: Point | null = forward
    ? (pointsAfter(editor, path) ?? null)
    : (pointsStart(editor, path) ?? null);
  let voidEntry = point ? findEnclosingVoid(editor, point) : undefined;

  while (voidEntry) {
    point = forward
      ? (pointsAfter(editor, voidEntry[1]) ?? null)
      : (pointsBefore(editor, voidEntry[1]) ?? null);
    voidEntry = point ? findEnclosingVoid(editor, point) : undefined;
  }

  return point;
}

function findTabDestination(
  editor: Editor,
  {
    activeTabbableEntry,
    direction,
    tabbableEntries,
  }: {
    activeTabbableEntry: TabbableStop | null;
    direction: 'backward' | 'forward';
    tabbableEntries: TabbableStop[];
  }
):
  | { domNode: FocusableElement; type: 'dom-node' }
  | { point: Point; type: 'point' }
  | null {
  if (activeTabbableEntry) {
    const forward = direction === 'forward';
    const activeIndex = tabbableEntries.indexOf(activeTabbableEntry);
    const nextEntry = tabbableEntries[activeIndex + (forward ? 1 : -1)];

    if (nextEntry && pathEquals(activeTabbableEntry.path, nextEntry.path)) {
      return { domNode: nextEntry.domNode, type: 'dom-node' };
    }

    const point = caretPointOutsideVoids(
      editor,
      activeTabbableEntry.path,
      direction
    );

    if (
      nextEntry &&
      (!point ||
        (forward
          ? pathIsBefore(nextEntry.path, point.path)
          : pathIsAfter(nextEntry.path, point.path)))
    ) {
      return { domNode: nextEntry.domNode, type: 'dom-node' };
    }

    return point ? { point, type: 'point' } : null;
  }

  const selection = selectionGet(editor);
  const selectedNodes = selectionNodeEntries(editor);
  const rawSelectionPath: Path =
    (direction === 'forward'
      ? selectedNodes.at(-1)?.[1]
      : selectedNodes[0]?.[1]) ??
    (selection && selection.kind === 'text'
      ? (direction === 'forward' ? rangeEnd(selection) : rangeStart(selection))
          .path
      : selection && selection.kind === 'node'
        ? ((direction === 'forward'
            ? selection.paths.at(-1)
            : selection.paths[0]) ?? [])
        : []);
  const selectionPath: Path =
    (rawSelectionPath.length > 0
      ? findEnclosingVoid(editor, { offset: 0, path: rawSelectionPath })?.[1]
      : undefined) ?? rawSelectionPath;
  const nextEntry =
    direction === 'forward'
      ? tabbableEntries.find(
          (entry) => !pathIsBefore(entry.path, selectionPath)
        )
      : [...tabbableEntries]
          .reverse()
          .find((entry) => pathIsBefore(entry.path, selectionPath));

  return nextEntry ? { domNode: nextEntry.domNode, type: 'dom-node' } : null;
}

const TAB_INDEX_RESTORE_FALLBACK_MS = 100;

function createTabIndexRestorationQueue(
  editorDOMNode: HTMLElement,
  ownerDocument: Document
) {
  const pending = new Map<TabbableDOMNode, string | null>();
  let fallbackTimeout: ReturnType<typeof setTimeout> | null = null;
  let listenersAttached = false;
  let generation = 0;

  const detachListeners = () => {
    if (!listenersAttached) return;
    listenersAttached = false;
    ownerDocument.removeEventListener('keyup', handleKeyUp, true);
    ownerDocument.removeEventListener('focusin', handleFocusIn, true);
    ownerDocument.removeEventListener('pointerdown', restoreAll, true);
    editorDOMNode.removeEventListener('focusout', handleFocusOut, false);
    ownerDocument.defaultView?.removeEventListener('blur', restoreAll);
  };

  const restoreAll = () => {
    generation += 1;
    if (fallbackTimeout !== null) {
      clearTimeout(fallbackTimeout);
      fallbackTimeout = null;
    }
    detachListeners();
    for (const [domNode, oldTabIndex] of pending) {
      if (oldTabIndex !== null) {
        domNode.setAttribute('tabindex', oldTabIndex);
      } else {
        domNode.removeAttribute('tabindex');
      }
    }
    pending.clear();
  };

  const handleKeyUp = (event: KeyboardEvent) => {
    if (event.key === 'Tab') {
      restoreAll();
    }
  };

  const handleFocusIn = (event: FocusEvent) => {
    const target =
      (typeof event.composedPath === 'function'
        ? event.composedPath()[0]
        : null) ?? event.target;

    if (isDOMNode(target) && !containsShadowAware(editorDOMNode, target)) {
      restoreAll();
    }
  };

  const handleFocusOut = (event: FocusEvent) => {
    if (event.relatedTarget === null) {
      const expected = generation;
      queueMicrotask(() => {
        if (generation === expected) restoreAll();
      });
    }
  };

  const attachListeners = () => {
    if (listenersAttached) return;
    listenersAttached = true;
    ownerDocument.addEventListener('keyup', handleKeyUp, true);
    ownerDocument.addEventListener('focusin', handleFocusIn, true);
    ownerDocument.addEventListener('pointerdown', restoreAll, true);
    editorDOMNode.addEventListener('focusout', handleFocusOut, false);
    ownerDocument.defaultView?.addEventListener('blur', restoreAll);
  };

  return {
    deferAll(domNodes: readonly TabbableDOMNode[], skip: Element | null) {
      let deferred = false;
      for (const domNode of domNodes) {
        if (domNode === skip) continue;
        if (!pending.has(domNode)) {
          pending.set(domNode, domNode.getAttribute('tabindex'));
        }
        domNode.setAttribute('tabindex', '-1');
        deferred = true;
      }
      if (!deferred) return;
      generation += 1;
      attachListeners();
      if (fallbackTimeout !== null) clearTimeout(fallbackTimeout);
      fallbackTimeout = setTimeout(restoreAll, TAB_INDEX_RESTORE_FALLBACK_MS);
    },
    restoreAll,
  };
}

function TabbableEffects(): null {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const globalEventListener = usePluginStore(
    TabbablePlugin,
    'globalEventListener'
  );

  React.useEffect(() => {
    if (readOnly) return undefined;

    const editorDOMNode = getEditableElement(editor);

    if (!editorDOMNode) return undefined;

    const { ownerDocument } = editorDOMNode;
    const tabIndexRestorationQueue = createTabIndexRestorationQueue(
      editorDOMNode,
      ownerDocument
    );

    const handleTab = (
      event: KeyboardEvent,
      {
        externalOnly,
      }: {
        externalOnly: boolean;
      }
    ): boolean => {
      if (
        event.key !== 'Tab' ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.defaultPrevented
      ) {
        return false;
      }

      const { insertTabbableEntries, isTabbable, query } =
        getPluginStore<TabbablePluginState>(editor, TabbablePlugin).get();
      const context: TabbableEventContext = { editor, event };
      const activeElement = getActiveElement(editorDOMNode.ownerDocument);
      const focusInText = activeElement === editorDOMNode;

      if (
        externalOnly &&
        (!activeElement || containsShadowAware(editorDOMNode, activeElement))
      ) {
        return false;
      }
      if (focusInText && !query?.(context)) return false;

      const getEnclosingForeignEditable = (domNode: Element) => {
        const foreignEditable = closestShadowAware(
          domNode,
          FOREIGN_CONTENTEDITABLE_SELECTOR
        );

        return foreignEditable &&
          foreignEditable !== editorDOMNode &&
          containsShadowAware(editorDOMNode, foreignEditable)
          ? foreignEditable
          : null;
      };

      const toTabbableEntry = (
        domNode: TabbableDOMNode
      ): TabbableEntry | null => {
        const foreignEditable = getEnclosingForeignEditable(domNode);

        if (foreignEditable && foreignEditable !== domNode) {
          return null;
        }

        const node = resolveNode(editor, domNode);

        if (!node || !isNode(node)) return null;

        const path = nodesPath(editor, node);

        if (!path) return null;

        const entry: TabbableEntry = { domNode, node, path };

        return isTabbable?.({ ...context, entry }) ? entry : null;
      };

      const insertedTabbableEntries = insertTabbableEntries?.(context) ?? [];
      const focusableActive = isFocusableDOMElement(activeElement)
        ? activeElement
        : null;
      const activeInsertedEntry = focusableActive
        ? (insertedTabbableEntries.find(
            ({ domNode }) => domNode === focusableActive
          ) ?? null)
        : null;

      if (externalOnly) {
        if (
          !activeInsertedEntry ||
          containsShadowAware(editorDOMNode, activeInsertedEntry.domNode)
        ) {
          return false;
        }

        const composedPath =
          typeof event.composedPath === 'function' ? event.composedPath() : [];
        const eventTarget = event.target;
        const targetInEntry =
          composedPath.includes(activeInsertedEntry.domNode) ||
          (isDOMNode(eventTarget) &&
            containsShadowAware(activeInsertedEntry.domNode, eventTarget));

        if (!targetInEntry) return false;
      }

      const activeInEditorEntry =
        !focusInText &&
        !externalOnly &&
        focusableActive !== null &&
        activeInsertedEntry === null &&
        containsShadowAware(editorDOMNode, focusableActive) &&
        getEnclosingForeignEditable(focusableActive) === null &&
        isTabbableElement(focusableActive, { getShadowRoot: true })
          ? toTabbableEntry(focusableActive)
          : null;

      const focusOnAdmittedStop =
        !focusInText &&
        focusableActive !== null &&
        (activeInsertedEntry !== null || activeInEditorEntry !== null);

      if (!focusInText && !focusOnAdmittedStop) return false;

      const tabbableDOMNodes = tabbable(editorDOMNode, {
        getShadowRoot: true,
      });

      const defaultTabbableEntries: TabbableEntry[] = [];
      for (const domNode of tabbableDOMNodes) {
        const entry = toTabbableEntry(domNode);
        if (entry) defaultTabbableEntries.push(entry);
      }

      if (
        activeInEditorEntry &&
        !defaultTabbableEntries.some(
          (entry) => entry.domNode === activeInEditorEntry.domNode
        )
      ) {
        const insertIndex = defaultTabbableEntries.findIndex(
          (entry) =>
            pathEquals(entry.path, activeInEditorEntry.path) &&
            compareShadowAwareDOMOrder(
              activeInEditorEntry.domNode,
              entry.domNode
            ) < 0
        );

        if (insertIndex !== -1) {
          defaultTabbableEntries.splice(insertIndex, 0, activeInEditorEntry);
        } else {
          defaultTabbableEntries.push(activeInEditorEntry);
        }
      }

      const tabbableEntries: TabbableStop[] = [
        ...insertedTabbableEntries,
        ...defaultTabbableEntries,
      ].sort(
        (a, b) => pathCompare(a.path, b.path) || a.path.length - b.path.length
      );

      const activeTabbableEntry =
        (focusableActive &&
          tabbableEntries.find((entry) => entry.domNode === focusableActive)) ??
        null;

      const tabDestination = findTabDestination(editor, {
        activeTabbableEntry,
        direction: event.shiftKey ? 'backward' : 'forward',
        tabbableEntries,
      });

      if (tabDestination) {
        // native-override: Tab or Shift+Tab resolved an explicit editor or void stop so native browser tab order must not also advance focus
        event.preventDefault();

        switch (tabDestination.type) {
          case 'dom-node': {
            tabDestination.domNode.focus();
            break;
          }
          case 'point': {
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: tabDestination.point,
                  focus: tabDestination.point,
                  kind: 'text',
                });
              },
              { origin: 'tabbable:focus', save: false }
            );
            focusEditor(editor);
            break;
          }
        }

        return true;
      }

      tabIndexRestorationQueue.deferAll(tabbableDOMNodes, activeElement);

      return false;
    };

    const editableBubbleHandler = (event: KeyboardEvent) => {
      handleTab(event, { externalOnly: false });
    };
    editorDOMNode.addEventListener('keydown', editableBubbleHandler, false);

    const externalHandler = (event: KeyboardEvent) => {
      handleTab(event, { externalOnly: true });
    };

    if (globalEventListener) {
      ownerDocument.addEventListener('keydown', externalHandler, false);
    }

    return () => {
      editorDOMNode.removeEventListener(
        'keydown',
        editableBubbleHandler,
        false
      );
      if (globalEventListener) {
        ownerDocument.removeEventListener('keydown', externalHandler, false);
      }
      tabIndexRestorationQueue.restoreAll();
    };
  }, [editor, globalEventListener, readOnly]);

  return null;
}

const BaseTabbablePlugin = definePlugin({
  build: () => [
    provide(slotFacet, {
      component: TabbableEffects,
      name: 'afterEditable',
      pluginKey: 'tabbable',
    }),
    provide(pluginStoreFacet, {
      initialState: (): TabbablePluginState => ({
        globalEventListener: false,
        insertTabbableEntries: () => [],
        isTabbable: ({ editor, entry }) =>
          isElementNode(entry.node) &&
          Boolean(editor.state.schema?.isVoid?.(entry.node.type)),
        query: () => true,
      }),
      key: 'tabbable',
    }),
  ],
  key: 'tabbable',
});

/**
 * Moves focus on unhandled Tab and Shift+Tab keys between editor text, admitted
 * void controls, and optional external entries without intercepting plugin
 * shortcuts or nested editors.
 */
// oxlint-disable-next-line plate/no-second-name -- v54 compatibility React plugin alias kept under v54 scope freeze; expires 2027-02-28; approved zbeyens
export const TabbablePlugin = BaseTabbablePlugin;

/** Compiled plugin definition for `TabbablePlugin`. */
export type TabbableDefinition = typeof TabbablePlugin;
