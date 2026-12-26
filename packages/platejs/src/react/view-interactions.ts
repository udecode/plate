import type React from 'react';

import {
  type Commit,
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  type ElementNode,
  facet,
  injectFacet,
  isElementNode,
  nodeGet,
  nodeKey,
  type Path,
  resolveDOMNode,
  selectionGet,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { asObject, getOrInit } from '../core/plugin-utils';
import type { MountedEditorHandle } from '../dom';
import { elOf } from '../dom/dom-tree';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import {
  classifyEditableTarget,
  isEditableFocusedElement,
} from '../dom/editing-host';
import { getActiveElement } from '../dom/platform';
import {
  findChildRootOwnerInEditor,
  recordFocusedRootEditable,
} from '../dom/roots/normalize';
import { clearDOMSelection } from '../dom/selection-writes';
import {
  clearAttrs,
  getEditorViewOwners,
  getLastFocusedModelEditor,
  isAnyMountedRootEditableFocused,
  isOwnFocusedEditable,
  isTargetInEl,
  keepsSelectionVisibleTarget,
  MOUNTED_ROOT_VIEWPORTS,
  NODE_SELECTION_FOCUS_BY_EDITABLE,
  notifyRootFocusListeners,
  registerMountedRootEditable,
  resolveNodeSelectionFocusElement,
  setLastFocusedModelEditor,
  syncAttrs,
  unwrapParentEditor,
} from './plate-view-shared';

export function mainOwnerBlockIndex(
  editor: Editor,
  childRoot: string
): number | null {
  let root = childRoot;
  const seen = new Set<string>();
  while (root && root !== 'main' && !seen.has(root)) {
    seen.add(root);
    const owner = findChildRootOwnerInEditor(editor, root);
    if (!owner?.ownerPath.length) return null;
    if (owner.ownerRoot === 'main') return owner.ownerPath[0] ?? null;
    root = owner.ownerRoot;
  }
  return null;
}

export function resolveNativeNode(
  editor: Editor,
  el: HTMLElement,
  handle: MountedEditorHandle,
  root: string | undefined,
  node: ElementNode,
  path: Path
): HTMLElement | null {
  let dom =
    (path.length === 1 ? handle.getBlockElement(path[0]) : null) ??
    resolveDOMNode(editor, path);
  if (!dom) {
    const key = nodeKey(editor, node, root);
    if (key != null) {
      dom = el.querySelector<HTMLElement>(
        `[data-editor-node-key="${String(key)}"]`
      );
    }
  }
  return dom instanceof HTMLElement &&
    dom.isConnected &&
    el.contains(dom) &&
    !dom.hasAttribute('data-editor-widget')
    ? dom
    : null;
}

const EXTRA_CONTROL_SEL = '[role="option"],[data-editor-ai-menu-host]';

export const createIsTargetWithinEditable =
  (el: HTMLElement, getNsf: () => HTMLElement | null) =>
  (target: EventTarget | null) => {
    const targetEl = elOf(target);
    if (!targetEl) return false;
    if (targetEl === el || isTargetInEl(getNsf(), targetEl)) return true;
    if (
      classifyEditableTarget(el, targetEl) !== 'editable' ||
      keepsSelectionVisibleTarget(targetEl)
    ) {
      return false;
    }
    const ctrl = targetEl.closest(EXTRA_CONTROL_SEL);
    return !ctrl || ctrl === el || !el.contains(ctrl);
  };

export function attachViewInteractions({
  S,
  addListener,
  checkRo,
  editor,
  el,
  getLiveMap,
  isPaged,
  liveRef,
  normViewRoot,
  onCleanup,
  ownPortRef,
  previewRef,
  propsRef,
  resolvedScroll,
  roRef,
  root,
  setPortalState,
  viewRootKey,
}: {
  readonly S: Record<string, unknown>;
  readonly addListener: (
    target: EventTarget,
    type: string,
    fn: EventListener,
    capture?: boolean
  ) => void;
  readonly checkRo: (port: unknown, p: any) => void;
  readonly editor: Editor;
  readonly el: HTMLDivElement;
  readonly getLiveMap: () => any;
  readonly isPaged: boolean;
  readonly liveRef: React.RefObject<any>;
  readonly normViewRoot: string | undefined;
  readonly onCleanup: (fn: () => void) => void;
  readonly ownPortRef: React.RefObject<unknown>;
  readonly previewRef: React.RefObject<boolean>;
  readonly propsRef: React.RefObject<any>;
  readonly resolvedScroll: HTMLElement | null | undefined;
  readonly roRef: React.RefObject<boolean>;
  readonly root: string | undefined;
  readonly setPortalState: React.Dispatch<React.SetStateAction<any>>;
  readonly viewRootKey: string;
}) {
  let suppressSel = false;
  let disposed = false;
  let handle: MountedEditorHandle | null = null;
  let inner: ReturnType<typeof createInner> | null = null;
  let lastInner: ReturnType<typeof createInner> | null = null;
  let rtKey: readonly [unknown, unknown, unknown] | null = null;
  const hostState: {
    hadOwnFocus: boolean;
    handle: MountedEditorHandle | null;
    origPortReveal?: (...args: any[]) => any;
    origPortScrollIntoView?: (...args: any[]) => any;
    resolvedScrollContainer?: HTMLElement | null;
  } = {
    hadOwnFocus: el.ownerDocument.activeElement === el,
    handle: null,
    resolvedScrollContainer: resolvedScroll,
  };
  const sharedCtx = {
    ...S,
    effectiveReadOnlyRef: roRef,
    el,
    getContractDisposed: () => disposed,
    getSuppressProjectedSelChange: () => suppressSel,
    hostState,
    isPreviewOnlyRef: previewRef,
    normViewRoot,
    propsRef,
    root,
    setSuppressProjectedSelChange: (next: boolean) => {
      suppressSel = next;
    },
    viewRootKey,
  };
  const overlaysHost =
    liveRef.current.b && liveRef.current.o
      ? liveRef.current.o.mount({
          ...sharedCtx,
          addListener,
          getUnmountedCtrl: () => inner?.getBoundaryCtrl?.() ?? null,
          hiddenBoundaryRegistry: liveRef.current.b,
          onCleanup,
          setPortalState,
        })
      : undefined;

  const createInner = (mountedHandle: MountedEditorHandle, hbr: any) => {
    const localAc = new AbortController();
    const localCleanups: Array<() => void> = [];
    const localAdd = (
      t: EventTarget,
      ty: string,
      fn: EventListener,
      capture = false
    ) => t.addEventListener(ty, fn, { capture, signal: localAc.signal });
    const getNsf = () =>
      resolveNodeSelectionFocusElement(propsRef.current.nodeSelectionFocus);
    const hasExtReveal = () =>
      Boolean(
        hbr?.entries.size ||
        propsRef.current.viewport ||
        overlaysHost?.isPagedVirtualizedRef?.current
      );
    const boundaryRt =
      propsRef.current.boundaryController && hbr
        ? propsRef.current.boundaryController({
            ...sharedCtx,
            addListener: localAdd,
            compiledDecorationsRef: overlaysHost?.compiledDecorationsRef ?? {
              current: null,
            },
            getLiveWidgetMap: getLiveMap,
            handle: mountedHandle,
            hiddenBoundaryRegistry: hbr,
            isPagedVirtualized: isPaged,
            mountedHandle,
            onCleanup: (fn: () => void) => localCleanups.push(fn),
            overlaysHost,
            ownDomHostPortRef: ownPortRef,
            pagedWidgetPinsRef: overlaysHost?.pagedWidgetPinsRef ?? {
              current: new Set<number>(),
            },
            paginationBridgeRef: overlaysHost?.paginationBridgeRef ?? {
              current: null,
            },
            resolvedScrollContainer: resolvedScroll,
          })
        : null;
    const isWithin = createIsTargetWithinEditable(el, getNsf);
    const unregisterRoot = registerMountedRootEditable(
      editor,
      viewRootKey,
      mountedHandle
    );
    NODE_SELECTION_FOCUS_BY_EDITABLE.set(el, getNsf);
    let checkedKeep = false;
    const checkKeep = () => {
      if (checkedKeep) return;
      checkedKeep = true;
      if (
        el.ownerDocument.querySelector?.('[data-editor-keep-selection-visible]')
      ) {
        overlaysHost?.ensureInactive();
      }
    };
    if (isOwnFocusedEditable(el)) checkKeep();

    let selEls = new Set<HTMLElement>();
    const syncNativeSel = (clear = false) => {
      const sel = clear ? null : selectionGet(editor);
      if (sel?.kind !== 'node' && sel?.kind !== 'text' && !selEls.size) return;
      const next = new Set<HTMLElement>();
      const mark = (p: Path, mode: 'node' | 'text', voidOnly = false) => {
        const node = nodeGet(editor, p, root);
        if (
          !node ||
          !isElementNode(node) ||
          (voidOnly && !editor.state.schema.isVoid(node.type))
        ) {
          return;
        }
        const dom = resolveNativeNode(editor, el, mountedHandle, root, node, p);
        if (!dom) return;
        next.add(dom);
        syncAttrs(dom, [
          ['data-editor-selected', 'true'],
          ['data-editor-selection-mode', mode],
        ]);
      };
      if (sel && (sel.root ?? 'main') === viewRootKey) {
        if (sel.kind === 'node') for (const p of sel.paths) mark(p, 'node');
        else if (sel.kind === 'text' && sel.anchor.path.length > 1) {
          mark(sel.anchor.path.slice(0, -1), 'text', true);
        }
      }
      for (const prev of selEls) {
        if (!next.has(prev) && !prev.hasAttribute('data-editor-widget')) {
          clearAttrs(prev, [
            'data-editor-selected',
            'data-editor-selection-mode',
          ]);
        }
      }
      selEls = next;
    };
    const syncInjects = (syncKeyed = false) => {
      syncNativeSel();
      if (facet(editor, injectFacet).length) {
        overlaysHost?.syncNativeInject(syncKeyed);
      } else overlaysHost?.restoreNativeInject();
    };
    const ensureNsf = () => {
      if (propsRef.current.nodeSelectionFocus) {
        overlaysHost?.ensureNodeSelFocus();
      }
    };
    localAdd(el, 'focusin', (ev) => {
      if (!isWithin(ev.target)) return;
      checkKeep();
      overlaysHost?.setInactiveVisible(false);
      hostState.hadOwnFocus = true;
      recordFocusedRootEditable(editor, viewRootKey, el);
      notifyRootFocusListeners(editor);
      syncInjects();
    });
    localAdd(el, 'focusout', (raw) => {
      const ev = raw as FocusEvent;
      if (!isWithin(ev.target)) return;
      if (!isWithin(ev.relatedTarget)) {
        if (!(ev.target instanceof Node) || ev.target.isConnected) {
          hostState.hadOwnFocus = false;
        }
        overlaysHost?.resolveInactiveBlur(ev.relatedTarget);
      }
      notifyRootFocusListeners(editor);
      syncInjects();
    });
    syncInjects(true);
    const syncRef = overlaysHost?.syncInjectsRef;
    if (syncRef) syncRef.current = syncInjects;
    ensureNsf();

    const domPort = editor.getPort(DOMHostPort);
    const ownsPort = Boolean(
      domPort && (domPort.root?.() === el || domPort.editable?.() === el)
    );
    if (ownsPort && domPort) ownPortRef.current = domPort;
    const restorePort: Array<() => void> = [];
    hostState.origPortReveal = domPort?.reveal;
    hostState.origPortScrollIntoView = domPort?.scrollIntoView;
    const vpGet = () => propsRef.current.viewport;
    const modelEd = unwrapParentEditor(editor);
    const vpOwners = getEditorViewOwners(editor, modelEd);
    for (const o of vpOwners) {
      getOrInit(MOUNTED_ROOT_VIEWPORTS, o, () => new Map()).set(
        viewRootKey,
        vpGet
      );
    }
    const isSub =
      Boolean(EDITOR_INTERNALS.get(editor)?.parentEditor) &&
      !propsRef.current.isNestedContentRoot;
    if (domPort && ownsPort) {
      const patch = <K extends keyof DOMHostPortApi>(
        key: K,
        wrap: (orig: NonNullable<DOMHostPortApi[K]>) => DOMHostPortApi[K]
      ) => {
        const orig = domPort[key];
        if (!orig) return;
        restorePort.push(() => Object.assign(domPort, { [key]: orig }));
        Object.assign(domPort, { [key]: wrap(orig) });
      };
      const needsOv = (t: unknown) => {
        const tr = asObject(t)?.root;
        return (
          hasExtReveal() ||
          (normViewRoot === undefined &&
            typeof tr === 'string' &&
            tr !== 'main')
        );
      };
      patch('blur', (orig) => () => {
        const active = getActiveElement(el.ownerDocument);
        const nsf = getNsf();
        if (isTargetInEl(nsf, active)) {
          (active instanceof HTMLElement ? active : nsf)?.blur();
          notifyRootFocusListeners(editor);
          return;
        }
        orig();
      });
      patch(
        'isFocused',
        (orig) => () =>
          isSub ? orig() : orig() || isAnyMountedRootEditableFocused(editor)
      );
      patch(
        'reveal',
        (orig) => (t, o) =>
          overlaysHost && needsOv(t)
            ? Boolean(overlaysHost.runReveal('runExtendedReveal', t, o))
            : orig(t, o)
      );
      patch('scrollIntoView', (orig) => (t, o) => {
        if (!overlaysHost || !needsOv(t)) return orig(t, o);
        const c = overlaysHost.runReveal('runExtendedScrollIntoView', t, o);
        return typeof c === 'function' ? c : () => {};
      });
      patch('redrawBlocks', (orig) => (keys) => {
        orig(keys);
        overlaysHost?.redrawBlocks(keys);
      });
    }

    return {
      afterDestroy() {
        if (
          getLastFocusedModelEditor(el.ownerDocument) === modelEd &&
          !getMountedViewsForEditor(modelEd).length
        ) {
          setLastFocusedModelEditor(null, el.ownerDocument);
        }
      },
      dispose() {
        localAc.abort();
        for (const fn of localCleanups.splice(0)) fn();
        boundaryRt?.cleanup();
        unregisterRoot();
        for (const o of vpOwners) {
          const map = MOUNTED_ROOT_VIEWPORTS.get(o);
          if (map?.get(viewRootKey) === vpGet) map.delete(viewRootKey);
        }
        if (ownPortRef.current === domPort) ownPortRef.current = null;
        for (const restore of restorePort) restore();
        notifyRootFocusListeners(editor);
        if (syncRef) syncRef.current = null;
        syncNativeSel(true);
      },
      getBoundaryCtrl: () => boundaryRt?.getCtrl() ?? null,
      onCommit(commit: Commit) {
        if (commit.sessionSwapped) boundaryRt?.resetOmittedChildren();
        const sel = selectionGet(editor);
        if (
          commit.selectionChanged &&
          sel?.kind === 'node' &&
          (sel.root ?? 'main') === viewRootKey
        ) {
          ensureNsf();
          const nsf = getNsf();
          if (nsf?.isConnected && isEditableFocusedElement(el)) {
            nsf.focus({ preventScroll: true });
            try {
              clearDOMSelection(el.ownerDocument.getSelection());
            } catch {
              // ignore selection clear errors
            }
          }
        }
        const docOrSwap = commit.docChanged || commit.sessionSwapped;
        if (commit.selectionChanged || docOrSwap || commit.kitChanged) {
          syncInjects(Boolean(docOrSwap || commit.kitChanged));
          boundaryRt?.handleCommit(commit);
        }
      },
      syncInjects,
    };
  };

  const sync = () => {
    if (disposed || !handle) return;
    const p = propsRef.current;
    const nextHbr = liveRef.current.b;
    const nextKey = [p.boundaryController, nextHbr, p.interactions] as const;
    if (rtKey?.every((v, i) => v === nextKey[i])) return;
    inner?.dispose();
    inner = null;
    rtKey = nextKey;
    if (p.interactions) inner = createInner(handle, nextHbr);
    else {
      ownPortRef.current = editor.getPort(DOMHostPort);
      checkRo(ownPortRef.current, p);
    }
  };
  return {
    afterDestroy: () => lastInner?.afterDestroy(),
    attach: (h: MountedEditorHandle) => {
      handle = h;
      hostState.handle = h;
      sync();
      overlaysHost?.attachDrop();
    },
    dispose: () => {
      disposed = true;
      lastInner = inner;
      inner?.dispose();
      inner = null;
      overlaysHost?.cleanup();
    },
    onCommit: (commit: Commit) => inner?.onCommit(commit),
    onCompositionEnd: () => liveRef.current.o?.onCompositionEnd(hostState),
    pagedMountOpts: overlaysHost?.pagedMountOpts,
    sharedCtx,
    sync,
    syncInjects: (k?: boolean) => inner?.syncInjects?.(k),
  };
}
