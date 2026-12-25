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
import { getMountedViewsForEditor } from '../dom/drag-registry';
import {
  findChildRootOwnerInEditor,
  recordFocusedRootEditable,
} from '../dom/roots/normalize';
import { clearDOMSelection } from '../dom/selection-writes';
import {
  clearAttrs,
  getEditorViewOwners,
  getEventTargetElement,
  getLastFocusedModelEditor,
  isAnyMountedRootEditableFocused,
  isInsideNonEditableDescendant,
  isOwnEditableActive,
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
  type ViewOverlaysHostStateLike,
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

const CONTROL_SEL =
  'button,input,textarea,select,[role="button"],[role="option"],[data-editor-ai-menu-host]';

export function createIsTargetWithinEditable(
  el: HTMLElement,
  getNsf: () => HTMLElement | null
) {
  return (target: EventTarget | null) => {
    const targetEl = getEventTargetElement(target);
    if (!targetEl) return false;
    if (targetEl === el || isTargetInEl(getNsf(), targetEl)) return true;
    if (
      !isOwnEditableActive(el, targetEl) ||
      isInsideNonEditableDescendant(el, targetEl) ||
      keepsSelectionVisibleTarget(targetEl)
    ) {
      return false;
    }
    const control = targetEl.closest(CONTROL_SEL);
    return !control || control === el || !el.contains(control);
  };
}

interface ViewInteractionsArgs {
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
}

export function attachViewInteractions(args: ViewInteractionsArgs) {
  const {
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
  } = args;
  let suppressSel = false;
  let disposed = false;
  let handle: MountedEditorHandle | null = null;
  type InnerHandle = {
    readonly afterDestroy: () => void;
    readonly dispose: () => void;
    readonly getBoundaryCtrl: () => any;
    readonly onCommit: (commit: Commit) => void;
    readonly syncInjects: (syncKeyed?: boolean) => void;
  };
  let inner: InnerHandle | null = null;
  let lastInner: InnerHandle | null = null;
  let rtKey: readonly [unknown, unknown, unknown] | null = null;
  const hostState: ViewOverlaysHostStateLike = {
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

  const createInner = (
    mountedHandle: MountedEditorHandle,
    hiddenBoundaryRegistry: any
  ) => {
    const localAc = new AbortController();
    const localCleanups: Array<() => void> = [];
    const localAdd = (
      t: EventTarget,
      ty: string,
      fn: EventListener,
      capture = false
    ) => t.addEventListener(ty, fn, { capture, signal: localAc.signal });
    const localCleanup = (fn: () => void) => localCleanups.push(fn);
    const getNsf = () =>
      resolveNodeSelectionFocusElement(propsRef.current.nodeSelectionFocus);
    const hasExtendedReveal = () =>
      Boolean(
        hiddenBoundaryRegistry?.entries.size ||
        propsRef.current.viewport ||
        overlaysHost?.isPagedVirtualizedRef?.current
      );
    const boundaryRt =
      propsRef.current.boundaryController && hiddenBoundaryRegistry
        ? propsRef.current.boundaryController({
            ...sharedCtx,
            addListener: localAdd,
            compiledDecorationsRef: overlaysHost?.compiledDecorationsRef ?? {
              current: null,
            },
            getLiveWidgetMap: getLiveMap,
            handle: mountedHandle,
            hiddenBoundaryRegistry,
            isPagedVirtualized: isPaged,
            mountedHandle,
            onCleanup: localCleanup,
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
    const isTargetWithinThisEditable = createIsTargetWithinEditable(el, getNsf);
    const { isNestedContentRoot } = propsRef.current;
    const unregisterRoot = registerMountedRootEditable(
      editor,
      viewRootKey,
      mountedHandle
    );
    NODE_SELECTION_FOCUS_BY_EDITABLE.set(el, getNsf);
    let checkedKeepSelVisible = false;
    const checkKeepSelectionVisibleInDoc = () => {
      if (checkedKeepSelVisible) return;
      checkedKeepSelVisible = true;
      if (
        el.ownerDocument.querySelector?.('[data-editor-keep-selection-visible]')
      ) {
        overlaysHost?.ensureInactive();
      }
    };
    if (isOwnFocusedEditable(el)) checkKeepSelectionVisibleInDoc();

    let appliedNativeNodeSelectionEls = new Set<HTMLElement>();
    const syncNativeNodeSelectionAttrs = (forceClear = false) => {
      const sel = forceClear ? null : selectionGet(editor);
      if (
        sel?.kind !== 'node' &&
        sel?.kind !== 'text' &&
        !appliedNativeNodeSelectionEls.size
      ) {
        return;
      }
      const nextSelected = new Set<HTMLElement>();
      const markDom = (p: Path, mode: 'node' | 'text', requireVoid = false) => {
        const node = nodeGet(editor, p, root);
        if (
          !node ||
          !isElementNode(node) ||
          (requireVoid && !editor.state.schema.isVoid(node.type))
        ) {
          return;
        }
        const domNode = resolveNativeNode(
          editor,
          el,
          mountedHandle,
          root,
          node,
          p
        );
        if (!domNode) return;
        nextSelected.add(domNode);
        syncAttrs(domNode, [
          ['data-editor-selected', 'true'],
          ['data-editor-selection-mode', mode],
        ]);
      };
      if (sel && (sel.root ?? 'main') === viewRootKey) {
        if (sel.kind === 'node') {
          for (const selPath of sel.paths) markDom(selPath, 'node');
        } else if (sel.kind === 'text' && sel.anchor.path.length > 1) {
          markDom(sel.anchor.path.slice(0, -1), 'text', true);
        }
      }
      for (const prevEl of appliedNativeNodeSelectionEls) {
        if (
          !nextSelected.has(prevEl) &&
          !prevEl.hasAttribute('data-editor-widget')
        ) {
          clearAttrs(prevEl, [
            'data-editor-selected',
            'data-editor-selection-mode',
          ]);
        }
      }
      appliedNativeNodeSelectionEls = nextSelected;
    };
    const syncNativeInjectNodeProps = (syncKeyed = false) => {
      syncNativeNodeSelectionAttrs();
      if (facet(editor, injectFacet).length) {
        overlaysHost?.syncNativeInject(syncKeyed);
      } else overlaysHost?.restoreNativeInject();
    };

    const ensureNodeSelectionFocusAttached = () => {
      if (propsRef.current.nodeSelectionFocus) {
        overlaysHost?.ensureNodeSelFocus();
      }
    };
    localAdd(el, 'focusin', (rawEv) => {
      if (!isTargetWithinThisEditable(rawEv.target)) return;
      checkKeepSelectionVisibleInDoc();
      overlaysHost?.setInactiveVisible(false);
      hostState.hadOwnFocus = true;
      recordFocusedRootEditable(editor, viewRootKey, el);
      notifyRootFocusListeners(editor);
      syncNativeInjectNodeProps();
    });
    localAdd(el, 'focusout', (rawEv) => {
      const ev = rawEv as FocusEvent;
      if (!isTargetWithinThisEditable(ev.target)) return;
      if (!isTargetWithinThisEditable(ev.relatedTarget)) {
        if (!(ev.target instanceof Node) || ev.target.isConnected) {
          hostState.hadOwnFocus = false;
        }
        overlaysHost?.resolveInactiveBlur(ev.relatedTarget);
      }
      notifyRootFocusListeners(editor);
      syncNativeInjectNodeProps();
    });
    syncNativeInjectNodeProps(true);
    const syncRef = overlaysHost?.syncInjectsRef;
    if (syncRef) syncRef.current = syncNativeInjectNodeProps;
    ensureNodeSelectionFocusAttached();

    const domPortObj = editor.getPort(DOMHostPort);
    const ownsDomPort = Boolean(
      domPortObj &&
      (domPortObj.root?.() === el || domPortObj.editable?.() === el)
    );
    if (ownsDomPort && domPortObj) ownPortRef.current = domPortObj;
    const restorePort: Array<() => void> = [];
    hostState.origPortReveal = domPortObj?.reveal;
    hostState.origPortScrollIntoView = domPortObj?.scrollIntoView;
    const viewportGetter = () => propsRef.current.viewport;
    const modelEditorForViewport = unwrapParentEditor(editor);
    const viewportOwners = getEditorViewOwners(editor, modelEditorForViewport);
    for (const owner of viewportOwners) {
      getOrInit(MOUNTED_ROOT_VIEWPORTS, owner, () => new Map()).set(
        viewRootKey,
        viewportGetter
      );
    }
    const isSubView =
      Boolean(EDITOR_INTERNALS.get(editor)?.parentEditor) &&
      !isNestedContentRoot;
    if (domPortObj && ownsDomPort) {
      const patchPort = <K extends keyof DOMHostPortApi>(
        key: K,
        wrap: (original: NonNullable<DOMHostPortApi[K]>) => DOMHostPortApi[K]
      ) => {
        const original = domPortObj[key];
        if (!original) return;
        restorePort.push(() => Object.assign(domPortObj, { [key]: original }));
        Object.assign(domPortObj, { [key]: wrap(original) });
      };
      patchPort('blur', (orig) => () => {
        const active = el.ownerDocument.activeElement;
        const nsf = getNsf();
        if (isTargetInEl(nsf, active)) {
          (active instanceof HTMLElement ? active : nsf)?.blur();
          notifyRootFocusListeners(editor);
          return;
        }
        orig();
      });
      patchPort('isFocused', (orig) => () => {
        if (isSubView) return orig();
        const active = el.ownerDocument.activeElement;
        if (
          active &&
          active !== el &&
          el.contains(active) &&
          isInsideNonEditableDescendant(el, active) &&
          !isTargetInEl(getNsf(), active)
        ) {
          return false;
        }
        return orig() || isAnyMountedRootEditableFocused(editor);
      });
      const needsOverlay = (target: unknown) => {
        const targetRoot = asObject(target)?.root;
        return (
          hasExtendedReveal() ||
          (normViewRoot === undefined &&
            typeof targetRoot === 'string' &&
            targetRoot !== 'main')
        );
      };
      patchPort(
        'reveal',
        (orig) => (target, opts) =>
          overlaysHost && needsOverlay(target)
            ? Boolean(overlaysHost.runReveal('runExtendedReveal', target, opts))
            : orig(target, opts)
      );
      patchPort('scrollIntoView', (orig) => (target, opts) => {
        if (!overlaysHost || !needsOverlay(target)) return orig(target, opts);
        const c = overlaysHost.runReveal(
          'runExtendedScrollIntoView',
          target,
          opts
        );
        return typeof c === 'function' ? c : () => {};
      });
      patchPort('redrawBlocks', (orig) => (keys) => {
        orig(keys);
        overlaysHost?.redrawBlocks(keys);
      });
    }

    return {
      afterDestroy() {
        if (
          getLastFocusedModelEditor(el.ownerDocument) ===
            modelEditorForViewport &&
          getMountedViewsForEditor(modelEditorForViewport).length === 0
        ) {
          setLastFocusedModelEditor(null, el.ownerDocument);
        }
      },
      dispose() {
        localAc.abort();
        for (const fn of localCleanups.splice(0)) fn();
        boundaryRt?.cleanup();
        unregisterRoot();
        for (const owner of viewportOwners) {
          const map = MOUNTED_ROOT_VIEWPORTS.get(owner);
          if (map?.get(viewRootKey) === viewportGetter) map.delete(viewRootKey);
        }
        if (ownPortRef.current === domPortObj) ownPortRef.current = null;
        for (const restore of restorePort) restore();
        notifyRootFocusListeners(editor);
        if (syncRef) syncRef.current = null;
        syncNativeNodeSelectionAttrs(true);
      },
      getBoundaryCtrl: () => boundaryRt?.getCtrl() ?? null,
      onCommit(commit: Commit) {
        if (commit.sessionSwapped) boundaryRt?.resetOmittedChildren();
        const selNow = selectionGet(editor);
        const isOwnSel = Boolean(
          selNow && (selNow.root ?? 'main') === viewRootKey
        );
        if (commit.selectionChanged && selNow?.kind === 'node' && isOwnSel) {
          ensureNodeSelectionFocusAttached();
          const nsf = getNsf();
          if (
            nsf?.isConnected &&
            isOwnEditableActive(el, el.ownerDocument.activeElement)
          ) {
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
          syncNativeInjectNodeProps(Boolean(docOrSwap || commit.kitChanged));
          boundaryRt?.handleCommit(commit);
        }
      },
      syncInjects: syncNativeInjectNodeProps,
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
    if (p.interactions) {
      inner = createInner(handle, nextHbr);
    } else {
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
