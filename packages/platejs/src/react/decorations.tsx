import React, {
  createElement,
  Fragment,
  useCallback,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  AuthoredPolicyPort,
  blockAt as plateBlockAt,
  type Commit,
  decorationFacet,
  type Editor,
  facet,
  type NodeKey,
  type Path,
  type Point,
  selectionGet,
  type TextNode,
  type TextSelection,
  valueGet,
} from '../core';
import { asObject, asString } from '../core/plugin-utils';
import type { DOMSpec, MountedEditorHandle } from '../dom';
import {
  createViewportRect,
  cutViewportRect,
  readOverlayClipRect,
  toViewportRect,
  type ViewportRect,
} from '../dom/clip-rect';
import {
  attachDecoHandlers,
  type BlockDecorationBundle,
  COMPILED_PATCHED_BLOCKS,
  type CompiledBlockWidget,
  type CompiledStructuralDecorations,
  compileStructuralDecorations,
  createExternalRuntimeDecorationReader,
  createNativeInjectController,
  EMPTY_STRUCTURAL_DECORATIONS,
  observeDecorationSources,
  resolveDecorationSources,
  shouldBypassOverlayRefresh,
  shouldRefreshDecorationsOnCommit,
  type StructuralDecorationSource,
} from '../dom/decoration-compiler';
import {
  isCollapsedSelection,
  orderedSelectionPoints,
} from '../dom/input-helpers';
import { fromDOMPoint } from '../dom/input/controller';
import { setExcludedCopyBlocks } from '../dom/input/points';
import {
  createRuntimeDecorateTextLeaf,
  getInlineDecorationHostStore,
  renderDecoratedLeaf,
  resolveDecoratorRefreshBlocks,
  runtimeDecoratorOps,
  syncInlineDecorationPortals,
} from '../dom/mount-decorators';
import { ignoreEditableDomMutations } from '../dom/observer';
import { highlights } from '../dom/options';
import { toDOMPoint } from '../dom/reconciler';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import type { MountedBlockSlotView, WidgetHoleInfo } from '../dom/types';
import { externalDropOverlay } from './external-drop';
import { nativeNodeViewHost } from './node-view';
import type { ViewSession } from './plate-view';
import {
  DOCUMENT_TO_INACTIVE_SEL_COORDINATOR,
  findChildRootOwnerInEditor,
  getFocusedContentRootCopy,
  getMountedRootViewport,
  getPreferredMountedRootEditable,
  isPathInHiddenBoundary,
  recordFocusedRootEditable,
  writeSelectionToMountedEditable,
} from './plate-view-lazy-shared';
import {
  comparePoints,
  createHiddenBoundaryRegistry,
  getDocumentSelection,
  type HiddenBoundaryRegistry,
  type InactiveSelectionCoordinator,
  type InactiveSelectionStore,
  isNativeTextControlElement,
  keepsSelectionVisibleTarget,
  MOUNTED_HANDLE_BY_EDITABLE,
  normalizeRoot,
  notifyRootFocusListeners,
  notifySetSafe,
  type PlateViewProps,
  resolveNodePath,
  resolveNodeSelectionFocusElement,
  subscribeSet,
  viewRangeDecorations,
} from './plate-view-shared';
import { editableChromeAdapter } from './portal-slots';
import { matchesInjectTargetPlugin } from './react-facets';
import {
  ManagedSlotHost,
  mountOverlays,
  type ViewFeature,
} from './view-features';
import {
  attachViewInteractions,
  createIsTargetWithinEditable,
  resolveNativeNode,
} from './view-interactions';
import type { WidgetComponentProps } from './widgets';

const setDisp = (el: HTMLElement, v: string) => {
  el.style.display = v;
};

const decoHostProps = (
  key: string,
  extra: Record<string, unknown>
): Record<string, unknown> => ({
  ...extra,
  contentEditable: false,
  'data-editor-decoration-key': key,
  'data-foreign-surface': 'foreign-widget',
  suppressContentEditableWarning: true,
});

const resolvePointDOM = (
  editable: HTMLElement,
  editor: Editor,
  normRoot: string | undefined,
  pt: Point,
  handle?: MountedEditorHandle | null
): readonly [Node, number] | null => {
  const h = handle ?? MOUNTED_HANDLE_BY_EDITABLE.get(editable);
  const slotView = {
    getBlockElement: (idx: number) =>
      h
        ? h.getBlockElement(idx)
        : ((editable.children[idx] as HTMLElement | undefined) ?? null),
  } as unknown as MountedBlockSlotView;
  const dom = toDOMPoint(slotView, pt, null, (i) =>
    plateBlockAt(editor, i, normRoot)
  );
  return dom?.[0]?.isConnected && editable.contains(dom[0]) ? dom : null;
};

