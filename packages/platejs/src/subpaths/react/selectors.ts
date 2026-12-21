import {
  useRef,
  useCallback,
  useMemo,
  type RefObject,
  useContext,
} from 'react';

import {
  sameValue,
  type Editor as CoreEditor,
  type NodeKey,
  HistoryReplayPort,
} from '../../core';
import { countWork } from '../../core/ports';
import { EditorReadOnlyContext } from '../../react';
import {
  subscribeReactCommits,
  FollowCaretContext,
  useEditorPresentation,
} from '../../react/context';
import { getEditorViewAuthored } from '../../view/authored-state';
import { getEditorHistoryPort } from '../history/react/port';
import {
  subscribeEditorViewState,
  getEditorReadOnlyState,
  getEditorViewingState,
} from '../root/base';
import {
  useContextOrControllerEditor,
  EditorProviderContext,
  useCaretView,
} from './controller';
import {
  useStore,
  useIsomorphicLayoutEffect,
  subscribeOptionalEditor,
  isObj,
  subscribeDomRuntime,
  useLatestRef,
  EDITOR_DOM_RUNTIME,
  NOOP,
} from './dom-state';
import type { Editor } from './types';

/** Dependency hints and equality comparator options for useEditorSelector. */
export interface UseEditorSelectorOptions<T = any> {
  readonly dependsOn?: string | readonly unknown[] | object;
  readonly equalityFn?: (a: T, b: T) => boolean;
  readonly [key: string]: unknown;
}

// Each selector gets its own cache so a suspended render cannot publish its result.
function createSelectionCache<T>(
  eq: (a: T, b: T) => boolean,
  scopeKey: unknown
) {
  let cached: { version: number; stamp: unknown; value: T } | undefined;
  return (
    version: number,
    stamp: unknown,
    read: () => T,
    committed: { scopeKey: unknown; value: T } | null
  ) => {
    if (cached?.version === version && Object.is(cached.stamp, stamp)) {
      return cached.value;
    }
    const prev =
      cached ?? (committed?.scopeKey === scopeKey ? committed : null);
    const next = read();
    const value =
      prev && (Object.is(prev.value, next) || eq(prev.value, next))
        ? prev.value
        : next;
    cached = { version, stamp, value };
    return value;
  };
}

export function useCachedExternalStore<T>(
  subscribe: (onStoreChange: () => void) => () => void,
  read: () => T,
  eq: (a: T, b: T) => boolean = sameValue,
  scopeKey?: unknown,
  selectorKey: unknown = read,
  getStoreStamp?: () => unknown,
  filtered = false
): T {
  'use no memo';

  const storeVersionRef = useRef(0);
  const notifyRef = useRef<(() => void) | null>(null);
  const hasSeenInitialSnapshot = useRef(false);
  const committed = useRef<{
    scopeKey: unknown;
    value: T;
    stamp: unknown;
    getStamp?: () => unknown;
  } | null>(null);
  const wrappedSubscribe = useCallback(
    (notify: () => void) => {
      notifyRef.current = notify;
      const unsubscribe = subscribe(() => {
        const last = committed.current;
        // Only a synchronous snapshot on first attachment can repeat the initial read.
        if (
          !hasSeenInitialSnapshot.current &&
          last?.getStamp &&
          Object.is(last.stamp, last.getStamp())
        ) {
          hasSeenInitialSnapshot.current = true;
          return;
        }
        hasSeenInitialSnapshot.current = true;
        storeVersionRef.current += 1;
        notify();
      });
      hasSeenInitialSnapshot.current = true;
      const last = committed.current;
      if (last?.getStamp && !Object.is(last.stamp, last.getStamp())) {
        storeVersionRef.current += 1;
        notify();
      }
      return () => {
        notifyRef.current = null;
        unsubscribe();
      };
    },
    [subscribe]
  );
  const snapshot = useMemo(
    () => createSelectionCache(eq, scopeKey),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- A new selector or subscription invalidates the snapshot.
    [eq, scopeKey, selectorKey, subscribe]
  );
  const stamp = getStoreStamp?.();
  // React rechecks this snapshot on subscription, including writes during layout.
  const value = useStore(wrappedSubscribe, () =>
    snapshot(
      storeVersionRef.current,
      filtered ? undefined : getStoreStamp?.(),
      read,
      committed.current
    )
  );
  useIsomorphicLayoutEffect(() => {
    committed.current = { scopeKey, value, stamp, getStamp: getStoreStamp };
    if (getStoreStamp && !Object.is(stamp, getStoreStamp())) {
      storeVersionRef.current += 1;
      notifyRef.current?.();
    }
  });
  return value;
}

