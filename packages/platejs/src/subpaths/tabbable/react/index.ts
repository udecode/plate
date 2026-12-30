import React from 'react';

import {
  caretInto,
  definePlugin,
  type Editor,
  elementOf,
  ends,
  getPluginStore,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  pluginStoreFacet,
  type Point,
  provide,
  rangeOf,
  select,
  selectionOf,
  widthOf,
} from '../../../core';
import {
  focusEditor,
  getActiveElement,
  getEditableElement,
  mountedOf,
} from '../../../dom';
import { useEditor } from '../../../react/context';
import { slotView } from '../../../react/elements';
import { useEditorReadOnly, usePluginStore } from '../../../react/selectors';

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

const isTabbableElement = (el: FocusableElement): boolean => {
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

const collectTabbable = (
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
        isTabbableElement(node)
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

/** Focusable DOM element compatible with tabbable navigation. */
export type TabbableFocusableElement = HTMLElement | SVGElement;

/** A focusable DOM stop and its owning editor node key and document position. */
export type TabbableEntry = Readonly<{
  at: number;
  domNode: TabbableFocusableElement;
  key: NodeKey;
  node: NodeJSON;
  root?: string;
}>;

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
  ) => Array<{ at: number; domNode: TabbableFocusableElement; key?: NodeKey }>;
  isTabbable: (
    context: TabbableEventContext & { entry: TabbableEntry }
  ) => boolean;
  query: (context: TabbableEventContext) => boolean;
};

const FOREIGN_CONTENTEDITABLE_SELECTOR =
  '[contenteditable]:not([contenteditable="false" i]):not([contenteditable="inherit" i]):not([data-editor="true"])';

type TabbableStop = Readonly<{
  at: number;
  domNode: FocusableElement;
  key?: NodeKey;
  root?: string;
}>;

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

