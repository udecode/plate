import React, {
  createElement,
  Fragment,
  type ReactElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';

import {
  type Commit,
  type DocumentValue,
  type Editor as CoreEditor,
  getPlainText,
  sameValue,
  type Selection,
} from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import {
  getEditorReadOnlyState,
  setEditorReadOnly,
  setEditorViewing,
} from '../../../core/editor-create';
import { createView, reviveEditorView } from '../../../core/scope';
import { resolveSelectionRoot } from '../../../core/selection-root';
import {
  setEditorViewAuthored,
  type ViewAuthoredState,
} from '../../../core/view-authored-state';
import { bindContentPointer } from '../../../react/content-pointer';
import {
  bindEditorPresentation,
  createEditorPresentationStore,
  EditorContext,
  EditorPresentationContext,
  type EditorPresentationStandaloneEntry,
  FollowCaretContext,
  useEditorPresentation,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../../react/context';
import {
  EditorControllerRootContext,
  type EditorControllerRootMeta,
  editorRootHostRef,
  initialAreaOwner,
} from '../../../react/controller';
import {
  anchorTrackingHooks,
  getOrCreateDomRuntime,
  notifyDomRuntime,
  unwrapModelEditor,
  useLatestRef,
} from '../../../react/dom-state';
import {
  bindNestedExitKeys,
  buildViewScope,
  type EditorRootProps,
} from '../../../react/editor-root';
import { Plate } from '../../../react/plate';
import {
  EditorReadOnlyContext,
  ElementContext,
  type PlateViewProps,
} from '../../../react/plate-view-shared';
import type { Editor, EditorViewOptions } from '../../../react/types';
import { adaptUnknownWidget } from '../../../react/unknown-widget';
import { wrapProviders } from '../../../react/widget-portals';

type DocVal = DocumentValue & { readonly [key: string]: unknown };

type ScopedView = Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: EditorViewOptions;
};

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

const createProviderView = (
  editor: Editor,
  options?: EditorViewOptions
): ScopedView => {
  const opts: EditorViewOptions = options ?? {};
  return createView(editor, buildViewScope(editor, opts, opts));
};

const isProposeOnlyAuthored = (authored?: Record<string, unknown>) =>
  Boolean(authored?.proposeOnly || authored?.mode === 'propose-only');

const toViewAuthoredState = (
  intent?: 'edit' | 'propose',
  preview?: 'accepted' | 'proposed' | boolean
): ViewAuthoredState | undefined =>
  typeof preview === 'string' ? { preview } : intent ? { intent } : undefined;

function syncViewAuthored(
  view: ScopedView,
  authored: Record<string, unknown> | undefined,
  state: ViewAuthoredState | undefined
) {
  const options: Record<string, unknown> = view.options;
  if (authored) options.authored = authored;
  else delete options.authored;
  setEditorViewAuthored(view, state);
}

// oxlint-disable-next-line react/prefer-function-component -- Requires getSnapshotBeforeUpdate to sync readOnly before DOM commit.
class EditorLock extends React.Component<{
  contentReadOnly?: boolean;
  meta: EditorControllerRootMeta;
}> {
  getSnapshotBeforeUpdate() {
    const { contentReadOnly, meta } = this.props;
    if (contentReadOnly !== undefined) meta.initialReadOnly = contentReadOnly;
    else if (initialAreaOwner.get(meta.initialView) !== null) {
      const wasLocked = getEditorReadOnlyState(meta.initialView);
      setEditorReadOnly(
        meta.initialView,
        meta.initialReadOnly ?? meta.readOnly
      );
      return Boolean(wasLocked);
    }
    return null;
  }
  componentDidMount() {
    if (this.props.contentReadOnly !== undefined) {
      this.props.meta.initialReadOnly = this.props.contentReadOnly;
    }
  }
  componentDidUpdate(_p: any, _s: unknown, wasLocked: boolean | null) {
    const { meta } = this.props;
    const locked = meta.initialReadOnly ?? meta.readOnly;
    if (wasLocked !== null && (wasLocked || locked)) {
      setEditorViewing(meta.initialView, locked);
    }
  }
  render() {
    return null;
  }
}

const normMain = (r?: string) => (r === 'main' ? undefined : r);

function EditorRootObservers({
  editor,
  props,
  source,
}: {
  editor: Editor;
  props: EditorRootProps;
  source: Editor;
}) {
  const cbs = useLatestRef(props);
  const wNodes = Boolean(props.onNodeChange);
  const wText = Boolean(props.onTextChange);
  const wCommits = Boolean(
    props.onChange ||
    props.onCommit ||
    props.onSelectionChange ||
    props.onValueChange
  );
  const last = useRef<{ editor: Editor; version: number } | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (!wCommits && !wNodes && !wText) {
      last.current = null;
      return undefined;
    }
    const ctrl = EDITOR_INTERNALS.get(editor);
    const scopes = ctrl?.getViewScopeChain?.();
    if (scopes?.some((s) => s.rawOptions?.document)) return undefined;
    const lens = scopes?.some((s) => s.lens);
    const root = props.root ?? editor.state.root;
    const scoped = (sel: Selection | null) =>
      !root || (sel && resolveSelectionRoot(sel) === root) ? sel : null;
    const observed = lens ? editor : source;
    const invoke = (fn: () => void, phase = 'commit-listener') => {
      try {
        fn();
      } catch (error) {
        ctrl?.getRawSession().getActiveHost()?.reportError?.({
          cause: error,
          phase,
          pluginName: 'EditorRoot',
        });
      }
    };
    const kids = (v: DocumentValue) =>
      !root || root === 'main'
        ? v.children
        : v.roots && Object.hasOwn(v.roots, root)
          ? v.roots[root]
          : [];
    const deliver = (commit: Commit, phase: number) => {
      if (
        commit.meta.origin === 'read:invalidate' ||
        (lens &&
          commit.docChanged &&
          sameValue(commit.before, commit.after) &&
          sameValue(commit.selectionBefore, commit.selectionAfter))
      ) {
        return;
      }
      last.current = { editor, version: commit.version };
      const cb = cbs.current;
      const ev = { commit, editor: observed };
      if (
        phase & 1 &&
        cb.onNodeChange &&
        (commit.changed.has('structure') || commit.changed.has('properties'))
      ) {
        invoke(() => {
          const prev = kids(commit.before);
          cb.onNodeChange?.({
            ...ev,
            node:
              kids(commit.after).find((it, i) => !sameValue(prev[i], it)) ??
              null,
          });
        }, 'node-change-listener');
      }
      if (phase & 2 && cb.onTextChange && commit.changed.has('text')) {
        invoke(
          () =>
            cb.onTextChange?.({
              ...ev,
              text: getPlainText(kids(commit.after)),
            }),
          'text-change-listener'
        );
      }
      if (!(phase & 4)) return;
      if (cb.onCommit) invoke(() => cb.onCommit?.(commit));
      const valCh = commit.docChanged || commit.changed.has('records');
      const sel = scoped(commit.selectionAfter);
      const selCh =
        commit.selectionChanged &&
        !sameValue(sel, scoped(commit.selectionBefore));
      const value = commit.after as DocVal;
      if ((valCh || selCh) && cb.onChange) {
        invoke(() => cb.onChange?.({ ...ev, value }));
      }
      if (valCh && cb.onValueChange) {
        invoke(() => cb.onValueChange?.({ ...ev, value }));
      }
      if (selCh && cb.onSelectionChange) {
        invoke(() => cb.onSelectionChange?.({ ...ev, selection: sel }));
      }
    };
    const pending: Array<[Commit, number]> = [];
    const enqueue = (commit: Commit, phase: number) => {
      if (pending.push([commit, phase]) > 1) return;
      try {
        for (const next of pending) deliver(...next);
      } finally {
        pending.length = 0;
      }
    };
    const obs = EDITOR_INTERNALS.get(observed);
    const sNode = wNodes
      ? obs?.subscribeChange('nodeChange', (c) => enqueue(c, 1))
      : undefined;
    const sText = wText
      ? obs?.subscribeChange('textChange', (c) => enqueue(c, 2))
      : undefined;
    const sCommit = observed.subscribe((c) => enqueue(c, 4));
    if (last.current?.editor !== editor) {
      last.current = { editor, version: editor.state.version };
    }
    const cur = observed.lastCommit();
    if (cur && cur.version > last.current.version) enqueue(cur, 7);
    return () => {
      sNode?.();
      sText?.();
      sCommit();
    };
  }, [cbs, editor, props.root, source, wCommits, wNodes, wText]);
  return null;
}