export const useEditorSub = (editor: CoreEditor | null) =>
  useCallback(
    (onStoreChange: () => void) =>
      subscribeOptionalEditor(editor, onStoreChange),
    [editor]
  );

interface ParsedSelectorDependsOn {
  readonly commitKinds: readonly string[];
  readonly matchAllCommits: boolean;
  readonly nodeKeys: readonly unknown[];
  readonly subAuthoredCommits: boolean;
  readonly subDom: boolean;
  readonly subView: boolean;
  readonly wantsCommits: boolean;
}

function parseSelectorDependsOn(dependsOn: unknown): ParsedSelectorDependsOn {
  if (dependsOn === undefined) {
    return {
      commitKinds: [],
      matchAllCommits: true,
      nodeKeys: [],
      subAuthoredCommits: false,
      subDom: true,
      subView: true,
      wantsCommits: true,
    };
  }
  const items = Array.isArray(dependsOn) ? dependsOn : [dependsOn];
  if (items.length === 0) {
    throw new TypeError('Expected at least one selector dependency.');
  }
  const commitKinds: string[] = [];
  const nodeKeys: unknown[] = [];
  let matchAllCommits = false;
  let subAuthoredCommits = false;
  let subDom = false;
  let subView = false;
  let wantsCommits = false;

  for (const item of items) {
    if (typeof item === 'string') {
      if (item === 'authored') {
        subView = true;
        subAuthoredCommits = true;
        wantsCommits = true;
      } else if (item === 'readOnly' || item === 'view') {
        subView = true;
      } else if (item === 'focused' || item === 'composing') {
        subDom = true;
      } else {
        commitKinds.push(item);
        wantsCommits = true;
      }
      continue;
    }
    if (isObj(item)) {
      if ('nodeKey' in item) {
        if (item.nodeKey !== undefined && item.nodeKey !== null) {
          nodeKeys.push(item.nodeKey);
        } else throw new TypeError('Expected a node key.');
      } else if ('recordSet' in item) {
        commitKinds.push('records');
      } else if ('index' in item) {
        matchAllCommits = true;
      } else if ('key' in item && typeof item.key === 'string') {
        commitKinds.push('state', 'records');
      } else {
        matchAllCommits = true;
      }
      wantsCommits = true;
    }
  }

  return {
    commitKinds,
    matchAllCommits,
    nodeKeys,
    subAuthoredCommits,
    subDom,
    subView,
    wantsCommits,
  };
}

function commitMatchesDependsOn(
  commit: import('../../core').Commit,
  parsed: ParsedSelectorDependsOn
): boolean {
  if (parsed.matchAllCommits || commit.sessionSwapped) return true;
  const isReadInvalidate = commit.meta?.origin === 'read:invalidate';
  if (parsed.commitKinds.includes('document') && commit.docChanged) return true;
  if (
    parsed.subAuthoredCommits &&
    (isReadInvalidate ||
      commit.docChanged ||
      commit.changed?.hasAny?.('records', 'state', 'configuration', 'replace'))
  ) {
    return true;
  }
  if (
    parsed.subView &&
    (isReadInvalidate ||
      commit.changed?.hasAny?.('state', 'configuration', 'replace'))
  ) {
    return true;
  }
  if (
    parsed.commitKinds.length > 0 &&
    commit.changed?.hasAny?.(...parsed.commitKinds)
  ) {
    return true;
  }
  if (parsed.nodeKeys.length > 0) {
    if (commit.changed?.hasAny?.('replace', 'structure')) return true;
    const changedKeys = commit.changed?.nodeKeys?.() ?? [];
    if (changedKeys.length === 0 && commit.docChanged) return true;
    for (const nk of parsed.nodeKeys) {
      if (changedKeys.includes(nk as NodeKey)) return true;
    }
  }
  return false;
}

