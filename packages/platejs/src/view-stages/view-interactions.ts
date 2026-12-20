import React from 'react';

import {
  DOMHostPort,
  type Editor,
  isElementNode,
  isTextNode,
  type Commit,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import type { MountedEditorHandle } from '../dom';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import { forwardParentPort } from '../dom/input/parent-port';
import { recordFocusedRootEditable } from '../dom/input/root-helpers';
import { clearDOMSelection } from '../dom/selection-writes';
import type { ViewSession } from '../react/plate-view';
import {
  clearAttrs,
  getEditorViewOwners,
  getLastFocusedModelEditor,
  isAnyMountedRootEditableFocused,
  isInsideNonEditableDescendant,
  isOwnEditableActive,
  isOwnFocusedEditable,
  MOUNTED_ROOT_VIEWPORTS,
  NODE_SELECTION_FOCUS_BY_EDITABLE,
  normalizeRoot,
  notifyRootFocusListeners,
  setLastFocusedModelEditor,
  syncAttrs,
  unwrapModelEditorForRootFocus,
  isTargetInEl,
} from '../react/plate-view-shared';
import type { ResolvedViewProps } from '../react/view-stages';
import type { OverlayState } from './overlay-layer';
import type { ViewOverlaysHostState } from './view-overlays';

export function attachViewInteractions(ctx: {
  editor: Editor;
  el: HTMLDivElement;
  root?: string;
  mountedHandle: MountedEditorHandle;
  hostState: ViewOverlaysHostState;
  propsRef: React.RefObject<ResolvedViewProps>;
  activateLazyWidgetsAtSelection: () => void;
  onCleanup: (fn: () => void) => void;
  addListener: (
    target: EventTarget,
    type: string,
    fn: EventListener,
    capture?: boolean
  ) => void;
  isTargetWithinThisEditable: (t: EventTarget | null) => boolean;
  getNsf: () => HTMLElement | null;
  overlaysHost?: ReturnType<NonNullable<OverlayState['mount']>>;
  hasExtendedReveal: () => boolean;
  syncNativeInjectNodePropsRef: ViewSession['syncNativeInjectNodePropsRef'];
  ownDomHostPortRef: React.RefObject<unknown>;
}) {
  const {
    editor,
    el,
    root,
    mountedHandle,
    hostState,
    propsRef,
    activateLazyWidgetsAtSelection,
    onCleanup,
    addListener,
    isTargetWithinThisEditable,
    getNsf,
    overlaysHost,
    hasExtendedReveal,
    syncNativeInjectNodePropsRef,
    ownDomHostPortRef,
  } = ctx;
  const { isNestedContentRoot, registry } = propsRef.current;
  const viewRootKey = root ?? 'main';
  const normViewRoot = normalizeRoot(root);
  // Register nodeSelectionFocus + inactive-selection + root focus tracking + DOMHostPort external-text/nodeSelectionFocus bridges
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
        const candKey = editor.read.key(candNode, root);
        const domNode =
          (selPath.length === 1
            ? mountedHandle.getBlockElement(selPath[0])
            : null) ??
          (editor.api?.dom?.resolveDOMNode?.(selPath) as
            | HTMLElement
            | null
            | undefined) ??
          (candKey != null
            ? el.querySelector<HTMLElement>(
                `[data-editor-node-key="${String(candKey)}"]`
              )
            : null);
        if (
          domNode instanceof HTMLElement &&
          domNode.isConnected &&
          el.contains(domNode) &&
          !domNode.hasAttribute('data-editor-widget')
        ) {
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

  const domPortObj = editor.getPort(DOMHostPort) as
    | {
        blur?: () => void;
        editable?: () => HTMLElement | null;
        findEventRange?: (event: unknown) => unknown;
        focus?: (opts?: {
          readonly preventScroll?: boolean;
          readonly root?: string;
        }) => boolean;
        isFocused?: () => boolean;
        redrawBlocks?: (keys?: ReadonlyArray<string | number>) => void;
        resolveEventRange?: (event: unknown) => unknown;
        reveal?: (target: unknown, options?: unknown) => boolean;
        root?: () => HTMLElement | null;
        scrollIntoView?: (
          target?: unknown,
          opts?: {
            readonly scrollMargin?: { readonly top?: number };
          }
        ) => () => void;
      }
    | undefined;
  const ownsDomPort = Boolean(
    domPortObj && (domPortObj.root?.() === el || domPortObj.editable?.() === el)
  );
  if (ownsDomPort && domPortObj) {
    ownDomHostPortRef.current = domPortObj;
    if (!propsRef.current.nestedRoots) {
      onCleanup(
        forwardParentPort(
          editor,
          domPortObj,
          normViewRoot,
          () => el.contentEditable === 'false'
        )
      );
    }
  }
  const origPortMethods: Array<
    [keyof NonNullable<typeof domPortObj>, unknown]
  > = [];
  const patchPort = <K extends keyof NonNullable<typeof domPortObj>>(
    key: K,
    wrap: (
      orig: NonNullable<NonNullable<typeof domPortObj>[K]>
    ) => NonNullable<typeof domPortObj>[K]
  ) => {
    if (!domPortObj || !ownsDomPort) return;
    const orig = domPortObj[key];
    if (!orig) return;
    origPortMethods.push([key, orig]);
    domPortObj[key] = wrap(orig);
  };
  hostState.origPortReveal = domPortObj?.reveal;
  hostState.origPortScrollIntoView = domPortObj?.scrollIntoView;
  const viewportGetter = () => propsRef.current.viewport;
  const modelEditorForViewport = unwrapModelEditorForRootFocus(editor);
  const viewportOwners = getEditorViewOwners(editor, modelEditorForViewport);
  for (const owner of viewportOwners) {
    let viewportMapForOwner = MOUNTED_ROOT_VIEWPORTS.get(owner);
    if (!viewportMapForOwner) {
      viewportMapForOwner = new Map();
      MOUNTED_ROOT_VIEWPORTS.set(owner, viewportMapForOwner);
    }
    viewportMapForOwner.set(viewRootKey, viewportGetter);
  }
  const isSubView =
    Boolean(EDITOR_INTERNALS.get(editor)?.parentEditor) && !isNestedContentRoot;
  if (domPortObj && ownsDomPort) {
    patchPort('focus', (origPortFocus) => (focusOpts) => {
      if (!isSubView) activateLazyWidgetsAtSelection();
      return origPortFocus(focusOpts);
    });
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
    const runRevealOverlay = <R>(
      fnKey: 'runExtendedReveal' | 'runExtendedScrollIntoView',
      orig: (target?: unknown, opts?: any) => R,
      target: unknown,
      opts: any
    ): R => {
      const needs = Boolean(
        hasExtendedReveal() ||
        (normViewRoot === undefined &&
          target &&
          typeof target === 'object' &&
          typeof (target as { readonly root?: unknown }).root === 'string' &&
          (target as { readonly root?: string }).root !== 'main')
      );
      if (needs && overlaysHost) {
        return overlaysHost.runReveal(fnKey, target, opts) as R;
      }
      return orig(target, opts);
    };
    patchPort(
      'reveal',
      (orig) => (target, scrollOpts) =>
        runRevealOverlay('runExtendedReveal', orig, target, scrollOpts)
    );
    patchPort(
      'scrollIntoView',
      (orig) => (target, opts) =>
        runRevealOverlay('runExtendedScrollIntoView', orig, target, opts)
    );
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
      for (const owner of viewportOwners) {
        if (
          MOUNTED_ROOT_VIEWPORTS.get(owner)?.get(viewRootKey) === viewportGetter
        ) {
          MOUNTED_ROOT_VIEWPORTS.get(owner)?.delete(viewRootKey);
        }
      }
      if (ownDomHostPortRef.current === domPortObj) {
        ownDomHostPortRef.current = null;
      }
      if (domPortObj && ownsDomPort) {
        for (const [key, orig] of origPortMethods) {
          (domPortObj as Record<string, unknown>)[key] = orig;
        }
      }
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
