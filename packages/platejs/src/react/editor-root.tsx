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
  AuthoredPolicyPort,
  type Commit,
  type Descendant,
  type DocumentValue,
  DOMHostPort,
  type Editor as CoreEditor,
  editOnlyFacet,
  facet,
  getPlainText,
  HistoryReplayPort,
  isElementNode,
  type Path,
  type Point,
  sameValue,
  type Selection,
} from '../core';
import { EDITOR_INTERNALS, getDocRootNodes } from '../core/commit-pipeline';
import { editOnly as isEditOnly } from '../core/edit-only';
import {
  getEditorReadOnlyState,
  setEditorReadOnly,
  setEditorViewing,
} from '../core/editor-create';
import type { CoreEditorViewScope } from '../core/editor-types';
import { createLiteView } from '../core/lite-view';
import { resolveSelectionRoot } from '../core/selection-root';
import {
  setEditorViewAuthored,
  type ViewAuthoredState,
} from '../core/view-authored-state';
import { reviveEditorView, SCOPE_VIEW_FACTORY } from '../core/view-local-ports';
import { isComposingKeyEvent, type MountedEditorHandle } from '../dom';
import {
  domBlockCount as blockCount,
  domChildren as childrenGet,
  domLocatePath as nodesPath,
} from '../dom/doc-read';
import { ATTR_NODE_KEY, ATTR_WIDGET_KEY, getAttr } from '../dom/dom-tree';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import { isEditableFocusedElement } from '../dom/editing-host';
import { findFirstLeafPath, findLastLeafPoint } from '../dom/input-helpers';
import { historyKey } from '../dom/input/android';
import { contentChromeAdapter } from './block-slots';
import {
  bindEditorPresentation,
  collectPluginSlotComponents,
  createEditorPresentationStore,
  EditableRefContext,
  EditorContext,
  EditorPresentationContext,
  type EditorPresentationStandaloneEntry,
  FollowCaretContext,
  useEditorKit,
  useEditorPresentation,
  useOptionalEditor as useCoreOptionalEditor,
} from './context';
import {
  EditorControllerContext,
  EditorControllerHost,
  EditorControllerRootContext,
  type EditorControllerRootMeta,
  editorRootHostRef,
  initialAreaOwner,
} from './controller';
import {
  anchorTrackingHooks,
  assignRef,
  EDITOR_DOM_RUNTIME,
  findScrollContainer,
  getEditorBinding,
  getOrCreateDomRuntime,
  isNativeTextControlTarget,
  isObj,
  NAV_CLEANUP_BY_ROOT,
  NAV_MOUNTS,
  notifyDomRuntime,
  subscribeDomRuntime,
  unwrapModelEditor,
  useDomRuntimeValue,
  useIsomorphicLayoutEffect,
  useLatestRef,
  viewAttributeWrappers,
} from './dom-state';
import type { RenderUnknownElementRenderer } from './element';
import { bindContentEvents, type DragBridge } from './events';
import { PlateViewCore } from './plate-view-core';
import {
  type ContentHistoryReplayEvent,
  EditorReadOnlyContext,
  ElementContext,
  getLastFocusedModelEditor,
  MOUNTED_HANDLE_BY_EDITABLE,
  normalizeRoot as normRoot,
  type PlateViewProps,
  setLastFocusedModelEditor,
  subscribeMountedRoots,
  syncAttr,
} from './plate-view-shared';
import { reactRenderFacet } from './react-facets';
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
const PLATE_VIEW_KEYS =
  /*#__PURE__*/
  new Set(
    'className domSpec dragRuntime highlights inspect maxActivePortals nodeSelectionFocus onPasteResult onSemanticClick peerViews placeholder spellCheck toroidal viewportHeightPx widgets'.split(
      ' '
    )
  );
const OBS_KEYS =
  'onChange onCommit onNodeChange onSelectionChange onTextChange onValueChange'.split(
    ' '
  );