function subscribeEditorSelectorChannels(
  targetEditor: CoreEditor,
  parsedDepsRef: RefObject<ParsedSelectorDependsOn>,
  onStoreChange: () => void
): () => void {
  const unsubs: Array<() => void> = [];
  const cur = parsedDepsRef.current;
  let preview = getEditorViewAuthored(targetEditor)?.preview;
  const fixed =
    'options' in targetEditor &&
    isObj(targetEditor.options) &&
    !!targetEditor.options.document;
  if (cur.wantsCommits || cur.subView) {
    const subscribe =
      cur.matchAllCommits || cur.nodeKeys.length
        ? targetEditor.subscribe
        : (notify: Parameters<CoreEditor['subscribe']>[0]) =>
            subscribeReactCommits(
              targetEditor,
              JSON.stringify(cur),
              (commit) =>
                commit.meta?.origin === 'read:invalidate' ||
                commitMatchesDependsOn(commit, cur),
              notify
            );
    unsubs.push(
      subscribe((commit) => {
        const latest = parsedDepsRef.current;
        if (commit.meta?.origin === 'read:invalidate') {
          if (fixed) return;
          const next = getEditorViewAuthored(targetEditor)?.preview;
          const changed = preview !== next;
          preview = next;
          if (latest.commitKinds.includes('document') && changed) {
            onStoreChange();
            return;
          }
        }
        if (
          (latest.wantsCommits && commitMatchesDependsOn(commit, latest)) ||
          (latest.subView &&
            (commit.sessionSwapped ||
              commit.meta?.origin === 'read:invalidate' ||
              commit.changed?.hasAny?.('state', 'configuration', 'replace')))
        ) {
          onStoreChange();
        }
      })
    );
  }
  if (cur.subView && !fixed) {
    unsubs.push(subscribeEditorViewState(targetEditor, onStoreChange));
  }
  if (cur.subDom) {
    unsubs.push(subscribeDomRuntime(targetEditor, onStoreChange));
  }
  if (cur.matchAllCommits) {
    const rawHistoryPort = targetEditor.getPort(HistoryReplayPort) as
      | { readonly subscribe?: (listener: () => void) => () => void }
      | undefined;
    const apiHistoryPort = getEditorHistoryPort(targetEditor) as {
      readonly subscribe?: (listener: () => void) => () => void;
    } | null;
    const unsubHistory =
      typeof rawHistoryPort?.subscribe === 'function'
        ? rawHistoryPort.subscribe(onStoreChange)
        : typeof apiHistoryPort?.subscribe === 'function'
          ? apiHistoryPort.subscribe(onStoreChange)
          : undefined;
    if (unsubHistory) unsubs.push(unsubHistory);
  }
  return () => {
    for (const unsub of unsubs) unsub();
  };
}

/** Subscribes to a derived slice of editor state with optional change-kind filtering. */
export function useEditorSelector<T>(
  selector: (editor: Editor) => T,
  depsOrOptions?:
    | readonly unknown[]
    | ((a: T, b: T) => boolean)
    | UseEditorSelectorOptions<T>,
  maybeOptions?: ((a: T, b: T) => boolean) | UseEditorSelectorOptions<T>
): T;

export function useEditorSelector<T>(
  editor: Editor,
  selector: (editor: Editor) => T,
  maybeOptions?: ((a: T, b: T) => boolean) | UseEditorSelectorOptions<T>
): T;

