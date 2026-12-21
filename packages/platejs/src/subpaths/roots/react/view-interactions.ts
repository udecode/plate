import React from 'react';

import {
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  type ElementNode,
  type Path,
  isElementNode,
  isTextNode,
  type Commit,
} from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import { asObject, getOrInit } from '../../../core/plugin-utils';
import type { MountedEditorHandle } from '../../../dom';
import { getMountedViewsForEditor } from '../../../dom/drag-registry';
import {
  findChildRootOwnerInEditor,
  recordFocusedRootEditable,
} from '../../../dom/roots/normalize';
import { clearDOMSelection } from '../../../dom/selection-writes';
import type { ViewSession } from '../../../react/plate-view';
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
  normalizeRoot,
  notifyRootFocusListeners,
  registerMountedRootEditable,
  setLastFocusedModelEditor,
  syncAttrs,
  unwrapParentEditor,
} from '../../../react/plate-view-shared';
import type { ResolvedViewProps } from '../../../react/plate-view-shared';
import type { OverlayState } from '../../overlays/react/overlay-layer';
import type { ViewOverlaysHostState } from '../../overlays/react/view-overlays';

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
    editor.api?.dom?.resolveDOMNode?.(path);
  if (!dom) {
    const key = editor.read.key(node, root);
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

export function attachViewInteractions({
  editor,
  el,
  root,
  mountedHandle,
  hostState,
  propsRef,
  onCleanup,
  addListener,
  getNsf,
  overlaysHost,
  hasExtendedReveal,
  syncNativeInjectNodePropsRef,
  ownDomHostPortRef,
}: {
  editor: Editor;
  el: HTMLDivElement;
  root?: string;
  mountedHandle: MountedEditorHandle;
  hostState: ViewOverlaysHostState;
  propsRef: React.RefObject<ResolvedViewProps>;
  onCleanup: (fn: () => void) => void;
  addListener: (
    target: EventTarget,
    type: string,
    fn: EventListener,
    capture?: boolean
  ) => void;
  getNsf: () => HTMLElement | null;
  overlaysHost?: ReturnType<NonNullable<OverlayState['mount']>>;
  hasExtendedReveal: () => boolean;
  syncNativeInjectNodePropsRef: ViewSession['syncNativeInjectNodePropsRef'];
  ownDomHostPortRef: React.RefObject<unknown>;
}) {
  const isTargetWithinThisEditable = createIsTargetWithinEditable(el, getNsf);
  const { isNestedContentRoot, registry } = propsRef.current;
  const viewRootKey = root ?? 'main';
  const normViewRoot = normalizeRoot(root);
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
  const clearNativeNodeEl = (nodeEl: HTMLElement) => {
    if (!nodeEl.hasAttribute('data-editor-widget')) {
      clearAttrs(nodeEl, [
        'data-editor-selected',
        'data-editor-selection-mode',
      ]);
    }
  };
  const syncNativeNodeSelectionAttrs = (forceClear = false) => {
    const sel = forceClear ? null : editor.read.selection();
    if (sel?.kind !== 'node' && appliedNativeNodeSelectionEls.size === 0) {
      return;
    }
    const nextSelected = new Set<HTMLElement>();
    if (sel?.kind === 'node' && (sel.root ?? 'main') === viewRootKey) {
      for (const selPath of sel.paths) {
        const candNode = editor.read.node(selPath, root);
        if (!candNode || !isElementNode(candNode)) continue;
        const domNode = resolveNativeNode(
          editor,
          el,
          mountedHandle,
          root,
          candNode,
          selPath
        );
        if (domNode) {
          nextSelected.add(domNode);
          syncAttrs(domNode, [
            ['data-editor-selected', 'true'],
            ['data-editor-selection-mode', 'node'],
          ]);
        }
      }
    }
    for (const prevEl of appliedNativeNodeSelectionEls) {
      if (!nextSelected.has(prevEl)) clearNativeNodeEl(prevEl);
    }
    appliedNativeNodeSelectionEls = nextSelected;
  };
  let boundaries: HTMLElement[] = [];
  const clearBoundaries = () => {
    for (const boundary of boundaries) boundary.remove();
    boundaries = [];
  };
  const syncCodeBoundaries = () => {
    clearBoundaries();
    const sel = editor.read.selection();
    if (
      sel?.kind !== 'text' ||
      normalizeRoot(sel.root) !== normalizeRoot(root)
    ) {
      return;
    }
    const leaf = editor.read.node(sel.anchor.path, root);
    if (!leaf || !isTextNode(leaf) || !registry?.isCodeBoundary(editor, leaf)) {
      return;
    }
    const host = editor.api.dom.resolveDOMNode(sel.anchor.path);
    const code =
      host?.closest<HTMLElement>('code') ??
      host?.querySelector<HTMLElement>('code');
    if (!code || !el.contains(code)) return;
    for (const pos of ['before', 'after'] as const) {
      const boundary = el.ownerDocument.createElement('span');
      boundary.setAttribute('contenteditable', 'false');
      boundary.setAttribute('data-editor-spacer', 'true');
      boundary.textContent = '\uFEFF';
      code[pos](boundary);
      boundaries.push(boundary);
    }
  };
  if (registry && editor.kit.pluginsByKey.has('code')) syncCodeBoundaries();
  onCleanup(clearBoundaries);
  const syncNativeInjectNodeProps = (syncKeyed = false) => {
    syncNativeNodeSelectionAttrs();
    if (!editor.kit.injects?.length) {
      overlaysHost?.restoreNativeInject();
      return;
    }
    overlaysHost?.syncNativeInject(syncKeyed);
  };

  const onOwnFocusIn = (rawEv: Event) => {
    if (!isTargetWithinThisEditable(rawEv.target)) return;
    checkKeepSelectionVisibleInDoc();
    overlaysHost?.setInactiveVisible(false);
    hostState.hadOwnFocus = true;
    recordFocusedRootEditable(editor, viewRootKey, el);
    notifyRootFocusListeners(editor);
    syncNativeInjectNodeProps();
  };
  const onOwnFocusOut = (rawEv: Event) => {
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
  };
  const ensureNodeSelectionFocusAttached = () => {
    if (propsRef.current.nodeSelectionFocus) {
      overlaysHost?.ensureNodeSelFocus();
    }
  };
  addListener(el, 'focusin', onOwnFocusIn);
  addListener(el, 'focusout', onOwnFocusOut);
  syncNativeInjectNodeProps(true);
  syncNativeInjectNodePropsRef.current = syncNativeInjectNodeProps;
  ensureNodeSelectionFocusAttached();

  const domPortObj = editor.getPort(DOMHostPort);
  const ownsDomPort = Boolean(
    domPortObj && (domPortObj.root?.() === el || domPortObj.editable?.() === el)
  );
  if (ownsDomPort && domPortObj) {
    ownDomHostPortRef.current = domPortObj;
  }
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
    Boolean(EDITOR_INTERNALS.get(editor)?.parentEditor) && !isNestedContentRoot;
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
    patchPort('blur', (origPortBlur) => () => {
      const active = el.ownerDocument.activeElement;
      const nsf = getNsf();
      if (isTargetInEl(nsf, active)) {
        if (active instanceof HTMLElement) active.blur();
        else nsf?.blur();
        notifyRootFocusListeners(editor);
        return;
      }
      origPortBlur();
    });
    patchPort('isFocused', (origPortIsFocused) => () => {
      if (isSubView) return origPortIsFocused();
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
      return origPortIsFocused() || isAnyMountedRootEditableFocused(editor);
    });
    const needsOverlay = (target: unknown) => {
      if (hasExtendedReveal()) return true;
      const targetRoot = asObject(target)?.root;
      return (
        normViewRoot === undefined &&
        typeof targetRoot === 'string' &&
        targetRoot !== 'main'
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
      const cleanup = overlaysHost.runReveal(
        'runExtendedScrollIntoView',
        target,
        opts
      );
      return typeof cleanup === 'function' ? cleanup : () => {};
    });
    patchPort('redrawBlocks', (orig) => (keys) => {
      orig(keys);
      overlaysHost?.redrawBlocks(keys);
    });
  }

  return {
    onCommit(commit: Commit) {
      const selNow = editor.read.selection();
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
        if (
          registry &&
          (boundaries.length || editor.kit.pluginsByKey.has('code'))
        ) {
          syncCodeBoundaries();
        }
        syncNativeInjectNodeProps(Boolean(docOrSwap || commit.kitChanged));
      }
    },
    dispose() {
      unregisterRoot();
      for (const owner of viewportOwners) {
        const map = MOUNTED_ROOT_VIEWPORTS.get(owner);
        if (map?.get(viewRootKey) === viewportGetter) map.delete(viewRootKey);
      }
      if (ownDomHostPortRef.current === domPortObj) {
        ownDomHostPortRef.current = null;
      }
      for (const restore of restorePort) restore();
      notifyRootFocusListeners(editor);
      syncNativeInjectNodePropsRef.current = null;
      syncNativeNodeSelectionAttrs(true);
    },
    afterDestroy() {
      if (
        getLastFocusedModelEditor(el.ownerDocument) ===
          modelEditorForViewport &&
        getMountedViewsForEditor(modelEditorForViewport).length === 0
      ) {
        setLastFocusedModelEditor(null, el.ownerDocument);
      }
    },
  };
}
