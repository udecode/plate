import {
  type RefObject,
  useCallback,
  useContext,
  useMemo,
  useRef,
} from 'react';

import {
  type Commit,
  type Editor as CoreEditor,
  HistoryReplayPort,
  isEditorViewing,
  type NodeKey,
  sameValue,
} from '../core';
import { getEditorHistoryCoordinator } from '../core/editor';
import {
  getEditorReadOnlyState,
  getEditorViewingState,
  subscribeEditorViewState,
} from '../core/editor-create';
import { failErr, failType } from '../core/plugin-utils';
import { countWork } from '../core/ports';
import { getEditorViewAuthored } from '../core/view-authored-state';
import {
  FollowCaretContext,
  subscribeReactCommits,
  useEditorPresentation,
} from './context';
import { useCaretView, useContextOrControllerEditor } from './controller';
import {
  EDITOR_DOM_RUNTIME,
  isObj,
  NOOP,
  subscribeDomRuntime,
  subscribeOptionalEditor,
  useIsomorphicLayoutEffect,
  useLatestRef,
  useStore,
} from './dom-state';
import { EditorReadOnlyContext } from './plate-view-shared';
import type { Editor } from './types';

/** Dependency hints and equality comparator options for useEditorSelector. */
export interface UseEditorSelectorOptions<T = any> {
  readonly dependsOn?: string | readonly unknown[] | object;
  readonly equalityFn?: (a: T, b: T) => boolean;
  readonly [key: string]: unknown;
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
  const verRef = useRef(0);
  const notifyRef = useRef<(() => void) | null>(null);
  const seenInitRef = useRef(false);
  const committed = useRef<
    readonly [(() => unknown) | undefined, unknown, unknown, T] | null
  >(null);
  const wrappedSub = useCallback(
    (notify: () => void) => {
      notifyRef.current = notify;
      const bump = () => {
        verRef.current += 1;
        notify();
      };
      const unsub = subscribe(() => {
        const last = committed.current;
        if (
          !seenInitRef.current &&
          last?.[0] &&
          Object.is(last[2], last[0]())
        ) {
          seenInitRef.current = true;
          return;
        }
        seenInitRef.current = true;
        bump();
      });
      seenInitRef.current = true;
      const last = committed.current;
      if (!last?.[0]) verRef.current += 1;
      else if (!Object.is(last[2], last[0]())) bump();
      return () => {
        notifyRef.current = null;
        unsub();
      };
    },
    [subscribe]
  );
  // Each selector gets its own cache so a suspended render cannot publish its result.
  const snapshot = useMemo(() => {
    let cached: readonly [unknown, T, number] | undefined;
    return (
      version: number,
      stamp: unknown,
      prevCommit: typeof committed.current
    ) => {
      if (cached && cached[2] === version && Object.is(cached[0], stamp)) {
        return cached[1];
      }
      const hasPrev = Boolean(cached || prevCommit?.[1] === scopeKey);
      const prevVal = cached ? cached[1] : prevCommit?.[3];
      const next = read();
      const value =
        hasPrev && (Object.is(prevVal, next) || eq(prevVal as T, next))
          ? (prevVal as T)
          : next;
      cached = [stamp, value, version];
      return value;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- A new selector or subscription invalidates the snapshot.
  }, [eq, scopeKey, selectorKey, subscribe]);
  const stamp = getStoreStamp?.();
  const value = useStore(wrappedSub, () =>
    snapshot(
      verRef.current,
      filtered ? undefined : getStoreStamp?.(),
      committed.current
    )
  );
  useIsomorphicLayoutEffect(() => {
    committed.current = [getStoreStamp, scopeKey, stamp, value];
    if (getStoreStamp && !Object.is(stamp, getStoreStamp())) {
      verRef.current += 1;
      notifyRef.current?.();
    }
  });
  return value;
}

export const useEditorSub = (editor: CoreEditor | null) =>
  useCallback(
    (fn: () => void) => subscribeOptionalEditor(editor, fn),
    [editor]
  );

type ParsedDeps = readonly [
  kinds: readonly string[],
  all: boolean,
  keys: readonly unknown[],
  authored: boolean,
  dom: boolean,
  view: boolean,
  commits: boolean,
  stateFieldKeys: readonly string[],
];
const DEFAULT_DEPS: ParsedDeps = [[], true, [], false, true, true, true, []];

function parseDependsOn(dependsOn: unknown): ParsedDeps {
  if (dependsOn === undefined) return DEFAULT_DEPS;
  const items = Array.isArray(dependsOn) ? dependsOn : [dependsOn];
  if (!items.length) failType('Expected at least one selector dependency.');
  const kinds: string[] = [];
  const keys: unknown[] = [];
  const stateFieldKeys: string[] = [];
  let [all, authored, dom, view, commits] = [false, false, false, false, false];
  for (const item of items) {
    if (typeof item === 'string') {
      if (item === 'authored') [view, authored, commits] = [true, true, true];
      else if (item === 'readOnly' || item === 'view') view = true;
      else if (item === 'focused' || item === 'composing') dom = true;
      else {
        kinds.push(item);
        commits = true;
      }
    } else if (isObj(item)) {
      if ('nodeKey' in item) {
        if (item.nodeKey == null) failType('Expected a node key.');
        keys.push(item.nodeKey);
      } else if ('recordSet' in item) kinds.push('records');
      else if (
        !('index' in item) &&
        typeof item.key === 'string' &&
        item.key.length > 0 &&
        typeof (item as { readonly initial?: unknown }).initial === 'function'
      ) {
        stateFieldKeys.push(item.key);
      } else all = true;
      commits = true;
    }
  }
  return [kinds, all, keys, authored, dom, view, commits, stateFieldKeys];
}

function commitMatches(
  c: Commit,
  [kinds, all, keys, authored, , view, , stateFieldKeys]: ParsedDeps
): boolean {
  if (all || c.sessionSwapped) return true;
  const inv = c.meta?.origin === 'read:invalidate';
  if (
    (kinds.includes('document') && c.docChanged) ||
    (authored &&
      (inv ||
        c.docChanged ||
        c.changed?.hasAny?.('records', 'state', 'configuration', 'replace'))) ||
    (view &&
      (inv || c.changed?.hasAny?.('state', 'configuration', 'replace'))) ||
    (stateFieldKeys.length > 0 &&
      (inv ||
        c.changed?.hasAny?.('configuration', 'replace') ||
        (c.dirtyStateKeys?.length > 0 &&
          stateFieldKeys.some((k) => c.dirtyStateKeys.includes(k))))) ||
    (kinds.length && c.changed?.hasAny?.(...kinds))
  ) {
    return true;
  }
  if (!keys.length) return false;
  if (c.changed?.hasAny?.('replace', 'structure')) return true;
  const changedKeys = c.changed?.nodeKeys?.() ?? [];
  return (
    (!changedKeys.length && c.docChanged) ||
    keys.some((nk) => changedKeys.includes(nk as NodeKey))
  );
}

function subscribeChannels(
  editor: CoreEditor,
  depsRef: RefObject<ParsedDeps>,
  onStoreChange: () => void
): () => void {
  const unsubs: Array<() => void> = [];
  const cur = depsRef.current;
  const [, all, keys, , dom, view, commits] = cur;
  let preview = getEditorViewAuthored(editor)?.preview;
  const fixed =
    'options' in editor &&
    isObj(editor.options) &&
    Boolean(editor.options.document);
  if (commits || view) {
    const sub =
      all || keys.length
        ? editor.subscribe
        : (notify: Parameters<CoreEditor['subscribe']>[0]) =>
            subscribeReactCommits(
              editor,
              JSON.stringify(cur),
              (c) =>
                c.meta?.origin === 'read:invalidate' || commitMatches(c, cur),
              notify
            );
    unsubs.push(
      sub((c) => {
        const latest = depsRef.current;
        if (c.meta?.origin === 'read:invalidate') {
          if (fixed) return;
          const next = getEditorViewAuthored(editor)?.preview;
          const changed = preview !== next;
          preview = next;
          if (latest[0].includes('document') && changed) {
            onStoreChange();
            return;
          }
        }
        if (
          (latest[6] && commitMatches(c, latest)) ||
          (latest[5] &&
            (c.sessionSwapped ||
              c.meta?.origin === 'read:invalidate' ||
              c.changed?.hasAny?.('state', 'configuration', 'replace')))
        ) {
          onStoreChange();
        }
      })
    );
  }
  if (view && !fixed) {
    unsubs.push(subscribeEditorViewState(editor, onStoreChange));
  }
  if (dom) unsubs.push(subscribeDomRuntime(editor, onStoreChange));
  if (all) {
    for (const p of [
      editor.getPort(HistoryReplayPort),
      getEditorHistoryCoordinator(editor),
    ]) {
      const stop = (
        p as { readonly subscribe?: (fn: () => void) => () => void } | null
      )?.subscribe?.(onStoreChange);
      if (stop) unsubs.push(stop);
    }
  }
  return () => unsubs.forEach((fn) => fn());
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
  const isFn = typeof selectorOrEditor === 'function';
  const ctxEditor = useContextOrControllerEditor(
    isFn ? undefined : selectorOrEditor
  );
  const target = isFn ? ctxEditor : selectorOrEditor;
  if (!target) failErr('useEditor() requires an active Plate editor.');
  const selector = isFn
    ? selectorOrEditor
    : (depsOrOptionsOrSelector as (editor: Editor) => T);
  const opts = isFn ? (maybeOptions ?? depsOrOptionsOrSelector) : maybeOptions;
  const follow = useContext(FollowCaretContext);
  const presentation = useEditorPresentation();
  const caretStore = isFn && follow ? presentation : null;
  const parsed = parseDependsOn(
    !Array.isArray(opts) && isObj(opts) ? opts.dependsOn : undefined
  );
  const depsRef = useLatestRef(parsed);
  const subKey = JSON.stringify([
    ...parsed.slice(0, 2),
    parsed[2].length > 0,
    parsed[3],
    parsed[5],
    parsed[4],
    parsed[7],
  ]);
  const subscribe = useCallback(
    (fn: () => void) => subscribeChannels(target, depsRef, fn),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subKey tracks active channels and depsRef carries latest filters
    [depsRef, subKey, target]
  );
  const getStoreStamp = () => {
    const ver = target?.state.version ?? 0;
    if (!parsed[5] && !parsed[4]) return ver;
    const dom = parsed[4] ? EDITOR_DOM_RUNTIME.get(target) : undefined;
    return `${ver}:${Number(parsed[5] && getEditorReadOnlyState(target))}:${Number(parsed[5] && getEditorViewingState(target))}:${Number(Boolean(dom?.focused))}:${Number(Boolean(dom?.composing))}`;
  };
  const select = useCallback(() => {
    countWork('selector.visit');
    return selector(
      caretStore?.resolveView(
        target,
        follow === 'root' ? (target.state.root ?? 'main') : undefined
      ) ?? target
    );
  }, [caretStore, follow, selector, target]);

  return useCachedExternalStore(
    subscribe,
    select,
    resolveStoreEquality<T>(Array.isArray(opts) ? undefined : opts),
    target,
    select,
    getStoreStamp,
    !parsed[1]
  );
}

/** Subscribes to whether the current editor view is read-only. */
export function useEditorReadOnly(): boolean {
  const ctxRo = useContext(EditorReadOnlyContext);
  const editor = useCaretView();
  const subscribe = useCallback(
    (fn: () => void) => (editor ? subscribeEditorViewState(editor, fn) : NOOP),
    [editor]
  );
  return useStore(subscribe, () =>
    Boolean(
      ctxRo ||
      (editor &&
        (getEditorReadOnlyState(editor) ||
          getEditorViewingState(editor) ||
          editor.state.readOnly ||
          isEditorViewing(editor)))
    )
  );
}

export const resolveStoreEquality = <T>(
  maybeEq: unknown
): ((a: T, b: T) => boolean) =>
  typeof maybeEq === 'function'
    ? (maybeEq as (a: T, b: T) => boolean)
    : isObj(maybeEq) && typeof maybeEq.equalityFn === 'function'
      ? (maybeEq.equalityFn as (a: T, b: T) => boolean)
      : sameValue;
