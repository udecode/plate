import React from 'react';

import {
  childrenGet,
  type Commit,
  DOMHostPort,
  type DOMHostPortApi,
  editOnlyFacet,
  type ElementNode,
  facet,
  HistoryReplayPort,
  injectFacet,
  type InjectFacetEntry,
  isElementNode,
  nodeElements,
  nodeGet,
  nodeKey as plateNodeKey,
  type Path,
  resolveDOMNode,
  selectionGet,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { editOnly } from '../core/edit-only';
import {
  asObject,
  asString,
  getOrInit,
  isFunction,
  isObj,
  isString,
} from '../core/plugin-utils';
import { resolveSanitizedAttrs, serializeStyle } from '../core/render-spec';
import type { MountedEditorHandle } from '../dom';
import { getFlatTreeParentElement } from '../dom/clip-rect';
import { isComposingKeyEvent } from '../dom/composing-key';
import {
  notifyEditableInactiveBlur,
  setEditableInactiveSelectionVisible,
} from '../dom/deco-portals';
import { elOf } from '../dom/dom-tree';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import {
  classifyEditableTarget,
  isEditableFocusedElement,
} from '../dom/editing-host';
import { isHotkey } from '../dom/hotkeys';
import { getActiveElement } from '../dom/platform';
import {
  findChildRootOwnerInEditor,
  getFocusedContentRootCopy,
  getMountedRootViewport,
  getPreferredMountedRootEditable,
  recordFocusedRootEditable,
  writeSelectionToMountedEditable,
} from '../dom/roots/normalize';
import { clearDOMSelection } from '../dom/selection-writes';
import { isPathInHiddenBoundary } from './plate-view-lazy-shared';
import {
  clearAttrs,
  getEditorViewOwners,
  getLastFocusedModelEditor,
  isAnyMountedRootEditableFocused,
  isEventOwnedByEditable,
  isNativeTextControlElement,
  isTargetInEl,
  keepsSelectionVisibleTarget,
  MOUNTED_ROOT_VIEWPORTS,
  NODE_SELECTION_FOCUS_BY_EDITABLE,
  NOOP,
  normalizeRoot,
  notifyRootFocusListeners,
  registerMountedRootEditable,
  type ExternalTextBridgeLike,
  type ResolvedViewProps,
  resolveNodeSelectionFocusElement,
  setLastFocusedModelEditor,
  syncAttr,
  syncAttrs,
  unwrapParentEditor,
} from './plate-view-shared';
import { matchesInjectTargetPlugin } from './react-facets';
import type { Editor } from './types';
import type { BoundWidgetConfig } from './widgets';

const PROTECTED_INJECT_ATTRS = new Set([
  'data-editor-keep-lines-together',
  'data-editor-keep-with-next',
  'data-editor-page-break-before',
  'data-editor-widow-control',
]);

function resolveNativeNode(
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
    const key = plateNodeKey(editor, node, root);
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
    const ctrl = targetEl.closest('[role="option"],[data-editor-ai-menu-host]');
    return !ctrl || ctrl === el || !el.contains(ctrl);
  };

function createNativeInjectController(
  editor: Editor,
  el: HTMLDivElement,
  handle: MountedEditorHandle,
  root: string | undefined,
  viewRootKey: string
) {
  type AppliedRec = {
    readonly addedClasses: string[];
    readonly prevAttrs: Map<string, string | null>;
    readonly prevStyles: Map<string, string>;
  };
  type Desired = {
    readonly attrs: Map<string, string>;
    readonly classes: Set<string>;
    readonly styles: Map<string, string>;
  };
  const appliedDynamic = new Map<HTMLElement, AppliedRec>();
  const appliedKeyed = new Map<HTMLElement, AppliedRec>();
  const getCfg = (e: InjectFacetEntry) =>
    e.inject.nodeProps as
      | {
          readonly nodeKey?: string;
          readonly query?: (c: Record<string, unknown>) => boolean;
          readonly transformProps: (c: Record<string, unknown>) => unknown;
        }
      | undefined;
  const restoreNode = (node: HTMLElement, rec: AppliedRec, keep?: Desired) => {
    for (let i = rec.addedClasses.length - 1; i >= 0; i -= 1) {
      const c = rec.addedClasses[i];
      if (!keep?.classes.has(c)) {
        node.classList.remove(c);
        rec.addedClasses.splice(i, 1);
      }
    }
    for (const [k, prev] of rec.prevAttrs) {
      if (!keep?.attrs.has(k)) {
        syncAttr(node, k, prev);
        rec.prevAttrs.delete(k);
      }
    }
    for (const [k, prev] of rec.prevStyles) {
      if (!keep?.styles.has(k)) {
        if (prev) node.style.setProperty(k, prev);
        else node.style.removeProperty(k);
        rec.prevStyles.delete(k);
      }
    }
  };
  const collect = (
    desiredMap: Map<HTMLElement, Desired> | null,
    node: ElementNode,
    path: Path,
    entries: InjectFacetEntry[]
  ) => {
    const props: Record<string, unknown> = {};
    let domNode: HTMLElement | null = null;
    for (const entry of entries) {
      const cfg = getCfg(entry);
      if (!cfg) continue;
      const nodeValue =
        cfg.nodeKey === undefined ? undefined : node[cfg.nodeKey];
      if (cfg.nodeKey !== undefined && nodeValue === undefined) continue;
      if (
        !matchesInjectTargetPlugin(
          entry.targetPlugins ??
            (entry.inject.targetPlugins as readonly unknown[] | undefined),
          node.type
        )
      ) {
        continue;
      }
      domNode ??= resolveNativeNode(editor, el, handle, root, node, path);
      if (!domNode) return;
      const injectCtx = {
        editor,
        element: node,
        node,
        nodeProps: { ...props, element: node, node, path },
        nodeValue,
        ...(entry.options ? { options: entry.options } : {}),
        path,
        props,
      };
      let extra: unknown;
      try {
        if (typeof cfg.query === 'function' && !cfg.query(injectCtx)) continue;
        extra = cfg.transformProps(injectCtx);
      } catch {
        continue;
      }
      if (!isObj(extra)) continue;
      Object.assign(props, extra);
      if (!desiredMap) {
        for (const k of Object.keys(extra)) {
          if (k === 'className' && isString(extra[k])) {
            for (const c of extra[k].split(/\s+/)) {
              if (c) domNode.classList.remove(c);
            }
          } else if (k === 'style' && isObj(extra[k])) {
            for (const sk of Object.keys(extra[k])) {
              domNode.style.removeProperty(
                sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
              );
            }
          } else if (!PROTECTED_INJECT_ATTRS.has(k)) domNode.removeAttribute(k);
        }
        continue;
      }
      const d = getOrInit(desiredMap, domNode, () => ({
        attrs: new Map(),
        classes: new Set(),
        styles: new Map(),
      }));
      const raw: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(extra)) {
        if (v == null || v === false || k === 'className' || k === 'style') {
          continue;
        }
        raw[k] =
          v === true
            ? ''
            : isString(v) || typeof v === 'number'
              ? String(v)
              : undefined;
      }
      const san = resolveSanitizedAttrs(
        raw,
        asString(extra.className),
        isObj(extra.style)
          ? (extra.style as Record<string, string | number>)
          : undefined
      );
      for (const { name, value } of san.attrs.values()) {
        d.attrs.set(name, value);
      }
      if (san.className) {
        for (const c of san.className.split(/\s+/)) if (c) d.classes.add(c);
      }
      if (isObj(extra.style)) {
        for (const part of serializeStyle(extra.style).split(';')) {
          const idx = part.indexOf(':');
          if (idx > 0) {
            d.styles.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
          }
        }
      }
    }
  };
  const reconcile = (
    applied: Map<HTMLElement, AppliedRec>,
    desired: Map<HTMLElement, Desired>
  ) => {
    for (const [node, rec] of applied) {
      if (!desired.has(node)) {
        restoreNode(node, rec);
        applied.delete(node);
      }
    }
    for (const [node, d] of desired) {
      const rec = getOrInit(applied, node, () => ({
        addedClasses: [],
        prevAttrs: new Map(),
        prevStyles: new Map(),
      }));
      restoreNode(node, rec, d);
      for (const c of d.classes) {
        if (!node.classList.contains(c)) {
          node.classList.add(c);
          rec.addedClasses.push(c);
        }
      }
      for (const [k, v] of d.attrs) {
        if (node.getAttribute(k) === v) continue;
        if (!rec.prevAttrs.has(k)) rec.prevAttrs.set(k, node.getAttribute(k));
        syncAttr(node, k, v);
      }
      for (const [k, v] of d.styles) {
        if (node.style.getPropertyValue(k) === v) continue;
        if (!rec.prevStyles.has(k)) {
          rec.prevStyles.set(k, node.style.getPropertyValue(k));
        }
        node.style.setProperty(k, v);
      }
      if (
        !rec.addedClasses.length &&
        !rec.prevAttrs.size &&
        !rec.prevStyles.size
      ) {
        applied.delete(node);
      }
    }
  };
  return {
    restore: () => {
      for (const map of [appliedDynamic, appliedKeyed]) {
        for (const [node, rec] of map) restoreNode(node, rec);
        map.clear();
      }
    },
    sync: (syncKeyed: boolean) => {
      const entries = facet(editor, injectFacet);
      if (!entries.length) return;
      const eoMap = facet(editor, editOnlyFacet);
      const readOnly = Boolean(editor.state.readOnly);
      const dynamic: InjectFacetEntry[] = [];
      const keyed: InjectFacetEntry[] = [];
      const disabled: InjectFacetEntry[] = [];
      for (const entry of entries) {
        const cfg = getCfg(entry);
        if (!cfg || typeof cfg.transformProps !== 'function') continue;
        const strip =
          readOnly &&
          Boolean(entry.pluginKey) &&
          editOnly(eoMap, entry.pluginKey, 'inject');
        if (cfg.nodeKey === undefined) {
          if (!strip) dynamic.push(entry);
        } else if (syncKeyed && isString(cfg.nodeKey) && cfg.nodeKey) {
          (strip ? disabled : keyed).push(entry);
        }
      }
      const desired = new Map<HTMLElement, Desired>();
      if (syncKeyed) {
        for (const [n, p] of nodeElements(childrenGet(editor, root))) {
          collect(desired, n, p, keyed);
        }
        reconcile(appliedKeyed, desired);
        desired.clear();
        if (disabled.length) {
          for (const [n, p] of nodeElements(childrenGet(editor, root))) {
            collect(null, n, p, disabled);
          }
        }
      }
      const sel = dynamic.length ? selectionGet(editor) : null;
      if (sel?.kind === 'text' && (sel.root ?? 'main') === viewRootKey) {
        for (let len = sel.anchor.path.length - 1; len > 0; len -= 1) {
          const path = sel.anchor.path.slice(0, len);
          const node = nodeGet(editor, path, root);
          if (node && isElementNode(node)) {
            collect(desired, node, path, dynamic);
          }
        }
      }
      reconcile(appliedDynamic, desired);
    },
  };
}