function getInactiveSelectionCoordinator(
  doc: Document
): InactiveSelectionCoordinator {
  const existing = DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.get(doc);
  if (existing) return existing;
  let activeStore: InactiveSelectionStore | null = null;
  let pendingStore: InactiveSelectionStore | null = null;
  let lastStore: InactiveSelectionStore | null = null;
  let focusOutVer = 0;
  let pressingMarked = false;
  let pressingEditable: Element | null = null;
  let deferTimer: ReturnType<typeof setTimeout> | null = null;
  let registrations = 0;
  let ac: AbortController | null = null;

  const isTransient = (t: EventTarget | null) =>
    t === null || t === doc.body || t === doc.documentElement;
  const keepsAfterBlur = (t: EventTarget | null) =>
    keepsSelectionVisibleTarget(t) || (isTransient(t) && pressingMarked);
  const cancelDeferClear = () => {
    if (deferTimer !== null) {
      clearTimeout(deferTimer);
      deferTimer = null;
    }
    pressingEditable = null;
  };
  const transition = (
    nextActive: InactiveSelectionStore | null,
    nextPending: InactiveSelectionStore | null,
    nextLast: InactiveSelectionStore | null
  ) => {
    focusOutVer += 1;
    const prev = activeStore;
    activeStore = nextActive;
    pendingStore = nextPending;
    lastStore = nextLast;
    if (prev && prev !== nextActive) prev.setVisible(false);
    if (nextActive) nextActive.setVisible(true);
    else if (nextPending && nextPending !== prev) nextPending.setVisible(false);
  };
  const clear = () => transition(null, null, null);
  const activate = (s: InactiveSelectionStore) => transition(s, null, s);
  const defer = (s: InactiveSelectionStore) => transition(null, s, s);
  const flushDeferClear = () => {
    const was = pressingEditable !== null;
    cancelDeferClear();
    if (was && !pressingMarked) clear();
  };

  const onFocusIn = (ev: FocusEvent) => {
    const path = ev.composedPath();
    if (!path.some(keepsSelectionVisibleTarget)) {
      if (pressingEditable && path.includes(pressingEditable)) return;
      cancelDeferClear();
      const store = activeStore ?? pendingStore;
      if (
        store &&
        (pressingMarked ||
          ev.target === doc.body ||
          ev.target === doc.documentElement)
      ) {
        defer(store);
      } else {
        clear();
      }
      return;
    }
    if (pendingStore) activate(pendingStore);
    else if (activeStore) activate(activeStore);
    else if (lastStore?.hasSelection()) activate(lastStore);
    else focusOutVer += 1;
  };

  const onFocusOut = (ev: FocusEvent) => {
    if (keepsAfterBlur(ev.relatedTarget) || pressingEditable || !activeStore) {
      return;
    }
    const store = activeStore;
    if (!isTransient(ev.relatedTarget)) {
      defer(store);
      return;
    }
    const el = ev.target instanceof HTMLElement ? ev.target : null;
    const hidden = Boolean(
      el &&
      (!el.isConnected ||
        doc.defaultView?.getComputedStyle?.(el)?.visibility === 'hidden')
    );
    focusOutVer += 1;
    const ver = focusOutVer;
    const check = (retry: boolean) => {
      if (focusOutVer !== ver) return;
      const active = doc.activeElement;
      if (keepsSelectionVisibleTarget(active)) return;
      if (retry && isTransient(active)) {
        const win = doc.defaultView;
        if (win?.requestAnimationFrame) {
          win.requestAnimationFrame(() => check(false));
        } else setTimeout(() => check(false), 0);
        return;
      }
      if (activeStore === store) defer(store);
    };
    queueMicrotask(() => check(!hidden));
  };

  const onPointerDown = (ev: PointerEvent) => {
    pressingMarked = false;
    if (!ev.isPrimary || ev.button !== 0) return;
    const path = ev.composedPath();
    if (path.some(keepsSelectionVisibleTarget)) {
      pressingMarked = true;
      return;
    }
    const editable = path.find(
      (t): t is Element =>
        t instanceof Node &&
        t.nodeType === 1 &&
        (t as Element).hasAttribute('contenteditable')
    );
    if (
      editable?.getAttribute('contenteditable') === 'false' &&
      !editable.hasAttribute('data-editor')
    ) {
      return;
    }
    if (editable && editable.getAttribute('contenteditable') !== 'false') {
      cancelDeferClear();
      pressingEditable = editable;
      deferTimer = setTimeout(flushDeferClear, 0);
      return;
    }
    cancelDeferClear();
    clear();
  };

  const onPointerEnd = () => {
    pressingMarked = false;
    if (pressingEditable) flushDeferClear();
  };

  const coordinator: InactiveSelectionCoordinator = {
    register(store) {
      if (registrations === 0) {
        ac = new AbortController();
        const cap = { capture: true, signal: ac.signal };
        for (const [t, fn] of [
          ['pointerdown', onPointerDown],
          ['pointerup', onPointerEnd],
          ['pointercancel', onPointerEnd],
          ['focusin', onFocusIn],
          ['focusout', onFocusOut],
        ] as const) {
          doc.addEventListener(t, fn as EventListener, cap);
        }
        doc.defaultView?.addEventListener(
          'blur',
          () => {
            cancelDeferClear();
            clear();
          },
          { signal: ac.signal }
        );
      }
      registrations += 1;
      let alive = true;
      return () => {
        if (!alive) return;
        alive = false;
        registrations -= 1;
        if (lastStore === store) lastStore = null;
        if (activeStore === store || pendingStore === store) clear();
        if (registrations === 0) {
          cancelDeferClear();
          ac?.abort();
          ac = null;
          DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.delete(doc);
        }
      };
    },
    resolveBlur(store, relatedTarget) {
      if (keepsAfterBlur(relatedTarget)) {
        if (!activeStore || activeStore === store) activate(store);
        return;
      }
      if (!pressingEditable) defer(store);
    },
    setVisible(store, visible) {
      if (visible) {
        activate(store);
        return;
      }
      if (pressingEditable) return;
      if (pressingMarked) {
        if (activeStore === store) defer(store);
        return;
      }
      if (activeStore === store) {
        focusOutVer += 1;
        activeStore = null;
      }
      if (pendingStore === store) pendingStore = null;
      store.setVisible(false);
    },
  };
  DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.set(doc, coordinator);
  return coordinator;
}

function createInactiveSelectionDecorationSource(
  editor: Editor,
  root: string | undefined
): StructuralDecorationSource {
  const normRoot = normalizeRoot(root);
  return {
    read: ({ entry: [, path] }) => {
      if (path.length !== 1 || path[0] !== 0) return [];
      const sel = selectionGet(editor);
      if (
        sel?.kind !== 'text' ||
        normalizeRoot(sel.root) !== normRoot ||
        isCollapsedSelection(sel)
      ) {
        return [];
      }
      const [anchor, focus] = orderedSelectionPoints(sel);
      return [
        {
          attributes: {
            'data-editor-view-selection': 'inactive',
            style:
              'background-color: var(--editor-highlight-selection-bg, rgba(180, 213, 255, 0.45));',
          },
          key: 'editor-inactive-selection',
          kind: 'mark',
          range: { anchor, focus },
        },
      ];
    },
  };
}