const isPrim = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
const isProposeOnly = (a?: Record<string, unknown>) =>
  Boolean(a?.proposeOnly || a?.mode === 'propose-only');
const pickScroll = (
  _ed: CoreEditor | null,
  rt?: { explicitScrollElement: HTMLElement | null }
) => rt?.explicitScrollElement ?? null;

const useSyncViewAuthored = (
  view: ScopedView | null,
  authored: Record<string, unknown> | undefined,
  intent: 'edit' | 'propose' | undefined,
  preview: 'accepted' | 'proposed' | boolean | undefined,
  enabled: boolean
) => {
  const prev = useRef([authored, intent, preview, view] as const);
  useIsomorphicLayoutEffect(() => {
    const [pa, pi, pp, pv] = prev.current;
    prev.current = [authored, intent, preview, view];
    if (
      enabled &&
      view &&
      pv === view &&
      (pa !== authored || pi !== intent || pp !== preview)
    ) {
      syncViewAuthored(view, authored, toAuthoredState(intent, preview));
    }
  }, [authored, enabled, intent, preview, view]);
};

function syncViewAuthored(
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

const toAuthoredState = (
  intent?: 'edit' | 'propose',
  preview?: 'accepted' | 'proposed' | boolean
): ViewAuthoredState | undefined =>
  typeof preview === 'string' ? { preview } : intent ? { intent } : undefined;

// oxlint-disable-next-line react/prefer-function-component -- Requires getSnapshotBeforeUpdate to sync readOnly before DOM commit.
class EditorLock extends React.Component<{
  contentReadOnly?: boolean;
  meta: EditorControllerRootMeta;
}> {
  getSnapshotBeforeUpdate() {
    const { contentReadOnly, meta } = this.props;
    if (contentReadOnly !== undefined) {
      meta.initialReadOnly = contentReadOnly;
      return null;
    }
    if (initialAreaOwner.get(meta.initialView) === null) return null;
    const was = getEditorReadOnlyState(meta.initialView);
    setEditorReadOnly(meta.initialView, meta.initialReadOnly ?? meta.readOnly);
    return Boolean(was);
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
    (editor.getPort(DOMHostPort)?.editable() as HTMLElement | null) ??
    null;
  return el?.isConnected
    ? el
    : (getMountedViewsForEditor(editor).findLast((v) => v.editable.isConnected)
        ?.editable ?? null);
};

function bindNestedExitKeys(
  activeEditor: CoreEditor,
  parentEditor: CoreEditor,
  nestedRef: React.RefObject<boolean | EditorRootNestedOptions | undefined>,
  parentElCtxRef: React.RefObject<any>
): () => void {
  let boundEl: HTMLElement | null = null;
  const onKeyDown = (ev: KeyboardEvent) => {
    const raw = nestedRef.current;
    const parentEl =
      boundEl && raw && !ev.defaultPrevented && !isComposingKeyEvent(ev)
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
    const cfg = isObj(raw) ? raw : {};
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
    const esc = cfg.exitOnEscape ?? (raw === true ? 'block' : false);
    const dir: EditorRootExitDirection | null =
      ev.key === 'Escape' && !ev.shiftKey && esc && esc !== 'none'
        ? esc
        : ev.key === 'Tab' && cfg.exitOnTab
          ? ev.shiftKey
            ? 'backward'
            : 'forward'
          : null;
    if (!dir) return;
    const pRoot = parentEditor['~state'].root;
    let hostPath: Path | null = parentElCtxRef.current?.path.length
      ? parentElCtxRef.current.path
      : null;
    for (
      let cur = hostPath ? null : boundEl.parentElement;
      cur && cur !== parentEl && !hostPath;
      cur = cur.parentElement
    ) {
      const id = getAttr(cur, ATTR_WIDGET_KEY) ?? getAttr(cur, ATTR_NODE_KEY);
      const p = id ? nodesPath(parentEditor, id, pRoot) : null;
      if (p?.length) hostPath = p;
    }
    if (!hostPath || cfg.onExit?.(dir) === false) return;
    // native-override: nested editor intercepts Escape or Tab exit key to return selection to host block
    ev.preventDefault();
    ev.stopPropagation();
    let pt: Point | null = null;
    if (dir !== 'block') {
      const step = dir === 'before' || dir === 'backward' ? -1 : 1;
      const kids = childrenGet(parentEditor, pRoot);
      for (let i = hostPath[0] + step; i >= 0 && i < kids.length; i += step) {
        const c = kids[i];
        if (!isElementNode(c) || parentEditor.state.schema.isVoid(c.type)) {
          continue;
        }
        const base =
          step < 0
            ? findLastLeafPoint(c, [i])
            : { offset: 0, path: findFirstLeafPath(c.children, [i]) };
        pt = pRoot && pRoot !== 'main' ? { ...base, root: pRoot } : base;
        break;
      }
    }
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
  const mask =
    (props.onNodeChange ? 1 : 0) |
    (props.onTextChange ? 2 : 0) |
    (props.onChange ||
    props.onCommit ||
    props.onSelectionChange ||
    props.onValueChange
      ? 4
      : 0);
  const last = useRef<{ editor: Editor; version: number } | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (!mask) {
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
      getDocRootNodes(v, root === 'main' ? undefined : root);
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
          cb.onNodeChange?.({
            ...ev,
            node:
              kids(commit.after).find((it, i) => !sameValue(prev[i], it)) ??
              null,
          });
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
      const { onChange, onCommit, onSelectionChange, onValueChange } = cb;
      if (onCommit) run(() => onCommit(commit));
      const valCh = commit.docChanged || commit.changed.has('records');
      const sel = scoped(commit.selectionAfter);
      const selCh =
        commit.selectionChanged &&
        !sameValue(sel, scoped(commit.selectionBefore));
      const value = commit.after as DocVal;
      if ((valCh || selCh) && onChange) run(() => onChange({ ...ev, value }));
      if (valCh && onValueChange) run(() => onValueChange({ ...ev, value }));
      if (selCh && onSelectionChange) {
        run(() => onSelectionChange({ ...ev, selection: sel }));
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
    const sN =
      mask & 1
        ? obs?.subscribeChange('nodeChange', (c) => enqueue(c, 1))
        : undefined;
    const sT =
      mask & 2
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
  }, [cbs, editor, mask, props.root, source]);
  return null;
}

function EditorRootContentHost(props: PlateViewProps): ReactElement {
  const {
    attributes,
    autoFocus,
    autoFocusOnEditable,
    decorations,
    disableDefaultStyles,
    disabled,
    features,
    onHistoryReplay,
    readOnly,
    ref,
    renderPlaceholder,
    root,
    scrollContainer,
    style,
    unknownWidget,
    virtualize,
    virtualized,
    ...rest
  } = props;
  const parentEd = useCoreOptionalEditor();
  const ctrl = useContext(EditorControllerContext);
  const rootCtx = useContext(EditorControllerRootContext);
  const meta = rootCtx?.meta;
  const ctxRo = useContext(EditorReadOnlyContext);
  const elRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragBridge | null>(null);
  const entryRef = useRef<EditorPresentationStandaloneEntry | null>(null);
  const [mountSeq, setMountSeq] = useState(0);
  const ro = Boolean(disabled || (readOnly ?? meta?.readOnly ?? ctxRo));
  const isPrimary = meta?.isPrimary ?? rootCtx?.primary ?? true;
  const isNested = Boolean(meta?.nested);
  const normParentRoot = normRoot(parentEd?.state.root);
  const contentRoot = root ?? rootCtx?.root ?? normParentRoot;
  const resolvedRoot = normRoot(contentRoot);
  const rootKey = resolvedRoot ?? 'main';
  const store = useEditorPresentation();
  const areaId = useId();
  const [hostGen, replaceHost] = useReducer((n: number) => n + 1, 0);
  const lastHost = useRef<{ dom: HTMLDivElement; gen: number } | null>(null);
  const auth = rootCtx?.authored;
  const initView = meta?.initialView ?? null;
  const source = meta?.source ?? parentEd;
  const createViewFn = meta?.createView;
  const areaEditor = useMemo(() => {
    if (isNested || !source || !createViewFn) return null;
    if (
      !hostGen &&
      initView &&
      initView === parentEd &&
      normParentRoot === resolvedRoot &&
      (!initialAreaOwner.has(initView) ||
        initialAreaOwner.get(initView) === areaId)
    ) {
      initialAreaOwner.set(initView, areaId);
      return initView;
    }
    return createViewFn(source, { authored: auth, root: rootKey });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Authored mode updates in place below.
  }, [
    areaId,
    auth?.authorId,
    auth?.mode,
    auth?.proposeOnly,
    createViewFn,
    hostGen,
    initView,
    isNested,
    normParentRoot,
    parentEd,
    resolvedRoot,
    rootKey,
    source,
  ]);
  const ownsView = Boolean(
    areaEditor && areaEditor !== parentEd && areaEditor !== initView
  );
  useSyncViewAuthored(
    areaEditor,
    auth,
    auth?.intent,
    auth?.preview,
    ownsView && !isProposeOnly(auth)
  );

  useInsertionEffect(() => {
    if (!areaEditor) return undefined;
    if (ownsView) reviveEditorView(areaEditor);
    getOrCreateDomRuntime(areaEditor).authored = auth;
    return areaEditor === initView
      ? () => {
          if (initialAreaOwner.get(areaEditor) === areaId) {
            initialAreaOwner.delete(areaEditor);
          }
        }
      : () => EDITOR_INTERNALS.get(areaEditor)?.retireView?.();
  }, [areaEditor, areaId, auth, initView, ownsView]);

  useIsomorphicLayoutEffect(() => {
    if (!areaEditor) return;
    const was = getEditorReadOnlyState(areaEditor);
    setEditorReadOnly(areaEditor, ro);
    if (ro || was) setEditorViewing(areaEditor, ro);
  }, [areaEditor, ro]);

  const editor = areaEditor ?? parentEd;
  const modelEd = editor ? unwrapModelEditor(editor) : null;
  bindEditorPresentation(areaEditor, store, true);
  useIsomorphicLayoutEffect(() => {
    if (isNested || !editor || !store || !elRef.current) return undefined;
    const reg = store.registerStandalone(editor, rootKey);
    entryRef.current = reg.entry;
    return () => {
      if (entryRef.current === reg.entry) entryRef.current = null;
      reg.unregister();
    };
  }, [editor, isNested, mountSeq, rootKey, store]);

  const ctrlEntry = useMemo(
    () =>
      ctrl && !isNested && editor
        ? { editor, mountedCount: 0, primary: isPrimary, usedAt: 0 }
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- isPrimary updates below
    [ctrl, editor, isNested]
  );
  useIsomorphicLayoutEffect(
    () => (ctrlEntry ? ctrl?.attachRoot(ctrlEntry) : undefined),
    [ctrl, ctrlEntry]
  );
  useIsomorphicLayoutEffect(() => {
    if (ctrlEntry) ctrl?.setPrimary(ctrlEntry, isPrimary);
  }, [ctrl, ctrlEntry, isPrimary]);

  const modelScroll = useDomRuntimeValue(modelEd, pickScroll);
  const extScroll = useDomRuntimeValue(editor, pickScroll);
  const resolvedScroll =
    scrollContainer ??
    modelScroll ??
    (extScroll && extScroll !== elRef.current ? extScroll : undefined);
  const handlersRef = useLatestRef(props);
  const activeKit = useEditorKit(editor) ?? undefined;

  const [mergedAttrs, mergedStyle, viewProps, needsViewAttrs] = useMemo(() => {
    const out: Record<string, string | undefined> = {};
    const vp: Record<string, unknown> = {};
    let cls = '';
    let st: Record<string, unknown> | undefined;
    let hasViewAttrs = false;
    if (editor) {
      const eo = facet(editor, editOnlyFacet);
      const byPlugin = new Map<string, Readonly<Record<string, unknown>>>();
      for (const { pluginKey, render } of (
        activeKit ?? editor.state.plugins
      ).getFacet(reactRenderFacet)) {
        if (render?.useViewElementAttributes) hasViewAttrs = true;
        const ca = render?.contentAttributes;
        if (ca === null || (ro && isEditOnly(eo, pluginKey, 'render'))) {
          byPlugin.delete(pluginKey);
        } else if (isObj(ca)) byPlugin.set(pluginKey, ca);
      }
      for (const ca of byPlugin.values()) {
        for (const [k, v] of Object.entries(ca)) {
          if (v == null || v === false) continue;
          if (k === 'className' && typeof v === 'string' && v) {
            cls = cls ? `${cls} ${v}` : v;
          } else if (k === 'style' && isObj(v)) st = Object.assign(st ?? {}, v);
          else if (isPrim(v)) out[k] = v === true ? '' : String(v);
        }
      }
    }
    for (const [k, v] of Object.entries(attributes ?? {})) {
      if (v !== undefined || k === 'aria-multiline') out[k] = v;
    }
    for (const [k, v] of Object.entries(rest)) {
      if (PLATE_VIEW_KEYS.has(k)) vp[k] = v;
      else if (k === 'aria-multiline' && v === undefined) out[k] = undefined;
      else if (isPrim(v) && k !== 'children') out[k] = String(v);
    }
    if (cls) {
      vp.className =
        typeof vp.className === 'string' && vp.className
          ? `${cls} ${vp.className}`
          : cls;
    }
    return [out, st ? { ...st, ...style } : style, vp, hasViewAttrs] as const;
  }, [activeKit, attributes, editor, ro, rest, style]);

  const getWidgetOwner = useCallback(
    (t?: EventTarget | null) =>
      resolvedRoot &&
      t instanceof Element &&
      t.closest('button,input,select,[role="application"]')
        ? (parentEd ?? undefined)
        : undefined,
    [parentEd, resolvedRoot]
  );
  useIsomorphicLayoutEffect(() => {
    const el = elRef.current;
    if (!el) return undefined;
    return bindContentEvents({
      controller: ctrl,
      controllerEntry: ctrlEntry,
      dragBridgeRef: dragRef,
      editor,
      el,
      getWidgetOwner,
      handlersRef,
      onInteract: (t) =>
        entryRef.current &&
        store?.markStandaloneUsed(entryRef.current, !getWidgetOwner(t)),
    });
  }, [ctrl, ctrlEntry, editor, getWidgetOwner, handlersRef, mountSeq, store]);

  const lastDomRef = useRef<HTMLDivElement | null>(null);
  const handleMounted = useCallback(
    (handle: MountedEditorHandle | null) => {
      const prev = elRef.current ?? lastDomRef.current;
      const dom = (handle?.dom as HTMLDivElement | null) ?? null;
      if (dom) {
        lastDomRef.current = dom;
        if (areaEditor) {
          const prevH = lastHost.current;
          lastHost.current = { dom, gen: hostGen };
          if (prevH?.gen === hostGen && prevH.dom !== dom) {
            if (initialAreaOwner.has(areaEditor)) {
              initialAreaOwner.set(areaEditor, null);
            }
            setEditorReadOnly(areaEditor, true);
            replaceHost();
          }
        }
      }
      elRef.current = dom;
      setMountSeq((s) => s + 1);
      assignRef(ref, dom);
      if (prev && prev !== dom) {
        NAV_CLEANUP_BY_ROOT.get(prev)?.();
        NAV_MOUNTS.delete(prev);
      }
      if (handle && editor) NAV_MOUNTS.set(handle.dom, { editor, handle });
      if (editor && resolvedRoot === normRoot(editor.state.root)) {
        for (const t of new Set([
          editor,
          modelEd,
          resolvedRoot === normParentRoot ? parentEd : null,
        ])) {
          if (!t) continue;
          const rt = getOrCreateDomRuntime(t);
          if (dom || rt.editableElement === prev) {
            if (dom) {
              if (isEditableFocusedElement(dom)) rt.focused = true;
            } else {
              if (
                prev &&
                rt.focused &&
                getLastFocusedModelEditor(prev.ownerDocument) ===
                  unwrapModelEditor(t)
              ) {
                setLastFocusedModelEditor(null, prev.ownerDocument);
              }
              rt.composing = false;
              rt.focused = false;
            }
            const ov = dom ?? prev;
            if (ov && (!dom || rt.overlayOpen)) {
              syncAttr(ov, 'data-editor-overlay-open', dom ? 'true' : null);
            }
            rt.editableElement = dom;
            rt.rootElement = dom;
            rt.editableRef.current = dom;
            rt.scrollElement = dom
              ? (scrollContainer ??
                (rt.explicitScrollElement !== prev
                  ? rt.explicitScrollElement
                  : null) ??
                (rt.scrollElement !== prev ? rt.scrollElement : null) ??
                findScrollContainer(dom))
              : null;
          }
          notifyDomRuntime(t);
        }
      }
      handlersRef.current.onMounted?.(handle);
    },
    [
      areaEditor,
      editor,
      handlersRef,
      hostGen,
      modelEd,
      normParentRoot,
      parentEd,
      ref,
      resolvedRoot,
      scrollContainer,
    ]
  );

  const autoFocusCb = useCallback(() => {
    if (!editor) return;
    const kids = childrenGet(editor, resolvedRoot);
    const last = kids.at(-1);
    const pt = last && findLastLeafPoint(last, [kids.length - 1]);
    if (pt) {
      editor.tx(
        (tx) =>
          tx.setSelection({
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(resolvedRoot && resolvedRoot !== 'main'
              ? { root: resolvedRoot }
              : {}),
          }),
        { origin: 'ui:autoFocus', save: false }
      );
    }
  }, [editor, resolvedRoot]);
  const hasReplay = typeof onHistoryReplay === 'function';
  useIsomorphicLayoutEffect(() => {
    if (!editor || !hasReplay) return undefined;
    const emit = (ev: ContentHistoryReplayEvent) =>
      handlersRef.current.onHistoryReplay?.(ev);
    const sub = (editor.getPort(HistoryReplayPort) as any)
      ?.subscribeReplayOutcome as
      | ((fn: (ev: any) => void) => () => void)
      | undefined;
    return sub
      ? sub(({ direction, reason, result, status }) =>
          emit({
            direction,
            ...((result || typeof status === 'string') && {
              result: result ?? {
                ...(reason !== undefined && { reason }),
                status,
              },
            }),
          })
        )
      : editor.subscribeCommit((c) => {
          const o = c.meta?.origin;
          if (o === 'history:undo' || o === 'history:redo') {
            emit({
              direction: o.slice(8) as 'redo' | 'undo',
              result: { status: 'applied' },
            });
          }
        });
  }, [editor, handlersRef, hasReplay]);

  const vOpts = isObj(virtualized)
    ? (virtualized as {
        readonly estimatedBlockSize?: number;
        readonly overscan?: number;
        readonly threshold?: number;
      })
    : undefined;
  const dragHandlers = useMemo(
    () => ({
      onDragLeave: (ev: React.DragEvent<HTMLDivElement>) =>
        dragRef.current?.(0, ev),
      onDragOver: (ev: React.DragEvent<HTMLDivElement>) =>
        dragRef.current?.(1, ev),
      onDrop: (ev: React.DragEvent<HTMLDivElement>) => dragRef.current?.(2, ev),
    }),
    []
  );

  let node: ReactNode = createElement(
    EditorReadOnlyContext.Provider,
    { value: ro },
    createElement(PlateViewCore, {
      ...viewProps,
      ...dragHandlers,
      attributes: mergedAttrs,
      autoFocus,
      autoFocusOnEditable,
      decorations: decorations ?? rootCtx?.decorations,
      disableDefaultStyles,
      disabled,
      editableChrome: contentChromeAdapter,
      estimatedBlockSize: vOpts?.estimatedBlockSize,
      features,
      localReadOnly: Boolean(rootCtx && !meta),
      onAutoFocusEditable: autoFocusCb,
      onMounted: handleMounted,
      overscan: vOpts?.overscan,
      readOnly: ro,
      renderPlaceholder,
      root: contentRoot,
      scrollContainer: resolvedScroll,
      style: mergedStyle,
      unknownWidget: unknownWidget ?? rootCtx?.unknownWidget,
      unknownWidgetAdapter: rootCtx?.unknownWidgetAdapter,
      virtualize:
        virtualize ??
        (typeof vOpts?.threshold === 'number'
          ? (editor ? blockCount(editor, contentRoot) : 0) >= vOpts.threshold
          : Boolean(virtualized)),
    })
  );

  const wrapAttrs = getEditorBinding(viewAttributeWrappers, editor);
  if (editor && wrapAttrs && needsViewAttrs) node = wrapAttrs(editor, ro, node);
  if (areaEditor && activeKit) {
    node = collectPluginSlotComponents(areaEditor, 'wrapRoot').reduceRight(
      (ch, { component, key }) =>
        createElement(component, { editableRef: elRef, key }, ch),
      node
    );
  }
  return wrapProviders(
    [
      [FollowCaretContext.Provider, false],
      areaEditor && [EditorContext.Provider, areaEditor],
      areaEditor && [EditableRefContext.Provider, elRef],
    ],
    createElement(
      Fragment,
      null,
      node,
      areaEditor &&
        areaEditor === initView &&
        meta &&
        createElement(EditorLock, { contentReadOnly: ro, meta })
    )
  );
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
  const scopeOpts: CoreEditorViewScope = {
    ...(opts as CoreEditorViewScope),
    lens,
    rawOptions: opts,
    root: typeof opts.root === 'string' ? opts.root : undefined,
  };
  const edCtl = EDITOR_INTERNALS.get(editor) as unknown as
    | Record<
        symbol,
        ((e: Editor, s?: CoreEditorViewScope) => ScopedView) | undefined
      >
    | undefined;
  const factory =
    (lens as unknown as Record<symbol, any> | undefined)?.[
      SCOPE_VIEW_FACTORY
    ] ??
    (
      editor.getPort(AuthoredPolicyPort) as unknown as
        | Record<symbol, any>
        | undefined
    )?.[SCOPE_VIEW_FACTORY] ??
    edCtl?.[SCOPE_VIEW_FACTORY];
  const view = (
    factory ? factory(editor, scopeOpts) : createLiteView(editor, scopeOpts)
  ) as ScopedView;
  anchorTrackingHooks.get(unwrapModelEditor(editor))?.(view);
  return view;
};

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
  const propOnly = isProposeOnly(authored);
  const isLensed = Boolean(lens && lens !== 'allow-all');
  const scopedAuthored = useMemo(() => {
    if (preview === undefined && intent !== 'propose' && !propOnly) {
      return undefined;
    }
    const out: Record<string, unknown> = {};
    if (authorId !== undefined) out.authorId = authorId;
    if (intent !== undefined) out.intent = intent;
    if (mode !== undefined) out.mode = mode;
    if (preview !== undefined) out.preview = preview;
    if (proposeOnly !== undefined) out.proposeOnly = proposeOnly;
    return out;
  }, [authorId, intent, mode, preview, propOnly, proposeOnly]);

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

  useSyncViewAuthored(view, scopedAuthored, intent, preview, !propOnly);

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