export function attachHostRuntime(opts: {
  readonly S: Record<string, unknown>;
  readonly addListener: (
    target: EventTarget,
    type: string,
    fn: EventListener,
    capture?: boolean
  ) => void;
  readonly checkRo: (port: unknown, p: ResolvedViewProps) => void;
  readonly editor: Editor;
  readonly el: HTMLDivElement;
  readonly externalTextRuntime: ExternalTextBridgeLike | null;
  readonly getLiveMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>;
  readonly liveRef: React.RefObject<any>;
  readonly normViewRoot: string | undefined;
  readonly ownPortRef: React.RefObject<unknown>;
  readonly previewRef: React.RefObject<boolean>;
  readonly propsRef: React.RefObject<ResolvedViewProps>;
  readonly resolvedScroll: HTMLElement | null | undefined;
  readonly roRef: React.RefObject<boolean>;
  readonly root: string | undefined;
  readonly setPortalState: React.Dispatch<React.SetStateAction<any>>;
  readonly viewRootKey: string;
}) {
  const {
    S,
    addListener,
    checkRo,
    editor,
    el,
    getLiveMap,
    liveRef,
    normViewRoot,
    ownPortRef,
    previewRef,
    propsRef,
    resolvedScroll,
    roRef,
    root,
    setPortalState,
    viewRootKey,
  } = opts;
  let suppressSel = false;
  let disposed = false;
  let handle: MountedEditorHandle | null = null;
  let nativeInject: ReturnType<typeof createNativeInjectController> | null =
    null;
  let nsfAc: AbortController | null = null;
  let activeDispose: (() => void) | null = null;
  let activeOnCommit: ((c: Commit) => void) | null = null;
  let activeSyncInjects: ((k?: boolean) => void) | null = null;
  let activeAfterDestroy: (() => void) | null = null;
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
    editor,
    effectiveReadOnlyRef: roRef,
    el,
    externalTextRuntime: opts.externalTextRuntime,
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

  const onPreviewWriteGuard = (ev: Event) => {
    if (!previewRef.current || !isEventOwnedByEditable(el, ev.target)) return;
    if (ev.type === 'keydown') {
      const { altKey, ctrlKey, key, metaKey } = ev as KeyboardEvent;
      if (!isString(key)) return;
      const mod = ctrlKey || metaKey;
      const low = key.toLowerCase();
      const editing =
        key === 'Backspace' ||
        key === 'Delete' ||
        key === 'Enter' ||
        (!mod && key.length === 1) ||
        (mod && !altKey && (low === 'x' || low === 'v')) ||
        (ctrlKey && !metaKey && !altKey && /^[hdkot]$/.test(low));
      if (!editing) return;
    } else if (ev.type === 'beforeinput') {
      const { inputType } = ev as InputEvent;
      if (
        !ev.cancelable ||
        inputType === 'historyUndo' ||
        inputType === 'historyRedo'
      ) {
        return;
      }
    }
    // native-override: block mutating keyboard/input/paste/cut/drop while preview projection is active
    ev.preventDefault();
  };
  for (const name of ['keydown', 'beforeinput', 'paste', 'cut', 'drop']) {
    addListener(el, name, onPreviewWriteGuard, true);
  }
  addListener(el, 'keydown', (rawEv: Event) => {
    if (rawEv.defaultPrevented || roRef.current) return;
    const ev = rawEv as KeyboardEvent;
    if (isComposingKeyEvent(ev)) return;
    const isRedo = isHotkey(['mod+shift+z', 'mod+y'], ev);
    if (!isRedo && !isHotkey('mod+z', ev)) return;
    const rawTarget = rawEv.target;
    if (!(rawTarget instanceof Node)) return;
    const ok = (start: Element | null, active: boolean) => {
      let inVoid = false;
      for (
        let cur = start;
        cur && cur !== el;
        cur = active ? getFlatTreeParentElement(cur) : cur.parentElement
      ) {
        const ce = cur.getAttribute('contenteditable')?.toLowerCase();
        if (
          cur.getAttribute('data-editor') === 'true' ||
          (cur instanceof HTMLElement && isNativeTextControlElement(cur)) ||
          cur.getAttribute('data-foreign-surface') === 'external-text' ||
          ce === 'true' ||
          ce === 'plaintext-only'
        ) {
          return false;
        }
        if (
          ce === 'false' ||
          cur.hasAttribute('data-editor-void') ||
          cur.hasAttribute('data-widget-portal')
        ) {
          inVoid = true;
        }
      }
      return active || inVoid;
    };
    const hp =
      ok(getActiveElement(el.ownerDocument), true) && ok(elOf(rawTarget), false)
        ? editor.getPort(HistoryReplayPort)
        : null;
    if (!hp) return;
    // native-override: route undo/redo shortcut from void or widget chrome to model history
    ev.preventDefault();
    ev.stopPropagation();
    if (isRedo) hp.redo();
    else hp.undo();
    const selAfter = selectionGet(editor);
    const rk = selAfter?.root ?? 'main';
    const isBtn = Boolean(elOf(rawTarget)?.closest('button,[role="button"]'));
    if (!selAfter || (rk === 'main' && !isBtn)) return;
    const copy = getFocusedContentRootCopy(editor);
    const tEl = getPreferredMountedRootEditable(
      editor,
      rk,
      copy?.childRoot === rk ? copy : null
    );
    if (!tEl?.isConnected) return;
    const restore = () => {
      if (disposed || !tEl.isConnected) return;
      const latest = selectionGet(editor);
      if (!latest || (latest.root ?? 'main') !== rk) return;
      recordFocusedRootEditable(editor, rk, tEl);
      tEl.focus({ preventScroll: true });
      writeSelectionToMountedEditable(editor, rk, tEl, latest);
    };
    restore();
    queueMicrotask(restore);
  });

  const attachInner = (mountedHandle: MountedEditorHandle, hbr: any) => {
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
      Boolean(hbr?.entries.size || propsRef.current.viewport);
    const boundaryRt =
      propsRef.current.boundaryController && hbr
        ? propsRef.current.boundaryController({
            ...sharedCtx,
            addListener: localAdd,
            getLiveWidgetMap: getLiveMap,
            handle: mountedHandle,
            hiddenBoundaryRegistry: hbr,
            mountedHandle,
            onCleanup: (fn: () => void) => localCleanups.push(fn),
            ownDomHostPortRef: ownPortRef,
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
        if (!nativeInject) {
          nativeInject = createNativeInjectController(
            editor,
            el,
            mountedHandle,
            root,
            viewRootKey
          );
          nativeInject.sync(true);
        } else nativeInject.sync(syncKeyed);
      } else nativeInject?.restore();
    };
    const ensureNsf = () => {
      if (nsfAc || !propsRef.current.nodeSelectionFocus) return;
      nsfAc = new AbortController();
      const isNsf = (t: EventTarget | null) => {
        const nsf = getNsf();
        return Boolean(
          nsf && t instanceof Node && (t === nsf || nsf.contains(t))
        );
      };
      const cap = { capture: true, signal: nsfAc.signal };
      el.ownerDocument.addEventListener(
        'focusin',
        (ev) => {
          if (!isNsf(ev.target)) return;
          hostState.hadOwnFocus = true;
          setEditableInactiveSelectionVisible(el, false);
          recordFocusedRootEditable(editor, viewRootKey, el);
          notifyRootFocusListeners(editor);
        },
        cap
      );
      el.ownerDocument.addEventListener(
        'focusout',
        (ev) => {
          if (!isNsf(ev.target)) return;
          if (!isWithin(ev.relatedTarget)) {
            if (!(ev.target instanceof Node) || ev.target.isConnected) {
              hostState.hadOwnFocus = false;
            }
            notifyEditableInactiveBlur(el, ev.relatedTarget);
          }
          notifyRootFocusListeners(editor);
        },
        cap
      );
    };
    const runReveal = (
      scroll: boolean,
      target: unknown,
      revealOpts: unknown
    ) => {
      const { origPortReveal, origPortScrollIntoView } = hostState;
      const { viewport } = propsRef.current;
      const unmountedCtrl = boundaryRt?.getCtrl() ?? null;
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
      const block = scroll && asObject(revealOpts)?.block;
      const align =
        block === 'start' || block === 'center' || block === 'end'
          ? block
          : 'auto';
      if (targetPath && hbr) {
        let materialized = false;
        for (const entry of hbr.entries.values()) {
          if (!isPathInHiddenBoundary(targetPath, entry)) continue;
          entry.onMaterialize?.({
            boundary: { boundaryId: entry.boundaryId },
            reason: 'reveal',
          });
          materialized = true;
        }
        if (
          (materialized || viewport?.reveal?.(targetPath, align)) &&
          !scroll
        ) {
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
          else origPortReveal?.([ownerIdx], revealOpts);
        }
        const nested = getMountedRootViewport(editor, targetRoot);
        if (targetPath && nested?.reveal?.(targetPath, align) && !scroll) {
          return true;
        }
      }
      return scroll
        ? (origPortScrollIntoView?.(target, revealOpts) ?? NOOP)
        : (origPortReveal?.(target, revealOpts) ?? false);
    };
    localAdd(el, 'focusin', (ev) => {
      if (!isWithin(ev.target)) return;
      setEditableInactiveSelectionVisible(el, false);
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
        notifyEditableInactiveBlur(el, ev.relatedTarget);
      }
      notifyRootFocusListeners(editor);
      syncInjects();
    });
    syncInjects(true);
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
          (normViewRoot === undefined && isString(tr) && tr !== 'main')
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
          needsOv(t) ? Boolean(runReveal(false, t, o)) : orig(t, o)
      );
      patch('scrollIntoView', (orig) => (t, o) => {
        if (!needsOv(t)) return orig(t, o);
        const c = runReveal(true, t, o);
        return isFunction(c) ? c : NOOP;
      });
      patch('redrawBlocks', (orig) => (keys) => {
        orig(keys);
        setPortalState((prev: any) => {
          if (!Array.isArray(keys) || !keys.length) {
            return { ...prev, redrawAllGen: prev.redrawAllGen + 1 };
          }
          const nextGens = new Map<string, number>(prev.redrawKeyGens);
          for (const k of new Set(keys.map(String))) {
            nextGens.set(k, (nextGens.get(k) ?? 0) + 1);
          }
          return { ...prev, redrawKeyGens: nextGens };
        });
      });
    }

    activeSyncInjects = syncInjects;
    activeAfterDestroy = () => {
      if (
        getLastFocusedModelEditor(el.ownerDocument) === modelEd &&
        !getMountedViewsForEditor(modelEd).length
      ) {
        setLastFocusedModelEditor(null, el.ownerDocument);
      }
    };
    activeOnCommit = (commit: Commit) => {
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
    };
    activeDispose = () => {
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
      syncNativeSel(true);
    };
  };

  const sync = () => {
    if (disposed || !handle) return;
    const p = propsRef.current;
    const nextHbr = liveRef.current.b;
    const enabled = Boolean(
      p.useInteractions || p.boundaryController || p.nestedRoots || p.tableView
    );
    const nextKey = [p.boundaryController, nextHbr, enabled] as const;
    if (rtKey?.every((v, i) => v === nextKey[i])) return;
    activeDispose?.();
    activeDispose = null;
    activeOnCommit = null;
    activeSyncInjects = null;
    rtKey = nextKey;
    if (enabled) attachInner(handle, nextHbr);
    else {
      ownPortRef.current = editor.getPort(DOMHostPort);
      checkRo(ownPortRef.current, p);
    }
  };
  return {
    afterDestroy: () => activeAfterDestroy?.(),
    attach: (h: MountedEditorHandle) => {
      handle = h;
      hostState.handle = h;
      sync();
    },
    dispose: () => {
      disposed = true;
      activeDispose?.();
      activeDispose = null;
      activeOnCommit = null;
      activeSyncInjects = null;
      nsfAc?.abort();
      nsfAc = null;
      nativeInject?.restore();
      nativeInject = null;
    },
    onCommit: (commit: Commit) => activeOnCommit?.(commit),
    sharedCtx,
    sync,
    syncInjects: (k?: boolean) => activeSyncInjects?.(k),
  };
}