function InactiveSelectionOverlay({
  editable,
  editor,
  root,
}: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly root: string | undefined;
}): React.ReactElement | null {
  const portalHost = useMemo(
    () => new ManagedSlotHost(editable, true),
    [editable]
  );
  const [state, setState] = useState<{
    readonly clipRect: ViewportRect;
    readonly rect: ViewportRect;
  } | null>(null);

  useLayoutEffect(() => {
    const normRoot = normalizeRoot(root);
    const measure = () => {
      const sel = selectionGet(editor);
      if (
        sel?.kind !== 'text' ||
        normalizeRoot(sel.root) !== normRoot ||
        isCollapsedSelection(sel)
      ) {
        setState(null);
        return;
      }
      const [a, f] = orderedSelectionPoints(sel);
      const aDom = resolvePointDOM(editable, editor, normRoot, a);
      const fDom = resolvePointDOM(editable, editor, normRoot, f);
      if (!aDom || !fDom) {
        setState(null);
        return;
      }
      const doc = editable.ownerDocument;
      const range = doc.createRange();
      try {
        range.setStart(aDom[0], aDom[1]);
        range.setEnd(fDom[0], fDom[1]);
      } catch {
        setState(null);
        return;
      }
      const raw = range.getBoundingClientRect();
      if (!raw.width && !raw.height) {
        setState(null);
        return;
      }
      const rect = toViewportRect(raw);
      const clipRect =
        readOverlayClipRect(editable) ??
        createViewportRect(0, 0, window.innerWidth, window.innerHeight);
      setState(cutViewportRect(rect, clipRect) ? { clipRect, rect } : null);
    };
    const unsub = portalHost.mount(measure, (refresh) =>
      editor.subscribe(refresh)
    );
    return () => {
      unsub();
      portalHost.dispose();
    };
  }, [editable, editor, portalHost, root]);

  if (!state) return null;
  const host = portalHost.element;
  if (!host.isConnected) return null;
  return createPortal(
    createElement('div', {
      'aria-hidden': 'true',
      'data-editor-inactive-selection-overlay': 'true',
      style: {
        backgroundColor:
          'var(--editor-highlight-selection-bg, rgba(180, 213, 255, 0.35))',
        height: `${state.rect.height}px`,
        left: `${state.rect.left}px`,
        pointerEvents: 'none',
        position: 'fixed',
        top: `${state.rect.top}px`,
        width: `${state.rect.width}px`,
      },
    }),
    host
  );
}

const renderBlockWidgetEl = (w: CompiledBlockWidget) =>
  createElement(
    'div',
    decoHostProps(w.key, {
      ...w.attributes,
      'data-editor-decoration-block': 'true',
      'data-editor-decoration-side': w.side,
      'data-editor-decoration-widget': 'true',
      key: `bw-${w.key}`,
    }),
    w.render() as React.ReactNode
  );

function DecoratedBlockPortal({
  blockDeco,
  blockIndex,
  editor,
  hole,
  WidgetComponent,
}: {
  readonly blockDeco: BlockDecorationBundle;
  readonly blockIndex: number;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly readOnly: boolean;
  readonly redrawGen: number;
  readonly WidgetComponent?: React.ComponentType<WidgetComponentProps<any>>;
}): React.ReactElement | null {
  const { fold } = blockDeco;
  const hostEl = hole.container.parentElement;
  const { contentDOM } = hole;
  const isFoldCont = Boolean(fold && blockIndex > fold.fromIndex);

  useLayoutEffect(() => {
    if (!fold) return undefined;
    const prevParent = contentDOM ? contentDOM.parentNode : null;
    const prevNext = contentDOM ? contentDOM.nextSibling : null;
    let prevDisplay = '';
    ignoreEditableDomMutations(hostEl ?? contentDOM, () => {
      if (contentDOM && prevParent) contentDOM.remove();
      if (hostEl) {
        hostEl.setAttribute('data-editor-void', 'true');
        hostEl.setAttribute('contenteditable', 'false');
        if (fold.copyPolicy === 'exclude') {
          hostEl.setAttribute(
            'data-editor-dom-coverage-copy-policy',
            'exclude'
          );
        }
        if (isFoldCont) {
          prevDisplay = hostEl.style.display;
          setDisp(hostEl, 'none');
        }
      }
    });
    return () => {
      ignoreEditableDomMutations(hostEl ?? prevParent ?? contentDOM, () => {
        if (hostEl) {
          hostEl.removeAttribute('data-editor-void');
          hostEl.removeAttribute('contenteditable');
          if (fold.copyPolicy === 'exclude') {
            hostEl.removeAttribute('data-editor-dom-coverage-copy-policy');
          }
          if (isFoldCont) setDisp(hostEl, prevDisplay);
        }
        if (contentDOM && prevParent && !contentDOM.parentNode) {
          if (prevNext?.parentNode === prevParent) prevNext.before(contentDOM);
          else prevParent.appendChild(contentDOM);
        }
      });
    };
  }, [contentDOM, fold, hostEl, isFoldCont]);

  if (isFoldCont) return null;
  const content: React.ReactNode = fold
    ? createElement(
        'div',
        decoHostProps(fold.key, {
          ...fold.attributes,
          'data-editor-decoration-block': 'true',
          'data-editor-decoration-replace': 'true',
          key: `fold-${fold.key}`,
        }),
        (fold.render?.() as React.ReactNode) ?? null
      )
    : WidgetComponent
      ? createElement(WidgetComponent, {
          contentDOM: hole.contentDOM,
          editor,
          node: hole.node,
          nodeKey: hole.key,
        })
      : null;

  return createElement(
    Fragment,
    null,
    ...blockDeco.beforeWidgets.map(renderBlockWidgetEl),
    content,
    ...blockDeco.afterWidgets.map(renderBlockWidgetEl)
  );
}

function resolveCommitDirtyBlocks(
  commit: Commit,
  root: string | undefined
): readonly number[] | null {
  if (commit.sessionSwapped || commit.kitChanged || !commit.steps.length) {
    return null;
  }
  const nr = normalizeRoot(root);
  const blocks = new Set<number>();
  for (const step of commit.steps) {
    if (step.kind === 'setSelection') continue;
    if (
      step.kind === 'spliceText' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'setProps' ||
      step.kind === 'spliceChildren'
    ) {
      if (normalizeRoot(step.root) !== nr) continue;
      if (step.path.length < 1) return null;
      blocks.add(step.path[0]);
      continue;
    }
    if (step.kind === 'splitNode' || step.kind === 'joinNodes') {
      if (normalizeRoot(step.root) !== nr) continue;
      if (step.path.length < 2) return null;
      blocks.add(step.path[0]);
      continue;
    }
    if (step.kind === 'moveNode') {
      if (
        normalizeRoot(step.fromRoot) !== nr &&
        normalizeRoot(step.toRoot) !== nr
      ) {
        continue;
      }
      return null;
    }
    if (
      'root' in step &&
      typeof step.root === 'string' &&
      normalizeRoot(step.root) !== nr
    ) {
      continue;
    }
    return null;
  }
  return blocks.size > 64 ? null : Array.from(blocks);
}