function selectionPosition(
  editor: Editor,
  direction: 'backward' | 'forward'
): number {
  const sel = selectionOf(editor);
  const range = rangeOf(sel);
  if (range) {
    const { from, to } = ends(range);
    return direction === 'forward' ? to : from;
  }
  if (sel?.kind === 'node' && sel.keys.length > 0) {
    const key = direction === 'forward' ? sel.keys.at(-1) : sel.keys[0];
    const block = key ? elementOf(editor, key) : null;
    if (block) return block.at;
  }
  return 0;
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
  | { edge: number; root?: string; side: -1 | 1; type: 'caret' }
  | null {
  const forward = direction === 'forward';
  if (activeTabbableEntry) {
    const activeIndex = tabbableEntries.indexOf(activeTabbableEntry);
    const nextEntry = tabbableEntries[activeIndex + (forward ? 1 : -1)];
    if (
      nextEntry &&
      activeTabbableEntry.key &&
      nextEntry.key === activeTabbableEntry.key
    ) {
      return { domNode: nextEntry.domNode, type: 'dom-node' };
    }
    const block = activeTabbableEntry.key
      ? elementOf(editor, activeTabbableEntry.key)
      : null;
    const edge = block
      ? forward
        ? block.at + widthOf(editor.state, block.node)
        : block.at
      : activeTabbableEntry.at;
    if (nextEntry && (forward ? nextEntry.at < edge : nextEntry.at > edge)) {
      return { domNode: nextEntry.domNode, type: 'dom-node' };
    }
    return {
      edge,
      root: block?.root ?? activeTabbableEntry.root,
      side: forward ? 1 : -1,
      type: 'caret',
    };
  }

  const pos = selectionPosition(editor, direction);
  const nextEntry = forward
    ? tabbableEntries.find((entry) => entry.at >= pos)
    : [...tabbableEntries].reverse().find((entry) => entry.at < pos);

  return nextEntry ? { domNode: nextEntry.domNode, type: 'dom-node' } : null;
}

const TAB_INDEX_RESTORE_FALLBACK_MS = 100;

function createTabIndexRestorationQueue(
  editorDOMNode: HTMLElement,
  ownerDocument: Document
) {
  const pending = new Map<FocusableElement, string | null>();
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
    if (event.key === 'Tab') restoreAll();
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
    deferAll(domNodes: readonly FocusableElement[], skip: Element | null) {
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
    const mounted = mountedOf(editor);
    const editorDOMNode = mounted?.host ?? getEditableElement(editor);
    if (!editorDOMNode) return undefined;

    const { ownerDocument } = editorDOMNode;
    const tabIndexRestorationQueue = createTabIndexRestorationQueue(
      editorDOMNode,
      ownerDocument
    );

    const handleTab = (
      event: KeyboardEvent,
      { externalOnly }: { externalOnly: boolean }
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

      const { insertTabbableEntries, isTabbable, query } = getPluginStore(
        editor,
        TabbablePlugin
      ).get();
      const context: TabbableEventContext = { editor, event };
      const activeElement = getActiveElement(ownerDocument);
      const focusInText = activeElement === editorDOMNode;

      if (
        externalOnly &&
        (!activeElement || containsShadowAware(editorDOMNode, activeElement))
      ) {
        return false;
      }
      if (focusInText && !query(context)) return false;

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
        domNode: FocusableElement
      ): TabbableEntry | null => {
        const foreignEditable = getEnclosingForeignEditable(domNode);
        if (foreignEditable && foreignEditable !== domNode) return null;
        const resolved = mounted?.closest(domNode);
        if (!resolved) return null;
        const [key] = resolved;
        const block = elementOf(editor, key);
        if (!block) return null;
        const entry: TabbableEntry = {
          at: block.at,
          domNode,
          key,
          node: block.node,
          root: block.root,
        };
        return isTabbable({ ...context, entry }) ? entry : null;
      };

      const insertedTabbableEntries = insertTabbableEntries(context);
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
        isTabbableElement(focusableActive)
          ? toTabbableEntry(focusableActive)
          : null;

      const focusOnAdmittedStop =
        !focusInText &&
        focusableActive !== null &&
        (activeInsertedEntry !== null || activeInEditorEntry !== null);

      if (!focusInText && !focusOnAdmittedStop) return false;

      const tabbableDOMNodes = collectTabbable(editorDOMNode, {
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
        defaultTabbableEntries.push(activeInEditorEntry);
      }

      const tabbableEntries: TabbableStop[] = [
        ...insertedTabbableEntries,
        ...defaultTabbableEntries,
      ].sort((a, b) => a.at - b.at);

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
        // native-override: tabbable plugin moves focus between registered interactive void stops and editor carets
        event.preventDefault();
        if (tabDestination.type === 'dom-node') {
          tabDestination.domNode.focus();
        } else {
          editor.update(
            (tx) => {
              if (
                !caretInto(
                  tx,
                  tabDestination.edge,
                  tabDestination.root,
                  tabDestination.side
                )
              ) {
                const pt: Point = {
                  assoc: tabDestination.side,
                  pos: tabDestination.edge,
                  ...(tabDestination.root ? { root: tabDestination.root } : {}),
                };
                select(tx, pt);
              }
            },
            { save: false }
          );
          focusEditor(editor, { root: tabDestination.root });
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

/**
 * Moves focus on unhandled Tab and Shift+Tab keys between editor text, admitted
 * void controls, and optional external entries without intercepting plugin
 * shortcuts or nested editors.
 */
export const TabbablePlugin = definePlugin({
  build: () => [
    slotView('afterEditable', TabbableEffects),
    provide(pluginStoreFacet, {
      initialState: (): TabbablePluginState => ({
        globalEventListener: false,
        insertTabbableEntries: () => [],
        isTabbable: ({ editor, entry }) =>
          isElementNode(entry.node) &&
          Boolean(editor.state.schema.nodes[entry.node.type]?.void),
        query: () => true,
      }),
      key: 'tabbable',
    }),
  ],
  key: 'tabbable',
});

/** Compiled plugin definition for `TabbablePlugin`. */
export type TabbableDefinition = typeof TabbablePlugin;