export function useEditorSelector<T>(
  selectorOrEditor: ((editor: Editor) => T) | Editor,
  depsOrOptionsOrSelector?:
    | ((editor: Editor) => T)
    | readonly unknown[]
    | ((a: T, b: T) => boolean)
    | UseEditorSelectorOptions<T>,
  maybeOptions?: ((a: T, b: T) => boolean) | UseEditorSelectorOptions<T>
): T {
  const isFnFirst = typeof selectorOrEditor === 'function';
  const ctxEditor = useContextOrControllerEditor(
    isFnFirst ? undefined : selectorOrEditor
  ) as Editor | null;
  const targetEditor = isFnFirst ? ctxEditor : selectorOrEditor;
  if (!targetEditor) {
    throw new Error('useEditor() requires an active Plate editor.');
  }
  const selector = isFnFirst
    ? selectorOrEditor
    : (depsOrOptionsOrSelector as (editor: Editor) => T);
  const opts = isFnFirst
    ? (maybeOptions ?? depsOrOptionsOrSelector)
    : maybeOptions;
  const rawDependsOn =
    !Array.isArray(opts) && isObj(opts) && 'dependsOn' in opts
      ? opts.dependsOn
      : undefined;
  const follow = useContext(FollowCaretContext);
  const provider = useContext(EditorProviderContext);
  const presentation = useEditorPresentation();
  const caretStore = isFnFirst && follow && !provider ? presentation : null;
  const parsedDeps = parseSelectorDependsOn(rawDependsOn);
  const parsedDepsRef = useLatestRef(parsedDeps);
  const subKey = JSON.stringify([
    parsedDeps.commitKinds,
    parsedDeps.matchAllCommits,
    parsedDeps.nodeKeys.length > 0,
    parsedDeps.subAuthoredCommits,
    parsedDeps.subView,
    parsedDeps.subDom,
  ]);

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      subscribeEditorSelectorChannels(
        targetEditor,
        parsedDepsRef,
        onStoreChange
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subKey tracks active subscription channels and parsedDepsRef carries latest commit filters
    [parsedDepsRef, subKey, targetEditor]
  );

  const getStoreStamp = () => {
    const ver = targetEditor.read.version?.() ?? 0;
    const cur = parsedDeps;
    if (!cur.subView && !cur.subDom) return ver;
    const ro = cur.subView ? (getEditorReadOnlyState(targetEditor) ? 1 : 0) : 0;
    const vw = cur.subView ? (getEditorViewingState(targetEditor) ? 1 : 0) : 0;
    const dom = cur.subDom ? EDITOR_DOM_RUNTIME.get(targetEditor) : undefined;
    const foc = dom?.focused ? 1 : 0;
    const cmp = dom?.composing ? 1 : 0;
    return `${ver}:${ro}:${vw}:${foc}:${cmp}`;
  };

  const equal = resolveStoreEquality<T>(Array.isArray(opts) ? undefined : opts);
  const select = useCallback(() => {
    countWork('selector.visit');
    return selector(
      caretStore?.resolveView(
        targetEditor,
        follow === 'root'
          ? (targetEditor.read.view.root() ?? 'main')
          : undefined
      ) ?? targetEditor
    );
  }, [caretStore, follow, selector, targetEditor]);

  return useCachedExternalStore(
    subscribe,
    select,
    equal,
    targetEditor,
    select,
    getStoreStamp,
    !parsedDeps.matchAllCommits
  );
}

/** Subscribes to whether the current editor view is read-only. */
export function useEditorReadOnly(): boolean {
  const ctxReadOnly = useContext(EditorReadOnlyContext);
  const editor = useCaretView();
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      editor ? subscribeEditorViewState(editor, onStoreChange) : NOOP,
    [editor]
  );
  return useStore(subscribe, () =>
    Boolean(
      ctxReadOnly ||
      (editor &&
        (getEditorReadOnlyState(editor) ||
          getEditorViewingState(editor) ||
          editor.read.view.isReadOnly() ||
          editor.read.view.isViewing()))
    )
  );
}

export function resolveStoreEquality<T>(
  maybeEq: unknown
): (a: T, b: T) => boolean {
  if (typeof maybeEq === 'function') return maybeEq as (a: T, b: T) => boolean;
  if (isObj(maybeEq) && typeof maybeEq.equalityFn === 'function') {
    return maybeEq.equalityFn as (a: T, b: T) => boolean;
  }
  return sameValue;
}