const createInactiveSelectionStore = (
  hasSelection: () => boolean
): InactiveSelectionStore => {
  const ls = new Set<() => void>();
  let visible = false;
  return {
    getSnapshot: () => visible,
    hasSelection,
    setVisible(next) {
      if (visible !== next) {
        visible = next;
        notifySetSafe(ls);
      }
    },
    subscribe: (l) => subscribeSet(ls, l),
  };
};

function flushDecoratedEditable(ctx: {
  readonly dirtyBlockIndices?: readonly number[] | null;
  readonly editor: Editor;
  readonly el: HTMLDivElement | null;
  readonly handle: MountedEditorHandle | null;
  readonly inactiveSelectionActive: boolean;
  readonly inactiveSelectionJustCleared: boolean;
  readonly pointerDownInEditable: boolean;
  readonly root: string | undefined;
  readonly syncNativeInjectNodeProps: ((syncKeyed?: boolean) => void) | null;
}): (() => void) | undefined {
  const {
    dirtyBlockIndices,
    editor,
    el,
    handle,
    inactiveSelectionActive,
    inactiveSelectionJustCleared,
    pointerDownInEditable,
    root,
    syncNativeInjectNodeProps,
  } = ctx;
  const nr = normalizeRoot(root);
  const { docVersion } = editor.state;
  const readModel = () => {
    const sel = selectionGet(editor);
    return sel?.kind === 'text' && normalizeRoot(sel.root) === nr ? sel : null;
  };
  const getBlock = (i: number) => plateBlockAt(editor, i, nr);
  const readDOM = (sel: Selection) => {
    if (
      !el ||
      !sel.rangeCount ||
      !sel.anchorNode ||
      !sel.focusNode ||
      !el.contains(sel.anchorNode) ||
      !el.contains(sel.focusNode)
    ) {
      return null;
    }
    const anchor = fromDOMPoint(el, getBlock, sel.anchorNode, sel.anchorOffset);
    const focus = fromDOMPoint(el, getBlock, sel.focusNode, sel.focusOffset);
    return anchor && focus ? { anchor, focus } : null;
  };
  const same = (
    a: Pick<TextSelection, 'anchor' | 'focus'> | null,
    b: Pick<TextSelection, 'anchor' | 'focus'> | null
  ) =>
    Boolean(
      a &&
      b &&
      comparePoints(a.anchor, b.anchor) === 0 &&
      comparePoints(a.focus, b.focus) === 0
    );
  const before = readModel();
  const preferLive = pointerDownInEditable || inactiveSelectionJustCleared;
  let saved: Pick<TextSelection, 'anchor' | 'focus'> | null = null;
  if (el && handle && !inactiveSelectionActive) {
    const domSel = getDocumentSelection(el.ownerDocument);
    if (
      domSel?.rangeCount &&
      el.contains(domSel.anchorNode) &&
      el.contains(domSel.focusNode)
    ) {
      saved = before && !preferLive ? before : (readDOM(domSel) ?? before);
    } else if (
      el.ownerDocument.activeElement === el &&
      !pointerDownInEditable
    ) {
      saved = before;
    }
  }
  if (dirtyBlockIndices?.length) {
    handle?.flush({ blockIndices: dirtyBlockIndices });
  } else {
    handle?.flush();
    syncNativeInjectNodeProps?.(true);
  }
  if (el) {
    syncInlineDecorationPortals(
      el,
      handle ? handle.getBlockElement : undefined,
      dirtyBlockIndices
    );
  }
  if (!el || !handle || !saved) return undefined;
  const restore = () => {
    const doc = el.ownerDocument;
    if (
      (doc.hasFocus() && !el.contains(doc.activeElement)) ||
      editor.state.docVersion !== docVersion
    ) {
      return;
    }
    const cur = readModel();
    if (cur && !same(cur, saved) && !(preferLive && same(cur, before))) return;
    const afterSel = getDocumentSelection(doc);
    if (!afterSel || same(readDOM(afterSel), saved)) return;
    const aDom = resolvePointDOM(el, editor, nr, saved.anchor, handle);
    const fDom = resolvePointDOM(el, editor, nr, saved.focus, handle);
    if (aDom && fDom) {
      writeDOMSelectionPoints(afterSel, aDom[0], aDom[1], fDom[0], fDom[1], {
        backward: comparePoints(saved.anchor, saved.focus) > 0,
        doc,
      });
    }
  };
  restore();
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) restore();
  });
  return () => {
    cancelled = true;
  };
}

