'use client';

import React from 'react';
import { createPortal } from 'react-dom';

import {
  type ElementNode,
  getEditableElement,
  getPluginStore,
  getSpeculativeLane,
  nodeGet,
  provide,
  slotFacet,
  subscribeEditorViewState,
} from '../../../core';
import { getRootOwner } from '../../../features/ai/aiDraftRuntime.internal';
import { BaseCopilotPlugin } from '../../../features/ai/BaseCopilotPlugin';
import { ensureCopilotController } from '../../../features/ai/copilotController.internal';
import {
  type BaseCopilotPluginState,
  COPILOT_LANE_ID,
} from '../../../features/ai/copilotTypes.internal';
import { ElementContext, useEditor } from '../../../react/primitives';
import { withReactExtensions } from '../../../react/react-facets';

export {
  copilotAccept,
  copilotAcceptNextWord,
  copilotReject,
  copilotSetBlockSuggestion,
  copilotStop,
  copilotTriggerSuggestion,
} from '../../../features/ai/BaseCopilotPlugin';

const isElementDomWritable = (element: HTMLElement): boolean =>
  element.isConnected &&
  element.getAttribute('data-readonly') !== 'true' &&
  element.getAttribute('aria-readonly') !== 'true' &&
  element.getAttribute('aria-disabled') !== 'true';

const isElementDomFocused = (element: HTMLElement): boolean => {
  if (!element.isConnected) return false;
  const rootNode = element.getRootNode();
  const active =
    rootNode.nodeType === 11
      ? (rootNode as ShadowRoot).activeElement
      : element.ownerDocument?.activeElement;
  if (!active) return false;
  if (active === element) return true;
  if (!element.contains(active)) return false;
  const nearestEditor = active.closest?.('[data-editor="true"]');
  if (nearestEditor && nearestEditor !== element) return false;
  let cursor: Element | null = active;
  while (cursor && cursor !== element) {
    const ce = cursor.getAttribute('contenteditable');
    if (ce === 'false') return false;
    if (ce === 'true' || ce === '' || ce === 'plaintext-only') break;
    cursor = cursor.parentElement;
  }
  return true;
};

function CopilotGhostPortal({
  ActiveGhost,
  blockIndex,
  element,
  portalHost,
}: Readonly<{
  ActiveGhost: React.ComponentType;
  blockIndex: number;
  element: ElementNode | null;
  portalHost: HTMLElement;
}>) {
  const elementContextValue = React.useMemo(
    () => (element ? { element, path: [blockIndex] } : null),
    [blockIndex, element]
  );

  return createPortal(
    elementContextValue ? (
      <ElementContext.Provider value={elementContextValue}>
        <ActiveGhost />
      </ElementContext.Provider>
    ) : (
      <ActiveGhost />
    ),
    portalHost
  );
}

function attachCopilotDomElement(
  ctrl: ReturnType<typeof ensureCopilotController>,
  element: HTMLElement
): () => void {
  const unregister = ctrl.registerDomAdapter({
    isFocused: () => isElementDomFocused(element),
    isWritable: () => isElementDomWritable(element),
  });
  const refresh = () => {
    if (!ctrl.isWritable()) ctrl.stop();
  };
  const observer = new MutationObserver(refresh);
  observer.observe(element, {
    attributes: true,
    attributeFilter: ['data-readonly', 'aria-readonly', 'aria-disabled'],
  });
  refresh();
  return () => {
    observer.disconnect();
    unregister();
  };
}