function ScopedContentHost({
  props,
  renderContent,
}: {
  readonly props: PlateViewProps;
  readonly renderContent: (ctx: {
    readonly areaEditor: Editor | null;
    readonly getWidgetOwner?: (
      target?: EventTarget | null
    ) => CoreEditor | undefined;
    readonly mountedElRef: React.RefObject<HTMLDivElement | null>;
    readonly onAreaHostMounted: (dom: HTMLDivElement | null) => void;
    readonly onInteract?: (target?: EventTarget | null) => void;
    readonly rootEditor: Editor | null;
  }) => ReactElement;
}): ReactElement {
  const parentEd = useCoreOptionalEditor();
  const store = useEditorPresentation();
  const rootCtx = useContext(EditorControllerRootContext);
  const meta = rootCtx?.meta;
  const ctxRo = useContext(EditorReadOnlyContext);
  const elRef = useRef<HTMLDivElement | null>(null);
  const entryRef = useRef<EditorPresentationStandaloneEntry | null>(null);
  const [mountSeq, setMountSeq] = useState(0);
  const authored = rootCtx?.authored;
  const { intent, preview } = authored ?? {};
  const ro = Boolean(
    props.disabled || (props.readOnly ?? meta?.readOnly ?? ctxRo)
  );
  const isNested = Boolean(meta?.nested);
  const normParent = normMain(parentEd?.state.root);
  const resolvedRoot = normMain(props.root ?? rootCtx?.root ?? normParent);
  const source = meta?.source ?? parentEd;
  const [hostGen, replaceHost] = useReducer((n: number) => n + 1, 0);
  const lastHost = useRef<{ dom: HTMLDivElement; gen: number } | null>(null);
  const areaId = useId();
  const initView = meta?.initialView;
  const createViewFn = meta?.createView;
  const [secView, setSecView] = useState<{
    readonly key: readonly unknown[];
    readonly view: Editor;
  } | null>(null);
  const viewDeps = [
    createViewFn,
    hostGen,
    initView,
    isNested,
    source,
    resolvedRoot,
    authored?.authorId,
    authored?.mode,
    authored?.proposeOnly,
  ] as const;
  const canClaimInit = Boolean(
    !isNested &&
    source &&
    createViewFn &&
    !hostGen &&
    initView &&
    initView === parentEd &&
    normParent === resolvedRoot &&
    (!initialAreaOwner.has(initView) ||
      initialAreaOwner.get(initView) === areaId)
  );
  const ownedSec =
    secView && secView.key.every((v, i) => v === viewDeps[i])
      ? secView.view
      : null;
  const areaEditor =
    isNested || !source || !createViewFn
      ? null
      : (ownedSec ?? (canClaimInit && initView ? initView : null));
  const ownsView = Boolean(
    areaEditor && areaEditor !== parentEd && areaEditor !== initView
  );
  useIsomorphicLayoutEffect(() => {
    if (isNested || !source || !createViewFn) return undefined;
    if (
      !hostGen &&
      initView &&
      initView === parentEd &&
      normParent === resolvedRoot &&
      (!initialAreaOwner.has(initView) ||
        initialAreaOwner.get(initView) === areaId)
    ) {
      initialAreaOwner.set(initView, areaId);
      return () => {
        if (initialAreaOwner.get(initView) === areaId) {
          initialAreaOwner.delete(initView);
        }
      };
    }
    const next = createViewFn(source, {
      authored,
      root: resolvedRoot ?? 'main',
    });
    setSecView({ key: viewDeps, view: next });
    return () => {
      EDITOR_INTERNALS.get(next)?.retireView?.();
      setSecView((cur) => (cur?.view === next ? null : cur));
    };
  }, [
    areaId,
    createViewFn,
    hostGen,
    initView,
    isNested,
    normParent,
    parentEd,
    resolvedRoot,
    source,
    authored?.authorId,
    authored?.mode,
    authored?.proposeOnly,
  ]);
  const prevAuthored = useRef<{
    authored: Record<string, unknown> | undefined;
    intent: 'edit' | 'propose' | undefined;
    preview: 'accepted' | 'proposed' | boolean | undefined;
    view: Editor | null;
  }>({ authored, intent, preview, view: areaEditor });
  useIsomorphicLayoutEffect(() => {
    const prev = prevAuthored.current;
    prevAuthored.current = { authored, intent, preview, view: areaEditor };
    if (
      !ownsView ||
      !areaEditor ||
      prev.view !== areaEditor ||
      isProposeOnlyAuthored(authored) ||
      (prev.authored === authored &&
        prev.intent === intent &&
        prev.preview === preview)
    ) {
      return;
    }
    syncViewAuthored(
      areaEditor as ScopedView,
      authored,
      toViewAuthoredState(intent, preview)
    );
  }, [areaEditor, authored, intent, ownsView, preview]);
  useInsertionEffect(() => {
    if (!areaEditor) return undefined;
    if (source) {
      anchorTrackingHooks.get(unwrapModelEditor(source))?.(areaEditor);
    }
    if (ownsView) reviveEditorView(areaEditor);
    const rt = getOrCreateDomRuntime(areaEditor);
    rt.authored = authored;
    return bindEditorPresentation(areaEditor, store);
  }, [areaEditor, authored, ownsView, source, store]);

  useIsomorphicLayoutEffect(() => {
    if (!areaEditor) return;
    const was = getEditorReadOnlyState(areaEditor);
    setEditorReadOnly(areaEditor, ro);
    if (ro || was) setEditorViewing(areaEditor, ro);
  }, [areaEditor, ro]);

  const effEd = areaEditor ?? parentEd;
  useIsomorphicLayoutEffect(() => {
    if (isNested || !effEd || !store || !elRef.current) return undefined;
    const reg = store.registerStandalone(effEd, resolvedRoot ?? 'main');
    entryRef.current = reg.entry;
    return () => {
      if (entryRef.current === reg.entry) entryRef.current = null;
      reg.unregister();
    };
  }, [effEd, isNested, mountSeq, store, resolvedRoot]);

  const onAreaHostMounted = useCallback(
    (dom: HTMLDivElement | null) => {
      if (dom && areaEditor) {
        const prev = lastHost.current;
        lastHost.current = { dom, gen: hostGen };
        if (prev && prev.gen === hostGen && prev.dom !== dom) {
          if (initialAreaOwner.has(areaEditor)) {
            initialAreaOwner.set(areaEditor, null);
          }
          setEditorReadOnly(areaEditor, true);
          replaceHost();
        }
      }
      setMountSeq((s) => s + 1);
    },
    [areaEditor, hostGen]
  );

  const getWidgetOwner = useCallback(
    (t?: EventTarget | null) =>
      resolvedRoot &&
      t instanceof Element &&
      t.closest('button,input,select,[role="application"]')
        ? (parentEd ?? undefined)
        : undefined,
    [parentEd, resolvedRoot]
  );
  const onInteract = useCallback(
    (t?: EventTarget | null) => {
      if (entryRef.current && store) {
        store.markStandaloneUsed(entryRef.current, !getWidgetOwner(t));
      }
    },
    [getWidgetOwner, store]
  );
  // oxlint-disable-next-line react/refs -- Forward RefObject into EditorContentSurface JSX props without reading .current in render.
  const contentEl = renderContent({
    areaEditor,
    getWidgetOwner,
    mountedElRef: elRef,
    onAreaHostMounted,
    onInteract,
    rootEditor: parentEd,
  });

  return areaEditor ? (
    <FollowCaretContext.Provider value={false}>
      <Plate editableRef={elRef} editor={areaEditor}>
        {contentEl}
        {areaEditor === initView && meta && (
          <EditorLock contentReadOnly={ro} meta={meta} />
        )}
      </Plate>
    </FollowCaretContext.Provider>
  ) : (
    contentEl
  );
}

