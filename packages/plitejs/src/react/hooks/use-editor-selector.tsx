import {
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { EditorCommit, NamedRootKey, NodeKey } from '../..';
import { keyMovedAt } from '../../core/commit';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { isEditorLensView } from '../../core/lens-host';
import { runEditorObserver } from '../../core/lifecycle-error';
import { toPublicRoot } from '../../core/public-root';
import {
  getActiveCaretRoot,
  subscribeActiveCaretRoot,
} from '../../core/public-state';
import { sameResult } from '../../core/same-result';
import {
  type EditorSelectorDependencies,
  normalizeSelectorDependencies,
  selectorDependenciesSubscriptionKey,
} from '../../core/selector-dependencies';
import { createEditorSelectorStore } from '../../core/selector-store';
import type { AnyEditor, BaseEditor } from '../../interfaces/editor';
import { PliteEditingAreaContext } from '../context';
import type { EditorContextValue } from '../plugin/with-react';
import { recordPliteReactRender } from '../render-profiler';
import { useOptionalPliteViewContext } from '../view-context';
import { useEditorContext } from './use-editor-context';
import { useGenericSelector } from './use-generic-selector';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';
import { useOptionalPliteRuntimeContext } from './use-plite-runtime';

type Callback = (change?: EditorCommit) => void;

export const callShouldUpdate = <TChange,>(
  editor: BaseEditor<any, any>,
  shouldUpdate: ((change?: TChange) => boolean) | undefined,
  change: TChange | undefined
) => {
  let changed = true;

  runEditorObserver(editor, 'commit-listener', () => {
    changed = shouldUpdate?.(change) ?? true;
  });

  return changed;
};

type DeferredCallbackPayload = {
  change?: EditorCommit;
};

type ContextEditor = EditorContextValue;

export interface InternalEditorSelectorOptions<T = unknown> {
  deferred?: boolean;
  equalityFn?: (a: T, b: T) => boolean;
  includeRootOrderChanges?: boolean;
  profileId?: string;
  runtimeEventSource?: 'node' | 'render' | 'text-flow';
  nodeKey?: NodeKey | null;
  nodeKeys?: readonly NodeKey[] | null;
  shouldUpdate?: (change?: EditorCommit) => boolean;
}

export type EditorSelectorContextValue = {
  addCommitListener?: (callback: Callback) => () => void;
  addEventListener: (
    callback: Callback,
    options?: InternalEditorSelectorOptions
  ) => () => void;
  addInvalidationListener?: (
    callback: (nodeKeys: readonly NodeKey[]) => void
  ) => () => void;
  flushDeferred: () => void;
  invalidate: (nodeKeys: readonly NodeKey[]) => void;
};

/** Commit and view-state subscription options for `useEditorSelector`. */
export type UseEditorSelectorOptions<T = unknown> = {
  dependsOn?: EditorSelectorDependencies;
  equalityFn?: (a: T, b: T) => boolean;
};

const getSelectorProfileId = (
  profileId: string | undefined,
  nodeKey: NodeKey | null | undefined,
  phase: 'check' | 'notify'
) => `selector-${profileId ?? (nodeKey ? 'runtime' : 'global')}-${phase}`;

const scheduleMicrotask =
  typeof queueMicrotask === 'function'
    ? queueMicrotask
    : (callback: () => void) => {
        void Promise.resolve().then(callback);
      };

const queueDeferredCallback = (
  queue: Map<Callback, DeferredCallbackPayload>,
  callback: Callback,
  change?: EditorCommit
) => {
  const existing = queue.get(callback);

  queue.set(callback, {
    change: change ?? existing?.change,
  });
};

export function useRequiredEditorSelectorContext() {
  const context = useOptionalPliteViewContext()?.selectorContext ?? null;
  if (!context) {
    throw new Error(
      `The \`useEditorSelector\` hook must be used inside <EditorRoot>.`
    );
  }

  return context;
}

export function useInternalEditorSelector<T>(
  selector: (editor: ContextEditor) => T,
  {
    deferred,
    equalityFn,
    includeRootOrderChanges,
    profileId,
    runtimeEventSource,
    nodeKey,
    nodeKeys,
    shouldUpdate,
  }: InternalEditorSelectorOptions<T> = {}
): T {
  const { addEventListener } = useRequiredEditorSelectorContext();

  const editor = useEditorContext();
  const genericSelector = useCallback(
    () => selector(editor),
    [editor, selector]
  );
  const [selectedState, update] = useGenericSelector(
    genericSelector,
    equalityFn
  );
  const updateFromCommit = useCallback(() => {
    update();
  }, [update]);
  const shouldUpdateRef = useRef(shouldUpdate);

  useIsomorphicLayoutEffect(() => {
    const changed = shouldUpdateRef.current !== shouldUpdate;

    shouldUpdateRef.current = shouldUpdate;

    if (changed) update();
  }, [shouldUpdate, update]);

  const shouldUpdateWithEditor = useCallback(
    (change?: EditorCommit) =>
      callShouldUpdate(editor, shouldUpdateRef.current, change),
    [editor]
  );

  useIsomorphicLayoutEffect(() => {
    const unsubscribe = addEventListener(updateFromCommit, {
      deferred,
      includeRootOrderChanges,
      profileId,
      runtimeEventSource,
      nodeKey,
      nodeKeys,
      shouldUpdate: shouldUpdateWithEditor,
    });
    update();
    return unsubscribe;
  }, [
    addEventListener,
    deferred,
    editor,
    includeRootOrderChanges,
    nodeKey,
    nodeKeys,
    profileId,
    runtimeEventSource,
    shouldUpdateWithEditor,
    update,
    updateFromCommit,
  ]);

  return selectedState;
}

const MISSING_SELECTOR_CONTEXT_ERROR =
  'The `useEditorSelector` hook must be used inside <EditorRoot>.';

/**
 * Subscribe to editor commits and view-state changes and derive a render value
 * from the active context editor or an explicit editor instance.
 *
 * Scope updates with `dependsOn` using commit kinds, state fields, node keys,
 * or view-state tokens (`'authored'`, `'composing'`, `'focused'`, `'readOnly'`,
 * `'view'`). Omitting `dependsOn` subscribes to commits and all view-state
 * changes (including focus and composition).
 */
export function useEditorSelector<T>(
  selector: (editor: ContextEditor) => T,
  options?: UseEditorSelectorOptions<T>
): T;
export function useEditorSelector<T, TEditor extends AnyEditor = AnyEditor>(
  editor: TEditor,
  selector: (editor: TEditor) => T,
  options?: UseEditorSelectorOptions<T>
): T;
export function useEditorSelector<T>(
  arg0: AnyEditor | ((editor: ContextEditor) => T),
  arg1?: ((editor: AnyEditor) => T) | UseEditorSelectorOptions<T>,
  arg2?: UseEditorSelectorOptions<T>
): T {
  const hasExplicitEditor = typeof arg0 !== 'function';
  const explicitEditor = hasExplicitEditor ? arg0 : undefined;
  const selector = (hasExplicitEditor ? arg1 : arg0) as (
    editor: AnyEditor
  ) => T;
  const { dependsOn, equalityFn = sameResult } = ((hasExplicitEditor
    ? arg2
    : arg1) ?? {}) as UseEditorSelectorOptions<T>;
  const normalizedDeps = normalizeSelectorDependencies(dependsOn);
  const subscriptionKey = selectorDependenciesSubscriptionKey(normalizedDeps);
  const viewContext = useOptionalPliteViewContext();
  const selectorContext = viewContext?.selectorContext ?? null;
  const contextEditor = viewContext?.editor ?? null;
  const insideEditingArea = useContext(PliteEditingAreaContext);
  const runtimeContext = useOptionalPliteRuntimeContext();

  if (!hasExplicitEditor && (!selectorContext || !contextEditor)) {
    throw new Error(MISSING_SELECTOR_CONTEXT_ERROR);
  }

  const usesProviderContext =
    !hasExplicitEditor &&
    (insideEditingArea ||
      !runtimeContext ||
      (contextEditor !== null && isEditorLensView(contextEditor)));
  const owner =
    !hasExplicitEditor && !usesProviderContext && runtimeContext
      ? getEditorRuntimeOwner(runtimeContext.runtime)
      : null;
  const fallbackRoot =
    !hasExplicitEditor && contextEditor
      ? contextEditor.read.view.root()
      : undefined;
  const resolveTarget = useCallback((): AnyEditor => {
    if (explicitEditor) return explicitEditor;
    if (usesProviderContext || !runtimeContext || !owner) {
      return contextEditor as AnyEditor;
    }
    const activeRoot = getActiveCaretRoot(owner);
    const targetRoot =
      activeRoot !== null ? toPublicRoot(activeRoot) : fallbackRoot;

    return runtimeContext.rootEditor(targetRoot);
  }, [
    contextEditor,
    explicitEditor,
    fallbackRoot,
    owner,
    runtimeContext,
    usesProviderContext,
  ]);

  const [store] = useState(() => createEditorSelectorStore<T>(normalizedDeps));

  const subscribe = useCallback(
    (listener: () => void) =>
      store.subscribe(listener, normalizedDeps, {
        hasExplicitEditor,
        resolve: resolveTarget,
        subscribeTarget:
          !hasExplicitEditor && owner
            ? (onTargetChange) =>
                subscribeActiveCaretRoot(owner, onTargetChange)
            : undefined,
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subscriptionKey encodes wantsCommits + viewSub; store.commit updates committedDeps in layout effect
    [hasExplicitEditor, owner, resolveTarget, store, subscriptionKey]
  );

  const readSnapshot = () =>
    store.read(
      resolveTarget(),
      selector,
      equalityFn,
      normalizedDeps,
      MISSING_SELECTOR_CONTEXT_ERROR
    );

  const value = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
  const renderedRevision = store.getRevision();

  useIsomorphicLayoutEffect(() => {
    store.commit(
      resolveTarget(),
      selector,
      equalityFn,
      value,
      renderedRevision,
      normalizedDeps
    );
  });

  return value;
}

type ListenerBucket = Callback | Set<Callback>;

const addBucketListener = (
  map: Map<NodeKey, ListenerBucket>,
  key: NodeKey,
  callback: Callback
) => {
  const existing = map.get(key);

  if (!existing) {
    map.set(key, callback);
  } else if (typeof existing === 'function') {
    if (existing !== callback) {
      map.set(key, new Set([existing, callback]));
    }
  } else {
    existing.add(callback);
  }
};

const removeBucketListener = (
  map: Map<NodeKey, ListenerBucket>,
  key: NodeKey,
  callback: Callback
) => {
  const current = map.get(key);

  if (current === callback) {
    map.delete(key);
  } else if (current && typeof current !== 'function') {
    current.delete(callback);
    if (current.size === 0) {
      map.delete(key);
    }
  }
};

const collectBucket = (
  bucket: ListenerBucket | undefined,
  out: Set<Callback>
) => {
  if (!bucket) return;
  if (typeof bucket === 'function') {
    out.add(bucket);
  } else {
    bucket.forEach((listener) => out.add(listener));
  }
};

export function useEditorSelectorContext() {
  const commitListeners = useRef(new Set<Callback>());
  const eventListeners = useRef(new Set<Callback>());
  const invalidationListeners = useRef(
    new Set<(nodeKeys: readonly NodeKey[]) => void>()
  );
  const runtimeEventListeners = useRef(new Map<NodeKey, ListenerBucket>());
  const runtimeRenderEventListeners = useRef(
    new Map<NodeKey, ListenerBucket>()
  );
  const runtimeTextFlowEventListeners = useRef(
    new Map<NodeKey, ListenerBucket>()
  );
  const rootOrderRuntimeEventListeners = useRef(new Set<Callback>());
  const deferredEventListeners = useRef(
    new Map<Callback, DeferredCallbackPayload>()
  );
  const deferredFlushScheduled = useRef(false);

  const flushDeferred = useCallback(() => {
    deferredFlushScheduled.current = false;
    deferredEventListeners.current.forEach((payload, listener) => {
      listener(payload.change);
    });
    deferredEventListeners.current.clear();
  }, []);

  const scheduleDeferredFlush = useCallback(() => {
    if (deferredFlushScheduled.current) {
      return;
    }

    deferredFlushScheduled.current = true;
    scheduleMicrotask(flushDeferred);
  }, [flushDeferred]);

  const collectInvalidated = useCallback((nodeKeys: readonly NodeKey[]) => {
    const listeners = new Set<Callback>();

    for (const nodeKey of nodeKeys) {
      collectBucket(runtimeEventListeners.current.get(nodeKey), listeners);
      collectBucket(
        runtimeRenderEventListeners.current.get(nodeKey),
        listeners
      );
      collectBucket(
        runtimeTextFlowEventListeners.current.get(nodeKey),
        listeners
      );
    }

    return listeners;
  }, []);

  const invalidate = useCallback(
    (nodeKeys: readonly NodeKey[]) => {
      collectInvalidated(nodeKeys).forEach((listener) => {
        listener();
      });
      if (invalidationListeners.current.size > 0 && nodeKeys.length > 0) {
        invalidationListeners.current.forEach((listener) => {
          listener(nodeKeys);
        });
      }

      if (deferredEventListeners.current.size > 0) {
        scheduleDeferredFlush();
      }
    },
    [collectInvalidated, scheduleDeferredFlush]
  );

  const addCommitListener = useCallback((callback: Callback) => {
    commitListeners.current.add(callback);

    return () => {
      commitListeners.current.delete(callback);
    };
  }, []);

  const addInvalidationListener = useCallback(
    (callback: (nodeKeys: readonly NodeKey[]) => void) => {
      invalidationListeners.current.add(callback);

      return () => {
        invalidationListeners.current.delete(callback);
      };
    },
    []
  );

  const onChange = useCallback(
    (
      change?: EditorCommit,
      invalidatedNodeKeys: readonly NodeKey[] = [],
      root?: NamedRootKey
    ) => {
      if (commitListeners.current.size > 0) {
        commitListeners.current.forEach((listener) => {
          listener(change);
        });
      }
      eventListeners.current.forEach((listener) => {
        listener(change);
      });

      const shouldRouteRootOrderRuntimeListeners = Boolean(
        rootOrderRuntimeEventListeners.current.size &&
        change?.changed.hasAny('root-order')
      );
      const runtimeCallbacks = new Set<Callback>();
      const invalidatedRuntimeCallbacks =
        collectInvalidated(invalidatedNodeKeys);
      const collect = (
        listeners: Map<NodeKey, ListenerBucket>,
        keys: readonly NodeKey[]
      ) => {
        for (const key of keys) {
          collectBucket(listeners.get(key), runtimeCallbacks);
        }
      };

      if (!change) {
        for (const map of [
          runtimeEventListeners.current,
          runtimeRenderEventListeners.current,
          runtimeTextFlowEventListeners.current,
        ]) {
          map.forEach((bucket) => {
            collectBucket(bucket, runtimeCallbacks);
          });
        }
      } else {
        const nodes = runtimeEventListeners.current;
        const renders = runtimeRenderEventListeners.current;
        const textFlows = runtimeTextFlowEventListeners.current;
        const syncedTextOnlyChange =
          renders.size > 0 &&
          change.changed.hasAny('text') &&
          !change.tags.includes('historic') &&
          !change.changed.hasAny('structure') &&
          !change.changed.hasAny('properties');

        if (
          nodes.size ||
          textFlows.size ||
          (renders.size && !syncedTextOnlyChange)
        ) {
          const keys = change.changed.nodeKeysAll('node');
          if (nodes.size) collect(nodes, keys);
          if (textFlows.size) collect(textFlows, keys);
          if (!syncedTextOnlyChange && renders.size) collect(renders, keys);
        }
        if (textFlows.size && change.changed.hasAny('structure')) {
          collect(textFlows, change.changed.nodeKeysAll('presence'));
        }
        if (nodes.size || textFlows.size) {
          const selectionKeys = change.changed.nodeKeysAll('selection');
          if (nodes.size) collect(nodes, selectionKeys);
          if (textFlows.size) collect(textFlows, selectionKeys);
        }
        if (nodes.size && change.changed.has('structure', root)) {
          for (const [key, bucket] of nodes) {
            if (keyMovedAt(change.changed, key, root)) {
              collectBucket(bucket, runtimeCallbacks);
            }
          }
        }
      }
      invalidatedRuntimeCallbacks.forEach((listener) => {
        runtimeCallbacks.add(listener);
      });
      if (shouldRouteRootOrderRuntimeListeners) {
        rootOrderRuntimeEventListeners.current.forEach((listener) => {
          runtimeCallbacks.add(listener);
        });
      }

      runtimeCallbacks.forEach((listener) => {
        listener(
          invalidatedRuntimeCallbacks.has(listener) ? undefined : change
        );
      });

      if (deferredEventListeners.current.size > 0) {
        scheduleDeferredFlush();
      }
    },
    [collectInvalidated, scheduleDeferredFlush]
  );

  const addEventListener = useCallback(
    (
      callbackProp: Callback,
      {
        deferred = false,
        includeRootOrderChanges = false,
        profileId,
        runtimeEventSource = 'node',
        nodeKey = null,
        nodeKeys = null,
        shouldUpdate,
      }: InternalEditorSelectorOptions = {}
    ) => {
      const singleNodeKey =
        nodeKeys && nodeKeys.length === 1
          ? nodeKeys[0]
          : !nodeKeys && nodeKey
            ? nodeKey
            : null;
      const subscribedNodeKeys =
        singleNodeKey !== null
          ? null
          : nodeKeys && nodeKeys.length > 0
            ? [...new Set(nodeKeys)]
            : null;
      const profileNodeKey = singleNodeKey ?? nodeKey;
      const shouldNotify = (change?: EditorCommit) => {
        recordPliteReactRender({
          id: getSelectorProfileId(profileId, profileNodeKey, 'check'),
          kind: 'selector',
          nodeKey: profileNodeKey,
        });

        return shouldUpdate ? shouldUpdate(change) : true;
      };
      let isSubscribed = true;
      const queuedCallback = deferred
        ? (change?: EditorCommit) => {
            if (isSubscribed) {
              callbackProp(change);
            }
          }
        : callbackProp;
      const callback = deferred
        ? (change?: EditorCommit) => {
            if (shouldNotify(change)) {
              recordPliteReactRender({
                id: getSelectorProfileId(profileId, profileNodeKey, 'notify'),
                kind: 'selector',
                nodeKey: profileNodeKey,
              });
              queueDeferredCallback(
                deferredEventListeners.current,
                queuedCallback,
                change
              );
            }
          }
        : (change?: EditorCommit) => {
            if (shouldNotify(change)) {
              recordPliteReactRender({
                id: getSelectorProfileId(profileId, profileNodeKey, 'notify'),
                kind: 'selector',
                nodeKey: profileNodeKey,
              });
              callbackProp(change);
            }
          };

      recordPliteReactRender({
        id:
          singleNodeKey !== null || subscribedNodeKeys
            ? 'selector-subscription-runtime'
            : deferred
              ? 'selector-subscription-deferred'
              : 'selector-subscription-global',
        kind: 'selector',
        nodeKey: profileNodeKey,
      });

      if (singleNodeKey !== null) {
        const listenerMap =
          runtimeEventSource === 'render'
            ? runtimeRenderEventListeners.current
            : runtimeEventSource === 'text-flow'
              ? runtimeTextFlowEventListeners.current
              : runtimeEventListeners.current;

        addBucketListener(listenerMap, singleNodeKey, callback);
        if (includeRootOrderChanges) {
          rootOrderRuntimeEventListeners.current.add(callback);
        }

        return () => {
          if (!isSubscribed) return;
          isSubscribed = false;
          deferredEventListeners.current.delete(queuedCallback);
          removeBucketListener(listenerMap, singleNodeKey, callback);
          if (includeRootOrderChanges) {
            rootOrderRuntimeEventListeners.current.delete(callback);
          }
        };
      }

      if (subscribedNodeKeys) {
        const listenerMap =
          runtimeEventSource === 'render'
            ? runtimeRenderEventListeners.current
            : runtimeEventSource === 'text-flow'
              ? runtimeTextFlowEventListeners.current
              : runtimeEventListeners.current;

        for (const subscribedNodeKey of subscribedNodeKeys) {
          addBucketListener(listenerMap, subscribedNodeKey, callback);
        }

        if (includeRootOrderChanges) {
          rootOrderRuntimeEventListeners.current.add(callback);
        }

        return () => {
          if (!isSubscribed) return;
          isSubscribed = false;
          deferredEventListeners.current.delete(queuedCallback);
          for (const subscribedNodeKey of subscribedNodeKeys) {
            removeBucketListener(listenerMap, subscribedNodeKey, callback);
          }
          if (includeRootOrderChanges) {
            rootOrderRuntimeEventListeners.current.delete(callback);
          }
        };
      }

      eventListeners.current.add(callback);

      return () => {
        if (!isSubscribed) return;
        isSubscribed = false;
        deferredEventListeners.current.delete(queuedCallback);
        eventListeners.current.delete(callback);
      };
    },
    []
  );

  const selectorContext = useMemo(
    () => ({
      addCommitListener,
      addEventListener,
      addInvalidationListener,
      flushDeferred,
      invalidate,
    }),
    [
      addCommitListener,
      addEventListener,
      addInvalidationListener,
      flushDeferred,
      invalidate,
    ]
  );

  return { selectorContext, onChange };
}

export function useFlushDeferredSelectorsOnRender() {
  const { flushDeferred } = useRequiredEditorSelectorContext();
  useIsomorphicLayoutEffect(flushDeferred);
}
