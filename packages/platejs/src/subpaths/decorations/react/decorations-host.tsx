import React from 'react';

import {
  blockCount,
  childrenGet,
  type Editor,
  type ElementNode,
  facet,
  hasPlugin,
  HistoryReplayPort,
  injectFacet,
  type InjectFacetEntry,
  isElementNode,
  nodeElements,
  nodeGet,
  type NodeKey,
  nodesReplaceChildren,
  nodeTexts,
  type Path,
  pathEquals,
  type Point,
  selectionGet,
  sliceDelete,
  type TextSelection,
} from '../../../core';
import { editOnly } from '../../../core/edit-only';
import {
  asObject,
  asString,
  getOrInit,
  isObj,
} from '../../../core/plugin-utils';
import {
  getActiveElement,
  isComposingKeyEvent,
  isHotkey,
  type MountedEditorHandle,
} from '../../../dom';
import { getFlatTreeParentElement } from '../../../dom/clip-rect';
import {
  isCollapsedSelection,
  orderedSelectionPoints,
} from '../../../dom/input-helpers';
import type { WidgetHoleInfo } from '../../../dom/types';
import { resolveSanitizedAttrs } from '../../../html/core-html';
import {
  comparePoints,
  type CompiledStructuralDecorations,
  findChildRootOwnerInEditor,
  getBlockFirstPoint,
  getBlockLastPoint,
  getFocusedContentRootCopy,
  getMountedRootViewport,
  getPreferredMountedRootEditable,
  type HiddenBoundaryRegistry,
  type InactiveSelectionCoordinator,
  type InactiveSelectionStore,
  isEventOwnedByEditable,
  isNativeTextControlElement,
  isPathInHiddenBoundary,
  normalizeRoot,
  notifyRootFocusListeners,
  type PlateViewProps,
  recordFocusedRootEditable,
  resolveNodeSelectionFocusElement,
  writeSelectionToMountedEditable,
} from '../../../react/plate-view-lazy-shared';
import { matchesInjectTargetPlugin } from '../../../react/react-facets';
import { resolveNativeNode } from '../../../react/view-interactions';
import { getInactiveSelectionCoordinator } from './inactive-selection';

const PROTECTED_INJECT_ATTRS =
  /*#__PURE__*/
  new Set([
    'data-editor-keep-lines-together',
    'data-editor-keep-with-next',
    'data-editor-page-break-before',
    'data-editor-widow-control',
  ]);

const consume = (
  ev: Event,
  stop: 'immediate' | 'none' | 'prop' = 'immediate'
) => {
  // native-override: decoration, preview-guard, and void-history handlers own these events
  ev.preventDefault();
  if (stop === 'immediate') ev.stopImmediatePropagation();
  else if (stop === 'prop') ev.stopPropagation();
};

const readDomNodeKeyAttr = (el: Element) =>
  el.getAttribute('data-editor-node-key') ??
  el.getAttribute('data-widget-key') ??
  el.getAttribute('data-node-key');

function applyRedrawBlocksToPortalState<
  T extends {
    readonly map: ReadonlyMap<NodeKey, WidgetHoleInfo>;
    readonly redrawAllGen: number;
    readonly redrawKeyGens: ReadonlyMap<string, number>;
  },
>(el: HTMLElement, prev: T, keys?: ReadonlyArray<string | number>): T {
  if (!Array.isArray(keys) || !keys.length) {
    return { ...prev, redrawAllGen: prev.redrawAllGen + 1 };
  }
  const keySet = new Set(keys.map(String));
  const nextGens = new Map(prev.redrawKeyGens);
  const bump = (k: string) => nextGens.set(k, (nextGens.get(k) ?? 0) + 1);
  for (const ks of keySet) bump(ks);
  for (const [holeKey, hole] of prev.map) {
    const holeKeyStr = String(holeKey);
    if (keySet.has(holeKeyStr)) continue;
    for (
      let cur = hole.container.parentElement;
      cur && cur !== el;
      cur = cur.parentElement
    ) {
      const ck = readDomNodeKeyAttr(cur);
      if (ck && keySet.has(ck)) {
        bump(holeKeyStr);
        break;
      }
    }
  }
  return { ...prev, redrawKeyGens: nextGens };
}

