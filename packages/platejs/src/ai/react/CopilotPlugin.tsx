'use client';

import React from 'react';
import { createPortal } from 'react-dom';

import {
  definePlugin,
  getPluginStore,
  speculativeLanes,
  type StateStore,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import {
  domEvents,
  getEditableElement,
  isEditorFocused,
  resolveDOMNode,
} from '../../dom';
import { type SlotProps, slotView, useEditor } from '../../react';
import { getRootOwner } from '../plugin/aiDraftRuntime.internal';
import {
  BaseCopilotPlugin,
  type BaseCopilotPluginOptions,
  buildBaseCopilotNodes,
} from '../plugin/BaseCopilotPlugin';
import { ensureCopilotController } from '../plugin/copilotController.internal';
import {
  type BaseCopilotPluginState,
  COPILOT_LANE_ID,
} from '../plugin/copilotTypes.internal';

export {
  copilotAccept,
  copilotAcceptNextWord,
  copilotReject,
  copilotSetBlockSuggestion,
  copilotStop,
  copilotTriggerSuggestion,
} from '../plugin/BaseCopilotPlugin';

const useIsoLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

const isElementDomWritable = (element: HTMLElement): boolean =>
  element.isConnected &&
  element.getAttribute('contenteditable') !== 'false' &&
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

function attachCopilotDomElement(
  ctrl: ReturnType<typeof ensureCopilotController>,
  owner: ReturnType<typeof getRootOwner>,
  element: HTMLElement
): () => void {
  const unregister = ctrl.registerDomAdapter({
    isFocused: () => isEditorFocused(owner) || isElementDomFocused(element),
    isWritable: () => isElementDomWritable(element),
  });
  const refresh = () => {
    if (!ctrl.isWritable()) ctrl.stop();
  };
  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver((records) => {
      if (
        records.some(
          (r) =>
            r.type === 'attributes' &&
            r.target === element &&
            (r.attributeName === 'contenteditable' ||
              r.attributeName === 'data-readonly' ||
              r.attributeName === 'aria-readonly' ||
              r.attributeName === 'aria-disabled')
        )
      ) {
        refresh();
      }
    });
    observer.observe(element, {
      attributeFilter: [
        'contenteditable',
        'data-readonly',
        'aria-readonly',
        'aria-disabled',
      ],
      attributes: true,
    });
  }
  refresh();
  return () => {
    observer?.disconnect();
    unregister();
  };
}

function CopilotWrapRoot({ children }: SlotProps): React.ReactElement {
  const editor = useEditor();
  const owner = getRootOwner(editor);
  const ctrl = ensureCopilotController(owner);
  const store = getPluginStore(
    owner,
    'copilot'
  ) as unknown as StateStore<BaseCopilotPluginState>;
  const attachmentRef = React.useRef<{
    detach: () => void;
    element: HTMLElement;
  } | null>(null);

  useIsoLayoutEffect(() => {
    const element = getEditableElement(owner) ?? null;
    if (attachmentRef.current?.element !== element) {
      attachmentRef.current?.detach();
      attachmentRef.current = element
        ? { detach: attachCopilotDomElement(ctrl, owner, element), element }
        : null;
    }
    if (!ctrl.isWritable()) ctrl.stop();
  });

  useIsoLayoutEffect(() => {
    const unsubscribeConfigure = owner.onConfigure(() => {
      if (!ctrl.isWritable()) ctrl.stop();
    });
    return () => {
      unsubscribeConfigure();
      attachmentRef.current?.detach();
      attachmentRef.current = null;
    };
  }, [ctrl, owner]);

  const [ghostRevision, setGhostRevision] = React.useState(0);
  useIsoLayoutEffect(() => {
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

  const syncPortalHostRef = React.useRef<() => void>(() => {});

  const resolveAndSyncPortalHost = React.useCallback(() => {
    const state = store.get();
    const hasGhost =
      state.suggestionNodes.length > 0 &&
      typeof state.renderGhostText === 'function';
    const editable = getEditableElement(owner) ?? null;
    const activeLane = speculativeLanes(owner).find(
      (lane) => lane.id === COPILOT_LANE_ID
    );
    const laneRoot =
      (activeLane ? selectionRoot(activeLane.at) : undefined) ?? 'main';
    const editableRoot = editable?.getAttribute('data-editor-root') ?? 'main';

    if (!hasGhost || !editable || laneRoot !== editableRoot) {
      if (portalStore.current) {
        portalStore.current.remove();
        portalStore.set(null);
      }
      return null;
    }

    let target: HTMLElement | null = null;
    if (state.suggestionNodeKey !== null) {
      target = resolveDOMNode(owner, state.suggestionNodeKey);
      if (!target) {
        const keyStr = String(state.suggestionNodeKey)
          .replaceAll('\\', '\\\\')
          .replaceAll('"', '\\"');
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
      return editable;
    }
    portalStore.current?.remove();
    const span = mountParent.ownerDocument.createElement('span');
    span.setAttribute('data-editor-decoration-widget', 'true');
    span.setAttribute('data-copilot-ghost-host', 'true');
    span.setAttribute('data-foreign-surface', 'copilot-ghost');
    span.setAttribute('contenteditable', 'false');
    mountParent.appendChild(span);
    portalStore.set(span);
    return editable;
  }, [owner, portalStore, store]);

  useIsoLayoutEffect(() => {
    syncPortalHostRef.current = () => {
      resolveAndSyncPortalHost();
    };
    resolveAndSyncPortalHost();
  });

  React.useEffect(() => {
    void ghostRevision;
    const editable = resolveAndSyncPortalHost();
    if (!editable || typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver((records) => {
      if (records.some((r) => r.type === 'childList')) {
        syncPortalHostRef.current();
      }
    });
    observer.observe(editable, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [ghostRevision, resolveAndSyncPortalHost]);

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

  return (
    <>
      {children}
      {portalHost && activeHasGhost && ActiveGhost
        ? createPortal(<ActiveGhost />, portalHost)
        : null}
    </>
  );
}

/**
 * React plugin for inline ghost-text completions backed by `BaseCopilotPlugin`
 * and `SpeculativeLane`, adding the DOM ghost portal and focus/read-only view observer.
 */
export const CopilotPlugin =
  /*#__PURE__*/
  definePlugin<BaseCopilotPluginOptions>({
    build: ({ options }) => [
      ...buildBaseCopilotNodes(options),
      slotView('wrapRoot', CopilotWrapRoot),
      domEvents({
        blur: ({ editor }) => {
          ensureCopilotController(editor).onBlur();
        },
        compositionend: ({ editor }) => {
          ensureCopilotController(editor).onCompositionEnd();
        },
        compositionstart: ({ editor }) => {
          ensureCopilotController(editor).onCompositionStart();
        },
        mousedown: ({ editor }) => {
          ensureCopilotController(editor).onMouseDown();
        },
      }),
    ],
    key: BaseCopilotPlugin.key,
    options: {
      initialState: undefined,
      shortcuts: undefined,
    },
  });