function CopilotWrapRoot({
  children,
  editableRef,
}: {
  readonly children?: React.ReactNode;
  readonly editableRef: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement {
  const editor = useEditor();
  const owner = getRootOwner(editor);
  const ctrl = ensureCopilotController(owner);
  const store = getPluginStore<BaseCopilotPluginState>(owner, 'copilot');
  const attachmentRef = React.useRef<{
    detach: () => void;
    element: HTMLElement;
  } | null>(null);

  React.useLayoutEffect(() => {
    const element = editableRef.current;
    if (attachmentRef.current?.element !== element) {
      attachmentRef.current?.detach();
      attachmentRef.current = element
        ? { detach: attachCopilotDomElement(ctrl, element), element }
        : null;
    }
    if (!ctrl.isWritable()) ctrl.stop();
  });

  React.useLayoutEffect(() => {
    const unsubscribeReadOnly = subscribeEditorViewState(owner, () => {
      if (!ctrl.isWritable()) ctrl.stop();
    });
    return () => {
      unsubscribeReadOnly();
      attachmentRef.current?.detach();
      attachmentRef.current = null;
    };
  }, [ctrl, owner]);

  const [ghostRevision, setGhostRevision] = React.useState(0);
  React.useLayoutEffect(() => {
    let prev = store.get();
    const unsubStore = store.subscribe(() => {
      const next = store.get();
      if (
        next.suggestionNodeKey !== prev.suggestionNodeKey ||
        next.suggestionNodes !== prev.suggestionNodes ||
        next.renderGhostText !== prev.renderGhostText
      ) {
        prev = next;
        setGhostRevision((v) => v + 1);
      }
    });
    const unsubEd = owner.subscribe(() => {
      if (store.get().suggestionNodes.length > 0) {
        setGhostRevision((v) => v + 1);
      }
    });
    return () => {
      unsubStore();
      unsubEd();
    };
  }, [owner, store]);

  const [portalStore] = React.useState(() => {
    const listeners = new Set<() => void>();
    const s = {
      current: null as HTMLElement | null,
      set: (next: HTMLElement | null) => {
        if (s.current === next) return;
        s.current = next;
        for (const listener of [...listeners]) listener();
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    return s;
  });
  const portalHost = React.useSyncExternalStore(
    portalStore.subscribe,
    () => portalStore.current,
    () => null
  );

  React.useEffect(() => {
    void ghostRevision;
    const state = store.get();
    const hasGhost =
      state.suggestionNodes.length > 0 &&
      typeof state.renderGhostText === 'function';
    const editable = editableRef?.current ?? getEditableElement(owner) ?? null;
    const laneAnchor = getSpeculativeLane(owner, COPILOT_LANE_ID)?.anchor;
    const laneRoot = laneAnchor?.root ?? 'main';
    const editableRoot = editable?.getAttribute('data-editor-root') ?? 'main';

    if (!hasGhost || !editable || laneRoot !== editableRoot) {
      if (portalStore.current) {
        portalStore.current.remove();
        portalStore.set(null);
      }
      return undefined;
    }

    const syncPortalHost = () => {
      let target: HTMLElement | null = null;
      if (state.suggestionNodeKey !== null) {
        const keyStr = String(state.suggestionNodeKey);
        const matches = editable.querySelectorAll(
          `[data-editor-node-key="${keyStr}"], [data-node-key="${keyStr}"], [data-widget-key="${keyStr}"]`
        );
        for (const el of matches) {
          const candidate = el as HTMLElement;
          if (candidate.querySelector('li')) {
            target = candidate;
            break;
          }
          target ??= candidate;
        }
      }
      if (target) {
        const listItem =
          target.tagName === 'LI' ? target : target.querySelector('li');
        if (listItem && editable.contains(listItem)) target = listItem;
      }
      const mountParent = target ?? editable;
      if (
        portalStore.current?.parentElement === mountParent &&
        portalStore.current.isConnected
      ) {
        if (mountParent.lastChild !== portalStore.current) {
          mountParent.appendChild(portalStore.current);
        }
        return;
      }
      portalStore.current?.remove();
      const span = mountParent.ownerDocument.createElement('span');
      span.setAttribute('data-editor-decoration-widget', 'true');
      span.setAttribute('data-copilot-ghost-host', 'true');
      span.setAttribute('contenteditable', 'false');
      mountParent.appendChild(span);
      portalStore.set(span);
    };

    syncPortalHost();
    if (typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(syncPortalHost);
    observer.observe(editable, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [
    children,
    editableRef,
    ghostRevision,
    owner,
    portalHost,
    portalStore,
    store,
  ]);

  React.useEffect(
    () => () => {
      portalStore.current?.remove();
      portalStore.current = null;
    },
    [portalStore]
  );

  const activeState = store.get();
  const ActiveGhost = activeState.renderGhostText as React.ComponentType | null;
  const activeHasGhost =
    activeState.suggestionNodes.length > 0 && typeof ActiveGhost === 'function';
  const ghostAnchor = activeHasGhost
    ? getSpeculativeLane(owner, COPILOT_LANE_ID)?.anchor
    : undefined;
  const ghostBlockIndex =
    ghostAnchor?.kind === 'point' ? (ghostAnchor.at.path[0] ?? 0) : 0;
  const ghostRoot =
    ghostAnchor?.root && ghostAnchor.root !== 'main'
      ? ghostAnchor.root
      : undefined;
  const ghostElement = activeHasGhost
    ? nodeGet(owner, [ghostBlockIndex], ghostRoot)
    : null;
  const validGhostElement =
    ghostElement &&
    typeof ghostElement === 'object' &&
    'children' in ghostElement
      ? (ghostElement as ElementNode)
      : null;

  return (
    <>
      {children}
      {portalHost && activeHasGhost && ActiveGhost ? (
        <CopilotGhostPortal
          ActiveGhost={ActiveGhost}
          blockIndex={ghostBlockIndex}
          element={validGhostElement}
          portalHost={portalHost}
        />
      ) : null}
    </>
  );
}

/**
 * React plugin for inline ghost-text completions backed by `BaseCopilotPlugin`
 * and `SpeculativeLane`, adding the DOM ghost portal and focus/read-only view observer.
 */
export const CopilotPlugin =
  /*#__PURE__*/
  withReactExtensions(BaseCopilotPlugin, () => [
    provide(slotFacet, {
      component: CopilotWrapRoot,
      name: 'wrapRoot',
      pluginKey: 'copilot',
    }),
  ]);
