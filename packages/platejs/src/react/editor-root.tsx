import React, {
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  childrenGet,
  type Commit,
  type Descendant,
  type DocumentValue,
  DOMHostPort,
  type Editor as CoreEditor,
  getEditableElement,
  getPlainText,
  HistoryReplayPort,
  isElementNode,
  nodesPath,
  type Path,
  type Point,
  sameValue,
  type Selection,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import {
  getEditorReadOnlyState,
  setEditorReadOnly,
  setEditorViewing,
} from '../core/editor-create';
import type { CoreEditorViewScope } from '../core/editor-types';
import { createView, reviveEditorView } from '../core/scope';
import { resolveSelectionRoot } from '../core/selection-root';
import {
  setEditorViewAuthored,
  type ViewAuthoredState,
} from '../core/view-authored-state';
import { isComposingKeyEvent } from '../dom';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import { findFirstLeafPath, findLastLeafPoint } from '../dom/input-helpers';
import { historyKey } from '../dom/input/android';
import { EditorRootContentHost } from './content';
import {
  bindEditorPresentation,
  createEditorPresentationStore,
  EditorContext,
  EditorPresentationContext,
  FollowCaretContext,
  useOptionalEditor as useCoreOptionalEditor,
} from './context';
import {
  EditorControllerHost,
  EditorControllerRootContext,
  type EditorControllerRootMeta,
  editorRootHostRef,
  initialAreaOwner,
} from './controller';
import {
  anchorTrackingHooks,
  EDITOR_DOM_RUNTIME,
  getEditorBinding,
  getOrCreateDomRuntime,
  isNativeTextControlTarget,
  notifyDomRuntime,
  subscribeDomRuntime,
  unwrapModelEditor,
  useIsomorphicLayoutEffect,
  useLatestRef,
  viewAttributeWrappers,
} from './dom-state';
import type { RenderUnknownElementRenderer } from './element';
import {
  ElementContext,
  MOUNTED_HANDLE_BY_EDITABLE,
  type PlateViewProps,
  subscribeMountedRoots,
} from './plate-view-shared';
import type { Editor, EditorViewOptions, ReactDecorationSource } from './types';
import { adaptUnknownWidget } from './unknown-widget';
import { wrapProviders } from './widget-portals';

/** Direction returned when keyboard navigation exits a nested editor. */
export type EditorRootExitDirection =
  | 'after'
  | 'backward'
  | 'before'
  | 'block'
  | 'forward';

/** Keyboard exit and undo routing options for a nested EditorRoot. */
export interface EditorRootNestedOptions {
  readonly exitOnEscape?: 'after' | 'before' | 'block' | 'none' | false;
  readonly exitOnTab?: boolean;
  readonly onExit?: (direction: EditorRootExitDirection) => boolean | void;
  readonly undo?: 'host' | 'local';
  readonly [key: string]: unknown;
}

/** Authored mode and preview configuration passed to EditorRoot. */
export interface EditorRootAuthoredOptions {
  readonly authorId?: string;
  readonly intent?: 'edit' | 'propose';
  readonly mode?: string;
  readonly preview?: 'accepted' | 'proposed' | boolean;
  readonly proposeOnly?: boolean;
  readonly [key: string]: unknown;
}

type DocVal = DocumentValue & { readonly [key: string]: unknown };
type CommitEv<E, X> = (
  event: { readonly commit: Commit; readonly editor: E } & X
) => void;

/** Props configuring an EditorRoot scope, listeners, and controller host. */
export interface EditorRootProps<TEditor = Editor> {
  readonly authored?: EditorRootAuthoredOptions;
  readonly children?: ReactNode;
  readonly decorations?:
    | readonly ReactDecorationSource[]
    | PlateViewProps['decorations'];
  readonly editor?: TEditor | null;
  readonly lens?: CoreEditorViewScope['lens'] | 'allow-all';
  readonly nested?: boolean | EditorRootNestedOptions;
  readonly onChange?: CommitEv<TEditor, { readonly value: DocVal }>;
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

type ScopedView = Editor & { readonly options?: Record<string, unknown> };

const isProposeOnlyAuthored = (a?: Record<string, unknown>) =>
  Boolean(a?.proposeOnly || a?.mode === 'propose-only');

export const toAuthoredState = (
  intent?: 'edit' | 'propose',
  preview?: 'accepted' | 'proposed' | boolean
): ViewAuthoredState | undefined =>
  typeof preview === 'string' ? { preview } : intent ? { intent } : undefined;

export function syncViewAuthored(
  view: ScopedView,
  authored: Record<string, unknown> | undefined,
  state: ViewAuthoredState | undefined
) {
  if (view.options) {
    if (authored) view.options.authored = authored;
    else delete view.options.authored;
  }
  setEditorViewAuthored(view, state);
}

// oxlint-disable-next-line react/prefer-function-component -- Requires getSnapshotBeforeUpdate to sync readOnly before DOM commit.
export class EditorLock extends React.Component<{
  contentReadOnly?: boolean;
  meta: EditorControllerRootMeta;
}> {
  getSnapshotBeforeUpdate() {
    const { contentReadOnly, meta } = this.props;
    if (contentReadOnly !== undefined) meta.initialReadOnly = contentReadOnly;
    else if (initialAreaOwner.get(meta.initialView) !== null) {
      const was = getEditorReadOnlyState(meta.initialView);
      setEditorReadOnly(
        meta.initialView,
        meta.initialReadOnly ?? meta.readOnly
      );
      return Boolean(was);
    }
    return null;
  }
  componentDidMount() {
    if (this.props.contentReadOnly !== undefined) {
      this.props.meta.initialReadOnly = this.props.contentReadOnly;
    }
  }
  componentDidUpdate(_p: any, _s: unknown, was: boolean | null) {
    const { meta } = this.props;
    const locked = meta.initialReadOnly ?? meta.readOnly;
    if (was !== null && (was || locked)) {
      setEditorViewing(meta.initialView, locked);
    }
  }
  render() {
    return null;
  }
}

const getMountedEditable = (editor: CoreEditor): HTMLElement | null => {
  const el =
    EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
    getEditableElement(editor);
  return el?.isConnected
    ? el
    : (getMountedViewsForEditor(editor).findLast((v) => v.editable.isConnected)
        ?.editable ?? null);
};

function findAdjacentExit(
  editor: CoreEditor,
  hostPath: Path,
  backward: boolean
): Point | null {
  if (!hostPath.length) return null;
  const { root } = editor['~state'];
  const kids = childrenGet(editor, root);
  for (
    let i = hostPath[0] + (backward ? -1 : 1);
    i >= 0 && i < kids.length;
    i += backward ? -1 : 1
  ) {
    const c = kids[i];
    if (!isElementNode(c) || editor.state.schema.isVoid(c.type)) continue;
    const base = backward
      ? findLastLeafPoint(c, [i])
      : { offset: 0, path: findFirstLeafPath(c.children, [i]) };
    return root && root !== 'main' ? { ...base, root } : base;
  }
  return null;
}

function bindNestedExitKeys(
  activeEditor: CoreEditor,
  parentEditor: CoreEditor,
  nestedRef: React.RefObject<boolean | EditorRootNestedOptions | undefined>,
  parentElCtxRef: React.RefObject<any>
): () => void {
  let boundEl: HTMLElement | null = null;
  const onKeyDown = (ev: KeyboardEvent) => {
    const rawCfg = nestedRef.current;
    const parentEl =
      boundEl && rawCfg && !ev.defaultPrevented && !isComposingKeyEvent(ev)
        ? getMountedEditable(parentEditor)
        : null;
    if (
      !boundEl ||
      !parentEl ||
      parentEl === boundEl ||
      !parentEl.contains(boundEl)
    ) {
      return;
    }
    const cfg = typeof rawCfg === 'object' ? rawCfg : {};
    const target = (ev.composedPath?.()[0] ?? ev.target) as Node | null;
    if (cfg.undo === 'host' && !isNativeTextControlTarget(target)) {
      const isRedo = historyKey(ev);
      if (
        isRedo !== undefined &&
        !parentEditor.state.readOnly &&
        parentEditor
          .getPort(HistoryReplayPort)
          ?.[isRedo ? 'canRedo' : 'canUndo']()
      ) {
        // native-override: nested editor with host undo intercepts history shortcut to replay on host editor
        ev.preventDefault();
        return;
      }
    }
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const esc = cfg.exitOnEscape ?? (rawCfg === true ? 'block' : false);
    const dir: EditorRootExitDirection | null =
      ev.key === 'Escape' && !ev.shiftKey && esc && esc !== 'none'
        ? esc
        : ev.key === 'Tab' && cfg.exitOnTab
          ? ev.shiftKey
            ? 'backward'
            : 'forward'
          : null;
    if (!dir) return;
    let hostPath: Path | null = parentElCtxRef.current?.path.length
      ? parentElCtxRef.current.path
      : null;
    for (
      let cur = hostPath ? null : boundEl.parentElement;
      cur && cur !== parentEl && !hostPath;
      cur = cur.parentElement
    ) {
      const id =
        cur.getAttribute('data-widget-key') ??
        cur.getAttribute('data-editor-node-key');
      const p = id
        ? nodesPath(parentEditor, id, parentEditor['~state'].root)
        : null;
      if (p?.length) hostPath = p;
    }
    if (!hostPath || cfg.onExit?.(dir) === false) return;
    // native-override: nested editor intercepts Escape or Tab exit key to return selection to host block
    ev.preventDefault();
    ev.stopPropagation();
    const pt =
      dir === 'block'
        ? null
        : findAdjacentExit(
            parentEditor,
            hostPath,
            dir === 'before' || dir === 'backward'
          );
    parentEditor.tx(
      (tx) =>
        tx.setSelection(
          pt
            ? { anchor: pt, focus: pt, kind: 'text' }
            : { kind: 'node', paths: [hostPath] }
        ),
      { origin: 'nested-editor:exit' }
    );
    const dh = parentEditor.getPort(DOMHostPort);
    (dh?.editable() === parentEl ? dh : parentEl).focus({
      preventScroll: true,
    });
    MOUNTED_HANDLE_BY_EDITABLE.get(parentEl)?.syncSelectionToDOM?.(
      undefined,
      true
    );
  };
  const sync = () => {
    const next = getMountedEditable(activeEditor);
    if (next === boundEl) return;
    boundEl?.removeEventListener('keydown', onKeyDown, true);
    boundEl = next;
    boundEl?.addEventListener('keydown', onKeyDown, true);
  };
  sync();
  const unsubs = [
    subscribeMountedRoots(activeEditor, sync),
    subscribeDomRuntime(activeEditor, sync),
    activeEditor.subscribe(sync),
  ];
  return () => {
    unsubs.forEach((u) => u());
    boundEl?.removeEventListener('keydown', onKeyDown, true);
    boundEl = null;
  };
}

function EditorRootObservers({
  editor,
  props,
  source,
}: {
  readonly editor: Editor;
  readonly props: EditorRootProps;
  readonly source: Editor;
}) {
  const cbs = useLatestRef(props);
  const wN = Boolean(props.onNodeChange);
  const wT = Boolean(props.onTextChange);
  const wC = Boolean(
    props.onChange ||
    props.onCommit ||
    props.onSelectionChange ||
    props.onValueChange
  );
  const last = useRef<{ editor: Editor; version: number } | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (!wC && !wN && !wT) {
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
    const run = (fn: () => void, phase = 'commit-listener') => {
      try {
        fn();
      } catch (error) {
        ctrl
          ?.getRawSession()
          .getActiveHost()
          ?.reportError?.({ cause: error, phase, pluginName: 'EditorRoot' });
      }
    };
    const kids = (v: DocumentValue) =>
      !root || root === 'main'
        ? v.children
        : v.roots && Object.hasOwn(v.roots, root)
          ? v.roots[root]
          : [];
    const pending: Array<[Commit, number]> = [];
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
        run(() => {
          const prev = kids(commit.before);
          const node =
            kids(commit.after).find((it, i) => !sameValue(prev[i], it)) ?? null;
          cb.onNodeChange?.({ ...ev, node });
        }, 'node-change-listener');
      }
      if (phase & 2 && cb.onTextChange && commit.changed.has('text')) {
        run(
          () =>
            cb.onTextChange?.({
              ...ev,
              text: getPlainText(kids(commit.after)),
            }),
          'text-change-listener'
        );
      }
      if (!(phase & 4)) return;
      if (cb.onCommit) run(() => cb.onCommit?.(commit));
      const valCh = commit.docChanged || commit.changed.has('records');
      const sel = scoped(commit.selectionAfter);
      const selCh =
        commit.selectionChanged &&
        !sameValue(sel, scoped(commit.selectionBefore));
      const value = commit.after as DocVal;
      if ((valCh || selCh) && cb.onChange) {
        run(() => cb.onChange?.({ ...ev, value }));
      }
      if (valCh && cb.onValueChange) {
        run(() => cb.onValueChange?.({ ...ev, value }));
      }
      if (selCh && cb.onSelectionChange) {
        run(() => cb.onSelectionChange?.({ ...ev, selection: sel }));
      }
    };
    const enqueue = (c: Commit, p: number) => {
      if (pending.push([c, p]) > 1) return;
      try {
        for (const next of pending) deliver(...next);
      } finally {
        pending.length = 0;
      }
    };
    const obs = EDITOR_INTERNALS.get(observed);
    const sN = wN
      ? obs?.subscribeChange('nodeChange', (c) => enqueue(c, 1))
      : undefined;
    const sT = wT
      ? obs?.subscribeChange('textChange', (c) => enqueue(c, 2))
      : undefined;
    const sC = observed.subscribe((c) => enqueue(c, 4));
    if (getEditorBinding(viewAttributeWrappers, source)) {
      if (last.current?.editor !== editor) {
        last.current = { editor, version: editor.state.version };
      }
      const cur = observed.lastCommit();
      if (cur && cur.version > last.current.version) enqueue(cur, 7);
    }
    return () => {
      sN?.();
      sT?.();
      sC();
    };
  }, [cbs, editor, props.root, source, wC, wN, wT]);
  return null;
}

