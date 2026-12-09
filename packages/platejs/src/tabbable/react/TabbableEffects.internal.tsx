import React from 'react';
import {
  type FocusableElement,
  isTabbable as isTabbableElement,
  tabbable,
} from 'tabbable';

import {
  NodeApi,
  PathApi,
  RangeApi,
  type EditorStateView,
  type Path,
  type Point,
} from '../../core';
import { closestShadowAware, getActiveElement } from '../../dom';
import {
  containsShadowAware,
  isDOMElement,
  isDOMNode,
} from '../../dom/plite-dom.internal';
import { useEditor, useEditorReadOnly, usePluginStore } from '../../react/core';
import { registerEditableKeyDownFallback } from '../../react/utils/editableKeyDown.internal';
import { TabbablePlugin } from './TabbablePlugin';
import type { TabbableEntry } from './TabbablePluginTypes';

const FOREIGN_CONTENTEDITABLE_SELECTOR =
  '[contenteditable]:not([contenteditable="false" i]):not([contenteditable="inherit" i]):not([data-editor="true"])';

type TabbableStop = {
  domNode: FocusableElement;
  path: Path;
};

function caretPointOutsideVoids(
  state: EditorStateView,
  path: Path,
  direction: 'backward' | 'forward'
) {
  const forward = direction === 'forward';
  let point = forward ? state.points.after(path) : state.points.get(path);
  let voidEntry = point && state.nodes.void({ at: point });

  while (voidEntry) {
    point = forward
      ? state.points.after(voidEntry[1])
      : state.points.before(voidEntry[1]);
    voidEntry = point && state.nodes.void({ at: point });
  }

  return point;
}

export function findTabDestination(
  state: EditorStateView,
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

    if (nextEntry && PathApi.equals(activeTabbableEntry.path, nextEntry.path)) {
      return { domNode: nextEntry.domNode, type: 'dom-node' };
    }

    const point = caretPointOutsideVoids(
      state,
      activeTabbableEntry.path,
      direction
    );

    if (
      nextEntry &&
      (!point ||
        (forward
          ? PathApi.isBefore(nextEntry.path, point.path)
          : PathApi.isAfter(nextEntry.path, point.path)))
    ) {
      return { domNode: nextEntry.domNode, type: 'dom-node' };
    }

    return point ? { point, type: 'point' } : null;
  }

  const selection = state.selection();
  const selectedNodes = state.selection.nodes();
  const selectionPath =
    (direction === 'forward'
      ? selectedNodes.at(-1)?.[1]
      : selectedNodes[0]?.[1]) ??
    (selection &&
      (direction === 'forward'
        ? RangeApi.end(selection)
        : RangeApi.start(selection)
      ).path) ??
    [];
  const nextEntry =
    direction === 'forward'
      ? tabbableEntries.find(
          (entry) => !PathApi.isBefore(entry.path, selectionPath)
        )
      : [...tabbableEntries]
          .reverse()
          .find((entry) => PathApi.isBefore(entry.path, selectionPath));

  return nextEntry ? { domNode: nextEntry.domNode, type: 'dom-node' } : null;
}

type TabbableDOMNode = ReturnType<typeof tabbable>[number];

const DOCUMENT_POSITION_DISCONNECTED = 1;
const DOCUMENT_POSITION_PRECEDING = 2;
const DOCUMENT_POSITION_FOLLOWING = 4;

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

  if (nodeA === nodeB) {
    return chainA.length - chainB.length;
  }

  const pos = nodeA.compareDocumentPosition(nodeB);

  if (pos & DOCUMENT_POSITION_DISCONNECTED) return 0;
  if (pos & DOCUMENT_POSITION_FOLLOWING) return -1;
  if (pos & DOCUMENT_POSITION_PRECEDING) return 1;

  return 0;
};

const isFocusableDOMElement = (
  node: Element | null
): node is FocusableElement =>
  isDOMElement(node) && typeof (node as FocusableElement).focus === 'function';