/** Full scoped `EditorRoot` registered onto editors created by `platejs/react` `createEditor`. */
export function ScopedEditorRoot(props: EditorRootProps): ReactElement {
  const {
    authored,
    children,
    decorations,
    editor,
    lens,
    nested,
    primary,
    readOnly,
    root,
    unknownWidget,
  } = props;
  const parentEd = useCoreOptionalEditor();
  const parentElCtxRef = useLatestRef(useContext(ElementContext));
  const nestedRef = useLatestRef(nested);

  const { authorId, intent, mode, preview, proposeOnly } = (authored ?? {}) as {
    readonly authorId?: string;
    readonly intent?: 'edit' | 'propose';
    readonly mode?: string;
    readonly preview?: 'accepted' | 'proposed';
    readonly proposeOnly?: boolean;
  };
  const isProposeOnly = isProposeOnlyAuthored(authored);
  const scopedAuthored = useMemo(
    () =>
      preview === undefined && intent !== 'propose' && !isProposeOnly
        ? undefined
        : {
            ...(authorId !== undefined && { authorId }),
            ...(intent !== undefined && { intent }),
            ...(mode !== undefined && { mode }),
            ...(preview !== undefined && { preview }),
            ...(proposeOnly !== undefined && { proposeOnly }),
          },
    [authorId, intent, isProposeOnly, mode, preview, proposeOnly]
  );

  const viewFactory = createProviderView;
  const scopeKey = [
    authorId,
    editor,
    lens,
    mode,
    proposeOnly,
    root,
    viewFactory,
  ] as const;
  const createScope = (generation: number) => {
    const view = editor
      ? viewFactory(editor, {
          ...(scopedAuthored && { authored: scopedAuthored }),
          ...(lens !== undefined && { lens }),
          ...(readOnly !== undefined && { readOnly }),
          root: root ?? editor.state.root ?? 'main',
        })
      : null;
    if (view) {
      if (readOnly === true) setEditorViewing(view, true);
      const effInternals = EDITOR_INTERNALS.get(view);
      if (effInternals && editorRootHostRef.current) {
        effInternals.reactViewHost = editorRootHostRef.current;
      }
    }
    return { generation, key: scopeKey, view };
  };
  const [scope, setScope] = useState(() => createScope(0));
  let cur = scope;
  if (scope.key.some((v, i) => v !== scopeKey[i])) {
    cur = createScope(scope.generation + Number(scope.key[1] !== editor));
    setScope(cur);
  }
  const { generation, view: effEd } = cur;
  const caretSource = root || lens ? effEd : editor;
  const store = useMemo(
    () => createEditorPresentationStore(caretSource),
    [caretSource]
  );
  useInsertionEffect(() => {
    if (!effEd) return undefined;
    if (editor) anchorTrackingHooks.get(unwrapModelEditor(editor))?.(effEd);
    reviveEditorView(effEd);
    const unbind = bindEditorPresentation(effEd, store);
    return () => {
      unbind();
      EDITOR_INTERNALS.get(effEd)?.retireView?.();
    };
  }, [editor, effEd, store]);
  useIsomorphicLayoutEffect(
    () =>
      effEd && !root && !lens && editor
        ? bindEditorPresentation(editor, store)
        : undefined,
    [editor, effEd, lens, root, store]
  );
  const isNested = Boolean(nested);
  const meta = useMemo<EditorControllerRootMeta | null>(
    () =>
      editor && effEd
        ? {
            ContentHost: ScopedContentHost,
            createView: viewFactory,
            initialView: effEd,
            isPrimary: primary !== false,
            nested: isNested,
            pointer: bindContentPointer,
            readOnly: Boolean(readOnly),
            source: lens ? effEd : editor,
          }
        : null,
    [editor, effEd, isNested, lens, primary, readOnly, viewFactory]
  );

  const rootContext = useMemo(
    () => ({
      authored,
      decorations,
      meta,
      unknownWidget,
      unknownWidgetAdapter: unknownWidget ? adaptUnknownWidget : undefined,
    }),
    [authored, decorations, meta, unknownWidget]
  );

  const prevAuthored = useRef<{
    intent: 'edit' | 'propose' | undefined;
    preview: 'accepted' | 'proposed' | boolean | undefined;
    view: ScopedView | null;
  }>({ intent, preview, view: effEd });
  useIsomorphicLayoutEffect(() => {
    const prev = prevAuthored.current;
    prevAuthored.current = { intent, preview, view: effEd };
    if (
      !effEd ||
      prev.view !== effEd ||
      isProposeOnly ||
      (prev.intent === intent && prev.preview === preview)
    ) {
      return;
    }
    syncViewAuthored(
      effEd,
      scopedAuthored,
      toViewAuthoredState(intent, preview)
    );
  }, [effEd, intent, isProposeOnly, preview, scopedAuthored]);

  useEffect(() => {
    if (!effEd) return;
    const rt = getOrCreateDomRuntime(effEd);
    if (rt.authored !== authored) {
      rt.authored = authored;
      notifyDomRuntime(effEd);
    }
    (
      effEd as Editor & { setViewState?: (p: Record<string, unknown>) => void }
    ).setViewState?.({ authored });
  }, [authored, effEd]);

  useEffect(() => {
    if (!isNested || !parentEd || !effEd || parentEd === effEd) {
      return undefined;
    }
    return bindNestedExitKeys(effEd, parentEd, nestedRef, parentElCtxRef);
  }, [effEd, isNested, nestedRef, parentEd, parentElCtxRef]);

  return wrapProviders(
    [
      [EditorPresentationContext.Provider, store],
      [EditorControllerRootContext.Provider, rootContext],
    ],
    effEd
      ? createElement(
          EditorContext.Provider,
          { key: generation, value: effEd },
          createElement(EditorRootObservers, {
            editor: effEd,
            props,
            source: editor ?? effEd,
          }),
          createElement(FollowCaretContext.Provider, { value: true }, children),
          meta && createElement(EditorLock, { meta })
        )
      : createElement(Fragment, null, children)
  );
}