function createDecorationsHost(ctx: {
  readonly compiledDecorationsRef: React.RefObject<CompiledStructuralDecorations>;
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: React.RefObject<boolean>;
  readonly el: HTMLDivElement;
  readonly getContractDisposed: () => boolean;
  readonly getUnmountedCtrl: () => {
    readonly resolveMainOwnerBlockIndex: (root: string) => number | null;
    readonly syncSelectionPins: (indexes: readonly number[]) => void;
  } | null;
  readonly hiddenBoundaryRegistry: HiddenBoundaryRegistry;
  readonly hostState: {
    hadOwnFocus: boolean;
    handle: MountedEditorHandle | null;
    origPortReveal?: (target: unknown, options?: unknown) => boolean;
    origPortScrollIntoView?: (target?: unknown, opts?: any) => () => void;
    resolvedScrollContainer?: HTMLElement | null;
  };
  readonly inactiveSelectionStore: InactiveSelectionStore;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly isPreviewOnlyRef: React.RefObject<boolean>;
  readonly isTargetWithinThisEditable: (target: EventTarget | null) => boolean;
  readonly normViewRoot: string | undefined;
  readonly propsRef: React.RefObject<PlateViewProps>;
  readonly root: string | undefined;
  readonly setPortalState: React.Dispatch<React.SetStateAction<any>>;
  readonly viewRootKey: string;
}) {
  let decoCtrl: ReturnType<typeof attachDecoHandlers> | null = null;
  let inactiveCoord: InactiveSelectionCoordinator | null = null;
  let unregInactive: (() => void) | null = null;
  let nativeInject: ReturnType<typeof createNativeInjectController> | null =
    null;
  let nsfAc: AbortController | null = null;

  const ensureDeco = () =>
    (decoCtrl ??= attachDecoHandlers({
      compiledDecorationsRef: ctx.compiledDecorationsRef,
      editor: ctx.editor,
      effectiveReadOnlyRef: ctx.effectiveReadOnlyRef,
      el: ctx.el,
      getContractDisposed: ctx.getContractDisposed,
      isComposingRef: ctx.isComposingRef,
      isNativeTextControl: isNativeTextControlElement,
      isPreviewOnlyRef: ctx.isPreviewOnlyRef,
      restoreFocusAfterVoidHistory: (editor, targetRootKey, isBtn) => {
        if (targetRootKey === 'main' && !isBtn) return;
        const copy = getFocusedContentRootCopy(editor);
        const targetEl = getPreferredMountedRootEditable(
          editor,
          targetRootKey,
          copy?.childRoot === targetRootKey ? copy : null
        );
        if (!targetEl?.isConnected) return;
        const applyRestore = () => {
          if (ctx.getContractDisposed() || !targetEl.isConnected) return;
          const latest = selectionGet(editor);
          if (!latest || (latest.root ?? 'main') !== targetRootKey) return;
          recordFocusedRootEditable(editor, targetRootKey, targetEl);
          targetEl.focus({ preventScroll: true });
          writeSelectionToMountedEditable(
            editor,
            targetRootKey,
            targetEl,
            latest
          );
        };
        applyRestore();
        queueMicrotask(applyRestore);
      },
      root: ctx.root,
    }));

  const ensureInactive = () => {
    if (!inactiveCoord) {
      inactiveCoord = getInactiveSelectionCoordinator(ctx.el.ownerDocument);
      unregInactive = inactiveCoord.register(ctx.inactiveSelectionStore);
    }
    return inactiveCoord;
  };

  const ensureNodeSelFocus = () => {
    if (nsfAc || !ctx.propsRef.current.nodeSelectionFocus) return;
    nsfAc = new AbortController();
    const coord = ensureInactive();
    const isNsf = (t: EventTarget | null) => {
      const nsf = resolveNodeSelectionFocusElement(
        ctx.propsRef.current.nodeSelectionFocus
      );
      return Boolean(
        nsf && t instanceof Node && (t === nsf || nsf.contains(t))
      );
    };
    const cap = { capture: true, signal: nsfAc.signal };
    ctx.el.ownerDocument.addEventListener(
      'focusin',
      (ev) => {
        if (!isNsf(ev.target)) return;
        ctx.hostState.hadOwnFocus = true;
        coord.setVisible(ctx.inactiveSelectionStore, false);
        recordFocusedRootEditable(ctx.editor, ctx.viewRootKey, ctx.el);
        notifyRootFocusListeners(ctx.editor);
      },
      cap
    );
    ctx.el.ownerDocument.addEventListener(
      'focusout',
      (ev) => {
        if (!isNsf(ev.target)) return;
        if (!ctx.isTargetWithinThisEditable(ev.relatedTarget)) {
          if (!(ev.target instanceof Node) || ev.target.isConnected) {
            ctx.hostState.hadOwnFocus = false;
          }
          coord.resolveBlur(ctx.inactiveSelectionStore, ev.relatedTarget);
        }
        notifyRootFocusListeners(ctx.editor);
      },
      cap
    );
  };

  const runReveal = (
    mode: 'runExtendedReveal' | 'runExtendedScrollIntoView',
    target: unknown,
    opts: unknown
  ) => {
    const { editor, hiddenBoundaryRegistry, normViewRoot } = ctx;
    const { origPortReveal, origPortScrollIntoView } = ctx.hostState;
    const { viewport } = ctx.propsRef.current;
    const unmountedCtrl = ctx.getUnmountedCtrl();
    const scroll = mode === 'runExtendedScrollIntoView';
    const rec = asObject(target);
    const anchor = asObject(rec?.anchor);
    const targetRoot = normalizeRoot(
      asString(rec?.root) ??
        asString(anchor?.root) ??
        asString(asObject(rec?.focus)?.root)
    );
    const rawPath = Array.isArray(target)
      ? target
      : Array.isArray(anchor?.path)
        ? anchor.path
        : rec?.path;
    const targetPath: Path | null =
      Array.isArray(rawPath) && rawPath.length ? rawPath : null;
    const block = scroll && asObject(opts)?.block;
    const align =
      block === 'start' || block === 'center' || block === 'end'
        ? block
        : 'auto';
    if (targetPath) {
      let materialized = false;
      for (const entry of hiddenBoundaryRegistry.entries.values()) {
        if (!isPathInHiddenBoundary(targetPath, entry)) continue;
        entry.onMaterialize?.({
          boundary: { boundaryId: entry.boundaryId },
          reason: 'reveal',
        });
        materialized = true;
      }
      if ((materialized || viewport?.reveal?.(targetPath, align)) && !scroll) {
        return true;
      }
    }
    if (normViewRoot === undefined && targetRoot !== undefined) {
      const ownerIdx =
        unmountedCtrl?.resolveMainOwnerBlockIndex(targetRoot) ??
        findChildRootOwnerInEditor(editor, targetRoot)?.ownerPath[0] ??
        null;
      if (ownerIdx !== null) {
        unmountedCtrl?.syncSelectionPins([ownerIdx]);
        if (scroll) origPortReveal?.([ownerIdx]);
        else origPortReveal?.([ownerIdx], opts);
      }
      const nested = getMountedRootViewport(editor, targetRoot);
      if (targetPath && nested?.reveal?.(targetPath, align) && !scroll) {
        return true;
      }
    }
    return scroll
      ? (origPortScrollIntoView?.(target, opts) ?? (() => {}))
      : (origPortReveal?.(target, opts) ?? false);
  };

  return {
    cleanup() {
      decoCtrl?.cleanup();
      decoCtrl = null;
      unregInactive?.();
      unregInactive = null;
      inactiveCoord = null;
      nsfAc?.abort();
      nsfAc = null;
      nativeInject?.restore();
      nativeInject = null;
    },
    ensureDeco,
    ensureInactive,
    ensureNodeSelFocus,
    hasDeco: () => Boolean(decoCtrl),
    redrawBlocks: (keys?: ReadonlyArray<string | number>) =>
      ctx.setPortalState((prev: any) => {
        if (!Array.isArray(keys) || !keys.length) {
          return { ...prev, redrawAllGen: prev.redrawAllGen + 1 };
        }
        const keySet = new Set(keys.map(String));
        const nextGens = new Map<string, number>(prev.redrawKeyGens);
        for (const k of keySet) nextGens.set(k, (nextGens.get(k) ?? 0) + 1);
        return { ...prev, redrawKeyGens: nextGens };
      }),
    resolveInactiveBlur: (relatedTarget: EventTarget | null) =>
      ensureInactive().resolveBlur(ctx.inactiveSelectionStore, relatedTarget),
    restoreNativeInject: () => nativeInject?.restore(),
    runReveal,
    runVoidHistoryKeyDown: (rawEv: Event) =>
      ensureDeco().runVoidHistoryKeyDown(rawEv),
    setInactiveVisible: (visible: boolean) =>
      ensureInactive().setVisible(ctx.inactiveSelectionStore, visible),
    syncNativeInject: (syncKeyed: boolean) => {
      const { handle } = ctx.hostState;
      if (!nativeInject && handle) {
        nativeInject = createNativeInjectController({
          editor: ctx.editor,
          el: ctx.el,
          handle,
          matchesTarget: matchesInjectTargetPlugin,
          resolveNode: (node, path) =>
            resolveNativeNode(ctx.editor, ctx.el, handle, ctx.root, node, path),
          root: ctx.root,
          viewRootKey: ctx.viewRootKey,
        });
        nativeInject.sync(true);
      } else {
        nativeInject?.sync(syncKeyed);
      }
    },
  };
}