const createTrackedView = (
  editor: Editor,
  options?: EditorViewOptions
): ScopedView => {
  const opts = options ?? {};
  const lens =
    opts.lens && opts.lens !== 'allow-all'
      ? (opts.lens as CoreEditorViewScope['lens'])
      : undefined;
  const view = createView(editor, {
    ...(opts as CoreEditorViewScope),
    lens,
    rawOptions: opts,
    root: typeof opts.root === 'string' ? opts.root : undefined,
  }) as ScopedView;
  anchorTrackingHooks.get(unwrapModelEditor(editor))?.(view);
  return view;
};

const OBS_KEYS =
  'onChange onCommit onNodeChange onSelectionChange onTextChange onValueChange'.split(
    ' '
  );

function UnifiedEditorRoot(
  props: EditorRootProps & { readonly editor: Editor }
): ReactElement {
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
  const { authorId, intent, mode, preview, proposeOnly } = authored ?? {};
  const isProposeOnly = isProposeOnlyAuthored(authored);
  const isLensed = Boolean(lens && lens !== 'allow-all');
  const scopedAuthored = useMemo(
    () =>
      preview === undefined && intent !== 'propose' && !isProposeOnly
        ? undefined
        : Object.fromEntries(
            Object.entries({
              authorId,
              intent,
              mode,
              preview,
              proposeOnly,
            }).filter(([, v]) => v !== undefined)
          ),
    [authorId, intent, isProposeOnly, mode, preview, proposeOnly]
  );

  const scopeKey = [authorId, editor, lens, mode, proposeOnly, root] as const;
  const makeScope = (generation: number) => {
    const view = createTrackedView(editor, {
      ...(scopedAuthored && { authored: scopedAuthored }),
      ...(lens !== undefined && { lens }),
      ...(readOnly !== undefined && { readOnly }),
      root: root ?? editor.state.root ?? 'main',
    });
    if (readOnly === true) setEditorViewing(view, true);
    const internals = EDITOR_INTERNALS.get(view);
    if (internals) internals.reactViewHost = EditorRootContentHost;
    return { generation, key: scopeKey, view };
  };
  const [scope, setScope] = useState(() => makeScope(0));
  let cur = scope;
  if (scope.key.some((v, i) => v !== scopeKey[i])) {
    cur = makeScope(scope.generation + Number(scope.key[1] !== editor));
    setScope(cur);
  }
  const { generation, view } = cur;
  useInsertionEffect(() => {
    reviveEditorView(view);
    return () => EDITOR_INTERNALS.get(view)?.retireView?.();
  }, [view]);

  const prevAuth = useRef([intent, preview, view] as const);
  useIsomorphicLayoutEffect(() => {
    const [pi, pp, pv] = prevAuth.current;
    prevAuth.current = [intent, preview, view];
    if (pv === view && !isProposeOnly && (pi !== intent || pp !== preview)) {
      syncViewAuthored(view, scopedAuthored, toAuthoredState(intent, preview));
    }
  }, [intent, isProposeOnly, preview, scopedAuthored, view]);

  useEffect(() => {
    if (!authored && !EDITOR_DOM_RUNTIME.get(view)?.authored) return;
    const rt = getOrCreateDomRuntime(view);
    if (rt.authored !== authored) {
      rt.authored = authored;
      notifyDomRuntime(view);
    }
    (
      view as Editor & { setViewState?: (p: Record<string, unknown>) => void }
    ).setViewState?.({ authored });
  }, [authored, view]);

  const isNested = Boolean(nested);
  useIsomorphicLayoutEffect(
    () =>
      isNested && parentEd && parentEd !== view
        ? bindNestedExitKeys(view, parentEd, nestedRef, parentElCtxRef)
        : undefined,
    [isNested, nestedRef, parentEd, parentElCtxRef, view]
  );

  const store = useMemo(
    () => createEditorPresentationStore(root || isLensed ? view : editor),
    [editor, isLensed, root, view]
  );
  bindEditorPresentation(view, store, true);
  useIsomorphicLayoutEffect(
    () =>
      !root && !isLensed ? bindEditorPresentation(editor, store) : undefined,
    [editor, isLensed, root, store]
  );

  const meta = useMemo<EditorControllerRootMeta>(
    () => ({
      createView: createTrackedView,
      initialView: view,
      isPrimary: primary !== false,
      nested: isNested,
      readOnly: Boolean(readOnly),
      source: isLensed ? view : editor,
    }),
    [editor, isLensed, isNested, primary, readOnly, view]
  );
  const rootContext = useMemo(
    () => ({
      authored,
      decorations,
      meta,
      primary,
      root,
      unknownWidget,
      unknownWidgetAdapter: unknownWidget ? adaptUnknownWidget : undefined,
    }),
    [authored, decorations, meta, primary, root, unknownWidget]
  );

  return wrapProviders(
    [
      [EditorPresentationContext.Provider, store],
      [EditorControllerRootContext.Provider, rootContext],
    ],
    createElement(
      EditorContext.Provider,
      { key: generation, value: view },
      OBS_KEYS.some((k) => Boolean(props[k])) &&
        createElement(EditorRootObservers, {
          editor: view,
          props,
          source: editor,
        }),
      createElement(FollowCaretContext.Provider, { value: true }, children),
      createElement(EditorLock, { meta })
    )
  );
}

/** Provides a scoped editor view, controller context, and commit events. */
export function EditorRoot<TEditor = Editor>(
  props: EditorRootProps<TEditor>
): ReactElement {
  const p = props as unknown as EditorRootProps;
  if (p.editor === undefined) {
    return createElement(EditorControllerHost, null, p.children);
  }
  if (!p.editor) return createElement(Fragment, null, p.children);
  editorRootHostRef.current = EditorRootContentHost;
  return createElement(
    UnifiedEditorRoot,
    p as EditorRootProps & { readonly editor: Editor }
  );
}