export function createTabIndexRestorationQueue() {
  const pending = new Map<
    TabbableDOMNode,
    { oldTabIndex: string | null; timeout: ReturnType<typeof setTimeout> }
  >();
  const restore = (domNode: TabbableDOMNode) => {
    const restoration = pending.get(domNode);

    if (!restoration) return;
    if (restoration.oldTabIndex !== null) {
      domNode.setAttribute('tabindex', restoration.oldTabIndex);
    } else {
      domNode.removeAttribute('tabindex');
    }
    pending.delete(domNode);
  };

  return {
    defer(domNode: TabbableDOMNode) {
      const pendingRestoration = pending.get(domNode);
      const oldTabIndex = pendingRestoration
        ? pendingRestoration.oldTabIndex
        : domNode.getAttribute('tabindex');

      if (pendingRestoration) clearTimeout(pendingRestoration.timeout);
      domNode.setAttribute('tabindex', '-1');

      const timeout = setTimeout(() => {
        restore(domNode);
      }, 0);
      pending.set(domNode, { oldTabIndex, timeout });
    },
    restoreAll() {
      for (const [domNode, { timeout }] of pending) {
        clearTimeout(timeout);
        restore(domNode);
      }
    },
  };
}

export function TabbableEffects() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const globalEventListener = usePluginStore(
    TabbablePlugin,
    'globalEventListener'
  );

  React.useEffect(() => {
    if (readOnly) return undefined;

    const editorDOMNode = editor.api.dom.editable();

    if (!editorDOMNode) return undefined;

    const tabIndexRestorationQueue = createTabIndexRestorationQueue();

    const handleTab = (
      event: KeyboardEvent,
      {
        externalOnly,
        preventTarget,
      }: {
        externalOnly: boolean;
        preventTarget: { preventDefault: () => void };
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

      const { insertTabbableEntries, isTabbable, query } = editor
        .plugin(TabbablePlugin)
        .store.get();
      const context = { editor, event };
      const activeElement = getActiveElement(editorDOMNode);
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

      const toTabbableEntry = (domNode: TabbableDOMNode) => {
        const foreignEditable = getEnclosingForeignEditable(domNode);

        if (foreignEditable && foreignEditable !== domNode) {
          return null;
        }

        const node = editor.api.dom.resolveNode(domNode);

        if (!node || !NodeApi.isDescendant(node)) return null;

        const path = editor.read.nodes.path(node);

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

      const defaultTabbableEntries = tabbableDOMNodes.flatMap((domNode) => {
        const entry = toTabbableEntry(domNode);

        return entry ? [entry] : [];
      });

      if (
        activeInEditorEntry &&
        !defaultTabbableEntries.some(
          (entry) => entry.domNode === activeInEditorEntry.domNode
        )
      ) {
        const insertIndex = defaultTabbableEntries.findIndex(
          (entry) =>
            PathApi.equals(entry.path, activeInEditorEntry.path) &&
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

      const tabbableEntries = [
        ...insertedTabbableEntries,
        ...defaultTabbableEntries,
      ].sort(
        (a, b) =>
          PathApi.compare(a.path, b.path) || a.path.length - b.path.length
      );

      const activeTabbableEntry =
        (focusableActive &&
          tabbableEntries.find((entry) => entry.domNode === focusableActive)) ??
        null;

      const tabDestination = editor.read((state) =>
        findTabDestination(state, {
          activeTabbableEntry,
          direction: event.shiftKey ? 'backward' : 'forward',
          tabbableEntries,
        })
      );

      if (tabDestination) {
        // native-override: Tab or Shift+Tab resolved an explicit editor or void stop so native browser tab order must not also advance focus
        preventTarget.preventDefault();

        switch (tabDestination.type) {
          case 'dom-node': {
            tabDestination.domNode.focus();

            break;
          }
          case 'point': {
            editor.update.selection.set({
              anchor: tabDestination.point,
              focus: tabDestination.point,
            });
            editor.api.dom.focus();

            break;
          }
        }

        return true;
      }

      for (const entry of defaultTabbableEntries) {
        tabIndexRestorationQueue.defer(entry.domNode);
      }

      return false;
    };

    const releaseFallback = registerEditableKeyDownFallback(
      editorDOMNode,
      (event) =>
        handleTab(event.nativeEvent, {
          externalOnly: false,
          preventTarget: event,
        })
    );

    const { ownerDocument } = editorDOMNode;
    const externalHandler = (event: KeyboardEvent) => {
      handleTab(event, {
        externalOnly: true,
        preventTarget: event,
      });
    };

    if (globalEventListener) {
      ownerDocument.addEventListener('keydown', externalHandler, false);
    }

    return () => {
      releaseFallback();
      if (globalEventListener) {
        ownerDocument.removeEventListener('keydown', externalHandler, false);
      }
      tabIndexRestorationQueue.restoreAll();
    };
  }, [editor, globalEventListener, readOnly]);

  return null;
}