function useDecorationOverlayState(session: ViewSession) {
  const compiledDecorationsRef = useRef<CompiledStructuralDecorations>(
    EMPTY_STRUCTURAL_DECORATIONS
  );
  const syncNativeInjectNodePropsRef = useRef<
    ((syncKeyed?: boolean) => void) | null
  >(null);
  const {
    editor,
    externalTextRuntime,
    handleRef,
    internalEditableRef,
    isComposingRef,
    pointerDownInEditableRef,
    props,
    renderTick,
  } = session;
  const { decorations: rawDecos, root } = props;
  const rawDecorationSources: readonly StructuralDecorationSource[] | null =
    Array.isArray(rawDecos) ? rawDecos : null;
  const [previousSources, setPreviousSources] = useState<
    readonly StructuralDecorationSource[]
  >([]);

  const inactiveSelectionStore = useMemo(
    () =>
      createInactiveSelectionStore(() => {
        const sel = selectionGet(editor);
        return Boolean(
          sel?.kind === 'text' &&
          normalizeRoot(sel.root) === normalizeRoot(root) &&
          comparePoints(sel.anchor, sel.focus) !== 0
        );
      }),
    [editor, root]
  );
  const inactiveSelectionVisible = useSyncExternalStore(
    inactiveSelectionStore.subscribe,
    inactiveSelectionStore.getSnapshot,
    () => false
  );
  const pendingDecoRefreshRef = useRef(false);
  const pendingDirtyBlocksRef = useRef<'all' | Set<number> | null>(null);
  const [decoSignal, dispatchDeco] = useReducer(
    (
      prev: {
        readonly dirtyBlocks: readonly number[] | null;
        readonly version: number;
      },
      dirtyBlocks: readonly number[] | null
    ) => ({ dirtyBlocks, version: prev.version + 1 }),
    { dirtyBlocks: null, version: 0 }
  );
  const bumpDecoVersion = useCallback(
    (dirtyBlocks: readonly number[] | null = null) => {
      if (dirtyBlocks === null) {
        pendingDirtyBlocksRef.current = 'all';
      } else if (pendingDirtyBlocksRef.current !== 'all') {
        const set = pendingDirtyBlocksRef.current ?? new Set<number>();
        pendingDirtyBlocksRef.current = set;
        for (const idx of dirtyBlocks) set.add(idx);
      }
      const pending = pendingDirtyBlocksRef.current;
      dispatchDeco(pending && pending !== 'all' ? Array.from(pending) : null);
    },
    []
  );
  const inactiveSelectionDecorationSource =
    useMemo<StructuralDecorationSource | null>(
      () =>
        inactiveSelectionVisible
          ? createInactiveSelectionDecorationSource(editor, root)
          : null,
      [editor, inactiveSelectionVisible, root]
    );
  const decorationSources = useMemo<
    readonly StructuralDecorationSource[]
  >(() => {
    void renderTick;
    return resolveDecorationSources(
      editor,
      rawDecorationSources,
      inactiveSelectionDecorationSource,
      previousSources
    );
  }, [
    editor,
    inactiveSelectionDecorationSource,
    previousSources,
    rawDecorationSources,
    renderTick,
  ]);
  if (previousSources !== decorationSources) {
    setPreviousSources(decorationSources);
  }
  const hasRuntimeDecorators = facet(editor, decorationFacet).length > 0;
  const hasMarkDecoSources = Boolean(
    rawDecorationSources?.length ||
    inactiveSelectionVisible ||
    hasRuntimeDecorators
  );
  const prevInactiveSelectionVisibleRef = useRef(inactiveSelectionVisible);
  const runtimeDecoRefreshSeqRef = useRef(0);
  const docVersionForDecos =
    decorationSources.length > 0 ? editor.state.docVersion : 0;
  const compiledDecorations = useMemo(() => {
    void docVersionForDecos;
    if (decorationSources.length === 0) {
      setExcludedCopyBlocks(editor, root, null);
      return EMPTY_STRUCTURAL_DECORATIONS;
    }
    return compileStructuralDecorations(
      editor,
      root,
      decorationSources,
      decoSignal.version,
      decoSignal.dirtyBlocks
    );
  }, [
    decoSignal.dirtyBlocks,
    decoSignal.version,
    decorationSources,
    docVersionForDecos,
    editor,
    root,
  ]);
  const decoSourcesRef = useRef(decorationSources);
  useInsertionEffect(() => {
    pendingDirtyBlocksRef.current = null;
    compiledDecorationsRef.current = compiledDecorations;
    decoSourcesRef.current = decorationSources;
  }, [compiledDecorations, decoSignal.version, decorationSources]);

  useEffect(
    () =>
      observeDecorationSources(
        decorationSources,
        editor,
        (hint) => {
          runtimeDecoRefreshSeqRef.current += 1;
          const dirty = resolveDecoratorRefreshBlocks(editor, root, hint);
          if (isComposingRef.current) {
            pendingDecoRefreshRef.current = true;
            return;
          }
          bumpDecoVersion(dirty);
        },
        () => {
          runtimeDecoRefreshSeqRef.current += 1;
          if (!isComposingRef.current) bumpDecoVersion(null);
        }
      ),
    [bumpDecoVersion, decorationSources, editor, isComposingRef, root]
  );

  const prevDecoStateRef = useRef<{
    blocksKey: string | null;
    markSig: string | null;
    refreshSeq: number;
  }>({ blocksKey: null, markSig: null, refreshSeq: 0 });

  useLayoutEffect(() => {
    const inactiveSelectionJustCleared =
      prevInactiveSelectionVisibleRef.current && !inactiveSelectionVisible;
    prevInactiveSelectionVisibleRef.current = inactiveSelectionVisible;
    if (isComposingRef.current) return undefined;
    const { decoratedBlockIndices, markSignature } = compiledDecorations;
    const blocksKey = Array.from(decoratedBlockIndices)
      .sort((a, b) => a - b)
      .join(',');
    const prev = prevDecoStateRef.current;
    const refreshSeq = runtimeDecoRefreshSeqRef.current;
    const blocksChanged = blocksKey !== (prev.blocksKey ?? '');
    const changed =
      blocksChanged ||
      markSignature !== (prev.markSig ?? '') ||
      refreshSeq !== prev.refreshSeq;
    if (externalTextRuntime) {
      externalTextRuntime.real.setDecorations(
        compiledDecorations.externalDecorationsByLeafPath,
        createExternalRuntimeDecorationReader(editor, root)
      );
    }
    if (!changed) return undefined;
    prevDecoStateRef.current = {
      blocksKey,
      markSig: markSignature,
      refreshSeq,
    };
    const dirtyBlockIndices = blocksChanged
      ? null
      : (COMPILED_PATCHED_BLOCKS.get(compiledDecorations) ?? null);
    return flushDecoratedEditable({
      dirtyBlockIndices,
      editor,
      el: internalEditableRef.current,
      handle: handleRef.current,
      inactiveSelectionActive: inactiveSelectionVisible,
      inactiveSelectionJustCleared,
      pointerDownInEditable: pointerDownInEditableRef.current,
      root,
      syncNativeInjectNodeProps: syncNativeInjectNodePropsRef.current,
    });
  }, [
    compiledDecorations,
    editor,
    externalTextRuntime,
    handleRef,
    inactiveSelectionVisible,
    internalEditableRef,
    isComposingRef,
    pointerDownInEditableRef,
    root,
  ]);

  const mount = useCallback(
    (mCtx: any) => {
      const host = createDecorationsHost({
        ...mCtx,
        compiledDecorationsRef,
        inactiveSelectionStore,
        isTargetWithinThisEditable: createIsTargetWithinEditable(mCtx.el, () =>
          resolveNodeSelectionFocusElement(
            mCtx.propsRef.current.nodeSelectionFocus
          )
        ),
      });
      syncNativeInjectNodePropsRef.current = (k = false) =>
        host.syncNativeInject(k);
      if (
        compiledDecorationsRef.current.foldByBlockIndex.size > 0 ||
        mCtx.isPreviewOnlyRef.current
      ) {
        host.ensureDeco();
      }
      host.ensureNodeSelFocus();
      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- mount helper returns cleanup() which calls unsubCommit()
      const unsubCommit = editor.subscribe((commit) => {
        if (mCtx.getContractDisposed()) return;
        const dirty = resolveCommitDirtyBlocks(commit, root);
        if (
          decoSourcesRef.current.length > 0 &&
          (commit.docChanged || commit.kitChanged || commit.sessionSwapped) &&
          !(
            dirty?.length &&
            shouldBypassOverlayRefresh(
              editor,
              root,
              decoSourcesRef.current,
              compiledDecorationsRef.current,
              dirty
            )
          ) &&
          shouldRefreshDecorationsOnCommit(
            editor,
            root,
            decoSourcesRef.current,
            compiledDecorationsRef.current,
            dirty
          )
        ) {
          if (isComposingRef.current) pendingDecoRefreshRef.current = true;
          else bumpDecoVersion(dirty);
        }
        if (commit.docChanged || commit.selectionChanged) {
          host.syncNativeInject(
            Boolean(commit.docChanged || commit.kitChanged)
          );
        }
        if (
          inactiveSelectionStore.getSnapshot() &&
          !inactiveSelectionStore.hasSelection()
        ) {
          host.setInactiveVisible(false);
        }
        if (
          editor.getPort(AuthoredPolicyPort) &&
          commit.meta?.origin === 'authored:preview'
        ) {
          void valueGet(editor);
        }
      });
      return {
        ...host,
        cleanup: () => {
          unsubCommit();
          syncNativeInjectNodePropsRef.current = null;
          host.cleanup();
        },
      };
    },
    [bumpDecoVersion, editor, inactiveSelectionStore, isComposingRef, root]
  );

  const onCompositionEnd = useCallback(() => {
    if (pendingDecoRefreshRef.current) {
      pendingDecoRefreshRef.current = false;
      bumpDecoVersion(null);
    }
  }, [bumpDecoVersion]);

  const refreshDocument = useCallback(() => {
    if (decoSourcesRef.current.length > 0) bumpDecoVersion(null);
  }, [bumpDecoVersion]);

  const renderInactive = useCallback(
    (editable: HTMLElement | null) =>
      inactiveSelectionVisible && editable
        ? createElement(InactiveSelectionOverlay, { editable, editor, root })
        : null,
    [editor, inactiveSelectionVisible, root]
  );

  const decorateDomSpec = (
    base: DOMSpec,
    getProps: () => PlateViewProps,
    getSlotOps: () => typeof runtimeDecoratorOps | undefined,
    isLive: boolean,
    skipLeaf?: (path: Path) => boolean
  ): DOMSpec => {
    let rtCache: DOMSpec['decorateTextLeaf'] | null | undefined;
    const getRt = () =>
      (rtCache ??=
        createRuntimeDecorateTextLeaf(
          editor,
          getProps().root,
          Boolean(getProps().highlights)
        ) ?? null);
    const getMarks = () => compiledDecorationsRef.current.markSpansByLeafPath;
    const combined: NonNullable<DOMSpec['decorateTextLeaf']> & {
      isActive?: () => boolean;
    } = (leaf: TextNode, path: Path) => {
      if (skipLeaf?.(path)) return [];
      const baseFn = getProps().domSpec?.decorateTextLeaf;
      const a = baseFn ? baseFn(leaf, path) : getRt()?.(leaf, path);
      const b = getMarks().get(path.join(','));
      const tr = viewRangeDecorations.get(editor)?.(leaf, path);
      if (!b?.length && !tr?.length) return a ?? [];
      return [...(a ?? []), ...(b ?? []), ...(tr ?? [])];
    };
    combined.isActive = () => {
      if (getMarks().size > 0 || viewRangeDecorations.has(editor)) return true;
      const baseFn = getProps().domSpec?.decorateTextLeaf;
      if (baseFn) {
        return (
          (baseFn as { readonly isActive?: () => boolean }).isActive?.() !==
          false
        );
      }
      const rt = getRt();
      return Boolean(rt && rt.isActive?.() !== false);
    };
    return Object.defineProperties(base, {
      decorateTextLeaf: {
        configurable: true,
        enumerable: true,
        get: () => {
          const transient = viewRangeDecorations.get(editor);
          if (transient) return combined;
          const dynamic = isLive
            ? props.decorations !== undefined ||
              hasRuntimeDecorators ||
              getMarks().size > 0
            : hasMarkDecoSources;
          return dynamic || getProps().domSpec?.decorateTextLeaf || getRt()
            ? combined
            : undefined;
        },
      },
      renderDecoratedLeaf: {
        configurable: true,
        enumerable: true,
        get: () =>
          renderDecoratedLeaf ??
          getSlotOps()?.renderLeaf ??
          viewRangeDecorations.get(editor)?.render,
      },
    });
  };

  const getBlockDeco = (hole: WidgetHoleInfo, key: NodeKey) => {
    if (!compiledDecorations.hasAny) return undefined;
    const p = resolveNodePath(editor, hole.node, key, root);
    if (p?.length !== 1) return undefined;
    const blockDeco = compiledDecorations.blockBundles.get(p[0]);
    return blockDeco ? ([blockDeco, p[0]] as const) : undefined;
  };

  return {
    compiledDecorations,
    decorateDomSpec,
    getBlockDeco,
    hasMarkDecoSources,
    hasRuntimeDecorators,
    inactiveSelectionVisible,
    mount,
    onCompositionEnd,
    refreshDocument,
    renderInactive,
  };
}