interface DecoHandlersContext {
  readonly compiledDecorationsRef: React.RefObject<CompiledStructuralDecorations>;
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: React.RefObject<boolean>;
  readonly el: HTMLDivElement;
  readonly getContractDisposed: () => boolean;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly isPreviewOnlyRef: React.RefObject<boolean>;
  readonly root: string | undefined;
}

function attachDecoHandlers(ctx: DecoHandlersContext) {
  const {
    compiledDecorationsRef,
    editor,
    effectiveReadOnlyRef,
    el,
    getContractDisposed,
    isComposingRef,
    isPreviewOnlyRef,
    root,
  } = ctx;
  const normRoot = normalizeRoot(root);
  const caret = (pt: Point): TextSelection => ({
    anchor: pt,
    focus: pt,
    kind: 'text',
    ...(normRoot !== undefined ? { root: normRoot } : {}),
  });

  const onPreviewWriteGuard = (ev: Event) => {
    if (!isPreviewOnlyRef.current || !isEventOwnedByEditable(el, ev.target)) {
      return;
    }
    if (ev.type === 'keydown') {
      const { altKey, ctrlKey, key, metaKey } = ev as KeyboardEvent;
      if (typeof key !== 'string') return;
      const mod = ctrlKey || metaKey;
      const lower = key.toLowerCase();
      const editing =
        key === 'Backspace' ||
        key === 'Delete' ||
        key === 'Enter' ||
        (!mod && key.length === 1) ||
        (mod && !altKey && (lower === 'x' || lower === 'v')) ||
        (ctrlKey && !metaKey && !altKey && /^[hdkot]$/.test(lower));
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
    consume(ev);
  };

  const onDecoKeyDown = (ev: KeyboardEvent) => {
    const decos = compiledDecorationsRef.current;
    if (
      isComposingRef.current ||
      !decos.foldByBlockIndex.size ||
      ev.metaKey ||
      ev.ctrlKey ||
      ev.altKey ||
      ev.shiftKey ||
      (ev.target instanceof Element &&
        ev.target.closest('[data-foreign-surface="external-text"]'))
    ) {
      return;
    }
    const sel = selectionGet(editor);
    if (sel?.kind !== 'text' || !isCollapsedSelection(sel)) return;
    const { key } = ev;
    const pt = sel.focus;
    const blockIdx = pt.path[0] ?? 0;
    const move = (point: Point, origin: string) => {
      consume(ev);
      editor.tx((tx) => tx.setSelection(caret(point)), { origin, save: false });
    };

    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const down = key === 'ArrowDown';
      const step = down ? 1 : -1;
      let idx = blockIdx + step;
      let fold = decos.foldByBlockIndex.get(idx);
      if (!fold) return;
      while (fold) {
        idx = (down ? fold.toIndex : fold.fromIndex) + step;
        fold = decos.foldByBlockIndex.get(idx);
      }
      if (idx < 0 || idx >= blockCount(editor, root)) return;
      const target = (down ? getBlockFirstPoint : getBlockLastPoint)(
        editor,
        idx,
        normRoot
      ) ?? { offset: 0, path: [idx, 0] };
      move(target, down ? 'input:decoArrowDownFold' : 'input:decoArrowUpFold');
      return;
    }

    if (
      effectiveReadOnlyRef.current ||
      key !== 'Backspace' ||
      pt.offset !== 0 ||
      blockIdx <= 0
    ) {
      return;
    }
    const fold = decos.foldByBlockIndex.get(blockIdx - 1);
    const first = fold && getBlockFirstPoint(editor, blockIdx, normRoot)?.path;
    if (!fold || !first || !pathEquals(first, pt.path)) return;
    consume(ev);
    editor.tx(
      (tx) => {
        nodesReplaceChildren(tx, [], {
          at: [],
          count: fold.toIndex - fold.fromIndex + 1,
          index: fold.fromIndex,
          root,
        });
        tx.setSelection(
          caret({ offset: 0, path: [fold.fromIndex, ...pt.path.slice(1)] })
        );
      },
      { origin: 'input:decoBackspaceFold' }
    );
  };

  const onVoidHistoryKeyDown = (rawEv: Event) => {
    if (rawEv.defaultPrevented || effectiveReadOnlyRef.current) return;
    const ev = rawEv as KeyboardEvent;
    if (isComposingKeyEvent(ev)) return;
    const isRedo = isHotkey(['mod+shift+z', 'mod+y'], ev);
    if (!isRedo && !isHotkey('mod+z', ev)) return;
    const rawTarget = rawEv.target;
    if (!(rawTarget instanceof Node)) return;
    const accepts = (start: Element | null, active: boolean) => {
      let insideVoid = false;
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
          insideVoid = true;
        }
      }
      return active || insideVoid;
    };
    const historyPort =
      accepts(getActiveElement(el.ownerDocument), true) &&
      accepts(
        rawTarget instanceof HTMLElement ? rawTarget : rawTarget.parentElement,
        false
      )
        ? editor.getPort(HistoryReplayPort)
        : null;
    if (!historyPort) return;
    consume(ev, 'prop');
    if (isRedo) historyPort.redo();
    else historyPort.undo();
    const selAfter = selectionGet(editor);
    if (!selAfter) return;
    const targetRootKey = selAfter.root ?? 'main';
    const isBtn = Boolean(
      rawTarget instanceof Element &&
      rawTarget.closest('button,[role="button"]')
    );
    if (targetRootKey === 'main' && !isBtn) return;
    const copy = getFocusedContentRootCopy(editor);
    const targetEl = getPreferredMountedRootEditable(
      editor,
      targetRootKey,
      copy?.childRoot === targetRootKey ? copy : null
    );
    if (!targetEl?.isConnected) return;
    const applyRestore = () => {
      if (getContractDisposed() || !targetEl.isConnected) return;
      const latest = selectionGet(editor);
      if (!latest || (latest.root ?? 'main') !== targetRootKey) return;
      recordFocusedRootEditable(editor, targetRootKey, targetEl);
      targetEl.focus({ preventScroll: true });
      writeSelectionToMountedEditable(editor, targetRootKey, targetEl, latest);
    };
    applyRestore();
    queueMicrotask(applyRestore);
  };

  const onExcludedFoldCopyCut = (rawEv: Event) => {
    const ev = rawEv as ClipboardEvent;
    if (
      ev.defaultPrevented ||
      !ev.clipboardData ||
      !isEventOwnedByEditable(el, ev.target) ||
      hasPlugin(editor, 'html')
    ) {
      return;
    }
    const decos = compiledDecorationsRef.current;
    if (!decos?.foldByBlockIndex.size) return;
    const sel = selectionGet(editor);
    if (
      sel?.kind !== 'text' ||
      normalizeRoot(sel.root) !== normRoot ||
      isCollapsedSelection(sel)
    ) {
      return;
    }
    const [from, to] = orderedSelectionPoints(sel);
    const start = from.path[0] ?? 0;
    const end = to.path[0] ?? start;
    let anyExcluded = false;
    const excluded: boolean[] = [];
    for (let i = start; i <= end; i += 1) {
      const ex = decos.foldByBlockIndex.get(i)?.copyPolicy === 'exclude';
      excluded.push(ex);
      if (ex) anyExcluded = true;
    }
    if (!anyExcluded) return;
    consume(ev);
    const runs: Array<readonly [Point, Point]> = [];
    let runStart = -1;
    const flush = (runEnd: number) => {
      if (runStart < 0) return;
      const a =
        runStart === start
          ? from
          : (getBlockFirstPoint(editor, runStart, normRoot) ?? {
              offset: 0,
              path: [runStart, 0],
            });
      const b =
        runEnd === end
          ? to
          : (getBlockLastPoint(editor, runEnd, normRoot) ?? {
              offset: 0,
              path: [runEnd, 0],
            });
      runs.push([a, b]);
      runStart = -1;
    };
    for (let i = start; i <= end; i += 1) {
      if (excluded[i - start]) flush(i - 1);
      else if (runStart < 0) runStart = i;
    }
    flush(end);
    const blocks = childrenGet(editor, normRoot);
    const parts = runs.map(([ra, rb]) => {
      const lines: string[] = [];
      for (let b = ra.path[0]; b <= rb.path[0]; b += 1) {
        const blk = blocks[b];
        if (!blk) continue;
        let line = '';
        for (const [leaf, relPath] of nodeTexts([blk])) {
          const p = [b, ...relPath.slice(1)];
          if (
            comparePoints({ offset: 0, path: p }, ra) < 0 &&
            !pathEquals(p, ra.path)
          ) {
            continue;
          }
          if (comparePoints({ offset: 0, path: p }, rb) > 0) break;
          line += leaf.text.slice(
            pathEquals(p, ra.path) ? ra.offset : 0,
            pathEquals(p, rb.path) ? rb.offset : undefined
          );
        }
        lines.push(line);
      }
      return lines.join('\n');
    });
    if (parts.length) ev.clipboardData.setData('text/plain', parts.join('\n'));
    if (ev.type === 'cut' && !effectiveReadOnlyRef.current && runs.length) {
      editor.tx(
        (tx) => {
          for (let i = runs.length - 1; i >= 0; i -= 1) {
            const [a, b] = runs[i];
            sliceDelete(tx, {
              at: {
                anchor: a,
                focus: b,
                kind: 'text',
                ...(normRoot !== undefined ? { root: normRoot } : {}),
              },
            });
          }
        },
        { origin: 'clipboard:cut' }
      );
    }
  };

  const ac = new AbortController();
  const cap = { capture: true, signal: ac.signal };
  for (const name of ['keydown', 'beforeinput', 'paste', 'cut', 'drop']) {
    el.addEventListener(name, onPreviewWriteGuard, cap);
  }
  el.addEventListener('copy', onExcludedFoldCopyCut, cap);
  el.addEventListener('cut', onExcludedFoldCopyCut, cap);
  el.addEventListener('keydown', onDecoKeyDown, cap);
  el.addEventListener('keydown', onVoidHistoryKeyDown, { signal: ac.signal });
  return {
    cleanup: () => ac.abort(),
    runVoidHistoryKeyDown: onVoidHistoryKeyDown,
  };
}

