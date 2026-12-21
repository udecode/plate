import React, {
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useInsertionEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';

import {
  type Commit,
  type Descendant,
  type DocumentValue,
  type Editor as CoreEditor,
  sameValue,
  type Selection,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { resolveSelectionRoot } from '../../core/selection-root';
import { getViewFactory } from '../../core/service-registry';
import {
  setEditorViewAuthored,
  type ViewAuthoredState,
} from '../../core/view-authored-state';
import { isComposingKeyEvent, isHotkey } from '../../dom';
import {
  EditorContext,
  EditorReadOnlyContext,
  ElementContext,
  Plate,
  type PlateViewProps,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../react';
import {
  bindEditorPresentation,
  createEditorPresentationStore,
  EditorPresentationContext,
  type EditorPresentationStandaloneEntry,
  FollowCaretContext,
  useEditorPresentation,
} from '../../react/context';
import { adaptUnknownWidget } from '../../react/unknown-widget';
import { wrapProviders } from '../../react/widget-portals';
import {
  findAdjacentEditableExitPoint,
  focusEditableWithSelection,
  resolveHostBlockPath,
} from '../foreign-surface/react/hooks';
import { getEditorHistoryPort } from '../history/react/port';
import {
  getEditorReadOnlyState,
  setEditorReadOnly,
  setEditorViewing,
} from '../root/base';
import { bindContentPointer } from './content-pointer';
import {
  EditorControllerRootContext,
  type EditorControllerRootMeta,
  EditorProviderContext,
  type EditorProviderContextValue,
  initialAreaOwner,
} from './controller';
import {
  EDITOR_DOM_RUNTIME,
  editorProviders,
  findContentRuntime,
  getOrCreateDomRuntime,
  isNativeTextControlTarget,
  notifyDomRuntime,
  subscribeDomRuntime,
  unwrapModelEditor,
  useIsomorphicLayoutEffect,
  useLatestRef,
} from './dom-state';
import type { RenderUnknownElementRenderer } from './elements';
import type { Editor, EditorViewOptions, ReactDecorationSource } from './types';

type ScopedView = Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: EditorViewOptions;
};

type ScopedViewFactory = (
  editor: Editor,
  options?: EditorViewOptions
) => ScopedView;

function createThinRootView(
  editor: Editor,
  options?: EditorViewOptions
): ScopedView {
  const opts: EditorViewOptions = options ?? {};
  const parentCtrl = EDITOR_INTERNALS.get(editor);
  const rootName =
    typeof opts.root === 'string' &&
    opts.root.length > 0 &&
    opts.root !== 'main'
      ? opts.root
      : undefined;
  let flags: {
    focused?: boolean;
    readOnly?: boolean;
    root?: string;
    viewing?: boolean;
  } = {
    ...(opts.readOnly !== undefined
      ? { readOnly: Boolean(opts.readOnly) }
      : {}),
    ...(rootName ? { root: rootName } : {}),
  };
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  let retired = false;
  const isReadOnly = () =>
    flags.readOnly !== undefined ? flags.readOnly : editor.read.readOnly();
  const activeRoot = () => flags.root ?? editor.read.view.root();
  const viewRead = Object.create(editor.read, {
    children: {
      configurable: true,
      enumerable: true,
      value: (r?: string) => editor.read.children(r ?? flags.root),
    },
    node: {
      configurable: true,
      enumerable: true,
      value: (p: Parameters<Editor['read']['node']>[0], r?: string) =>
        editor.read.node(p, r ?? flags.root),
    },
    readOnly: {
      configurable: true,
      enumerable: true,
      value: isReadOnly,
    },
    view: {
      configurable: true,
      enumerable: true,
      value: {
        ...editor.read.view,
        isReadOnly,
        root: activeRoot,
      },
    },
  });
  const view = Object.create(editor, {
    destroy: {
      configurable: true,
      enumerable: true,
      value: () => {
        retired = true;
        listeners.clear();
      },
    },
    editor: { configurable: true, enumerable: true, value: editor },
    options: { configurable: true, enumerable: true, value: opts },
    read: { configurable: true, enumerable: true, value: viewRead },
  }) as ScopedView;
  if (parentCtrl) {
    EDITOR_INTERNALS.set(view, {
      ...parentCtrl,
      getViewFlags: () => flags,
      isDestroyed: () => retired || parentCtrl.isDestroyed(),
      isReadOnly: (ignoreHost) =>
        flags.readOnly !== undefined
          ? flags.readOnly
          : (parentCtrl.isReadOnly?.(ignoreHost) ?? editor.read.readOnly()),
      isView: true,
      notifyViewState: notify,
      parentEditor: editor,
      retireView: () => {
        retired = true;
        listeners.clear();
      },
      setViewFlags: (patch) => {
        flags = { ...flags, ...patch };
        notify();
      },
      subscribeViewState: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    });
  }
  return view;
}

const resolveViewFactory = (): ScopedViewFactory =>
  (getViewFactory() as ScopedViewFactory | undefined) ?? createThinRootView;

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

// Publish the lock before React runs layout cleanups in removed sibling controls.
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

/** Keyboard exit and undo routing options for a nested EditorRoot. */
export interface EditorRootNestedOptions {
  readonly exitOnEscape?: 'after' | 'before' | 'block' | 'none' | false;
  readonly exitOnTab?: boolean;
  readonly onExit?: (direction: string) => any;
  readonly undo?: 'host' | 'local';
  readonly [key: string]: unknown;
}

type DocVal = DocumentValue & { readonly [key: string]: unknown };
type CommitEv<E, X> = (
  event: { readonly commit: Commit; readonly editor: E } & X
) => void;

/** Props for the EditorRoot provider component. */
export interface EditorRootProps<TEditor = Editor> {
  readonly authored?: {
    readonly intent?: 'edit' | 'propose';
    readonly preview?: 'accepted' | 'proposed' | boolean;
    readonly [key: string]: unknown;
  };
  readonly children?: ReactNode;
  readonly decorations?:
    | readonly ReactDecorationSource[]
    | PlateViewProps['decorations'];
  readonly editor?: TEditor | null;
  readonly lens?: unknown;
  readonly nested?: boolean | EditorRootNestedOptions;
  readonly onChange?: (event: {
    readonly editor: TEditor;
    readonly value: DocVal;
  }) => void;
  readonly onCommit?: (commit: Commit) => void;
  readonly onNodeChange?: CommitEv<
    TEditor,
    { readonly node: Descendant | null }
  >;
  readonly onSelectionChange?: CommitEv<
    TEditor,
    { readonly selection: Selection | null }
  >;
  readonly onTextChange?: CommitEv<TEditor, { readonly text: string }>;
  readonly onValueChange?: CommitEv<TEditor, { readonly value: DocVal }>;
  readonly primary?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly unknownWidget?: RenderUnknownElementRenderer;
  readonly [key: string]: unknown;
}

const getEdEl = (ed: CoreEditor) =>
  EDITOR_DOM_RUNTIME.get(ed)?.editableElement ??
  ed.api?.dom?.editable?.() ??
  null;
const normMain = (r?: string) => (r === 'main' ? undefined : r);

function bindNestedKeyDown(
  ed: CoreEditor,
  onKeyDown: (ev: KeyboardEvent, el: HTMLElement) => void
): () => void {
  let bound: HTMLElement | null = null;
  const handle = (ev: KeyboardEvent) => bound && onKeyDown(ev, bound);
  const sync = () => {
    const next = getEdEl(ed);
    if (next === bound) return;
    bound?.removeEventListener('keydown', handle, true);
    bound = next;
    bound?.addEventListener('keydown', handle, true);
  };
  sync();
  const unsub = subscribeDomRuntime(ed, sync);
  return () => {
    unsub();
    bound?.removeEventListener('keydown', handle, true);
    bound = null;
  };
}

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
    const root = props.root ?? editor.read.view.root();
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
          () => cb.onTextChange?.({ ...ev, text: editor.read.text.string([]) }),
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
      last.current = { editor, version: editor.read.version() };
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
  readonly props: import('./content').EditorContentProps;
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
  const normParent = normMain(parentEd?.read?.view?.root?.());
  const resolvedRoot = normMain(props.root ?? rootCtx?.root ?? normParent);
  const source = meta?.source ?? parentEd;
  const [hostGen, replaceHost] = useReducer((n: number) => n + 1, 0);
  const lastHost = useRef<HTMLDivElement | null>(null);
  const areaId = useId();
  const initView = meta?.initialView;
  const createView = meta?.createView;
  const areaEditor = useMemo(() => {
    if (isNested || !source || !createView) return null;
    if (
      !hostGen &&
      initView &&
      initView === parentEd &&
      normParent === resolvedRoot &&
      (!initialAreaOwner.has(initView) ||
        initialAreaOwner.get(initView) === areaId)
    ) {
      initialAreaOwner.set(initView, areaId);
      return initView;
    }
    return createView(source, { authored, root: resolvedRoot ?? 'main' });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Authored mode updates in place to preserve mounted content.
  }, [
    createView,
    hostGen,
    initView,
    isNested,
    source,
    resolvedRoot,
    authored?.authorId,
    authored?.mode,
    authored?.proposeOnly,
  ]);

  useIsomorphicLayoutEffect(() => {
    if (
      areaEditor &&
      !authored?.proposeOnly &&
      authored?.mode !== 'propose-only'
    ) {
      setEditorViewAuthored(
        areaEditor,
        typeof preview === 'string'
          ? { preview }
          : intent
            ? { intent }
            : undefined
      );
    }
  }, [areaEditor, intent, preview, authored?.proposeOnly, authored?.mode]);

  useInsertionEffect(() => {
    if (!areaEditor) return undefined;
    return areaEditor === initView
      ? () => {
          if (initialAreaOwner.get(areaEditor) === areaId) {
            initialAreaOwner.delete(areaEditor);
          }
        }
      : () => EDITOR_INTERNALS.get(areaEditor)?.retireView?.();
  }, [areaEditor, areaId, initView]);

  useIsomorphicLayoutEffect(() => {
    if (!areaEditor) return;
    const was = getEditorReadOnlyState(areaEditor);
    setEditorReadOnly(areaEditor, ro);
    if (ro || was) setEditorViewing(areaEditor, ro);
  }, [areaEditor, ro]);

  const editor = areaEditor ?? parentEd;
  if (editor && store) bindEditorPresentation(editor, store);
  useIsomorphicLayoutEffect(() => {
    if (isNested || !editor || !store || !elRef.current) return undefined;
    const reg = store.registerStandalone(editor, resolvedRoot ?? 'main');
    entryRef.current = reg.entry;
    return () => {
      if (entryRef.current === reg.entry) entryRef.current = null;
      reg.unregister();
    };
  }, [editor, isNested, mountSeq, store, resolvedRoot]);

  const onAreaHostMounted = useCallback(
    (dom: HTMLDivElement | null) => {
      if (dom && areaEditor) {
        if (lastHost.current && lastHost.current !== dom) {
          if (initialAreaOwner.has(areaEditor)) {
            initialAreaOwner.set(areaEditor, null);
          }
          setEditorReadOnly(areaEditor, true);
          lastHost.current = null;
          replaceHost();
        } else lastHost.current = dom;
      }
      setMountSeq((s) => s + 1);
    },
    [areaEditor]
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
  const contentEl = renderContent({
    areaEditor,
    getWidgetOwner,
    mountedElRef: elRef,
    onAreaHostMounted,
    onInteract,
    rootEditor: parentEd,
  });

  return areaEditor
    ? createElement(
        FollowCaretContext.Provider,
        { value: false },
        createElement(
          Plate,
          { editableRef: elRef, editor: areaEditor },
          contentEl,
          areaEditor === initView &&
            meta &&
            createElement(EditorLock, { contentReadOnly: ro, meta })
        )
      )
    : contentEl;
}

/** Provides an editor instance, view scoping, decorations, and event hooks to descendant components. */
export function EditorRoot(props: EditorRootProps): ReactElement {
  const { authored, decorations, editor, readOnly, root, unknownWidget } =
    props;
  const Root =
    editor &&
    (editorProviders.get(editor) ??
      editorProviders.get(unwrapModelEditor(editor)) ??
      findContentRuntime(editor.kit)?.Root);
  if (Root) return createElement(Root, props);
  if (!editor) return createElement(Fragment, null, props.children);
  if (props.lens || props.nested || authored) {
    throw new Error('Use createEditor from platejs/react for scoped views.');
  }
  return wrapProviders(
    [
      [EditorProviderContext.Provider, null],
      [EditorContext.Provider, editor],
      [EditorReadOnlyContext.Provider, Boolean(readOnly)],
      [
        EditorControllerRootContext.Provider,
        {
          authored,
          decorations: decorations as PlateViewProps['decorations'],
          meta: null,
          primary: props.primary,
          root,
          unknownWidget,
        },
      ],
    ],
    createElement(
      Fragment,
      null,
      createElement(EditorRootObservers, { editor, props, source: editor }),
      props.children
    )
  );
}

/** Provides a scoped editor view, presentation store, and controller root for React editors. */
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
  const isProposeOnly = proposeOnly || mode === 'propose-only';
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

  const viewFactory = resolveViewFactory();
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
          root: root ?? editor.read.view.root() ?? 'main',
        })
      : null;
    if (view && readOnly === true) setEditorViewing(view, true);
    return { generation, key: scopeKey, view };
  };
  const [scope, setScope] = useState(() => createScope(0));
  let cur = scope;
  if (scope.key.some((v, i) => v !== scopeKey[i])) {
    cur = createScope(scope.generation + Number(scope.key[1] !== editor));
    setScope(cur);
  }
  const { generation, view: effEd } = cur;
  useInsertionEffect(
    () =>
      effEd ? () => EDITOR_INTERNALS.get(effEd)?.retireView?.() : undefined,
    [effEd]
  );

  const caretSource = root || lens ? effEd : editor;
  const store = useMemo(
    () => createEditorPresentationStore(caretSource),
    [caretSource]
  );
  if (effEd) bindEditorPresentation(effEd, store);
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
      decorations: decorations as PlateViewProps['decorations'],
      meta,
      unknownWidget,
      unknownWidgetAdapter: unknownWidget ? adaptUnknownWidget : undefined,
    }),
    [authored, decorations, meta, unknownWidget]
  );

  const prevRef = useRef({ intent, preview, view: effEd });
  useIsomorphicLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { intent, preview, view: effEd };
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
      preview !== undefined ? { preview } : intent ? { intent } : undefined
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
    ).setViewState?.({
      authored,
    });
  }, [authored, effEd]);

  useEffect(() => {
    if (!isNested || !parentEd || !effEd || parentEd === effEd) {
      return undefined;
    }
    return bindNestedKeyDown(effEd, (event, bound) => {
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      const parentEl = getEdEl(parentEd);
      // Require physical DOM containment so portaled editors never hijack the parent editor.
      if (!parentEl || parentEl === bound || !parentEl.contains(bound)) return;
      const raw = nestedRef.current;
      if (!raw) return;
      const cfg: EditorRootNestedOptions = typeof raw === 'object' ? raw : {};
      if (
        cfg.undo === 'host' &&
        !isNativeTextControlTarget(event.composedPath?.()[0] ?? event.target)
      ) {
        const redo = isHotkey(['mod+shift+z', 'mod+y'], event);
        if (redo || isHotkey('mod+z', event)) {
          const port = getEditorHistoryPort(parentEd);
          if (port && ((redo ? port.canRedo?.() : port.canUndo?.()) ?? true)) {
            // native-override: nested editors can route undo and redo to host history.
            event.preventDefault();
            event.stopPropagation();
            if (redo) port.redo();
            else port.undo();
            return;
          }
        }
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const escape = cfg.exitOnEscape ?? (raw === true && 'block');
      const exit =
        event.key === 'Escape' && !event.shiftKey && escape && escape !== 'none'
          ? escape
          : event.key === 'Tab' && cfg.exitOnTab
            ? event.shiftKey
              ? 'backward'
              : 'forward'
            : null;
      if (!exit) return;
      const hostPath = resolveHostBlockPath(
        parentEd,
        undefined,
        parentElCtxRef.current,
        bound,
        parentEl
      );
      if (!hostPath || cfg.onExit?.(exit) === false) return;
      // native-override: Escape and Tab leave a physically contained editor through its host block.
      event.preventDefault();
      event.stopPropagation();
      const pt =
        exit === 'block'
          ? null
          : findAdjacentEditableExitPoint(
              parentEd,
              hostPath,
              exit === 'before' || exit === 'backward' ? 'backward' : 'forward'
            );
      focusEditableWithSelection(
        parentEd,
        parentEl,
        pt
          ? { anchor: pt, focus: pt, kind: 'text' }
          : { kind: 'node', paths: [hostPath] },
        'nested-editor:exit'
      );
    });
  }, [effEd, isNested, nestedRef, parentEd, parentElCtxRef]);

  return wrapProviders(
    [
      [EditorPresentationContext.Provider, store],
      [EditorProviderContext.Provider, null],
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

/** Props for the EditorProvider context component. */
export interface EditorProviderProps<TEditor = Editor> {
  readonly children?: ReactNode;
  readonly editor: TEditor | null;
}

/** Provide an existing editor to controls without creating a model or mounted view. */
export function EditorProvider<TEditor = Editor>({
  children,
  editor,
}: EditorProviderProps<TEditor>): ReactElement {
  const value = useMemo<EditorProviderContextValue>(() => {
    const core = (editor ?? null) as CoreEditor | null;
    if (!core) return { containerRef: null, editableRef: null, editor: null };
    let ownC: HTMLDivElement | null = null;
    let ownE: HTMLDivElement | null = null;
    const rts = () => {
      const m = unwrapModelEditor(core);
      return [
        EDITOR_DOM_RUNTIME.get(core),
        m !== core ? EDITOR_DOM_RUNTIME.get(m) : undefined,
      ] as const;
    };
    return {
      containerRef: {
        get current() {
          const [rt, mrt] = rts();
          return (
            ownC ??
            rt?.containerRef.current ??
            mrt?.containerRef.current ??
            null
          );
        },
        set current(next) {
          ownC = next;
        },
      },
      editableRef: {
        get current() {
          const [rt, mrt] = rts();
          return (
            ownE ??
            rt?.editableRef.current ??
            (rt?.editableElement as HTMLDivElement | null) ??
            (core.api?.dom?.editable?.() as
              | HTMLDivElement
              | null
              | undefined) ??
            mrt?.editableRef.current ??
            (mrt?.editableElement as HTMLDivElement | null) ??
            null
          );
        },
        set current(next) {
          ownE = next;
        },
      },
      editor: core,
    };
  }, [editor]);
  return createElement(EditorProviderContext.Provider, { value }, children);
}