function DecorationRenderLeaf({
  render,
}: Readonly<{ render: () => unknown }>): React.ReactElement | null {
  return render() as React.ReactElement | null;
}

function InlineDecorationPortals({
  editable,
}: Readonly<{ editable: HTMLElement }>): React.ReactElement | null {
  const store = useMemo(
    () => getInlineDecorationHostStore(editable),
    [editable]
  );
  useLayoutEffect(() => {
    syncInlineDecorationPortals(editable);
  }, [editable]);
  const entries = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    () => []
  );
  if (!entries.length) return null;
  return createElement(
    Fragment,
    null,
    ...entries.map((entry) =>
      createPortal(
        createElement(DecorationRenderLeaf, { render: entry.render }),
        entry.element,
        entry.key
      )
    )
  );
}

function OverlayLayer({
  Surface,
  session,
}: Readonly<{
  Surface: React.ComponentType<{ overlay?: any; session: ViewSession }>;
  session: ViewSession;
}>): React.ReactElement {
  const overlay = useDecorationOverlayState(session);
  const editable = session.mountedEditable;
  return createElement(
    Fragment,
    null,
    createElement(Surface, { overlay, session }),
    overlay.renderInactive(editable),
    editable ? createElement(InlineDecorationPortals, { editable }) : null
  );
}

const decorationsOverlayHost = {
  DecoratedBlockPortal,
  InactiveSelectionOverlay,
  OverlayLayer,
  compileStructuralDecorations,
  createExternalRuntimeDecorationReader,
  createInactiveSelectionDecorationSource,
  createPlateRuntimeDecorateTextLeaf: createRuntimeDecorateTextLeaf,
  createViewOverlaysHost: createDecorationsHost,
  observeDecorationSources,
  renderDecoratedLeaf,
  resolveDecorationSources,
  resolveDecoratorRefreshBlocks,
  runtimeDecoratorOps,
  shouldBypassOverlayRefresh,
  shouldRefreshDecorationsOnCommit,
};

/** Opt-in `ViewFeature` enabling unified DOM/CSS.highlights decorations, inactive selection, and external drop. */
export function decorations(): ViewFeature {
  return {
    createHiddenBoundaryRegistry,
    mount: (view) => mountOverlays([externalDropOverlay], view),
    mountOptions: {
      editableChrome: editableChromeAdapter,
      ...highlights(),
      interactions: attachViewInteractions,
      overlayHost: decorationsOverlayHost,
      registry: nativeNodeViewHost,
    },
    name: 'decorations',
    optionsKey: 'default',
  };
}