function createNativeInjectController(ctx: {
  readonly editor: Editor;
  readonly el: HTMLDivElement;
  readonly handle: MountedEditorHandle;
  readonly root: string | undefined;
  readonly viewRootKey: string;
}) {
  const { editor, el, handle, root, viewRootKey } = ctx;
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
  type Injection = InjectFacetEntry;
  const appliedDynamic = new Map<HTMLElement, AppliedRec>();
  const appliedKeyed = new Map<HTMLElement, AppliedRec>();

  const getCfg = (e: Injection) =>
    e.inject.nodeProps as
      | {
          readonly nodeKey?: string;
          readonly query?: (c: Record<string, unknown>) => boolean;
          readonly transformProps: (c: Record<string, unknown>) => unknown;
        }
      | undefined;

  const collect = (
    desiredMap: Map<HTMLElement, Desired> | null,
    node: ElementNode,
    path: Path,
    entries: Injection[]
  ) => {
    const props: Record<string, unknown> = {};
    let domNode: HTMLElement | null = null;
    for (const entry of entries) {
      const cfg = getCfg(entry);
      if (!cfg) continue;
      const nodeValue =
        cfg.nodeKey === undefined ? undefined : node[cfg.nodeKey];
      if (cfg.nodeKey !== undefined && nodeValue === undefined) continue;
      const targets =
        entry.targetPlugins ??
        (entry.inject.targetPlugins as readonly unknown[] | undefined);
      if (!matchesInjectTargetPlugin(targets, node.type)) continue;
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
      const rawAttrs: Record<string, string | undefined> = {};
      let protectedAttrs: Record<string, string | undefined> | undefined;
      let rawClass: string | undefined;
      let rawStyle: Record<string, string | number | undefined> | undefined;
      for (const [k, v] of Object.entries(extra)) {
        if (v == null || v === false) continue;
        if (k === 'className' && typeof v === 'string') {
          if (!desiredMap) {
            for (const t of v.trim().split(/\s+/)) {
              if (t) domNode.classList.remove(t);
            }
          } else rawClass = v;
        } else if (k === 'style' && isObj(v) && !Array.isArray(v)) {
          for (const [sk, sv] of Object.entries(v)) {
            if (!desiredMap) {
              domNode.style.removeProperty(
                sk.startsWith('--')
                  ? sk
                  : sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
              );
            } else if (
              typeof sv === 'string' ||
              typeof sv === 'number' ||
              typeof sv === 'boolean'
            ) {
              (rawStyle ??= {})[sk] = typeof sv === 'boolean' ? String(sv) : sv;
            }
          }
        } else if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          if (!desiredMap) {
            domNode.removeAttribute(k);
          } else {
            const val = v === true ? '' : String(v);
            const low = k.toLowerCase();
            if (
              low.startsWith('data-editor-authored-') ||
              PROTECTED_INJECT_ATTRS.has(low)
            ) {
              (protectedAttrs ??= {})[k] = val;
            } else rawAttrs[k] = val;
          }
        }
      }
      if (!desiredMap) continue;
      const san = resolveSanitizedAttrs(
        rawAttrs,
        rawClass,
        rawStyle,
        protectedAttrs
      );
      if (!san.attrs.size && !san.className && !san.style) continue;
      const desired = getOrInit(desiredMap, domNode, () => ({
        attrs: new Map(),
        classes: new Set(),
        styles: new Map(),
      }));
      if (san.className) {
        for (const t of san.className.trim().split(/\s+/)) {
          if (t) desired.classes.add(t);
        }
      }
      if (san.style) {
        for (const decl of san.style.split(';')) {
          const i = decl.indexOf(':');
          const p = i > 0 ? decl.slice(0, i).trim() : '';
          const val = i > 0 ? decl.slice(i + 1).trim() : '';
          if (p && val) desired.styles.set(p, val);
        }
      }
      for (const { name, value } of san.attrs.values()) {
        desired.attrs.set(name, value);
      }
    }
  };

  const reconcile = (
    targetMap: Map<HTMLElement, AppliedRec>,
    desiredMap = new Map<HTMLElement, Desired>()
  ) => {
    for (const [domEl, rec] of targetMap) {
      const d = desiredMap.get(domEl);
      for (let i = rec.addedClasses.length - 1; i >= 0; i -= 1) {
        if (!d?.classes.has(rec.addedClasses[i])) {
          domEl.classList.remove(rec.addedClasses.splice(i, 1)[0]);
        }
      }
      for (const [a, prev] of rec.prevAttrs) {
        if (!d?.attrs.has(a)) {
          if (prev === null) domEl.removeAttribute(a);
          else domEl.setAttribute(a, prev);
          rec.prevAttrs.delete(a);
        }
      }
      for (const [p, prev] of rec.prevStyles) {
        if (!d?.styles.has(p)) {
          if (prev) domEl.style.setProperty(p, prev);
          else domEl.style.removeProperty(p);
          rec.prevStyles.delete(p);
        }
      }
      if (!d) targetMap.delete(domEl);
    }
    for (const [domEl, d] of desiredMap) {
      const rec = getOrInit(targetMap, domEl, () => ({
        addedClasses: [],
        prevAttrs: new Map(),
        prevStyles: new Map(),
      }));
      for (const cls of d.classes) {
        if (!domEl.classList.contains(cls)) {
          domEl.classList.add(cls);
          rec.addedClasses.push(cls);
        }
      }
      for (const [p, val] of d.styles) {
        if (domEl.style.getPropertyValue(p) === val) continue;
        if (!rec.prevStyles.has(p)) {
          rec.prevStyles.set(p, domEl.style.getPropertyValue(p));
        }
        domEl.style.setProperty(p, val);
      }
      for (const [a, val] of d.attrs) {
        if (domEl.getAttribute(a) === val) continue;
        if (!rec.prevAttrs.has(a)) rec.prevAttrs.set(a, domEl.getAttribute(a));
        domEl.setAttribute(a, val);
      }
      if (
        !rec.addedClasses.length &&
        !rec.prevAttrs.size &&
        !rec.prevStyles.size
      ) {
        targetMap.delete(domEl);
      }
    }
  };

  return {
    restore() {
      reconcile(appliedDynamic);
      reconcile(appliedKeyed);
    },
    sync(syncKeyed = false) {
      const ro =
        el.getAttribute('aria-readonly') === 'true' ||
        el.getAttribute('contenteditable') === 'false' ||
        editor?.state.readOnly;
      const keyed: Injection[] = [];
      const disabled: Injection[] = [];
      const dynamic: Injection[] = [];
      for (const entry of facet(editor, injectFacet)) {
        const cfg = getCfg(entry);
        if (typeof cfg?.transformProps !== 'function') continue;
        const strip = ro && editOnly(editor, entry.pluginKey, 'inject');
        if (cfg.nodeKey === undefined) {
          if (!strip) dynamic.push(entry);
        } else if (
          syncKeyed &&
          typeof cfg.nodeKey === 'string' &&
          cfg.nodeKey
        ) {
          (strip ? disabled : keyed).push(entry);
        }
      }
      const desired = new Map<HTMLElement, Desired>();
      if (syncKeyed) {
        const visit = (entries: Injection[], target: typeof desired | null) => {
          if (!entries.length) return;
          for (const [n, p] of nodeElements(childrenGet(editor, root))) {
            collect(target, n, p, entries);
          }
        };
        visit(keyed, desired);
        reconcile(appliedKeyed, desired);
        desired.clear();
        visit(disabled, null);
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

type ScrollOptions = { readonly scrollMargin?: { readonly top?: number } };
function runReveal(
  ctx: DecorationsHostContext,
  mode: 'runExtendedReveal' | 'runExtendedScrollIntoView',
  target: unknown,
  opts: unknown
) {
  const {
    editor,
    el,
    hiddenBoundaryRegistry,
    normViewRoot,
    pagedWidgetPinsRef,
  } = ctx;
  const { handle, origPortReveal, origPortScrollIntoView } = ctx.hostState;
  const { viewport } = ctx.propsRef.current;
  const unmountedCtrl = ctx.getUnmountedCtrl();
  const paginationBridge = ctx.paginationBridgeRef.current;
  const pagedPlan = ctx.isPagedVirtualizedRef.current
    ? paginationBridge?.pagedViewportPlan
    : null;
  const scroll = mode === 'runExtendedScrollIntoView';
  const handled = scroll ? () => {} : true;
  const scrollOpts = opts as ScrollOptions | undefined;
  const margin = scroll ? (scrollOpts?.scrollMargin?.top ?? 0) : 0;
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
    block === 'start' || block === 'center' || block === 'end' ? block : 'auto';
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

  const alignNested = (nestedRoot: string) => {
    const win = el.ownerDocument.defaultView;
    if (!win || !origPortScrollIntoView) return () => {};
    let lastTop: number | undefined;
    let frames = 0;
    let cleanup: (() => void) | undefined;
    const wait = () => {
      if (!el.isConnected) return;
      const nested =
        normViewRoot === undefined
          ? getPreferredMountedRootEditable(editor, nestedRoot, null)
          : el;
      const top = nested?.getBoundingClientRect().top;
      frames += 1;
      if (frames < 8 && (top === undefined || lastTop !== top)) {
        lastTop = top;
        frame = win.requestAnimationFrame(wait);
        return;
      }
      cleanup = origPortScrollIntoView(target, scrollOpts);
    };
    let frame = win.requestAnimationFrame(wait);
    return () => {
      win.cancelAnimationFrame(frame);
      cleanup?.();
    };
  };

  if (scroll && normViewRoot !== undefined && viewport) {
    return alignNested(normViewRoot);
  }
  const promote = (idx: number) => {
    ctx.setPromotedPagedIndexes([idx]);
    handle?.pinBlock?.(idx, 'widget');
    pagedWidgetPinsRef.current.add(idx);
    if (scroll || asObject(opts)?.scroll !== false) {
      pagedPlan?.scrollToPath(
        [idx],
        scroll ? 'auto' : 'center',
        scroll ? margin : 72
      );
    }
    paginationBridge?.notifyMountedBlocksChanged();
  };
  if (normViewRoot === undefined) {
    if (targetRoot !== undefined) {
      const ownerIdx =
        unmountedCtrl?.resolveMainOwnerBlockIndex(targetRoot) ??
        findChildRootOwnerInEditor(editor, targetRoot)?.ownerPath[0] ??
        null;
      if (ownerIdx !== null) {
        if (pagedPlan) promote(ownerIdx);
        else {
          unmountedCtrl?.syncSelectionPins([ownerIdx]);
          if (scroll) origPortReveal?.([ownerIdx]);
          else origPortReveal?.([ownerIdx], opts);
        }
      }
      const nested = getMountedRootViewport(editor, targetRoot);
      if (targetPath && nested?.reveal?.(targetPath, align) && !scroll) {
        return true;
      }
      if (scroll && ownerIdx !== null && (pagedPlan || unmountedCtrl)) {
        return alignNested(targetRoot);
      }
      if (pagedPlan && (scroll || ownerIdx !== null)) return handled;
    }
    if (pagedPlan && typeof targetPath?.[0] === 'number') {
      promote(targetPath[0]);
      return handled;
    }
  }
  return scroll
    ? (origPortScrollIntoView?.(target, scrollOpts) ?? (() => {}))
    : (origPortReveal?.(target, opts) ?? false);
}

export interface DecorationsHostState {
  hadOwnFocus: boolean;
  handle: MountedEditorHandle | null;
  origPortReveal?: (target: unknown, options?: unknown) => boolean;
  origPortScrollIntoView?: (
    target?: unknown,
    opts?: ScrollOptions
  ) => () => void;
  resolvedScrollContainer?: HTMLElement | null;
}

export interface DecorationsHostContext extends DecoHandlersContext {
  readonly getUnmountedCtrl: () => {
    readonly resolveMainOwnerBlockIndex: (root: string) => number | null;
    readonly syncSelectionPins: (indexes: readonly number[]) => void;
  } | null;
  readonly hiddenBoundaryRegistry: HiddenBoundaryRegistry;
  readonly hostState: DecorationsHostState;
  readonly inactiveSelectionStore: InactiveSelectionStore;
  readonly isPagedVirtualizedRef: React.RefObject<boolean>;
  readonly isTargetWithinThisEditable: (target: EventTarget | null) => boolean;
  readonly normViewRoot: string | undefined;
  readonly pagedWidgetPinsRef: React.RefObject<Set<number>>;
  readonly paginationBridgeRef: React.RefObject<
    import('../../../react/pagination-bridge').PaginationViewportBridge | null
  >;
  readonly propsRef: React.RefObject<PlateViewProps>;
  readonly setPortalState: React.Dispatch<React.SetStateAction<any>>;
  readonly setPromotedPagedIndexes: React.Dispatch<
    React.SetStateAction<readonly number[]>
  >;
  readonly viewRootKey: string;
}

export function createDecorationsHost(ctx: DecorationsHostContext) {
  let decoCtrl: ReturnType<typeof attachDecoHandlers> | null = null;
  let inactiveCoord: InactiveSelectionCoordinator | null = null;
  let unregInactive: (() => void) | null = null;
  let nativeInject: ReturnType<typeof createNativeInjectController> | null =
    null;
  let nsfAc: AbortController | null = null;

  const ensureDeco = () => (decoCtrl ??= attachDecoHandlers(ctx));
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
      ctx.setPortalState((prev: any) =>
        applyRedrawBlocksToPortalState(ctx.el, prev, keys)
      ),
    resolveInactiveBlur: (relatedTarget: EventTarget | null) =>
      ensureInactive().resolveBlur(ctx.inactiveSelectionStore, relatedTarget),
    restoreNativeInject: () => nativeInject?.restore(),
    runReveal: (
      mode: 'runExtendedReveal' | 'runExtendedScrollIntoView',
      target: unknown,
      opts: unknown
    ) => runReveal(ctx, mode, target, opts),
    runVoidHistoryKeyDown: (rawEv: Event) =>
      ensureDeco().runVoidHistoryKeyDown(rawEv),
    setInactiveVisible: (visible: boolean) =>
      ensureInactive().setVisible(ctx.inactiveSelectionStore, visible),
    syncNativeInject: (syncKeyed: boolean) => {
      const { handle } = ctx.hostState;
      if (!nativeInject && handle) {
        nativeInject = createNativeInjectController({ ...ctx, handle });
        nativeInject.sync(true);
      } else {
        nativeInject?.sync(syncKeyed);
      }
    },
  };
}
