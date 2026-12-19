import React, {
  createElement,
  Fragment,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import {
  type CompiledKit,
  type Descendant,
  type Editor,
  type ElementNode,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type TextNode,
} from '../core';
import { resolveSanitizedAttrs } from '../core/html';
import {
  type DOMSpec,
  fromDOMPoint,
  getActiveElement,
  isComposingKeyEvent,
  isHotkey,
  type MountedBlockSlotView,
  type MountedEditorHandle,
  type WidgetHoleInfo,
} from '../dom';
import { toDOMPoint } from '../dom/reconciler';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import type { ExternalTextDecoration } from './external-text-host';
import {
  type BlockDecorationBundle,
  comparePoints,
  type CompiledBlockFold,
  type CompiledBlockWidget,
  type CompiledInlineReplace,
  type CompiledInlineWidget,
  type CompiledMarkSpan,
  type CompiledStructuralDecorations,
  DOCUMENT_TO_INACTIVE_SEL_COORDINATOR,
  EMPTY_STRUCTURAL_DECORATIONS,
  extractModelPlainTextForRange,
  findChildRootOwnerInEditor,
  findFirstLeafPath,
  findLastLeafPoint,
  getMountedRootViewport,
  getDocumentSelection,
  getFlatTreeParentForClip,
  getFocusedContentRootCopy,
  getPreferredMountedRootEditable,
  HIDDEN_BOUNDARY_RESTORE_INFO,
  type HiddenBoundaryRegistry,
  isPathInHiddenBoundary,
  type InactiveSelectionCoordinator,
  type InactiveSelectionStore,
  isEventOwnedByEditable,
  isInjectEntryDisabledInReadOnly,
  isNativeTextControlElement,
  isStruckAuthoredNode,
  keepsSelectionVisibleTarget,
  matchesInjectTargetPlugin,
  MOUNTED_HANDLE_BY_EDITABLE,
  type PlateViewProps,
  notifyRootFocusListeners,
  readLegacyCaretRangeFromPoint,
  recordFocusedRootEditable,
  resolveNodeSelectionFocusElement,
  restoreDOMSelectionIfDisturbed,
  setElementDisplay,
  type StructuralDecorationItem,
  type StructuralDecorationSource,
  writeSelectionToMountedEditable,
} from './plate-view-lazy-shared';
import type { WidgetComponentProps } from './widgets';

const SHARED_RESIZE_OBSERVERS = new WeakMap<
  typeof ResizeObserver,
  {
    readonly callbacks: Map<Element, Set<() => void>>;
    readonly observer: ResizeObserver;
  }
>();

function observeElementResize(el: Element, callback: () => void): () => void {
  const win = el.ownerDocument?.defaultView;
  const ResizeObserverCtor =
    win && typeof win.ResizeObserver === 'function'
      ? win.ResizeObserver
      : typeof globalThis.ResizeObserver === 'function'
        ? globalThis.ResizeObserver
        : null;
  if (!ResizeObserverCtor) return () => {};
  let pool = SHARED_RESIZE_OBSERVERS.get(ResizeObserverCtor);
  if (!pool) {
    const callbacks = new Map<Element, Set<() => void>>();
    const observer = new ResizeObserverCtor((entries) => {
      for (const entry of entries) {
        const set = callbacks.get(entry.target);
        if (!set) continue;
        for (const fn of Array.from(set)) fn();
      }
    });
    pool = { callbacks, observer };
    SHARED_RESIZE_OBSERVERS.set(ResizeObserverCtor, pool);
  }
  let set = pool.callbacks.get(el);
  if (!set) {
    set = new Set();
    pool.callbacks.set(el, set);
    pool.observer.observe(el);
  }
  set.add(callback);
  return () => {
    const currentSet = pool.callbacks.get(el);
    if (!currentSet) return;
    currentSet.delete(callback);
    if (currentSet.size === 0) {
      pool.callbacks.delete(el);
      pool.observer.unobserve(el);
    }
  };
}

function createNativePlaceholderHostElement(
  editable: HTMLElement
): HTMLSpanElement {
  const host = editable.ownerDocument.createElement('span');
  host.setAttribute('contenteditable', 'false');
  host.setAttribute('data-editor-placeholder-anchor', 'true');
  host.setAttribute('data-foreign-surface', 'placeholder');
  host.style.position = 'absolute';
  host.style.pointerEvents = 'none';
  host.style.userSelect = 'none';
  host.style.display = 'block';
  return host;
}

function attachNativePlaceholderHostToBlock(
  firstBlock: HTMLElement,
  host: HTMLSpanElement
): () => void {
  const win = firstBlock.ownerDocument.defaultView;
  const cs = win?.getComputedStyle?.(firstBlock);
  const prevPosition = firstBlock.style.position;
  const changedPosition = cs?.position === 'static';
  if (changedPosition) {
    firstBlock.style.position = 'relative';
  }
  host.style.top = cs?.paddingTop || '0px';
  host.style.left = cs?.paddingLeft || '0px';
  host.style.right = cs?.paddingRight || '0px';
  firstBlock.appendChild(host);
  return () => {
    host.remove();
    if (changedPosition) {
      if (prevPosition) firstBlock.style.position = prevPosition;
      else firstBlock.style.removeProperty('position');
    }
  };
}

const PLACEHOLDER_CONTAINER_STYLE: React.CSSProperties = Object.freeze({
  display: 'block',
  inlineSize: '100%',
  maxInlineSize: '100%',
  verticalAlign: 'top',
});
const PLACEHOLDER_ANCHOR_STYLE: React.CSSProperties = Object.freeze({
  display: 'block',
  inlineSize: '100%',
  maxInlineSize: '100%',
  position: 'relative',
  verticalAlign: 'top',
});
const PLACEHOLDER_STYLE: React.CSSProperties = Object.freeze({
  display: 'block',
  left: 0,
  maxWidth: '100%',
  overflowWrap: 'break-word',
  pointerEvents: 'none',
  position: 'absolute',
  right: 0,
  textDecoration: 'none',
  top: 0,
  userSelect: 'none',
  width: '100%',
});

const RUNTIME_STRUCTURAL_DECO_ADAPTERS = new WeakMap<
  object,
  Map<string, StructuralDecorationSource>
>();

function mergeDecoratorAttrRecords(
  base: Readonly<Record<string, unknown>> | undefined,
  override: Readonly<Record<string, unknown>> | undefined
): Record<string, unknown> | undefined {
  if (!base) return override ? { ...override } : undefined;
  if (!override) return { ...base };
  const merged: Record<string, unknown> = { ...base, ...override };
  const baseClass =
    typeof base.className === 'string' ? base.className.trim() : '';
  const overrideClass =
    typeof override.className === 'string' ? override.className.trim() : '';
  if (baseClass && overrideClass) {
    merged.className = `${baseClass} ${overrideClass}`;
  } else if (baseClass || overrideClass) {
    merged.className = overrideClass || baseClass;
  }
  if (
    base.style &&
    override.style &&
    typeof base.style === 'object' &&
    typeof override.style === 'object'
  ) {
    merged.style = {
      ...(base.style as Record<string, unknown>),
      ...(override.style as Record<string, unknown>),
    };
  }
  return merged;
}

function collectPluginDecoratorAttrs(
  editor: Editor
): Map<string, Readonly<Record<string, unknown>>> {
  const byPlugin = new Map<string, Record<string, unknown>>();
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  for (const entry of runtimeDecorators) {
    if (!entry) continue;
    const dec = entry.decorate as
      | { readonly attributes?: Readonly<Record<string, unknown>> }
      | undefined;
    if (
      dec &&
      typeof dec === 'object' &&
      dec.attributes &&
      typeof dec.attributes === 'object'
    ) {
      const merged = mergeDecoratorAttrRecords(
        byPlugin.get(entry.pluginKey),
        dec.attributes
      );
      if (merged) byPlugin.set(entry.pluginKey, merged);
    }
  }
  for (const [pluginKey, pluginEntry] of editor.kit.pluginsByKey) {
    const optDec = (
      pluginEntry.options as
        | {
            readonly decorate?: {
              readonly attributes?: Readonly<Record<string, unknown>>;
            };
          }
        | undefined
    )?.decorate;
    if (
      optDec &&
      typeof optDec === 'object' &&
      optDec.attributes &&
      typeof optDec.attributes === 'object'
    ) {
      const merged = mergeDecoratorAttrRecords(
        byPlugin.get(pluginKey),
        optDec.attributes
      );
      if (merged) byPlugin.set(pluginKey, merged);
    }
  }
  return byPlugin;
}

function formatCssStyleObject(
  style: Readonly<Record<string, unknown>>
): string {
  return Object.entries(style)
    .filter(([, sv]) => sv !== undefined && sv !== null && sv !== '')
    .map(
      ([sk, sv]) =>
        `${sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${String(sv)}`
    )
    .join(';');
}

function buildRuntimeDecoratorPluginCtx(
  editor: Editor,
  pluginKey: string | undefined
): Record<string, unknown> {
  if (!pluginKey) return {};
  const entry = editor.kit.pluginsByKey.get(pluginKey);
  if (!entry) return {};
  try {
    const inst = editor.plugin(entry.handle);
    return {
      api: inst.api,
      options: inst.options,
      plugin: entry.handle,
      read: inst.read,
      store: inst.store,
      viewStore: inst.viewStore,
    };
  } catch {
    return {};
  }
}

function readMergedRuntimeLeafDecorations(
  editor: Editor,
  leaf: TextNode,
  path: Path,
  root?: string
): ReadonlyArray<{
  readonly anchorOffset: number;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly focusOffset: number;
  readonly key?: string;
  readonly rawAttributes?: Readonly<Record<string, unknown>>;
}> {
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  if (runtimeDecorators.length === 0) return [];
  const pluginAttrsMap = collectPluginDecoratorAttrs(editor);
  const out: Array<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly focusOffset: number;
    readonly key?: string;
    readonly rawAttributes?: Readonly<Record<string, unknown>>;
  }> = [];

  let ancestorEntries: Array<readonly [ElementNode, Path]> | null = null;
  const getAncestorEntries = (): ReadonlyArray<
    readonly [ElementNode, Path]
  > => {
    if (ancestorEntries) return ancestorEntries;
    ancestorEntries = [];
    for (let len = 1; len < path.length; len += 1) {
      const ancPath = path.slice(0, len);
      const ancNode = editor.read.node(ancPath, root);
      if (ancNode && isElementNode(ancNode)) {
        ancestorEntries.push([ancNode, ancPath]);
      }
    }
    return ancestorEntries;
  };

  for (const entry of runtimeDecorators) {
    if (!entry) continue;
    const dec = entry.decorate as
      | ((node: Descendant, p: Path, ctx: unknown) => readonly unknown[])
      | {
          readonly attributes?: Readonly<Record<string, unknown>>;
          readonly read?: (ctx: {
            readonly editor: Editor;
            readonly entry: readonly [Descendant, Path];
          }) => readonly unknown[];
        };
    const pluginCtx = buildRuntimeDecoratorPluginCtx(editor, entry.pluginKey);
    const evalEntry = (
      targetNode: Descendant,
      targetPath: Path
    ): readonly unknown[] | undefined => {
      try {
        if (typeof dec === 'function') {
          return dec(targetNode, targetPath, { ...pluginCtx, editor });
        }
        if (dec && typeof dec.read === 'function') {
          return dec.read({
            ...pluginCtx,
            editor,
            entry: [targetNode, targetPath],
          });
        }
      } catch {
        return undefined;
      }
      return undefined;
    };

    const rawBatches: Array<readonly unknown[]> = [];
    const leafRanges = evalEntry(leaf, path);
    if (Array.isArray(leafRanges) && leafRanges.length > 0) {
      rawBatches.push(leafRanges);
    }
    if (entry.pluginKey !== 'code-highlight' && path.length > 1) {
      for (const [ancNode, ancPath] of getAncestorEntries()) {
        const ancRanges = evalEntry(ancNode, ancPath);
        if (Array.isArray(ancRanges) && ancRanges.length > 0) {
          rawBatches.push(ancRanges);
        }
      }
    }
    if (rawBatches.length === 0) continue;

    const specAttrs = mergeDecoratorAttrRecords(
      pluginAttrsMap.get(entry.pluginKey),
      dec &&
        typeof dec === 'object' &&
        dec.attributes &&
        typeof dec.attributes === 'object'
        ? dec.attributes
        : undefined
    );
    const seenInEntry = rawBatches.length > 1 ? new Set<string>() : null;

    for (const rawRanges of rawBatches) {
      for (const item of rawRanges) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (
          rec.block === true ||
          rec.kind === 'widget' ||
          rec.kind === 'replace'
        ) {
          continue;
        }
        const range = (rec.range ?? rec) as {
          readonly anchor?: { readonly offset?: number; readonly path?: Path };
          readonly focus?: { readonly offset?: number; readonly path?: Path };
        };
        if (
          !range.anchor ||
          !range.focus ||
          typeof range.anchor.offset !== 'number' ||
          typeof range.focus.offset !== 'number'
        ) {
          continue;
        }
        const aPath = range.anchor.path;
        const fPath = range.focus.path;
        let anchorOffset = range.anchor.offset;
        let focusOffset = range.focus.offset;
        if (Array.isArray(aPath) && Array.isArray(fPath)) {
          let lo: number;
          let hi: number;
          if (pathEquals(aPath, path) && pathEquals(fPath, path)) {
            lo = Math.max(
              0,
              Math.min(anchorOffset, focusOffset, leaf.text.length)
            );
            hi = Math.max(
              0,
              Math.min(Math.max(anchorOffset, focusOffset), leaf.text.length)
            );
          } else {
            const aPt: Point = { offset: anchorOffset, path: aPath };
            const fPt: Point = { offset: focusOffset, path: fPath };
            const [startPt, endPt] =
              comparePoints(aPt, fPt) <= 0 ? [aPt, fPt] : [fPt, aPt];
            if (
              pathCompare(path, startPt.path) < 0 ||
              pathCompare(path, endPt.path) > 0
            ) {
              continue;
            }
            lo = pathEquals(path, startPt.path)
              ? Math.max(0, Math.min(startPt.offset, leaf.text.length))
              : 0;
            hi = pathEquals(path, endPt.path)
              ? Math.max(0, Math.min(endPt.offset, leaf.text.length))
              : leaf.text.length;
          }
          if (hi <= lo) continue;
          anchorOffset = lo;
          focusOffset = hi;
        }
        const itemAttrs =
          (rec.attributes as Record<string, unknown> | undefined) ??
          (rec.attrs as Record<string, unknown> | undefined);
        const mergedAttrs = mergeDecoratorAttrRecords(specAttrs, itemAttrs);
        const specClassName =
          typeof mergedAttrs?.className === 'string' &&
          mergedAttrs.className.trim().length > 0
            ? mergedAttrs.className.trim()
            : undefined;
        const recClassName =
          typeof rec.className === 'string' && rec.className.trim().length > 0
            ? rec.className.trim()
            : undefined;
        const className =
          specClassName && recClassName
            ? `${specClassName} ${recClassName}`
            : (recClassName ?? specClassName);

        let cleanAttrs: Record<string, string | undefined> | undefined;
        if (mergedAttrs) {
          for (const [k, v] of Object.entries(mergedAttrs)) {
            if (
              k === 'className' ||
              v === undefined ||
              v === null ||
              v === false
            ) {
              continue;
            }
            if (k === 'style' && typeof v === 'object') {
              const css = formatCssStyleObject(v as Record<string, unknown>);
              if (css) {
                cleanAttrs ??= {};
                cleanAttrs.style = css;
              }
            } else if (
              typeof v === 'string' ||
              typeof v === 'number' ||
              typeof v === 'boolean'
            ) {
              cleanAttrs ??= {};
              cleanAttrs[k] = v === true ? 'true' : String(v);
            }
          }
        }

        if (seenInEntry) {
          const dedupeKey =
            typeof rec.key === 'string'
              ? `k:${rec.key}:${anchorOffset}:${focusOffset}`
              : `r:${anchorOffset}:${focusOffset}:${className ?? ''}:${cleanAttrs ? JSON.stringify(cleanAttrs) : ''}`;
          if (seenInEntry.has(dedupeKey)) continue;
          seenInEntry.add(dedupeKey);
        }

        const rawAttributes =
          className && !(mergedAttrs && 'className' in mergedAttrs)
            ? { ...mergedAttrs, className }
            : mergedAttrs;

        out.push({
          anchorOffset,
          ...(cleanAttrs ? { attrs: cleanAttrs } : {}),
          ...(className ? { className } : {}),
          focusOffset,
          ...(typeof rec.key === 'string' ? { key: rec.key } : {}),
          ...(rawAttributes ? { rawAttributes } : {}),
        });
      }
    }
  }

  return out;
}

export function createPlateRuntimeDecorateTextLeaf(
  editor: Editor,
  root?: string
): NonNullable<DOMSpec['decorateTextLeaf']> | undefined {
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  if (runtimeDecorators.length === 0) return undefined;
  return (leaf: TextNode, path: Path) =>
    readMergedRuntimeLeafDecorations(editor, leaf, path, root);
}

export function createExternalRuntimeDecorationReader(
  editor: Editor,
  root?: string
): (leaf: TextNode, path: Path) => readonly ExternalTextDecoration[] {
  return (leaf, path) => {
    const spans = readMergedRuntimeLeafDecorations(editor, leaf, path, root);
    if (spans.length === 0) return [];
    const out: ExternalTextDecoration[] = [];
    for (const span of spans) {
      const start = Math.min(span.anchorOffset, span.focusOffset);
      const end = Math.max(span.anchorOffset, span.focusOffset);
      if (end <= start) continue;
      const raw = span.rawAttributes;
      if (raw && 'data-editor-view-selection' in raw) {
        continue;
      }
      out.push({
        ...(raw ? { attributes: raw } : {}),
        end,
        ...(span.key !== undefined ? { key: span.key } : {}),
        start,
      });
    }
    return out;
  };
}

export function syncInactiveSelectionDomAttrs(el: HTMLElement | null): void {
  if (!el) return;
  for (const span of el.querySelectorAll<HTMLElement>(
    '[data-inactive-selection]'
  )) {
    if (!span.hasAttribute('data-editor-inactive-selection')) {
      span.setAttribute('data-editor-inactive-selection', '');
    }
  }
}

export function adaptRuntimeBlockDecorator(
  decorate: unknown,
  pluginKey?: string
): StructuralDecorationSource | null {
  if (
    !decorate ||
    (typeof decorate !== 'object' && typeof decorate !== 'function')
  ) {
    return null;
  }
  const keyObj = decorate;
  const cacheKey = pluginKey ?? '';
  let byPlugin = RUNTIME_STRUCTURAL_DECO_ADAPTERS.get(keyObj);
  const cached = byPlugin?.get(cacheKey);
  if (cached) return cached;
  const dec = decorate as
    | ((
        node: Descendant,
        path: Path,
        ctx: Record<string, unknown> & { readonly editor: Editor }
      ) => readonly StructuralDecorationItem[] | void)
    | {
        readonly observe?: (
          ctx: Record<string, unknown> & {
            readonly editor: Editor;
            readonly refresh: (opts?: unknown) => void;
          }
        ) => (() => void) | void;
        readonly read?: (
          ctx: Record<string, unknown> & {
            readonly editor: Editor;
            readonly entry: readonly [Descendant, Path];
          }
        ) => readonly StructuralDecorationItem[] | void;
        readonly subscribe?: StructuralDecorationSource['subscribe'];
      };
  const hasRead = typeof dec === 'function' || typeof dec.read === 'function';
  if (!hasRead) return null;
  const adapted: StructuralDecorationSource = {
    ...(typeof dec === 'object' && typeof dec.observe === 'function'
      ? {
          observe: ({ editor, refresh }) =>
            dec.observe?.({
              ...buildRuntimeDecoratorPluginCtx(editor, pluginKey),
              editor,
              refresh,
            }),
        }
      : {}),
    read: ({ editor, entry }) => {
      if (entry[1].length !== 1) return undefined;
      const pluginCtx = buildRuntimeDecoratorPluginCtx(editor, pluginKey);
      const items =
        typeof dec === 'function'
          ? dec(entry[0], entry[1], { ...pluginCtx, editor })
          : dec.read?.({ ...pluginCtx, editor, entry });
      if (!Array.isArray(items) || items.length === 0) return undefined;
      const blockItems = items.filter(
        (item): item is StructuralDecorationItem =>
          Boolean(
            item &&
            typeof item === 'object' &&
            item.block === true &&
            (item.kind === 'replace' || item.kind === 'widget')
          )
      );
      return blockItems.length > 0 ? blockItems : undefined;
    },
    ...(typeof dec === 'object' && typeof dec.subscribe === 'function'
      ? { subscribe: dec.subscribe }
      : {}),
  };
  if (!byPlugin) {
    byPlugin = new Map();
    RUNTIME_STRUCTURAL_DECO_ADAPTERS.set(keyObj, byPlugin);
  }
  byPlugin.set(cacheKey, adapted);
  return adapted;
}

export function compileStructuralDecorations(
  editor: Editor,
  root: string | undefined,
  sources: readonly StructuralDecorationSource[],
  version: number
): CompiledStructuralDecorations {
  if (sources.length === 0) return EMPTY_STRUCTURAL_DECORATIONS;
  const children = editor.read.children(root);
  const beforeMap = new Map<number, CompiledBlockWidget[]>();
  const afterMap = new Map<number, CompiledBlockWidget[]>();
  const foldByBlockIndex = new Map<number, CompiledBlockFold>();
  const inlineWidgetsByBlock = new Map<
    number,
    Map<string, CompiledInlineWidget[]>
  >();
  const inlineReplacesByBlock = new Map<
    number,
    Map<string, CompiledInlineReplace[]>
  >();
  const atomicIntervals: CompiledInlineReplace[] = [];
  const decoratedBlockIndices = new Set<number>();
  const markSpansByLeafPath = new Map<string, CompiledMarkSpan[]>();
  const externalDecorationsByLeafPath = new Map<
    string,
    ExternalTextDecoration[]
  >();
  const pendingCrossLeafMarks: Array<{
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly end: Point;
    readonly key?: string;
    readonly rawAttributes?: Readonly<Record<string, unknown>>;
    readonly start: Point;
  }> = [];
  const visitedLeaves: Array<{
    readonly length: number;
    readonly path: Path;
    readonly pathKey: string;
  }> = [];

  let autoKey = 0;
  const nextAutoKey = (prefix: string) => {
    const id = autoKey;
    autoKey += 1;
    return `${prefix}-${id}`;
  };

  const addMarkSpan = (pathKey: string, span: CompiledMarkSpan) => {
    let list = markSpansByLeafPath.get(pathKey);
    if (!list) {
      list = [];
      markSpansByLeafPath.set(pathKey, list);
    }
    list.push(span);
  };

  const addExternalDecoration = (
    pathKey: string,
    deco: ExternalTextDecoration
  ) => {
    const raw = deco.attributes;
    if (raw && 'data-editor-view-selection' in raw) {
      return;
    }
    let list = externalDecorationsByLeafPath.get(pathKey);
    if (!list) {
      list = [];
      externalDecorationsByLeafPath.set(pathKey, list);
    }
    list.push(deco);
  };

  const extractMarkAttrs = (
    item: StructuralDecorationItem
  ): {
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
  } => {
    const rawAttrs = item.attributes;
    let className: string | undefined;
    let attrs: Record<string, string | undefined> | undefined;
    if (rawAttrs && typeof rawAttrs === 'object') {
      for (const [k, v] of Object.entries(rawAttrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className' && typeof v === 'string') {
          if (v.trim()) className = className ? `${className} ${v}` : v;
          continue;
        }
        if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          attrs ??= {};
          attrs[k] = v === true ? 'true' : String(v);
        }
      }
    }
    if (typeof item.className === 'string' && item.className.trim()) {
      className = className ? `${className} ${item.className}` : item.className;
    }
    return { attrs, className };
  };

  const addBlockWidget = (blockIndex: number, widget: CompiledBlockWidget) => {
    const map = widget.side < 0 ? beforeMap : afterMap;
    let list = map.get(blockIndex);
    if (!list) {
      list = [];
      map.set(blockIndex, list);
    }
    list.push(widget);
    decoratedBlockIndices.add(blockIndex);
  };

  const addInlineWidget = (blockIndex: number, w: CompiledInlineWidget) => {
    let byRel = inlineWidgetsByBlock.get(blockIndex);
    if (!byRel) {
      byRel = new Map();
      inlineWidgetsByBlock.set(blockIndex, byRel);
    }
    const relKey = w.path.slice(1).join(',');
    let list = byRel.get(relKey);
    if (!list) {
      list = [];
      byRel.set(relKey, list);
    }
    list.push(w);
    decoratedBlockIndices.add(blockIndex);
  };

  const addInlineReplace = (blockIndex: number, r: CompiledInlineReplace) => {
    let byRel = inlineReplacesByBlock.get(blockIndex);
    if (!byRel) {
      byRel = new Map();
      inlineReplacesByBlock.set(blockIndex, byRel);
    }
    const relKey = r.path.slice(1).join(',');
    let list = byRel.get(relKey);
    if (!list) {
      list = [];
      byRel.set(relKey, list);
    }
    list.push(r);
    atomicIntervals.push(r);
    decoratedBlockIndices.add(blockIndex);
  };

  const visit = (node: Descendant, path: Path) => {
    for (const source of sources) {
      if (typeof source.read !== 'function') continue;
      let items: readonly StructuralDecorationItem[] | void;
      try {
        items = source.read({ editor, entry: [node, path] });
      } catch {
        continue;
      }
      if (!Array.isArray(items) || items.length === 0) continue;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const { kind } = item;
        if (kind === 'widget' && item.block === true) {
          const atPath = Array.isArray(item.at) ? item.at : path;
          if (atPath.length !== 1 || typeof item.render !== 'function') {
            continue;
          }
          const blockIdx = atPath[0];
          if (blockIdx < 0 || blockIdx >= children.length) continue;
          addBlockWidget(blockIdx, {
            attributes: item.attributes,
            blockIndex: blockIdx,
            key: item.key ?? nextAutoKey('bw'),
            render: item.render,
            side: typeof item.side === 'number' ? item.side : 1,
          });
        } else if (kind === 'replace' && item.block === true) {
          const fromPath = Array.isArray(item.from)
            ? item.from
            : item.range?.anchor?.path;
          const toPath = Array.isArray(item.to)
            ? item.to
            : item.range?.focus?.path;
          if (!fromPath?.length || !toPath?.length) continue;
          const fromIndex = Math.max(0, Math.min(fromPath[0], toPath[0]));
          const toIndex = Math.min(
            children.length - 1,
            Math.max(fromPath[0], toPath[0])
          );
          if (fromIndex > toIndex) continue;
          const fold: CompiledBlockFold = {
            attributes: item.attributes,
            copyPolicy: item.copyPolicy === 'exclude' ? 'exclude' : 'model',
            fromIndex,
            key: item.key ?? nextAutoKey('fold'),
            render: item.render,
            toIndex,
          };
          for (let idx = fromIndex; idx <= toIndex; idx += 1) {
            if (!foldByBlockIndex.has(idx)) {
              foldByBlockIndex.set(idx, fold);
              decoratedBlockIndices.add(idx);
            }
          }
        } else if (kind === 'widget' && !item.block) {
          const atPt =
            item.at && !Array.isArray(item.at) && 'path' in item.at
              ? item.at
              : item.range?.anchor;
          if (
            !atPt ||
            !Array.isArray(atPt.path) ||
            atPt.path.length < 2 ||
            typeof atPt.offset !== 'number' ||
            typeof item.render !== 'function'
          ) {
            continue;
          }
          const blockIdx = atPt.path[0];
          if (blockIdx < 0 || blockIdx >= children.length) continue;
          addInlineWidget(blockIdx, {
            attributes: item.attributes,
            key: item.key ?? nextAutoKey('iw'),
            offset: atPt.offset,
            path: atPt.path,
            render: item.render,
            side: typeof item.side === 'number' ? item.side : 1,
          });
        } else if (kind === 'replace' && !item.block) {
          const { range } = item;
          if (!range?.anchor || !range?.focus) continue;
          const [start, end] =
            comparePoints(range.anchor, range.focus) <= 0
              ? [range.anchor, range.focus]
              : [range.focus, range.anchor];
          if (
            !pathEquals(start.path, end.path) ||
            start.path.length < 2 ||
            end.offset <= start.offset
          ) {
            continue;
          }
          const blockIdx = start.path[0];
          if (blockIdx < 0 || blockIdx >= children.length) continue;
          addInlineReplace(blockIdx, {
            attributes: item.attributes,
            endOffset: end.offset,
            key: item.key ?? nextAutoKey('ir'),
            path: start.path,
            render: item.render,
            startOffset: start.offset,
          });
        } else if (kind === undefined || kind === 'mark') {
          const range =
            item.range ??
            (item.anchor && item.focus
              ? { anchor: item.anchor, focus: item.focus }
              : undefined);
          if (!range?.anchor || !range?.focus) continue;
          const [start, end] =
            comparePoints(range.anchor, range.focus) <= 0
              ? [range.anchor, range.focus]
              : [range.focus, range.anchor];
          if (!Array.isArray(start.path) || !Array.isArray(end.path)) continue;
          const { attrs, className } = extractMarkAttrs(item);
          const hasRawAttrs = Boolean(
            item.attributes &&
            typeof item.attributes === 'object' &&
            Object.keys(item.attributes).length > 0
          );
          if (!attrs && !className && !hasRawAttrs) continue;
          if (pathEquals(start.path, end.path)) {
            if (end.offset > start.offset) {
              const leafKey = start.path.join(',');
              if (attrs || className) {
                addMarkSpan(leafKey, {
                  anchorOffset: start.offset,
                  ...(attrs ? { attrs } : {}),
                  ...(className ? { className } : {}),
                  focusOffset: end.offset,
                });
              }
              const externalAttrs =
                item.className &&
                !(
                  item.attributes &&
                  typeof item.attributes === 'object' &&
                  'className' in item.attributes
                )
                  ? { ...item.attributes, className: item.className }
                  : item.attributes;
              addExternalDecoration(leafKey, {
                ...(externalAttrs ? { attributes: externalAttrs } : {}),
                end: end.offset,
                ...(item.key !== undefined ? { key: item.key } : {}),
                start: start.offset,
              });
            }
          } else {
            pendingCrossLeafMarks.push({
              attrs,
              className,
              end,
              key: item.key,
              rawAttributes: item.attributes,
              start,
            });
          }
        }
      }
    }
    if (isTextNode(node)) {
      visitedLeaves.push({
        length: node.text.length,
        path,
        pathKey: path.join(','),
      });
    } else if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        visit(node.children[i], [...path, i]);
      }
    }
  };

  for (let i = 0; i < children.length; i += 1) {
    visit(children[i], [i]);
  }

  for (const mark of pendingCrossLeafMarks) {
    for (const leaf of visitedLeaves) {
      if (
        pathCompare(leaf.path, mark.start.path) < 0 ||
        pathCompare(leaf.path, mark.end.path) > 0
      ) {
        continue;
      }
      const aOff = pathEquals(leaf.path, mark.start.path)
        ? mark.start.offset
        : 0;
      const fOff = pathEquals(leaf.path, mark.end.path)
        ? mark.end.offset
        : leaf.length;
      if (fOff > aOff) {
        if (mark.attrs || mark.className) {
          addMarkSpan(leaf.pathKey, {
            anchorOffset: aOff,
            ...(mark.attrs ? { attrs: mark.attrs } : {}),
            ...(mark.className ? { className: mark.className } : {}),
            focusOffset: fOff,
          });
        }
        const externalMarkAttrs =
          mark.className &&
          !(
            mark.rawAttributes &&
            typeof mark.rawAttributes === 'object' &&
            'className' in mark.rawAttributes
          )
            ? { ...mark.rawAttributes, className: mark.className }
            : mark.rawAttributes;
        addExternalDecoration(leaf.pathKey, {
          ...(externalMarkAttrs ? { attributes: externalMarkAttrs } : {}),
          end: fOff,
          ...(mark.key !== undefined ? { key: mark.key } : {}),
          start: aOff,
        });
      }
    }
  }

  if (
    decoratedBlockIndices.size === 0 &&
    markSpansByLeafPath.size === 0 &&
    externalDecorationsByLeafPath.size === 0
  ) {
    return EMPTY_STRUCTURAL_DECORATIONS;
  }

  let markSignature = '';
  if (markSpansByLeafPath.size > 0) {
    const parts: string[] = [];
    for (const [leafKey, spans] of markSpansByLeafPath) {
      for (const s of spans) {
        const attrSig = s.attrs
          ? Object.entries(s.attrs)
              .map(([k, v]) => `${k}=${v ?? ''}`)
              .join(',')
          : '';
        parts.push(
          `${leafKey}:${s.anchorOffset}-${s.focusOffset}:${s.className ?? ''}:${attrSig}`
        );
      }
    }
    markSignature = parts.join('|');
  }

  const blockBundles = new Map<number, BlockDecorationBundle>();
  for (const blockIndex of decoratedBlockIndices) {
    const beforeWidgets = (beforeMap.get(blockIndex) ?? []).sort(
      (a, b) => a.side - b.side
    );
    const afterWidgets = (afterMap.get(blockIndex) ?? []).sort(
      (a, b) => a.side - b.side
    );
    const fold = foldByBlockIndex.get(blockIndex) ?? null;
    const wMap = inlineWidgetsByBlock.get(blockIndex);
    const rMap = inlineReplacesByBlock.get(blockIndex);
    const inlineByRelPath = new Map<
      string,
      {
        readonly replaces: readonly CompiledInlineReplace[];
        readonly widgets: readonly CompiledInlineWidget[];
      }
    >();
    const allRelKeys = new Set<string>([
      ...(wMap ? wMap.keys() : []),
      ...(rMap ? rMap.keys() : []),
    ]);
    for (const relKey of allRelKeys) {
      const sortedReplaces = [...(rMap?.get(relKey) ?? [])].sort(
        (a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset
      );
      const nonOverlapping: CompiledInlineReplace[] = [];
      let cursor = -1;
      for (const rep of sortedReplaces) {
        if (rep.startOffset >= cursor) {
          nonOverlapping.push(rep);
          cursor = rep.endOffset;
        }
      }
      const sortedWidgets = [...(wMap?.get(relKey) ?? [])].sort(
        (a, b) => a.offset - b.offset || a.side - b.side
      );
      inlineByRelPath.set(relKey, {
        replaces: nonOverlapping,
        widgets: sortedWidgets,
      });
    }
    blockBundles.set(blockIndex, {
      afterWidgets,
      beforeWidgets,
      fold,
      hasInline: inlineByRelPath.size > 0,
      inlineByRelPath,
      version,
    });
  }

  return {
    atomicIntervals,
    blockBundles,
    decoratedBlockIndices,
    externalDecorationsByLeafPath,
    foldByBlockIndex,
    hasAny: decoratedBlockIndices.size > 0,
    markSignature,
    markSpansByLeafPath,
    version,
  };
}

function renderDecoratedLeafPieces(
  text: string,
  relPathStr: string,
  replaces: readonly CompiledInlineReplace[],
  widgets: readonly CompiledInlineWidget[]
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const emitWidgetsAt = (pos: number, sideFilter: 'after' | 'before') => {
    for (const w of widgets) {
      if (w.offset !== pos) continue;
      if (sideFilter === 'before' ? w.side < 0 : w.side >= 0) {
        out.push(
          createElement(
            'span',
            {
              contentEditable: false,
              'data-editor-decoration-key': w.key,
              'data-editor-decoration-offset': w.offset,
              'data-editor-decoration-side': w.side,
              'data-editor-decoration-widget': 'true',
              'data-editor-leaf-rel-path': relPathStr,
              'data-foreign-surface': 'foreign-widget',
              key: `iw-${w.key}`,
              suppressContentEditableWarning: true,
            },
            w.render()
          )
        );
      }
    }
  };

  if (text.length === 0) {
    emitWidgetsAt(0, 'before');
    out.push(
      createElement(
        'span',
        {
          'data-editor-leaf-rel-path': relPathStr,
          'data-editor-leaf-slice': '0:0',
          key: `sl-${relPathStr}-0`,
        },
        createElement('br', { 'data-editor-br': 'true' })
      )
    );
    emitWidgetsAt(0, 'after');
    return out;
  }

  let pos = 0;
  let repIdx = 0;
  while (pos < text.length) {
    emitWidgetsAt(pos, 'before');
    const rep =
      repIdx < replaces.length && replaces[repIdx].startOffset === pos
        ? replaces[repIdx]
        : null;
    if (rep) {
      repIdx += 1;
      out.push(
        createElement(
          'span',
          {
            contentEditable: false,
            'data-editor-decoration-key': rep.key,
            'data-editor-decoration-replace': 'true',
            'data-editor-leaf-rel-path': relPathStr,
            'data-editor-replace-end': rep.endOffset,
            'data-editor-replace-start': rep.startOffset,
            'data-foreign-surface': 'foreign-widget',
            key: `ir-${rep.key}`,
            suppressContentEditableWarning: true,
          },
          rep.render ? rep.render() : null
        )
      );
      pos = Math.min(text.length, rep.endOffset);
      if (pos < text.length) emitWidgetsAt(pos, 'after');
      continue;
    }

    let nextBoundary = text.length;
    if (repIdx < replaces.length && replaces[repIdx].startOffset > pos) {
      nextBoundary = Math.min(nextBoundary, replaces[repIdx].startOffset);
    }
    for (const w of widgets) {
      if (w.offset > pos && w.offset < nextBoundary) {
        nextBoundary = w.offset;
      }
    }
    if (nextBoundary > pos) {
      out.push(
        createElement(
          'span',
          {
            'data-editor-leaf-rel-path': relPathStr,
            'data-editor-leaf-slice': `${pos}:${nextBoundary}`,
            key: `sl-${relPathStr}-${pos}-${nextBoundary}`,
          },
          text.slice(pos, nextBoundary)
        )
      );
      pos = nextBoundary;
      if (pos < text.length) emitWidgetsAt(pos, 'after');
    } else {
      break;
    }
  }
  emitWidgetsAt(text.length, 'before');
  emitWidgetsAt(text.length, 'after');
  return out;
}

function renderBlockWidgetEl(w: CompiledBlockWidget): React.ReactElement {
  return createElement(
    'div',
    {
      ...w.attributes,
      contentEditable: false,
      'data-editor-decoration-block': 'true',
      'data-editor-decoration-key': w.key,
      'data-editor-decoration-side': w.side,
      'data-editor-decoration-widget': 'true',
      'data-foreign-surface': 'foreign-widget',
      key: `bw-${w.key}`,
      suppressContentEditableWarning: true,
    },
    w.render()
  );
}

export function DecoratedBlockPortal({
  blockDeco,
  blockIndex,
  editor,
  hole,
  readOnly,
  redrawGen: _redrawGen,
  WidgetComponent,
}: {
  readonly blockDeco: BlockDecorationBundle;
  readonly blockIndex: number;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly readOnly: boolean;
  readonly redrawGen?: number;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}): React.ReactNode {
  const { fold, hasInline } = blockDeco;
  const { contentDOM } = hole;
  const hostEl = hole.container.parentElement;
  const isFoldContinuation = Boolean(fold && blockIndex > fold.fromIndex);
  const detachContent = Boolean(fold || hasInline);

  useLayoutEffect(() => {
    if (!detachContent) return undefined;
    const isDetachableContent = Boolean(
      contentDOM &&
      contentDOM.getAttribute('data-editor-decorated-content') !== 'true'
    );
    const prevParent = isDetachableContent
      ? (contentDOM?.parentNode ?? null)
      : null;
    const prevNext = isDetachableContent
      ? (contentDOM?.nextSibling ?? null)
      : null;
    if (isDetachableContent && contentDOM && prevParent) {
      contentDOM.remove();
    }
    let prevDisplay = '';
    if (hostEl) {
      if (fold) {
        hostEl.setAttribute('data-editor-void', 'true');
        hostEl.setAttribute('contenteditable', 'false');
        if (isFoldContinuation) {
          prevDisplay = hostEl.style.display;
          setElementDisplay(hostEl, 'none');
        }
      } else if (hasInline) {
        hostEl.setAttribute('data-editor-decorated-block', 'true');
      }
    }
    return () => {
      if (hostEl) {
        if (fold) {
          hostEl.removeAttribute('data-editor-void');
          hostEl.removeAttribute('contenteditable');
          if (isFoldContinuation) {
            setElementDisplay(hostEl, prevDisplay);
          }
        } else if (hasInline) {
          hostEl.removeAttribute('data-editor-decorated-block');
        }
      }
      if (contentDOM && prevParent && !contentDOM.parentNode) {
        if (prevNext && prevNext.parentNode === prevParent) {
          prevNext.before(contentDOM);
        } else {
          prevParent.appendChild(contentDOM);
        }
      }
    };
  }, [contentDOM, detachContent, fold, hasInline, hostEl, isFoldContinuation]);

  if (fold) {
    if (isFoldContinuation) return null;
    return createElement(
      Fragment,
      null,
      ...blockDeco.beforeWidgets.map(renderBlockWidgetEl),
      createElement(
        'div',
        {
          ...fold.attributes,
          contentEditable: false,
          'data-editor-decoration-block': 'true',
          'data-editor-decoration-key': fold.key,
          'data-editor-decoration-replace': 'true',
          'data-foreign-surface': 'foreign-widget',
          key: `fold-${fold.key}`,
          suppressContentEditableWarning: true,
        },
        fold.render ? fold.render() : null
      ),
      ...blockDeco.afterWidgets.map(renderBlockWidgetEl)
    );
  }

  if (hasInline) {
    const inlineChildren: React.ReactNode[] = [];
    const renderDescendant = (child: Descendant, relPath: Path) => {
      const relKey = relPath.join(',');
      if (isTextNode(child)) {
        const entry = blockDeco.inlineByRelPath.get(relKey);
        inlineChildren.push(
          ...renderDecoratedLeafPieces(
            child.text,
            relKey,
            entry?.replaces ?? [],
            entry?.widgets ?? []
          )
        );
      } else if (isElementNode(child)) {
        for (let j = 0; j < child.children.length; j += 1) {
          renderDescendant(child.children[j], [...relPath, j]);
        }
      }
    };
    for (let i = 0; i < hole.node.children.length; i += 1) {
      renderDescendant(hole.node.children[i], [i]);
    }
    return createElement(
      Fragment,
      null,
      ...blockDeco.beforeWidgets.map(renderBlockWidgetEl),
      createElement(
        'div',
        {
          className:
            hole.node.type === 'paragraph' ? 'editor-paragraph' : undefined,
          contentEditable: readOnly ? 'false' : undefined,
          'data-editor-decorated-content': 'true',
          'data-widget-content': 'true',
          suppressContentEditableWarning: true,
        },
        ...inlineChildren
      ),
      ...blockDeco.afterWidgets.map(renderBlockWidgetEl)
    );
  }

  return createElement(
    Fragment,
    null,
    ...blockDeco.beforeWidgets.map(renderBlockWidgetEl),
    createElement(WidgetComponent, {
      contentDOM: hole.contentDOM,
      editor,
      node: hole.node,
      nodeKey: hole.key,
    }),
    ...blockDeco.afterWidgets.map(renderBlockWidgetEl)
  );
}

export function getInactiveSelectionCoordinator(
  doc: Document
): InactiveSelectionCoordinator {
  const existing = DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.get(doc);
  if (existing) return existing;

  let activeStore: InactiveSelectionStore | null = null;
  let pendingStore: InactiveSelectionStore | null = null;
  let lastStore: InactiveSelectionStore | null = null;
  let pendingFocusOutVersion = 0;
  let pressingMarkedControl = false;
  let pressingEditable: Element | null = null;
  let deferredEditableClearTimer: ReturnType<typeof setTimeout> | null = null;
  let registrations = 0;

  const isTransientBlurTarget = (target: EventTarget | null) =>
    target === null || target === doc.body || target === doc.documentElement;
  const cancelPendingFocusOut = () => {
    pendingFocusOutVersion += 1;
  };
  const cancelDeferredEditableClear = () => {
    if (deferredEditableClearTimer !== null) {
      clearTimeout(deferredEditableClearTimer);
      deferredEditableClearTimer = null;
    }
    pressingEditable = null;
  };
  const keepsAfterBlur = (relatedTarget: EventTarget | null) =>
    keepsSelectionVisibleTarget(relatedTarget) ||
    (isTransientBlurTarget(relatedTarget) && pressingMarkedControl);
  const clear = () => {
    cancelPendingFocusOut();
    const store = activeStore;
    activeStore = null;
    pendingStore = null;
    lastStore = null;
    store?.setVisible(false);
  };
  const flushDeferredEditableClear = () => {
    const wasPressing = pressingEditable !== null;
    cancelDeferredEditableClear();
    if (wasPressing && !pressingMarkedControl) {
      clear();
    }
  };
  const activate = (store: InactiveSelectionStore) => {
    cancelPendingFocusOut();
    const prev = activeStore;
    activeStore = store;
    pendingStore = null;
    lastStore = store;
    if (prev !== store) prev?.setVisible(false);
    store.setVisible(true);
  };
  const defer = (store: InactiveSelectionStore) => {
    cancelPendingFocusOut();
    const prev = activeStore;
    activeStore = null;
    pendingStore = store;
    lastStore = store;
    prev?.setVisible(false);
    if (prev !== store) store.setVisible(false);
  };
  const onFocusIn = (event: FocusEvent) => {
    const path = event.composedPath();
    if (!path.some(keepsSelectionVisibleTarget)) {
      if (pressingEditable && path.includes(pressingEditable)) {
        return;
      }
      cancelDeferredEditableClear();
      if (
        pressingMarkedControl ||
        event.target === doc.body ||
        event.target === doc.documentElement
      ) {
        const store = activeStore ?? pendingStore;
        if (store) {
          defer(store);
          return;
        }
      }
      clear();
      return;
    }
    if (pendingStore) activate(pendingStore);
    else if (activeStore) activate(activeStore);
    else if (lastStore?.hasSelection()) activate(lastStore);
    else cancelPendingFocusOut();
  };
  const onFocusOut = (event: FocusEvent) => {
    if (keepsAfterBlur(event.relatedTarget)) return;
    if (pressingEditable) return;
    const store = activeStore;
    if (!store) return;
    if (!isTransientBlurTarget(event.relatedTarget)) {
      defer(store);
      return;
    }
    const targetEl = event.target instanceof HTMLElement ? event.target : null;
    const targetHidden = Boolean(
      targetEl &&
      (!targetEl.isConnected ||
        doc.defaultView?.getComputedStyle?.(targetEl)?.visibility === 'hidden')
    );
    pendingFocusOutVersion += 1;
    const version = pendingFocusOutVersion;
    const checkActive = (allowFrameRetry: boolean) => {
      if (pendingFocusOutVersion !== version) return;
      const active = doc.activeElement;
      if (keepsSelectionVisibleTarget(active)) return;
      if (allowFrameRetry && isTransientBlurTarget(active)) {
        const win = doc.defaultView;
        if (win && typeof win.requestAnimationFrame === 'function') {
          win.requestAnimationFrame(() => checkActive(false));
        } else {
          setTimeout(() => checkActive(false), 0);
        }
        return;
      }
      if (activeStore === store) defer(store);
    };
    queueMicrotask(() => checkActive(!targetHidden));
  };
  const onPointerDown = (event: PointerEvent) => {
    pressingMarkedControl = false;
    if (!event.isPrimary || event.button !== 0) return;
    const path = event.composedPath();
    if (path.some(keepsSelectionVisibleTarget)) {
      pressingMarkedControl = true;
      return;
    }
    const editable = path.find(
      (target): target is Element =>
        target instanceof Node &&
        target.nodeType === 1 &&
        (target as Element).hasAttribute('contenteditable')
    );
    if (
      editable?.getAttribute('contenteditable') === 'false' &&
      !editable.hasAttribute('data-editor')
    ) {
      return;
    }
    if (editable && editable.getAttribute('contenteditable') !== 'false') {
      cancelDeferredEditableClear();
      pressingEditable = editable;
      deferredEditableClearTimer = setTimeout(flushDeferredEditableClear, 0);
      return;
    }
    cancelDeferredEditableClear();
    clear();
  };
  const onPointerEnd = () => {
    pressingMarkedControl = false;
    if (pressingEditable) {
      flushDeferredEditableClear();
    }
  };
  const onWindowBlur = () => {
    cancelDeferredEditableClear();
    clear();
  };

  const coordinator: InactiveSelectionCoordinator = {
    register(store) {
      if (registrations === 0) {
        doc.addEventListener('pointerdown', onPointerDown, true);
        doc.addEventListener('pointerup', onPointerEnd, true);
        doc.addEventListener('pointercancel', onPointerEnd, true);
        doc.addEventListener('focusin', onFocusIn, true);
        doc.addEventListener('focusout', onFocusOut, true);
        doc.defaultView?.addEventListener('blur', onWindowBlur);
      }
      registrations += 1;
      let registered = true;
      return () => {
        if (!registered) return;
        registered = false;
        registrations -= 1;
        if (lastStore === store) lastStore = null;
        if (activeStore === store || pendingStore === store) clear();
        if (registrations === 0) {
          cancelDeferredEditableClear();
          doc.removeEventListener('pointerdown', onPointerDown, true);
          doc.removeEventListener('pointerup', onPointerEnd, true);
          doc.removeEventListener('pointercancel', onPointerEnd, true);
          doc.removeEventListener('focusin', onFocusIn, true);
          doc.removeEventListener('focusout', onFocusOut, true);
          doc.defaultView?.removeEventListener('blur', onWindowBlur);
          DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.delete(doc);
        }
      };
    },
    resolveBlur(store, relatedTarget) {
      if (keepsAfterBlur(relatedTarget)) {
        if (activeStore && activeStore !== store) return;
        activate(store);
        return;
      }
      if (pressingEditable) return;
      defer(store);
    },
    setVisible(store, visible) {
      if (!visible) {
        if (pressingEditable) {
          return;
        }
        if (pressingMarkedControl) {
          if (activeStore === store) {
            defer(store);
          }
          return;
        }
        if (activeStore === store) {
          cancelPendingFocusOut();
          activeStore = null;
        }
        if (pendingStore === store) pendingStore = null;
        store.setVisible(false);
        return;
      }
      activate(store);
    },
  };
  DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.set(doc, coordinator);
  return coordinator;
}

interface OverlayBoxRect {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
}

const PV_CLIPPING_OVERFLOW_RE = /^(auto|clip|hidden|overlay|scroll)$/;
const PV_POSITIONED_RE = /^(absolute|fixed|relative|sticky)$/;
const PV_CONTAIN_RE = /\b(content|layout|paint|strict)\b/;
const PV_WILL_CHANGE_RE = /\b(filter|perspective|transform)\b/;

function computeEditableOverlayClipRect(
  editable: HTMLElement
): OverlayBoxRect | null {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') return null;

  const isCssSet = (v: string | undefined) => Boolean(v && v !== 'none');
  const isContaining = (s: CSSStyleDeclaration) =>
    isCssSet(s.transform) ||
    isCssSet(s.perspective) ||
    isCssSet(s.filter) ||
    isCssSet(s.getPropertyValue('backdrop-filter')) ||
    PV_CONTAIN_RE.test(s.contain ?? '') ||
    PV_WILL_CHANGE_RE.test(s.willChange ?? '');
  const clipsAxes = (s: CSSStyleDeclaration) => {
    const ok = s.display !== 'contents' && s.display !== 'inline';
    return {
      x: ok && PV_CLIPPING_OVERFLOW_RE.test(s.overflowX || s.overflow || ''),
      y: ok && PV_CLIPPING_OVERFLOW_RE.test(s.overflowY || s.overflow || ''),
    };
  };

  const ownStyle = win.getComputedStyle(editable);
  if (ownStyle.display === 'none') return null;
  let { position } = ownStyle;
  const boxes: Array<{
    readonly el: Element;
    readonly x: boolean;
    readonly y: boolean;
  }> = [];
  const ownAxes = clipsAxes(ownStyle);
  if (ownAxes.x || ownAxes.y) boxes.push({ el: editable, ...ownAxes });

  let parent = getFlatTreeParentForClip(editable);
  while (parent && parent !== doc.body && parent !== doc.documentElement) {
    const next = getFlatTreeParentForClip(parent);
    const style = win.getComputedStyle(parent);
    if (style.display === 'none') return null;
    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' && !PV_POSITIONED_RE.test(style.position))) &&
      !isContaining(style);
    if (!escapes) {
      const axes = clipsAxes(style);
      if (axes.x || axes.y) boxes.push({ el: parent, ...axes });
      ({ position } = style);
    }
    parent = next;
  }

  const docEl = doc.documentElement;
  let left = 0;
  let top = 0;
  let right = docEl.clientWidth || win.innerWidth;
  let bottom = docEl.clientHeight || win.innerHeight;
  for (const box of boxes) {
    const clip = box.el.getBoundingClientRect();
    const htmlEl = box.el as HTMLElement;
    const scaleX = htmlEl.offsetWidth ? clip.width / htmlEl.offsetWidth : 1;
    const scaleY = htmlEl.offsetHeight ? clip.height / htmlEl.offsetHeight : 1;
    if (box.x) {
      const clipLeft = clip.left + box.el.clientLeft * scaleX;
      left = Math.max(left, clipLeft);
      right = Math.min(right, clipLeft + box.el.clientWidth * scaleX);
    }
    if (box.y) {
      const clipTop = clip.top + box.el.clientTop * scaleY;
      top = Math.max(top, clipTop);
      bottom = Math.min(bottom, clipTop + box.el.clientHeight * scaleY);
    }
  }
  if (right <= left || bottom <= top) return null;
  return {
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
  };
}

function isRectVisibleInClip(
  rect: OverlayBoxRect,
  clip: OverlayBoxRect
): boolean {
  if (clip.bottom <= clip.top || clip.right <= clip.left) return false;
  const outY =
    rect.top === rect.bottom
      ? rect.top < clip.top || rect.top > clip.bottom
      : rect.bottom <= clip.top || rect.top >= clip.bottom;
  const outX =
    rect.left === rect.right
      ? rect.left < clip.left || rect.left > clip.right
      : rect.right <= clip.left || rect.left >= clip.right;
  return !outY && !outX;
}

function clipOverlayPath(
  origin: { readonly left: number; readonly top: number },
  area: OverlayBoxRect
): string {
  return `inset(${area.top - origin.top}px calc(100% - ${area.right - origin.left}px) calc(100% - ${area.bottom - origin.top}px) ${area.left - origin.left}px)`;
}

export function InactiveSelectionOverlay({
  editable,
  editor,
  root,
}: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly root: string | undefined;
}): React.ReactElement | null {
  const portalHost = useMemo(() => {
    const host = editable.ownerDocument.createElement('span');
    host.setAttribute('aria-hidden', 'true');
    host.setAttribute('contenteditable', 'false');
    host.setAttribute('data-editor-inactive-selection-host', 'true');
    host.setAttribute('data-editor-root-chrome-ignore', 'true');
    host.style.display = 'contents';
    return host;
  }, [editable]);
  const [state, setState] = useState<{
    readonly clipRect: OverlayBoxRect;
    readonly collapsed: boolean;
    readonly rects: readonly OverlayBoxRect[];
  } | null>(null);

  useLayoutEffect(() => {
    editable.appendChild(portalHost);
    return () => {
      portalHost.remove();
    };
  }, [editable, portalHost]);

  useLayoutEffect(() => {
    const normRoot = root === 'main' ? undefined : root;
    const measure = () => {
      if (!editable.isConnected) {
        setState(null);
        return;
      }
      const sel = editor.read.selection();
      if (!sel || sel.kind !== 'text') {
        setState(null);
        return;
      }
      const selRoot = sel.root === 'main' ? undefined : sel.root;
      if (selRoot !== normRoot) {
        setState(null);
        return;
      }
      const clipRect = computeEditableOverlayClipRect(editable);
      if (!clipRect) {
        setState(null);
        return;
      }
      const handle = MOUNTED_HANDLE_BY_EDITABLE.get(editable);
      const slotView = {
        getBlockElement: (idx: number) =>
          handle
            ? handle.getBlockElement(idx)
            : ((editable.children[idx] as HTMLElement | undefined) ?? null),
      } as unknown as MountedBlockSlotView;
      const getBlock = (idx: number) => editor.read.blockAt(idx, normRoot);
      const cmp = comparePoints(sel.anchor, sel.focus);
      const collapsed = cmp === 0;
      const startPt = cmp <= 0 ? sel.anchor : sel.focus;
      const endPt = cmp <= 0 ? sel.focus : sel.anchor;
      const aDom = toDOMPoint(slotView, startPt, null, getBlock);
      const fDom = collapsed
        ? aDom
        : toDOMPoint(slotView, endPt, null, getBlock);
      if (
        !aDom ||
        !fDom ||
        !aDom[0].isConnected ||
        !fDom[0].isConnected ||
        !editable.contains(aDom[0]) ||
        !editable.contains(fDom[0])
      ) {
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
      const rawRects: OverlayBoxRect[] = [];
      if (collapsed) {
        const raw =
          Array.from(range.getClientRects()).find(
            (r) => r.height > 0 || r.width > 0
          ) ?? range.getBoundingClientRect();
        if (raw && (raw.height > 0 || raw.width > 0)) {
          const box: OverlayBoxRect = {
            bottom: raw.bottom,
            height: raw.height,
            left: raw.left,
            right: raw.right,
            top: raw.top,
            width: raw.width,
          };
          if (isRectVisibleInClip(box, clipRect)) {
            rawRects.push(box);
          }
        } else {
          const hostEl =
            aDom[0].nodeType === 1
              ? (aDom[0] as HTMLElement)
              : aDom[0].parentElement;
          const hostRect = hostEl?.getBoundingClientRect();
          if (hostRect && hostRect.height > 0) {
            const box: OverlayBoxRect = {
              bottom: hostRect.bottom,
              height: hostRect.height,
              left: hostRect.left,
              right: hostRect.left,
              top: hostRect.top,
              width: 0,
            };
            if (isRectVisibleInClip(box, clipRect)) {
              rawRects.push(box);
            }
          }
        }
      } else {
        const list = Array.from(range.getClientRects()).filter(
          (r) => r.width > 0 && r.height > 0
        );
        const source =
          list.length > 0
            ? list
            : (() => {
                const br = range.getBoundingClientRect();
                return br.width > 0 && br.height > 0 ? [br] : [];
              })();
        for (const r of source) {
          const box: OverlayBoxRect = {
            bottom: r.bottom,
            height: r.height,
            left: r.left,
            right: r.right,
            top: r.top,
            width: r.width,
          };
          if (isRectVisibleInClip(box, clipRect)) {
            rawRects.push(box);
          }
        }
      }
      setState(
        rawRects.length > 0 ? { clipRect, collapsed, rects: rawRects } : null
      );
    };

    measure();
    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    const unsub = editor.subscribe(() => measure());
    const onScrollOrResize = () => measure();
    doc.addEventListener('scroll', onScrollOrResize, {
      capture: true,
      passive: true,
    });
    win?.addEventListener('resize', onScrollOrResize, { passive: true });
    let ro: ResizeObserver | null = null;
    if (win && typeof win.ResizeObserver === 'function') {
      ro = new win.ResizeObserver(onScrollOrResize);
      let anc: Element | null = editable;
      while (anc) {
        ro.observe(anc);
        if (anc === doc.documentElement) break;
        anc = getFlatTreeParentForClip(anc);
      }
    }
    return () => {
      unsub();
      doc.removeEventListener('scroll', onScrollOrResize, true);
      win?.removeEventListener('resize', onScrollOrResize);
      ro?.disconnect();
    };
  }, [editable, editor, root]);

  if (!portalHost || !state || state.rects.length === 0) return null;

  if (!state.collapsed) {
    // Expanded inactive selections are rendered as text leaf decorations so
    // `[data-editor-inactive-selection]` carries the exact selected text.
    return null;
  }

  const rect = state.rects[0];
  return createPortal(
    React.createElement('span', {
      'aria-hidden': 'true',
      contentEditable: false,
      'data-editor-inactive-selection-caret': '',
      'data-editor-root-chrome-ignore': 'true',
      style: {
        clipPath: clipOverlayPath(rect, state.clipRect),
        height: Math.max(rect.height, 1),
        left: rect.left,
        pointerEvents: 'none',
        position: 'fixed',
        top: rect.top,
      },
    }),
    portalHost,
    'inactive-selection-caret'
  );
}

export function defaultRenderPlaceholder({
  attributes,
  children,
}: {
  readonly attributes?: Record<string, unknown>;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const baseStyle =
    attributes &&
    typeof attributes.style === 'object' &&
    attributes.style !== null
      ? (attributes.style as React.CSSProperties)
      : undefined;
  return React.createElement(
    'span',
    {
      ...attributes,
      style: {
        ...baseStyle,
        opacity: 0.333,
      },
    },
    children
  );
}

export function PlaceholderPortalWrapper({
  children,
  disableDefaultStyles,
  placeholder,
  renderPlaceholder,
  showPlaceholder,
}: {
  readonly children?: React.ReactNode;
  readonly disableDefaultStyles?: boolean;
  readonly placeholder?: string;
  readonly renderPlaceholder: (props: any) => React.ReactNode;
  readonly showPlaceholder: boolean;
}) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const unobserveRef = useRef<(() => void) | null>(null);
  const measuredElRef = useRef<HTMLElement | null>(null);

  const detachObserver = useCallback(() => {
    unobserveRef.current?.();
    unobserveRef.current = null;
    measuredElRef.current = null;
    containerRef.current?.style.removeProperty('min-height');
  }, []);

  const attachMeasure = useCallback(
    (placeholderEl: HTMLElement | null) => {
      detachObserver();
      if (!placeholderEl || disableDefaultStyles) return;
      const container = containerRef.current;
      if (!container) return;
      measuredElRef.current = placeholderEl;
      const measure = () => {
        const nextHeight = placeholderEl.getBoundingClientRect().height;
        if (nextHeight > 0) {
          container.style.minHeight = `${nextHeight}px`;
        } else {
          container.style.removeProperty('min-height');
        }
      };
      measure();
      unobserveRef.current = observeElementResize(placeholderEl, measure);
    },
    [detachObserver, disableDefaultStyles]
  );

  useLayoutEffect(() => {
    if (!showPlaceholder) {
      detachObserver();
      return undefined;
    }
    if (!measuredElRef.current && anchorRef.current) {
      const found = anchorRef.current.querySelector<HTMLElement>(
        '[data-editor-placeholder="true"]'
      );
      if (found) attachMeasure(found);
    }
    return detachObserver;
  }, [attachMeasure, detachObserver, placeholder, showPlaceholder]);

  return (
    <span
      ref={containerRef}
      style={PLACEHOLDER_CONTAINER_STYLE}
      data-editor-placeholder-container={showPlaceholder ? 'true' : undefined}
    >
      <span
        ref={anchorRef}
        style={PLACEHOLDER_ANCHOR_STYLE}
        data-editor-placeholder-anchor={showPlaceholder ? 'true' : undefined}
      >
        {children}
        {showPlaceholder && placeholder ? (
          <span
            style={{
              display: 'contents',
              pointerEvents: 'none',
              userSelect: 'none',
            }}
            contentEditable={false}
            data-foreign-surface="placeholder"
            suppressContentEditableWarning
          >
            {/* oxlint-disable-next-line react/refs -- renderPlaceholder attaches the ref callback to its returned element and never invokes it during render */}
            {renderPlaceholder({
              attributes: {
                'aria-hidden': true as const,
                contentEditable: false as const,
                'data-editor-placeholder': true as const,
                ref: attachMeasure,
                style: PLACEHOLDER_STYLE,
                suppressContentEditableWarning: true,
              },
              children: placeholder,
            })}
          </span>
        ) : null}
      </span>
    </span>
  );
}

export function NativeBlockPlaceholderPortal({
  disableDefaultStyles,
  editable,
  placeholder,
  renderPlaceholder,
}: {
  readonly disableDefaultStyles?: boolean;
  readonly editable: HTMLElement;
  readonly placeholder: string;
  readonly renderPlaceholder: (props: any) => React.ReactNode;
}) {
  const portalHost = useMemo(
    () => createNativePlaceholderHostElement(editable),
    [editable]
  );
  const blockElRef = useRef<HTMLElement | null>(null);
  const unobserveRef = useRef<(() => void) | null>(null);
  const prevMinHeightRef = useRef<string>('');

  const detachObserver = useCallback(() => {
    unobserveRef.current?.();
    unobserveRef.current = null;
    const blockEl = blockElRef.current;
    if (blockEl) {
      if (prevMinHeightRef.current) {
        blockEl.style.minHeight = prevMinHeightRef.current;
      } else {
        blockEl.style.removeProperty('min-height');
      }
    }
  }, []);

  const attachMeasure = useCallback(
    (placeholderEl: HTMLElement | null) => {
      detachObserver();
      if (!placeholderEl || disableDefaultStyles) return;
      const blockEl = blockElRef.current;
      if (!blockEl) return;
      const win = blockEl.ownerDocument.defaultView;
      const measure = () => {
        const nextHeight = placeholderEl.getBoundingClientRect().height;
        if (nextHeight > 0) {
          const cs = win?.getComputedStyle?.(blockEl);
          const padTop = cs ? Number.parseFloat(cs.paddingTop) || 0 : 0;
          const padBottom = cs ? Number.parseFloat(cs.paddingBottom) || 0 : 0;
          const borderBox = cs?.boxSizing === 'border-box';
          const target = borderBox
            ? nextHeight + padTop + padBottom
            : nextHeight;
          blockEl.style.minHeight = `${target}px`;
        } else if (prevMinHeightRef.current) {
          blockEl.style.minHeight = prevMinHeightRef.current;
        } else {
          blockEl.style.removeProperty('min-height');
        }
      };
      measure();
      unobserveRef.current = observeElementResize(placeholderEl, measure);
    },
    [detachObserver, disableDefaultStyles]
  );

  useLayoutEffect(() => {
    const firstBlock =
      editable.querySelector<HTMLElement>(
        ':scope > [data-editor-node="element"], :scope > [data-editor-widget="element"]'
      ) ??
      (editable.firstElementChild instanceof HTMLElement
        ? editable.firstElementChild
        : null);
    if (!firstBlock || !firstBlock.isConnected) {
      blockElRef.current = null;
      portalHost.remove();
      return undefined;
    }
    blockElRef.current = firstBlock;
    prevMinHeightRef.current = firstBlock.style.minHeight;
    const detachHost = attachNativePlaceholderHostToBlock(
      firstBlock,
      portalHost
    );
    const found =
      portalHost.querySelector<HTMLElement>(
        '[data-editor-placeholder="true"]'
      ) ??
      (portalHost.firstElementChild instanceof HTMLElement
        ? portalHost.firstElementChild
        : null);
    if (found) attachMeasure(found);

    return () => {
      detachObserver();
      detachHost();
      blockElRef.current = null;
    };
  }, [attachMeasure, detachObserver, editable, placeholder, portalHost]);

  return createPortal(
    // oxlint-disable-next-line react/refs -- renderPlaceholder attaches the ref callback to its returned element and never invokes it during render
    renderPlaceholder({
      attributes: {
        'aria-hidden': true as const,
        contentEditable: false as const,
        'data-editor-placeholder': true as const,
        ref: attachMeasure,
        style: PLACEHOLDER_STYLE,
        suppressContentEditableWarning: true,
      },
      children: placeholder,
    }),
    portalHost
  );
}

interface SlicedContentEntry {
  childKey?: string;
  from: number;
  readonly host: HTMLElement;
  logicalParent?: HTMLElement | null;
  stripNodeKey?: boolean;
  to: number;
}

function ensureSlicedContentState(contentDOM: HTMLElement): {
  ordered: HTMLElement[];
  readonly reslice: () => void;
  readonly restore: () => void;
  readonly slices: Set<SlicedContentEntry>;
} {
  const host = contentDOM as HTMLElement & {
    __edSliceState?: {
      ordered: HTMLElement[];
      readonly reslice: () => void;
      readonly restore: () => void;
      readonly slices: Set<SlicedContentEntry>;
    };
  };
  if (host.__edSliceState) return host.__edSliceState;
  const slices = new Set<SlicedContentEntry>();
  const initialDisplay = contentDOM.style.display;
  const isSlicePlaceholder = (ch: Element): boolean =>
    ch.getAttribute('data-foreign-surface') === 'sliced-slot';
  const placeholdersByChild = new WeakMap<HTMLElement, HTMLSpanElement>();
  const getSlicePlaceholder = (child: HTMLElement): HTMLSpanElement => {
    let ph = placeholdersByChild.get(child);
    if (!ph) {
      ph = contentDOM.ownerDocument.createElement('span');
      ph.setAttribute('data-editor-node', 'element');
      ph.setAttribute('data-foreign-surface', 'sliced-slot');
      ph.style.display = 'none';
      placeholdersByChild.set(child, ph);
    }
    return ph;
  };
  const state = {
    ordered: Array.from(contentDOM.children).filter(
      (ch): ch is HTMLElement =>
        ch instanceof HTMLElement &&
        !isSlicePlaceholder(ch) &&
        (ch.getAttribute('data-editor-node') === 'element' ||
          ch.hasAttribute('data-widget-key'))
    ),
    reslice: () => {
      const domSel = getDocumentSelection(contentDOM.ownerDocument);
      const savedSel =
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        domSel.focusNode &&
        (contentDOM.contains(domSel.anchorNode) ||
          contentDOM.contains(domSel.focusNode) ||
          state.ordered.some(
            (ch) =>
              ch.contains(domSel.anchorNode) || ch.contains(domSel.focusNode)
          ))
          ? {
              anchorNode: domSel.anchorNode,
              anchorOffset: domSel.anchorOffset,
              focusNode: domSel.focusNode,
              focusOffset: domSel.focusOffset,
            }
          : null;
      if (slices.size > 0) {
        if (contentDOM.parentNode) {
          const parent = contentDOM.parentNode;
          const detachFromParent =
            (parent instanceof HTMLElement &&
              parent.hasAttribute('data-widget-key')) ||
            contentDOM.hasAttribute('data-widget-content');
          if (detachFromParent) {
            if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
              HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
                nextSibling: contentDOM.nextSibling,
                parent,
              });
            }
            if (
              parent instanceof HTMLElement &&
              parent.hasAttribute('data-widget-key')
            ) {
              (
                contentDOM as { __edLogicalParent?: HTMLElement | null }
              ).__edLogicalParent = parent;
              (
                parent as { __edWidgetContent?: HTMLElement | null }
              ).__edWidgetContent = contentDOM;
            }
            contentDOM.remove();
          }
        }
        contentDOM.style.display = 'none';
      } else {
        contentDOM.style.display = initialDisplay;
      }
      const claimed = new Set<HTMLElement>();
      for (const slice of slices) {
        const start = Math.max(0, slice.from);
        const end = Math.min(state.ordered.length - 1, slice.to);
        const desired: HTMLElement[] = [];
        if (slice.childKey !== undefined && start === end) {
          const matched = state.ordered.find(
            (ch) =>
              ch.getAttribute('data-widget-key') === slice.childKey ||
              ch.getAttribute('data-editor-node-key') === slice.childKey ||
              String((ch as { readonly __edKey?: unknown }).__edKey) ===
                slice.childKey
          );
          if (matched) {
            claimed.add(matched);
            desired.push(matched);
          }
        }
        if (desired.length === 0) {
          for (let i = start; i <= end; i += 1) {
            const child = state.ordered[i];
            if (!child) continue;
            claimed.add(child);
            desired.push(child);
          }
        }
        for (const child of desired) {
          if (slice.logicalParent) {
            (
              child as { __edLogicalParent?: HTMLElement | null }
            ).__edLogicalParent = slice.logicalParent;
          }
          if (slice.stripNodeKey) {
            if (child.hasAttribute('data-editor-node-key')) {
              child.removeAttribute('data-editor-node-key');
            }
            if (child.hasAttribute('data-node-key')) {
              child.removeAttribute('data-node-key');
            }
          }
        }
        let sliceInOrder = true;
        let idxInHost = 0;
        for (const ch of slice.host
          .children as unknown as Iterable<HTMLElement>) {
          if (desired[idxInHost] === ch) {
            idxInHost += 1;
          } else if (claimed.has(ch)) {
            sliceInOrder = false;
            break;
          }
        }
        if (!sliceInOrder || idxInHost !== desired.length) {
          for (const child of desired) {
            if (child !== slice.host && !child.contains(slice.host)) {
              slice.host.appendChild(child);
            }
          }
        }
      }
      const expectedContent: HTMLElement[] = [];
      for (const child of state.ordered) {
        if (claimed.has(child)) {
          if (slices.size > 0) {
            expectedContent.push(getSlicePlaceholder(child));
          }
        } else {
          expectedContent.push(child);
        }
      }
      let contentInOrder =
        contentDOM.children.length === expectedContent.length;
      if (contentInOrder) {
        for (let i = 0; i < expectedContent.length; i += 1) {
          if (contentDOM.children[i] !== expectedContent[i]) {
            contentInOrder = false;
            break;
          }
        }
      }
      if (!contentInOrder) {
        for (const ch of Array.from(contentDOM.children)) {
          if (
            isSlicePlaceholder(ch) &&
            !expectedContent.includes(ch as HTMLElement) &&
            ch.parentNode === contentDOM
          ) {
            ch.remove();
          }
        }
        for (const child of expectedContent) {
          if (child !== contentDOM && !child.contains(contentDOM)) {
            contentDOM.appendChild(child);
          }
        }
      }
      restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
    },
    restore: () => {
      const domSel = getDocumentSelection(contentDOM.ownerDocument);
      const savedSel =
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        domSel.focusNode &&
        (contentDOM.contains(domSel.anchorNode) ||
          contentDOM.contains(domSel.focusNode) ||
          state.ordered.some(
            (ch) =>
              ch.contains(domSel.anchorNode) || ch.contains(domSel.focusNode)
          ))
          ? {
              anchorNode: domSel.anchorNode,
              anchorOffset: domSel.anchorOffset,
              focusNode: domSel.focusNode,
              focusOffset: domSel.focusOffset,
            }
          : null;
      const ordered = state.ordered.filter(
        (ch) =>
          !isSlicePlaceholder(ch) &&
          (ch.getAttribute('data-editor-node') === 'element' ||
            ch.getAttribute('data-editor-widget') === 'element' ||
            ch.hasAttribute('data-widget-key'))
      );
      state.ordered = ordered;
      for (const ch of Array.from(contentDOM.children)) {
        if (isSlicePlaceholder(ch) && ch.parentNode === contentDOM) {
          ch.remove();
        }
      }
      let inOrder = contentDOM.children.length === ordered.length;
      if (inOrder) {
        for (let i = 0; i < ordered.length; i += 1) {
          if (contentDOM.children[i] !== ordered[i]) {
            inOrder = false;
            break;
          }
        }
      }
      if (!inOrder) {
        for (const child of ordered) {
          if (child !== contentDOM && !child.contains(contentDOM)) {
            contentDOM.appendChild(child);
          }
        }
      }
      restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
    },
    slices,
  };
  host.__edSliceState = state;
  return state;
}

export function DirectCellContentHost({
  childCount,
  contentDOM,
}: {
  readonly childCount: number;
  readonly contentDOM: HTMLElement | null;
}): React.ReactElement | null {
  const markerRef = useRef<HTMLSpanElement | null>(null);
  const entryRef = useRef<{
    readonly contentDOM: HTMLElement;
    readonly entry: SlicedContentEntry;
    readonly state: ReturnType<typeof ensureSlicedContentState>;
  } | null>(null);

  useLayoutEffect(() => {
    const marker = markerRef.current;
    const cellEl = marker?.parentElement ?? null;
    if (!cellEl || !contentDOM) return undefined;
    const state = ensureSlicedContentState(contentDOM);
    const entry: SlicedContentEntry = {
      from: 0,
      host: cellEl,
      to: Number.MAX_SAFE_INTEGER,
    };
    state.slices.add(entry);
    entryRef.current = { contentDOM, entry, state };
    return () => {
      if (entryRef.current?.entry === entry) {
        entryRef.current = null;
      }
      state.slices.delete(entry);
      state.reslice();
    };
  }, [contentDOM]);

  useLayoutEffect(() => {
    const active = entryRef.current;
    if (!active || active.contentDOM !== contentDOM) return;
    const { state } = active;
    if (state.ordered.length !== childCount) {
      const seen = new Set(state.ordered);
      for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
        if (
          ch.getAttribute('data-foreign-surface') !== 'sliced-slot' &&
          (ch.getAttribute('data-editor-node') === 'element' ||
            ch.getAttribute('data-editor-widget') === 'element' ||
            ch.hasAttribute('data-widget-key')) &&
          !seen.has(ch)
        ) {
          state.ordered.push(ch);
          seen.add(ch);
        }
      }
    }
    state.reslice();
  }, [childCount, contentDOM]);

  if (!contentDOM) return null;
  return React.createElement('span', {
    'data-editor-cell-slice-marker': 'true',
    ref: markerRef,
    style: { display: 'none' },
  });
}

export function ContentDOMSliceHost({
  childCount,
  childKey,
  contentDOM,
  from,
  logicalParent,
  stripNodeKey,
  to,
}: {
  readonly childCount: number;
  readonly childKey?: string;
  readonly contentDOM: HTMLElement | null;
  readonly from: number;
  readonly logicalParent?: HTMLElement | null;
  readonly stripNodeKey?: boolean;
  readonly to: number;
}): React.ReactElement | null {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const entryRef = useRef<{
    readonly contentDOM: HTMLElement;
    readonly entry: SlicedContentEntry;
    readonly state: ReturnType<typeof ensureSlicedContentState>;
  } | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !contentDOM) return undefined;
    const state = ensureSlicedContentState(contentDOM);
    const entry: SlicedContentEntry = {
      ...(childKey !== undefined ? { childKey } : {}),
      from,
      host,
      ...(logicalParent !== undefined ? { logicalParent } : {}),
      ...(stripNodeKey ? { stripNodeKey: true } : {}),
      to,
    };
    state.slices.add(entry);
    entryRef.current = { contentDOM, entry, state };
    return () => {
      if (entryRef.current?.entry === entry) {
        entryRef.current = null;
      }
      state.slices.delete(entry);
      state.reslice();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Only register/unregister slice entry on mount/contentDOM change; next effect updates range fields in place.
  }, [contentDOM]);

  useLayoutEffect(() => {
    const active = entryRef.current;
    if (!active || active.contentDOM !== contentDOM) return;
    const { entry, state } = active;
    // Sync any newly added direct children from contentDOM into ordered list
    if (state.ordered.length !== childCount) {
      const seen = new Set(state.ordered);
      for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
        if (
          ch.getAttribute('data-foreign-surface') !== 'sliced-slot' &&
          (ch.getAttribute('data-editor-node') === 'element' ||
            ch.getAttribute('data-editor-widget') === 'element' ||
            ch.hasAttribute('data-widget-key')) &&
          !seen.has(ch)
        ) {
          state.ordered.push(ch);
          seen.add(ch);
        }
      }
    }
    entry.from = from;
    entry.to = to;
    entry.childKey = childKey;
    entry.logicalParent = logicalParent;
    entry.stripNodeKey = stripNodeKey ? true : undefined;
    state.reslice();
  }, [childCount, childKey, contentDOM, from, logicalParent, stripNodeKey, to]);
  if (!contentDOM) return null;
  return React.createElement('span', {
    'data-editor-content-slice': `${from}-${to}`,
    ref: hostRef,
    style: { display: 'contents' },
  });
}

export function observeDecorationSources(
  decorationSources: readonly StructuralDecorationSource[],
  editor: Editor,
  triggerRefresh: () => void
): () => void {
  const cleanups: Array<() => void> = [];
  let hasObserver = false;
  for (const source of decorationSources) {
    if (typeof source.observe === 'function') {
      try {
        hasObserver = true;
        const dispose = source.observe({ editor, refresh: triggerRefresh });
        if (typeof dispose === 'function') cleanups.push(dispose);
      } catch {
        // isolate observer errors
      }
    }
    if (typeof source.subscribe === 'function') {
      try {
        hasObserver = true;
        const dispose = source.subscribe(triggerRefresh);
        if (typeof dispose === 'function') cleanups.push(dispose);
      } catch {
        // isolate subscriber errors
      }
    }
  }
  if (hasObserver) {
    triggerRefresh();
  }
  return () => {
    for (const dispose of cleanups) {
      try {
        dispose();
      } catch {
        // ignore cleanup errors
      }
    }
  };
}

export function flushDecoratedEditable(ctx: {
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
    editor,
    el,
    handle,
    inactiveSelectionActive,
    inactiveSelectionJustCleared,
    pointerDownInEditable,
    root,
    syncNativeInjectNodeProps,
  } = ctx;
  const pointerDownInEditableRef = { current: pointerDownInEditable };
  const syncNativeInjectNodePropsRef = { current: syncNativeInjectNodeProps };

  const normRoot = root === 'main' ? undefined : root;
  const docVersionBefore = editor.read.docVersion();
  const rawModelSelBefore = editor.read.selection();
  const modelSelBefore =
    rawModelSelBefore?.kind === 'text' &&
    (rawModelSelBefore.root === 'main' ? undefined : rawModelSelBefore.root) ===
      normRoot
      ? rawModelSelBefore
      : null;

  const preferLiveDomSelection =
    pointerDownInEditableRef.current || inactiveSelectionJustCleared;
  let savedAnchor: Point | null = null;
  let savedFocus: Point | null = null;
  if (el && handle && !inactiveSelectionActive) {
    const domSel = getDocumentSelection(el.ownerDocument);
    if (
      domSel &&
      domSel.rangeCount > 0 &&
      domSel.anchorNode &&
      domSel.focusNode &&
      el.contains(domSel.anchorNode) &&
      el.contains(domSel.focusNode)
    ) {
      const getBlock = (idx: number) => editor.read.blockAt(idx, normRoot);
      const domAnchor = fromDOMPoint(
        el,
        getBlock,
        domSel.anchorNode,
        domSel.anchorOffset
      );
      const domFocus = fromDOMPoint(
        el,
        getBlock,
        domSel.focusNode,
        domSel.focusOffset
      );
      if (preferLiveDomSelection && domAnchor && domFocus) {
        savedAnchor = domAnchor;
        savedFocus = domFocus;
      } else if (modelSelBefore) {
        // Never preserve a stale pre-flush DOM selection over a newer model
        // selection (e.g. convertSelectionToCodeBlock updating 0..68 before flush).
        const domMatchesModel = Boolean(
          domAnchor &&
          domFocus &&
          pathEquals(domAnchor.path, modelSelBefore.anchor.path) &&
          domAnchor.offset === modelSelBefore.anchor.offset &&
          pathEquals(domFocus.path, modelSelBefore.focus.path) &&
          domFocus.offset === modelSelBefore.focus.offset
        );
        if (domMatchesModel) {
          savedAnchor = domAnchor;
          savedFocus = domFocus;
        } else {
          savedAnchor = modelSelBefore.anchor;
          savedFocus = modelSelBefore.focus;
        }
      } else {
        savedAnchor = domAnchor;
        savedFocus = domFocus;
      }
    } else if (
      modelSelBefore &&
      el.ownerDocument.activeElement === el &&
      !pointerDownInEditableRef.current
    ) {
      savedAnchor = modelSelBefore.anchor;
      savedFocus = modelSelBefore.focus;
    }
  }
  handle?.flush?.();
  syncNativeInjectNodePropsRef.current?.(true);
  if (inactiveSelectionActive) {
    syncInactiveSelectionDomAttrs(el);
  }
  const restoreDisturbedSelection = () => {
    if (
      !el ||
      !handle ||
      !savedAnchor ||
      !savedFocus ||
      inactiveSelectionActive
    ) {
      return;
    }
    const activeEl = el.ownerDocument.activeElement;
    if (el.ownerDocument.hasFocus() && (!activeEl || !el.contains(activeEl))) {
      return;
    }
    if (editor.read.docVersion() !== docVersionBefore) return;
    const curModelSel = editor.read.selection();
    if (
      curModelSel?.kind === 'text' &&
      (curModelSel.root === 'main' ? undefined : curModelSel.root) === normRoot
    ) {
      const modelMatchesSaved =
        pathEquals(curModelSel.anchor.path, savedAnchor.path) &&
        curModelSel.anchor.offset === savedAnchor.offset &&
        pathEquals(curModelSel.focus.path, savedFocus.path) &&
        curModelSel.focus.offset === savedFocus.offset;
      const modelUnchangedFromBefore = Boolean(
        modelSelBefore &&
        pathEquals(curModelSel.anchor.path, modelSelBefore.anchor.path) &&
        curModelSel.anchor.offset === modelSelBefore.anchor.offset &&
        pathEquals(curModelSel.focus.path, modelSelBefore.focus.path) &&
        curModelSel.focus.offset === modelSelBefore.focus.offset
      );
      if (
        !modelMatchesSaved &&
        !(preferLiveDomSelection && modelUnchangedFromBefore)
      ) {
        return;
      }
    }
    const afterSel = getDocumentSelection(el.ownerDocument);
    if (!afterSel) return;
    const getBlock = (idx: number) => editor.read.blockAt(idx, normRoot);
    const afterInEl = Boolean(
      afterSel.rangeCount > 0 &&
      afterSel.anchorNode &&
      afterSel.focusNode &&
      el.contains(afterSel.anchorNode) &&
      el.contains(afterSel.focusNode)
    );
    const afterAnchor =
      afterInEl && afterSel.anchorNode
        ? fromDOMPoint(el, getBlock, afterSel.anchorNode, afterSel.anchorOffset)
        : null;
    const afterFocus =
      afterInEl && afterSel.focusNode
        ? fromDOMPoint(el, getBlock, afterSel.focusNode, afterSel.focusOffset)
        : null;
    const disturbed =
      !afterAnchor ||
      !afterFocus ||
      !pathEquals(afterAnchor.path, savedAnchor.path) ||
      afterAnchor.offset !== savedAnchor.offset ||
      !pathEquals(afterFocus.path, savedFocus.path) ||
      afterFocus.offset !== savedFocus.offset;
    if (!disturbed) return;
    const slotView = {
      getBlockElement: (idx: number) => handle.getBlockElement(idx),
    } as unknown as MountedBlockSlotView;
    const aDom = toDOMPoint(slotView, savedAnchor, null, getBlock);
    const fDom = toDOMPoint(slotView, savedFocus, null, getBlock);
    if (
      aDom &&
      fDom &&
      aDom[0].isConnected &&
      fDom[0].isConnected &&
      el.contains(aDom[0]) &&
      el.contains(fDom[0])
    ) {
      writeDOMSelectionPoints(afterSel, aDom[0], aDom[1], fDom[0], fDom[1], {
        backward: comparePoints(savedAnchor, savedFocus) > 0,
        doc: el.ownerDocument,
      });
    }
  };
  restoreDisturbedSelection();
  if (!savedAnchor || !savedFocus) return undefined;
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) restoreDisturbedSelection();
  });
  return () => {
    cancelled = true;
  };
}

export interface DecoAndAuthoredHandlersContext {
  readonly compiledDecorationsRef: React.RefObject<CompiledStructuralDecorations>;
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: React.RefObject<boolean>;
  readonly el: HTMLDivElement;
  readonly getContractDisposed: () => boolean;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly isPreviewOnlyRef: React.RefObject<boolean>;
  readonly root: string | undefined;
}

export interface DecoAndAuthoredHandlersController {
  readonly cleanup: () => void;
  readonly runVoidHistoryKeyDown: (rawEv: Event) => void;
}

export function attachDecoAndAuthoredHandlers(
  ctx: DecoAndAuthoredHandlersContext
): DecoAndAuthoredHandlersController {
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
  const isEventOwnedByThisEditable = (target: EventTarget | null): boolean =>
    isEventOwnedByEditable(el, target);

  const onPreviewWriteGuard = (rawEv: Event) => {
    if (
      !isPreviewOnlyRef.current ||
      !isEventOwnedByThisEditable(rawEv.target)
    ) {
      return;
    }
    if (rawEv.type === 'keydown') {
      const ev = rawEv as KeyboardEvent;
      const { key } = ev;
      if (typeof key !== 'string') return;
      const lower = key.toLowerCase();
      const hasMod = ev.metaKey || ev.ctrlKey;
      if (key === 'Backspace' || key === 'Delete' || key === 'Enter') {
        // native-override: block structural editing keys while document is in preview-only mode
        ev.preventDefault();
        ev.stopImmediatePropagation();
        return;
      }
      if (
        ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey &&
        (lower === 'h' ||
          lower === 'd' ||
          lower === 'k' ||
          lower === 'o' ||
          lower === 't')
      ) {
        // native-override: block readline editing control shortcuts while document is in preview-only mode
        ev.preventDefault();
        ev.stopImmediatePropagation();
        return;
      }
      if (hasMod && !ev.altKey) {
        if (lower === 'x' || lower === 'v') {
          // native-override: block clipboard cut and paste shortcuts while document is in preview-only mode
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
        return;
      }
      if (key.length === 1 && !ev.metaKey && !ev.ctrlKey) {
        // native-override: block printable character typing while document is in preview-only mode
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
      return;
    }
    if (rawEv.type === 'beforeinput') {
      const ie = rawEv as InputEvent;
      if (ie.inputType === 'historyUndo' || ie.inputType === 'historyRedo') {
        return;
      }
      if (ie.cancelable) {
        // native-override: block mutating beforeinput events while document is in preview-only mode
        ie.preventDefault();
        ie.stopImmediatePropagation();
      }
      return;
    }
    if (
      rawEv.type === 'paste' ||
      rawEv.type === 'cut' ||
      rawEv.type === 'drop'
    ) {
      // native-override: block paste, cut, and drop mutations while document is in preview-only mode
      rawEv.preventDefault();
      rawEv.stopImmediatePropagation();
    }
  };

  const onAuthoredNavKeyDown = (rawEv: Event) => {
    if (
      rawEv.defaultPrevented ||
      isComposingRef.current ||
      !isEventOwnedByThisEditable(rawEv.target)
    ) {
      return;
    }
    const ev = rawEv as KeyboardEvent;
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return;
    const normRoot = root === 'main' ? undefined : root;
    const selRoot =
      'root' in sel && typeof sel.root === 'string'
        ? sel.root === 'main'
          ? undefined
          : sel.root
        : undefined;
    if (selRoot !== normRoot) return;

    if (
      ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      (ev.key === 'Home' || ev.key === 'End')
    ) {
      const children = editor.read.children(normRoot);
      const firstPath = ev.key === 'Home' ? findFirstLeafPath(children) : null;
      const edge: Point | null =
        ev.key === 'Home'
          ? firstPath
            ? { offset: 0, path: firstPath }
            : null
          : findLastLeafPoint(children);
      if (edge) {
        // native-override: move selection to document start or end in model on Ctrl+Home/End
        ev.preventDefault();
        ev.stopImmediatePropagation();
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: ev.shiftKey ? sel.anchor : edge,
              focus: edge,
              kind: 'text',
              ...(normRoot !== undefined ? { root: normRoot } : {}),
            });
          },
          { origin: 'input:docEdgeNav', save: false }
        );
      }
      return;
    }

    if (
      !ev.shiftKey &&
      !ev.metaKey &&
      !ev.ctrlKey &&
      !ev.altKey &&
      (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')
    ) {
      const isExpanded =
        !pathEquals(sel.anchor.path, sel.focus.path) ||
        sel.anchor.offset !== sel.focus.offset;
      if (!isExpanded) return;
      const [startPt, endPt] =
        comparePoints(sel.anchor, sel.focus) <= 0
          ? [sel.anchor, sel.focus]
          : [sel.focus, sel.anchor];
      if (ev.key === 'ArrowRight' && endPt.offset === 0) {
        const leafIdx = endPt.path.at(-1) ?? 0;
        if (leafIdx > 0) {
          const prevLeaf = editor.read.node(
            [...endPt.path.slice(0, -1), leafIdx - 1],
            normRoot
          );
          if (isStruckAuthoredNode(prevLeaf)) {
            // native-override: collapse expanded selection past preceding deleted authored node via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: endPt,
                  focus: endPt,
                  kind: 'text',
                  ...(normRoot !== undefined ? { root: normRoot } : {}),
                });
              },
              { origin: 'input:collapseStruck', save: false }
            );
          }
        }
      } else if (ev.key === 'ArrowLeft') {
        const startLeaf = editor.read.node(startPt.path, normRoot);
        if (
          startLeaf &&
          isTextNode(startLeaf) &&
          startPt.offset === startLeaf.text.length
        ) {
          const leafIdx = startPt.path.at(-1) ?? 0;
          const nextLeaf = editor.read.node(
            [...startPt.path.slice(0, -1), leafIdx + 1],
            normRoot
          );
          if (isStruckAuthoredNode(nextLeaf)) {
            // native-override: collapse expanded selection before following deleted authored node via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: startPt,
                  focus: startPt,
                  kind: 'text',
                  ...(normRoot !== undefined ? { root: normRoot } : {}),
                });
              },
              { origin: 'input:collapseStruck', save: false }
            );
          }
        }
      }
    }
  };
  const onDecoCopy = (rawEv: Event) => {
    if (rawEv.defaultPrevented) return;
    const decos = compiledDecorationsRef.current;
    if (!decos.hasAny) return;
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return;
    if (
      pathEquals(sel.anchor.path, sel.focus.path) &&
      sel.anchor.offset === sel.focus.offset
    ) {
      return;
    }
    const [from, to] =
      comparePoints(sel.anchor, sel.focus) <= 0
        ? [sel.anchor, sel.focus]
        : [sel.focus, sel.anchor];
    const plain = extractModelPlainTextForRange(
      editor.read.children(root),
      from,
      to,
      decos.foldByBlockIndex
    );
    const ev = rawEv as ClipboardEvent;
    if (ev.clipboardData) {
      ev.clipboardData.setData('text/plain', plain);
      // native-override: supply model plain text for copy when structural decorations fold blocks
      ev.preventDefault();
    }
  };
  const onDecoKeyDown = (rawEv: Event) => {
    if (isComposingRef.current) return;
    if (
      rawEv.target instanceof Element &&
      rawEv.target.closest('[data-foreign-surface="external-text"]')
    ) {
      return;
    }
    const decos = compiledDecorationsRef.current;
    if (!decos.hasAny) return;
    const ev = rawEv as KeyboardEvent;
    if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return;
    if (
      !pathEquals(sel.anchor.path, sel.focus.path) ||
      sel.anchor.offset !== sel.focus.offset
    ) {
      return;
    }
    const pt = sel.focus;
    const setCaret = (nextPt: Point, origin: string) => {
      editor.tx(
        (tx) => {
          tx.setSelection({
            anchor: nextPt,
            focus: nextPt,
            kind: 'text',
            ...(root ? { root } : {}),
          });
        },
        { origin, save: false }
      );
    };

    if (ev.key === 'ArrowRight') {
      const hit = decos.atomicIntervals.find(
        (iv) => pathEquals(iv.path, pt.path) && iv.startOffset === pt.offset
      );
      if (hit) {
        // native-override: step caret atomically past inline replacement decoration on ArrowRight
        ev.preventDefault();
        ev.stopImmediatePropagation();
        setCaret(
          { offset: hit.endOffset, path: hit.path },
          'input:decoArrowRight'
        );
        return;
      }
    }
    if (ev.key === 'ArrowLeft') {
      const hit = decos.atomicIntervals.find(
        (iv) => pathEquals(iv.path, pt.path) && iv.endOffset === pt.offset
      );
      if (hit) {
        // native-override: step caret atomically before inline replacement decoration on ArrowLeft
        ev.preventDefault();
        ev.stopImmediatePropagation();
        setCaret(
          { offset: hit.startOffset, path: hit.path },
          'input:decoArrowLeft'
        );
        return;
      }
    }
    if (ev.key === 'Backspace' && !effectiveReadOnlyRef.current) {
      const hit = decos.atomicIntervals.find(
        (iv) => pathEquals(iv.path, pt.path) && iv.endOffset === pt.offset
      );
      if (hit) {
        // native-override: delete entire atomic inline decoration range on Backspace via model
        ev.preventDefault();
        ev.stopImmediatePropagation();
        editor.tx(
          (tx) => {
            tx.deleteText(
              hit.path,
              hit.startOffset,
              hit.endOffset - hit.startOffset,
              root
            );
            const caret: Point = {
              offset: hit.startOffset,
              path: hit.path,
            };
            tx.setSelection({
              anchor: caret,
              focus: caret,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          },
          { origin: 'input:decoBackspaceAtomic' }
        );
        return;
      }
      const curBlockIdx = pt.path[0] ?? 0;
      if (pt.offset === 0 && curBlockIdx > 0) {
        const curBlock = editor.read.blockAt(curBlockIdx, root);
        const firstLeaf =
          curBlock && isElementNode(curBlock)
            ? findFirstLeafPath(curBlock.children, [curBlockIdx])
            : null;
        const prevFold = decos.foldByBlockIndex.get(curBlockIdx - 1);
        if (prevFold && firstLeaf && pathEquals(firstLeaf, pt.path)) {
          // native-override: remove preceding folded block range on Backspace at block start via model
          ev.preventDefault();
          ev.stopImmediatePropagation();
          const deleteCount = prevFold.toIndex - prevFold.fromIndex + 1;
          editor.tx(
            (tx) => {
              tx.removeNodes([], prevFold.fromIndex, deleteCount, root);
              const nextPt: Point = {
                offset: 0,
                path: [prevFold.fromIndex, ...pt.path.slice(1)],
              };
              tx.setSelection({
                anchor: nextPt,
                focus: nextPt,
                kind: 'text',
                ...(root ? { root } : {}),
              });
            },
            { origin: 'input:decoBackspaceFold' }
          );
          return;
        }
      }
    }
    if (ev.key === 'Delete' && !effectiveReadOnlyRef.current) {
      const hit = decos.atomicIntervals.find(
        (iv) => pathEquals(iv.path, pt.path) && iv.startOffset === pt.offset
      );
      if (hit) {
        // native-override: delete entire atomic inline decoration range on Delete via model
        ev.preventDefault();
        ev.stopImmediatePropagation();
        editor.tx(
          (tx) => {
            tx.deleteText(
              hit.path,
              hit.startOffset,
              hit.endOffset - hit.startOffset,
              root
            );
            const caret: Point = {
              offset: hit.startOffset,
              path: hit.path,
            };
            tx.setSelection({
              anchor: caret,
              focus: caret,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          },
          { origin: 'input:decoDeleteAtomic' }
        );
        return;
      }
    }
    if (ev.key === 'ArrowDown') {
      const curBlockIdx = pt.path[0] ?? 0;
      const nextFold = decos.foldByBlockIndex.get(curBlockIdx + 1);
      if (nextFold) {
        let targetIdx = nextFold.toIndex + 1;
        const total = editor.read.blockCount(root);
        while (targetIdx < total && decos.foldByBlockIndex.has(targetIdx)) {
          const f = decos.foldByBlockIndex.get(targetIdx);
          if (!f) break;
          targetIdx = f.toIndex + 1;
        }
        if (targetIdx < total) {
          const targetBlock = editor.read.blockAt(targetIdx, root);
          const targetLeaf =
            targetBlock && isElementNode(targetBlock)
              ? findFirstLeafPath(targetBlock.children, [targetIdx])
              : [targetIdx, 0];
          if (targetLeaf) {
            // native-override: skip folded block range when navigating down with ArrowDown via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            setCaret(
              { offset: 0, path: targetLeaf },
              'input:decoArrowDownFold'
            );
            return;
          }
        }
      }
    }
    if (ev.key === 'ArrowUp') {
      const curBlockIdx = pt.path[0] ?? 0;
      const prevFold =
        curBlockIdx > 0
          ? decos.foldByBlockIndex.get(curBlockIdx - 1)
          : undefined;
      if (prevFold) {
        let targetIdx = prevFold.fromIndex - 1;
        while (targetIdx >= 0 && decos.foldByBlockIndex.has(targetIdx)) {
          const f = decos.foldByBlockIndex.get(targetIdx);
          if (!f) break;
          targetIdx = f.fromIndex - 1;
        }
        if (targetIdx >= 0) {
          const targetBlock = editor.read.blockAt(targetIdx, root);
          const targetPt =
            targetBlock && isElementNode(targetBlock)
              ? findLastLeafPoint(targetBlock.children, [targetIdx])
              : { offset: 0, path: [targetIdx, 0] };
          if (targetPt) {
            // native-override: skip folded block range when navigating up with ArrowUp via model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            setCaret(targetPt, 'input:decoArrowUpFold');
          }
        }
      }
    }
  };

  const onVoidHistoryKeyDown = (rawEv: Event) => {
    if (rawEv.defaultPrevented || effectiveReadOnlyRef.current) return;
    const ev = rawEv as KeyboardEvent;
    if (isComposingKeyEvent(ev)) return;
    const isRedo = isHotkey(['mod+shift+z', 'mod+y'], ev);
    const isUndo = !isRedo && isHotkey('mod+z', ev);
    if (!isUndo && !isRedo) return;
    const rawTarget = rawEv.target;
    if (!(rawTarget instanceof Node)) return;
    const activeTarget = getActiveElement(el.ownerDocument);
    if (activeTarget && activeTarget !== el) {
      let activeCur: Element | null = activeTarget;
      while (activeCur && activeCur !== el) {
        if (activeCur.getAttribute('data-editor') === 'true') return;
        if (
          activeCur instanceof HTMLElement &&
          isNativeTextControlElement(activeCur)
        ) {
          return;
        }
        if (
          activeCur.getAttribute('data-foreign-surface') === 'external-text'
        ) {
          return;
        }
        const ce = activeCur.getAttribute('contenteditable')?.toLowerCase();
        if (ce === 'true' || ce === 'plaintext-only') return;
        if (activeCur.parentElement) {
          activeCur = activeCur.parentElement;
        } else {
          const rootNode = activeCur.getRootNode();
          activeCur =
            typeof ShadowRoot !== 'undefined' &&
            rootNode instanceof ShadowRoot &&
            rootNode.host instanceof Element
              ? rootNode.host
              : null;
        }
      }
    }
    let cur: HTMLElement | null =
      rawTarget instanceof HTMLElement ? rawTarget : rawTarget.parentElement;
    let insideVoidOrPortal = false;
    while (cur && cur !== el) {
      if (cur.getAttribute('data-editor') === 'true') return;
      if (isNativeTextControlElement(cur)) return;
      if (cur.getAttribute('data-foreign-surface') === 'external-text') {
        return;
      }
      const ce = cur.getAttribute('contenteditable')?.toLowerCase();
      if (ce === 'true' || ce === 'plaintext-only') return;
      if (
        ce === 'false' ||
        cur.hasAttribute('data-editor-void') ||
        cur.hasAttribute('data-widget-portal')
      ) {
        insideVoidOrPortal = true;
      }
      cur = cur.parentElement;
    }
    if (!insideVoidOrPortal) return;
    const historyPort = editor.getPort(HistoryReplayPort);
    if (!historyPort) return;
    // native-override: non-text controls (e.g. radio/button) inside editable voids replay editor history
    ev.preventDefault();
    ev.stopPropagation();
    if (isRedo) historyPort.redo();
    else historyPort.undo();
    const selAfter = editor.read.selection();
    if (selAfter) {
      const targetRootKey = selAfter.root ?? 'main';
      const isButtonTarget = Boolean(
        rawTarget instanceof Element &&
        rawTarget.closest('button, [role="button"]')
      );
      if (targetRootKey !== 'main' || isButtonTarget) {
        const focusedCopy = getFocusedContentRootCopy(editor);
        const preferredOwner =
          focusedCopy && focusedCopy.childRoot === targetRootKey
            ? focusedCopy
            : null;
        const targetEl = getPreferredMountedRootEditable(
          editor,
          targetRootKey,
          preferredOwner
        );
        if (targetEl && targetEl.isConnected) {
          const applyRestore = () => {
            if (getContractDisposed() || !targetEl.isConnected) return;
            const latestSel = editor.read.selection();
            if (!latestSel || (latestSel.root ?? 'main') !== targetRootKey) {
              return;
            }
            recordFocusedRootEditable(editor, targetRootKey, targetEl);
            targetEl.focus({ preventScroll: true });
            writeSelectionToMountedEditable(
              editor,
              targetRootKey,
              targetEl,
              latestSel
            );
          };
          applyRestore();
          queueMicrotask(applyRestore);
        }
      }
    }
  };

  el.addEventListener('keydown', onPreviewWriteGuard, true);
  el.addEventListener('beforeinput', onPreviewWriteGuard, true);
  el.addEventListener('paste', onPreviewWriteGuard, true);
  el.addEventListener('cut', onPreviewWriteGuard, true);
  el.addEventListener('drop', onPreviewWriteGuard, true);
  el.addEventListener('keydown', onAuthoredNavKeyDown, true);
  el.addEventListener('copy', onDecoCopy, true);
  el.addEventListener('keydown', onDecoKeyDown, true);
  el.addEventListener('keydown', onVoidHistoryKeyDown);

  return {
    cleanup: () => {
      el.removeEventListener('keydown', onPreviewWriteGuard, true);
      el.removeEventListener('beforeinput', onPreviewWriteGuard, true);
      el.removeEventListener('paste', onPreviewWriteGuard, true);
      el.removeEventListener('cut', onPreviewWriteGuard, true);
      el.removeEventListener('drop', onPreviewWriteGuard, true);
      el.removeEventListener('keydown', onAuthoredNavKeyDown, true);
      el.removeEventListener('copy', onDecoCopy, true);
      el.removeEventListener('keydown', onDecoKeyDown, true);
      el.removeEventListener('keydown', onVoidHistoryKeyDown);
    },
    runVoidHistoryKeyDown: onVoidHistoryKeyDown,
  };
}

export interface NativeInjectController {
  readonly restore: () => void;
  readonly sync: (syncKeyed?: boolean) => void;
}

export function createNativeInjectController(ctx: {
  readonly editor: Editor;
  readonly el: HTMLDivElement;
  readonly handle: MountedEditorHandle;
  readonly root: string | undefined;
  readonly viewRootKey: string;
}): NativeInjectController {
  const { editor, el, handle, root, viewRootKey } = ctx;
  type AppliedNativeInjectRecord = {
    readonly addedClasses: string[];
    readonly prevAttrs: Map<string, string | null>;
    readonly prevStyles: Map<string, string>;
  };
  const appliedNativeDynamicInjects = new Map<
    HTMLElement,
    AppliedNativeInjectRecord
  >();
  const appliedNativeKeyedInjects = new Map<
    HTMLElement,
    AppliedNativeInjectRecord
  >();
  const restoreNativeInjectMap = (
    map: Map<HTMLElement, AppliedNativeInjectRecord>
  ) => {
    for (const [domEl, rec] of map) {
      for (const cls of rec.addedClasses) {
        domEl.classList.remove(cls);
      }
      for (const [attr, prev] of rec.prevAttrs) {
        if (prev === null) domEl.removeAttribute(attr);
        else domEl.setAttribute(attr, prev);
      }
      for (const [prop, prev] of rec.prevStyles) {
        if (prev) domEl.style.setProperty(prop, prev);
        else domEl.style.removeProperty(prop);
      }
    }
    map.clear();
  };
  const restoreNativeInjects = () => {
    restoreNativeInjectMap(appliedNativeDynamicInjects);
    restoreNativeInjectMap(appliedNativeKeyedInjects);
  };
  const resolveNativeInjectDomNode = (
    candNode: ElementNode,
    candPath: Path
  ): HTMLElement | null => {
    const candKey = editor.read.key(candNode, root);
    const domNode =
      (candPath.length === 1 ? handle.getBlockElement(candPath[0]) : null) ??
      (editor.api?.dom?.resolveDOMNode?.(candPath) as
        | HTMLElement
        | null
        | undefined) ??
      (candKey !== null && candKey !== undefined
        ? el.querySelector<HTMLElement>(
            `[data-editor-node-key="${String(candKey)}"]`
          )
        : null);
    if (
      !domNode ||
      !(domNode instanceof HTMLElement) ||
      !domNode.isConnected ||
      !el.contains(domNode) ||
      domNode.hasAttribute('data-editor-widget')
    ) {
      return null;
    }
    return domNode;
  };
  type DesiredNativeInject = {
    readonly attrs: Map<string, string>;
    readonly classes: Set<string>;
    readonly styles: Map<string, string>;
  };
  const collectNativeInjectDesired = (
    desiredMap: Map<HTMLElement, DesiredNativeInject>,
    domNode: HTMLElement,
    candNode: ElementNode,
    candPath: Path,
    entries: CompiledKit['injects']
  ) => {
    const accProps: Record<string, unknown> = {};
    let desired = desiredMap.get(domNode);
    for (const entry of entries) {
      const rawInject = entry.inject;
      const targetPlugins =
        entry.targetPlugins ??
        (rawInject.targetPlugins as readonly unknown[] | undefined);
      if (!matchesInjectTargetPlugin(targetPlugins, candNode.type)) {
        continue;
      }
      const nodePropsCfg = rawInject.nodeProps as {
        readonly nodeKey?: string;
        readonly query?: (ctx: Record<string, unknown>) => boolean;
        readonly transformProps: (ctx: Record<string, unknown>) => unknown;
      };
      const propKey =
        typeof nodePropsCfg.nodeKey === 'string'
          ? nodePropsCfg.nodeKey
          : undefined;
      const nodeValue = propKey !== undefined ? candNode[propKey] : undefined;
      if (propKey !== undefined && nodeValue === undefined) continue;
      const injectCtx = {
        editor,
        element: candNode,
        node: candNode,
        nodeProps: {
          ...accProps,
          element: candNode,
          node: candNode,
          path: candPath,
        },
        nodeValue,
        ...(entry.options ? { options: entry.options } : {}),
        path: candPath,
        props: accProps,
      };
      if (typeof nodePropsCfg.query === 'function') {
        let matched = false;
        try {
          matched = Boolean(nodePropsCfg.query(injectCtx));
        } catch {
          matched = false;
        }
        if (!matched) continue;
      }
      let extra: unknown;
      try {
        extra = nodePropsCfg.transformProps(injectCtx);
      } catch {
        continue;
      }
      if (!extra || typeof extra !== 'object') continue;
      Object.assign(accProps, extra as Record<string, unknown>);
      const rawAttrs: Record<string, string | undefined> = {};
      let rawClassName: string | undefined;
      let rawStyle: Record<string, string | number | undefined> | undefined;
      for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className' && typeof v === 'string') {
          rawClassName = rawClassName ? `${rawClassName} ${v}` : v;
        } else if (
          k === 'style' &&
          typeof v === 'object' &&
          !Array.isArray(v)
        ) {
          rawStyle ??= {};
          for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
            if (typeof sv === 'string' || typeof sv === 'number') {
              rawStyle[sk] = sv;
            } else if (typeof sv === 'boolean') {
              rawStyle[sk] = String(sv);
            }
          }
        } else if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          rawAttrs[k] = v === true ? '' : String(v);
        }
      }
      const sanitized = resolveSanitizedAttrs(rawAttrs, rawClassName, rawStyle);
      if (
        sanitized.attrs.size === 0 &&
        !sanitized.className &&
        !sanitized.style
      ) {
        continue;
      }
      if (!desired) {
        desired = {
          attrs: new Map(),
          classes: new Set(),
          styles: new Map(),
        };
        desiredMap.set(domNode, desired);
      }
      if (sanitized.className) {
        for (const token of sanitized.className.trim().split(/\s+/)) {
          if (token) desired.classes.add(token);
        }
      }
      if (sanitized.style) {
        for (const decl of sanitized.style.split(';')) {
          const colon = decl.indexOf(':');
          if (colon <= 0) continue;
          const cssProp = decl.slice(0, colon).trim();
          const cssVal = decl.slice(colon + 1).trim();
          if (cssProp && cssVal) desired.styles.set(cssProp, cssVal);
        }
      }
      for (const { name, value } of sanitized.attrs.values()) {
        desired.attrs.set(name, value);
      }
    }
  };
  const reconcileNativeInjectMap = (
    targetMap: Map<HTMLElement, AppliedNativeInjectRecord>,
    desiredMap: Map<HTMLElement, DesiredNativeInject>
  ) => {
    for (const [domEl, rec] of [...targetMap.entries()]) {
      const desired = desiredMap.get(domEl);
      if (!desired) {
        for (const cls of rec.addedClasses) domEl.classList.remove(cls);
        for (const [attr, prev] of rec.prevAttrs) {
          if (prev === null) domEl.removeAttribute(attr);
          else domEl.setAttribute(attr, prev);
        }
        for (const [prop, prev] of rec.prevStyles) {
          if (prev) domEl.style.setProperty(prop, prev);
          else domEl.style.removeProperty(prop);
        }
        targetMap.delete(domEl);
        continue;
      }
      for (let i = rec.addedClasses.length - 1; i >= 0; i -= 1) {
        const cls = rec.addedClasses[i];
        if (!desired.classes.has(cls)) {
          domEl.classList.remove(cls);
          rec.addedClasses.splice(i, 1);
        }
      }
      for (const [attr, prev] of [...rec.prevAttrs.entries()]) {
        if (!desired.attrs.has(attr)) {
          if (prev === null) domEl.removeAttribute(attr);
          else domEl.setAttribute(attr, prev);
          rec.prevAttrs.delete(attr);
        }
      }
      for (const [prop, prev] of [...rec.prevStyles.entries()]) {
        if (!desired.styles.has(prop)) {
          if (prev) domEl.style.setProperty(prop, prev);
          else domEl.style.removeProperty(prop);
          rec.prevStyles.delete(prop);
        }
      }
    }
    for (const [domEl, desired] of desiredMap) {
      let rec = targetMap.get(domEl);
      if (!rec) {
        rec = {
          addedClasses: [],
          prevAttrs: new Map(),
          prevStyles: new Map(),
        };
        targetMap.set(domEl, rec);
      }
      for (const token of desired.classes) {
        if (!domEl.classList.contains(token)) {
          domEl.classList.add(token);
          rec.addedClasses.push(token);
        }
      }
      for (const [cssProp, nextStyleVal] of desired.styles) {
        if (domEl.style.getPropertyValue(cssProp) === nextStyleVal) {
          continue;
        }
        if (!rec.prevStyles.has(cssProp)) {
          rec.prevStyles.set(cssProp, domEl.style.getPropertyValue(cssProp));
        }
        domEl.style.setProperty(cssProp, nextStyleVal);
      }
      for (const [attr, nextAttrVal] of desired.attrs) {
        if (domEl.getAttribute(attr) === nextAttrVal) continue;
        if (!rec.prevAttrs.has(attr)) {
          rec.prevAttrs.set(attr, domEl.getAttribute(attr));
        }
        domEl.setAttribute(attr, nextAttrVal);
      }
      if (
        rec.addedClasses.length === 0 &&
        rec.prevAttrs.size === 0 &&
        rec.prevStyles.size === 0
      ) {
        targetMap.delete(domEl);
      }
    }
  };
  const stripNativeInjectEntries = (
    domNode: HTMLElement,
    candNode: ElementNode,
    candPath: Path,
    entries: CompiledKit['injects']
  ) => {
    const accProps: Record<string, unknown> = {};
    for (const entry of entries) {
      const rawInject = entry.inject;
      const targetPlugins =
        entry.targetPlugins ??
        (rawInject.targetPlugins as readonly unknown[] | undefined);
      if (!matchesInjectTargetPlugin(targetPlugins, candNode.type)) {
        continue;
      }
      const nodePropsCfg = rawInject.nodeProps as {
        readonly nodeKey?: string;
        readonly query?: (ctx: Record<string, unknown>) => boolean;
        readonly transformProps: (ctx: Record<string, unknown>) => unknown;
      };
      const propKey =
        typeof nodePropsCfg.nodeKey === 'string'
          ? nodePropsCfg.nodeKey
          : undefined;
      const nodeValue = propKey !== undefined ? candNode[propKey] : undefined;
      if (propKey !== undefined && nodeValue === undefined) continue;
      const injectCtx = {
        editor,
        element: candNode,
        node: candNode,
        nodeProps: {
          ...accProps,
          element: candNode,
          node: candNode,
          path: candPath,
        },
        nodeValue,
        ...(entry.options ? { options: entry.options } : {}),
        path: candPath,
        props: accProps,
      };
      if (typeof nodePropsCfg.query === 'function') {
        let matched = false;
        try {
          matched = Boolean(nodePropsCfg.query(injectCtx));
        } catch {
          matched = false;
        }
        if (!matched) continue;
      }
      let extra: unknown;
      try {
        extra = nodePropsCfg.transformProps(injectCtx);
      } catch {
        continue;
      }
      if (!extra || typeof extra !== 'object') continue;
      Object.assign(accProps, extra as Record<string, unknown>);
      for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className' && typeof v === 'string') {
          for (const token of v.trim().split(/\s+/)) {
            if (token) domNode.classList.remove(token);
          }
        } else if (
          k === 'style' &&
          typeof v === 'object' &&
          !Array.isArray(v)
        ) {
          for (const sk of Object.keys(v)) {
            const cssProp = sk.startsWith('--')
              ? sk
              : sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
            domNode.style.removeProperty(cssProp);
          }
        } else if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          domNode.removeAttribute(k);
        }
      }
    }
  };
  const syncNativeInjectNodeProps = (syncKeyed = false) => {
    const rawInjects = editor.kit.injects;
    if (!rawInjects || rawInjects.length === 0) {
      if (appliedNativeDynamicInjects.size > 0) {
        restoreNativeInjectMap(appliedNativeDynamicInjects);
      }
      if (syncKeyed && appliedNativeKeyedInjects.size > 0) {
        restoreNativeInjectMap(appliedNativeKeyedInjects);
      }
      return;
    }
    const isReadOnly = Boolean(
      el.getAttribute('aria-readonly') === 'true' ||
      el.getAttribute('contenteditable') === 'false' ||
      editor.read.readOnly?.()
    );
    const disabledEntries = isReadOnly
      ? rawInjects.filter((entry) =>
          isInjectEntryDisabledInReadOnly(editor, entry.pluginKey)
        )
      : [];
    const injects = isReadOnly
      ? rawInjects.filter(
          (entry) => !isInjectEntryDisabledInReadOnly(editor, entry.pluginKey)
        )
      : rawInjects;
    if (syncKeyed) {
      const desiredKeyed = new Map<HTMLElement, DesiredNativeInject>();
      const keyedEntries = injects.filter((entry) => {
        const cfg = entry.inject.nodeProps as
          | {
              readonly nodeKey?: string;
              readonly transformProps?: unknown;
            }
          | undefined;
        return (
          typeof cfg?.transformProps === 'function' &&
          typeof cfg.nodeKey === 'string' &&
          cfg.nodeKey.length > 0
        );
      });
      if (keyedEntries.length > 0) {
        const visit = (nodes: readonly Descendant[], parentPath: Path) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const child = nodes[i];
            if (!isElementNode(child)) continue;
            const candPath = [...parentPath, i];
            const matchingEntries = keyedEntries.filter((entry) => {
              const cfg = entry.inject.nodeProps as {
                readonly nodeKey: string;
              };
              if (child[cfg.nodeKey] === undefined) return false;
              const targetPlugins =
                entry.targetPlugins ??
                (entry.inject.targetPlugins as readonly unknown[] | undefined);
              return matchesInjectTargetPlugin(targetPlugins, child.type);
            });
            if (matchingEntries.length > 0) {
              const domNode = resolveNativeInjectDomNode(child, candPath);
              if (domNode) {
                collectNativeInjectDesired(
                  desiredKeyed,
                  domNode,
                  child,
                  candPath,
                  matchingEntries
                );
              }
            }
            if (child.children.length > 0) {
              visit(child.children, candPath);
            }
          }
        };
        visit(editor.read.children(root), []);
      }
      reconcileNativeInjectMap(appliedNativeKeyedInjects, desiredKeyed);
      if (disabledEntries.length > 0) {
        const disabledKeyed = disabledEntries.filter((entry) => {
          const cfg = entry.inject.nodeProps as
            | {
                readonly nodeKey?: string;
                readonly transformProps?: unknown;
              }
            | undefined;
          return (
            typeof cfg?.transformProps === 'function' &&
            typeof cfg.nodeKey === 'string' &&
            cfg.nodeKey.length > 0
          );
        });
        if (disabledKeyed.length > 0) {
          const visitStrip = (
            nodes: readonly Descendant[],
            parentPath: Path
          ) => {
            for (let i = 0; i < nodes.length; i += 1) {
              const child = nodes[i];
              if (!isElementNode(child)) continue;
              const candPath = [...parentPath, i];
              const matchingEntries = disabledKeyed.filter((entry) => {
                const cfg = entry.inject.nodeProps as {
                  readonly nodeKey: string;
                };
                if (child[cfg.nodeKey] === undefined) return false;
                const targetPlugins =
                  entry.targetPlugins ??
                  (entry.inject.targetPlugins as
                    | readonly unknown[]
                    | undefined);
                return matchesInjectTargetPlugin(targetPlugins, child.type);
              });
              if (matchingEntries.length > 0) {
                const domNode = resolveNativeInjectDomNode(child, candPath);
                if (domNode) {
                  stripNativeInjectEntries(
                    domNode,
                    child,
                    candPath,
                    matchingEntries
                  );
                }
              }
              if (child.children.length > 0) {
                visitStrip(child.children, candPath);
              }
            }
          };
          visitStrip(editor.read.children(root), []);
        }
      }
    }
    const dynamicEntries = injects.filter((entry) => {
      const cfg = entry.inject.nodeProps as
        | {
            readonly nodeKey?: string;
            readonly transformProps?: unknown;
          }
        | undefined;
      return (
        typeof cfg?.transformProps === 'function' && cfg.nodeKey === undefined
      );
    });
    if (dynamicEntries.length === 0) {
      if (appliedNativeDynamicInjects.size > 0) {
        restoreNativeInjectMap(appliedNativeDynamicInjects);
      }
      return;
    }
    const desiredDynamic = new Map<HTMLElement, DesiredNativeInject>();
    const sel = editor.read.selection();
    if (sel && sel.kind === 'text' && (sel.root ?? 'main') === viewRootKey) {
      const anchorBlockPath = sel.anchor.path.slice(0, -1);
      for (let len = anchorBlockPath.length; len >= 1; len -= 1) {
        const candPath = anchorBlockPath.slice(0, len);
        const candNode = editor.read.node(candPath, root);
        if (!candNode || !isElementNode(candNode)) continue;
        const domNode = resolveNativeInjectDomNode(candNode, candPath);
        if (!domNode) continue;
        collectNativeInjectDesired(
          desiredDynamic,
          domNode,
          candNode,
          candPath,
          dynamicEntries
        );
      }
    }
    reconcileNativeInjectMap(appliedNativeDynamicInjects, desiredDynamic);
  };
  return {
    restore: restoreNativeInjects,
    sync: syncNativeInjectNodeProps,
  };
}

export function applyExternalDrop(
  editor: Editor,
  el: HTMLDivElement,
  normViewRoot: string | undefined,
  payload: {
    readonly clientX: number;
    readonly clientY: number;
    readonly dataTransfer?: DataTransfer;
    readonly html: string;
    readonly text: string;
  },
  isCancelled: () => boolean
): void {
  const { clientX, clientY, dataTransfer, html, text } = payload;
  const ev = { clientX, clientY };
  const dt =
    dataTransfer ??
    ({
      getData: (type: string) =>
        type === 'text/html' ? html : type === 'text/plain' ? text : '',
      types: [...(html ? ['text/html'] : []), ...(text ? ['text/plain'] : [])],
    } as unknown as DataTransfer);
  const isEventOwnedByThisEditable = (target: EventTarget | null): boolean =>
    isEventOwnedByEditable(el, target);
  const doc = el.ownerDocument as Document & {
    caretPositionFromPoint?: (
      cx: number,
      cy: number
    ) => { readonly offset: number; readonly offsetNode: Node } | null;
  };
  let dropPt: Point | null = null;
  if (
    typeof ev.clientX === 'number' &&
    typeof ev.clientY === 'number' &&
    (ev.clientX !== 0 || ev.clientY !== 0)
  ) {
    let domNode: Node | null = null;
    let domOff = 0;
    const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
    if (caretRangeFromPointFn) {
      const range = caretRangeFromPointFn.call(doc, ev.clientX, ev.clientY);
      if (range) {
        domNode = range.startContainer;
        domOff = range.startOffset;
      }
    } else if (typeof doc.caretPositionFromPoint === 'function') {
      const pos = doc.caretPositionFromPoint(ev.clientX, ev.clientY);
      if (pos) {
        domNode = pos.offsetNode;
        domOff = pos.offset;
      }
    }
    if (
      domNode &&
      el.contains(domNode) &&
      isEventOwnedByThisEditable(domNode)
    ) {
      dropPt = fromDOMPoint(
        el,
        (idx) => editor.read.blockAt(idx, normViewRoot),
        domNode,
        domOff
      );
    }
  }
  const curSel = editor.read.selection();
  const curSelRoot =
    curSel && 'root' in curSel
      ? curSel.root === 'main'
        ? undefined
        : curSel.root
      : undefined;
  const matchingTextSel =
    curSel?.kind === 'text' && curSelRoot === normViewRoot ? curSel : null;
  const targetPt: Point = dropPt ??
    matchingTextSel?.anchor ?? { offset: 0, path: [0, 0] };
  const boundSel =
    dropPt !== null
      ? {
          anchor: dropPt,
          focus: dropPt,
          kind: 'text' as const,
          ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
        }
      : matchingTextSel;
  const boundSession = editor.getSession();
  const boundEpoch = boundSession.epoch;
  const boundDocVersion = editor.read.docVersion();

  const insertData = (
    editor.api as
      | {
          readonly dom?: {
            readonly clipboard?: {
              readonly insertData?: (dataTransfer: DataTransfer) => unknown;
            };
          };
        }
      | undefined
  )?.dom?.clipboard?.insertData;
  if (typeof insertData === 'function') {
    const prevActive = el.ownerDocument.activeElement;
    if (
      prevActive instanceof HTMLElement &&
      prevActive !== el &&
      el.contains(prevActive)
    ) {
      prevActive.blur();
    }
    if (el.ownerDocument.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
    if (dropPt !== null) {
      editor.tx(
        (tx) => {
          tx.setSelection({
            anchor: dropPt,
            focus: dropPt,
            kind: 'text',
            ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
          });
        },
        { origin: 'dom:drop', save: false }
      );
    }
    const versionBeforeInsert = editor.read.docVersion();
    const inserted = insertData(dt);
    if (inserted === true || editor.read.docVersion() !== versionBeforeInsert) {
      if (el.ownerDocument.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
      queueMicrotask(() => {
        if (el.isConnected && el.ownerDocument.activeElement !== el) {
          el.focus({ preventScroll: true });
        }
      });
      return;
    }
  }

  const commitDropText = (plain: string) => {
    if (!plain || isCancelled()) return;
    const prevActive = el.ownerDocument.activeElement;
    if (
      prevActive instanceof HTMLElement &&
      prevActive !== el &&
      el.contains(prevActive)
    ) {
      prevActive.blur();
    }
    if (el.ownerDocument.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
    editor.tx(
      (tx) => {
        tx.insertText(targetPt.path, targetPt.offset, plain, normViewRoot);
        const nextPt = {
          offset: targetPt.offset + plain.length,
          path: targetPt.path,
        };
        tx.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
        });
      },
      { origin: 'dom:drop', tags: ['drop'] }
    );
    if (el.ownerDocument.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
    queueMicrotask(() => {
      if (el.isConnected && el.ownerDocument.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
    });
  };

  if (html && /<[a-z!/]/i.test(html)) {
    void import('../dom/clipboard-rich').then((mod) => {
      const res = mod.applyRichHtmlPasteInPlace({
        boundDocVersion,
        boundEpoch,
        boundSelection: boundSel,
        boundSession,
        deleteRange: (tx, sel, r) => {
          tx.text.delete({
            at: { anchor: sel.anchor, focus: sel.focus },
            root: r,
          });
          const after = editor.read.selection();
          return after?.kind === 'text' ? after.anchor : sel.anchor;
        },
        editor,
        fallbackPoint: targetPt,
        html,
        isCancelled,
        root: normViewRoot,
      });
      if (!res.applied && !res.cancelled && !res.vetoed && text) {
        commitDropText(text);
      }
    });
    return;
  }
  commitDropText(text);
}

export function tryRevealExternalTextOverlay(
  ctx: {
    readonly el: HTMLDivElement;
    readonly externalTextRuntime: {
      readonly hasEntryAtLeafPath: (path: Path) => boolean;
      readonly scrollIntoView: (
        path: Path,
        sel: { readonly anchor: number; readonly focus: number }
      ) => DOMRect | null;
    };
    readonly normViewRoot: string | undefined;
    readonly origPortReveal?: (target: unknown, options?: unknown) => boolean;
    readonly resolvedScrollContainer: HTMLElement | null | undefined;
  },
  target: unknown,
  opts?: { readonly scrollMargin?: { readonly top?: number } }
): boolean {
  const {
    el,
    externalTextRuntime,
    normViewRoot,
    origPortReveal,
    resolvedScrollContainer,
  } = ctx;
  const isScrollableOverflow = (ov: string | undefined): boolean =>
    ov === 'auto' || ov === 'scroll' || ov === 'overlay';
  const tryRevealExternalText = (
    revealTarget: unknown,
    revealOpts?: { readonly scrollMargin?: { readonly top?: number } }
  ): boolean => {
    let targetPath: Path | null = null;
    let extSel: { readonly anchor: number; readonly focus: number } | null =
      null;
    if (Array.isArray(revealTarget) && typeof revealTarget[0] === 'number') {
      targetPath = revealTarget as Path;
      extSel = { anchor: 0, focus: 0 };
    } else if (revealTarget && typeof revealTarget === 'object') {
      const rec = revealTarget as Record<string, unknown>;
      if (
        rec.anchor &&
        rec.focus &&
        typeof rec.anchor === 'object' &&
        typeof rec.focus === 'object'
      ) {
        const a = rec.anchor as Point & { readonly root?: string };
        const f = rec.focus as Point & { readonly root?: string };
        const rawTargetRoot =
          typeof rec.root === 'string'
            ? rec.root
            : typeof a.root === 'string'
              ? a.root
              : typeof f.root === 'string'
                ? f.root
                : undefined;
        const tRoot = rawTargetRoot === 'main' ? undefined : rawTargetRoot;
        if (tRoot === normViewRoot && Array.isArray(a.path)) {
          if (Array.isArray(f.path) && pathEquals(a.path, f.path)) {
            targetPath = a.path;
            extSel = { anchor: a.offset, focus: f.offset };
          } else if (externalTextRuntime.hasEntryAtLeafPath(a.path)) {
            targetPath = a.path;
            extSel = { anchor: a.offset, focus: a.offset };
          }
        }
      } else if (Array.isArray(rec.path) && typeof rec.offset === 'number') {
        targetPath = rec.path as Path;
        extSel = { anchor: rec.offset, focus: rec.offset };
      }
    }
    if (!targetPath || !extSel || targetPath.length === 0) return false;
    if (
      !externalTextRuntime.hasEntryAtLeafPath(targetPath) &&
      !(
        targetPath.length === 1 &&
        externalTextRuntime.hasEntryAtLeafPath([targetPath[0], 0])
      )
    ) {
      return false;
    }
    origPortReveal?.([targetPath[0]]);
    const rect = externalTextRuntime.scrollIntoView(targetPath, extSel);
    if (rect) {
      const win = el.ownerDocument.defaultView;
      const marginTop = revealOpts?.scrollMargin?.top ?? 0;
      let curTop = rect.top;
      let curBottom = rect.bottom;
      const scrollers: HTMLElement[] = [];
      const seen = new Set<HTMLElement>();
      if (
        resolvedScrollContainer &&
        resolvedScrollContainer !== el.ownerDocument.documentElement
      ) {
        scrollers.push(resolvedScrollContainer);
        seen.add(resolvedScrollContainer);
      }
      if (win?.getComputedStyle) {
        let cur: HTMLElement | null = el;
        while (
          cur &&
          cur !== el.ownerDocument.body &&
          cur !== el.ownerDocument.documentElement
        ) {
          if (
            !seen.has(cur) &&
            isScrollableOverflow(win.getComputedStyle(cur).overflowY) &&
            cur.scrollHeight > cur.clientHeight + 1
          ) {
            scrollers.push(cur);
            seen.add(cur);
          }
          cur = cur.parentElement;
        }
      }
      for (const scroller of scrollers) {
        const sr = scroller.getBoundingClientRect();
        const visTop = sr.top + scroller.clientTop + marginTop;
        const visBot = sr.top + scroller.clientTop + scroller.clientHeight;
        let delta = 0;
        if (curTop < visTop) {
          delta = -(visTop - curTop + 8);
        } else if (curBottom > visBot) {
          delta = curBottom - visBot + 8;
        }
        if (delta !== 0) {
          const prevScrollTop = scroller.scrollTop;
          scroller.scrollTop = Math.max(0, prevScrollTop + delta);
          const actualDelta = scroller.scrollTop - prevScrollTop;
          curTop -= actualDelta;
          curBottom -= actualDelta;
        }
      }
      if (win) {
        const visTop = marginTop;
        const visBot = win.innerHeight;
        if (curTop < visTop) {
          win.scrollBy(0, -(visTop - curTop + 8));
        } else if (curBottom > visBot) {
          win.scrollBy(0, curBottom - visBot + 8);
        }
      }
    }
    return true;
  };
  return tryRevealExternalText(target, opts);
}

export function createInactiveSelectionDecorationSource(
  editor: Editor,
  inactiveSelectionStore: InactiveSelectionStore,
  root: string | undefined
): StructuralDecorationSource {
  const normRoot = root === 'main' ? undefined : root;
  return {
    id: '__editor_inactive_selection__',
    observe: ({ refresh }) => {
      const unsubStore = inactiveSelectionStore.subscribe(() => {
        refresh();
      });
      const unsubEditor = editor.subscribe((commit) => {
        if (
          inactiveSelectionStore.getSnapshot() &&
          (commit.selectionChanged || commit.docChanged)
        ) {
          refresh();
        }
      });
      return () => {
        unsubStore();
        unsubEditor();
      };
    },
    read: ({ entry: [node, path] }) => {
      if (!inactiveSelectionStore.getSnapshot()) return [];
      const sel = editor.read.selection();
      if (!sel || sel.kind !== 'text') return [];
      const selRoot = sel.root === 'main' ? undefined : sel.root;
      if (selRoot !== normRoot) return [];
      const cmp = comparePoints(sel.anchor, sel.focus);
      if (cmp === 0) return [];
      const start = cmp <= 0 ? sel.anchor : sel.focus;
      const end = cmp <= 0 ? sel.focus : sel.anchor;
      if (!isTextNode(node)) return [];
      if (
        pathCompare(path, start.path) < 0 ||
        pathCompare(path, end.path) > 0
      ) {
        return [];
      }
      const aOff = pathEquals(path, start.path) ? start.offset : 0;
      const fOff = pathEquals(path, end.path) ? end.offset : node.text.length;
      if (fOff <= aOff) return [];
      return [
        {
          attributes: {
            'data-editor-inactive-selection': '',
            'data-inactive-selection': '',
          },
          key: `__editor_inactive_selection__:${path.join(',')}`,
          range: {
            anchor: { offset: aOff, path },
            focus: { offset: fOff, path },
          },
        },
      ];
    },
  };
}

export interface ExtendedRevealContext {
  readonly editor: Editor;
  readonly el: HTMLDivElement;
  readonly externalTextRuntime: {
    readonly getReal: () => unknown;
    readonly hasEntryAtLeafPath: (path: Path) => boolean;
    readonly scrollIntoView: (
      path: Path,
      sel: { readonly anchor: number; readonly focus: number }
    ) => DOMRect | null;
  };
  readonly handle: MountedEditorHandle;
  readonly hiddenBoundaryRegistry: HiddenBoundaryRegistry;
  readonly isPagedVirtualized: boolean;
  readonly normViewRoot: string | undefined;
  readonly origPortReveal?: (target: unknown, options?: unknown) => boolean;
  readonly origPortScrollIntoView?: (
    target?: unknown,
    opts?: { readonly scrollMargin?: { readonly top?: number } }
  ) => () => void;
  readonly pagedWidgetPinsRef: React.RefObject<Set<number>>;
  readonly paginationBridge:
    | import('./pagination-bridge').PaginationViewportBridge
    | null;
  readonly resolvedScrollContainer: HTMLElement | null | undefined;
  readonly setPromotedPagedIndexes: (indexes: readonly number[]) => void;
  readonly unmountedCtrl: {
    readonly resolveMainOwnerBlockIndex: (childRoot: string) => number | null;
    readonly syncSelectionPins: (nextIndices: readonly number[]) => void;
  } | null;
  readonly viewport: PlateViewProps['viewport'];
}

export function runExtendedReveal(
  ctx: ExtendedRevealContext,
  target: unknown,
  scrollOpts?: unknown
): boolean {
  const {
    editor,
    el,
    externalTextRuntime,
    handle,
    hiddenBoundaryRegistry,
    isPagedVirtualized,
    normViewRoot,
    origPortReveal,
    pagedWidgetPinsRef,
    paginationBridge,
    resolvedScrollContainer,
    setPromotedPagedIndexes,
    unmountedCtrl,
    viewport,
  } = ctx;
  const tryRevealExternalText = (
    t: unknown,
    opts?: { readonly scrollMargin?: { readonly top?: number } }
  ) =>
    externalTextRuntime.getReal()
      ? tryRevealExternalTextOverlay(
          {
            el,
            externalTextRuntime,
            normViewRoot,
            origPortReveal,
            resolvedScrollContainer,
          },
          t,
          opts
        )
      : false;
  const extractTargetRootForReveal = (
    candidate: unknown
  ): string | undefined => {
    if (!candidate || typeof candidate !== 'object') return undefined;
    const rec = candidate as Record<string, unknown>;
    const raw =
      typeof rec.root === 'string'
        ? rec.root
        : typeof (rec.anchor as { readonly root?: unknown } | undefined)
              ?.root === 'string'
          ? (rec.anchor as { readonly root?: string }).root
          : typeof (rec.focus as { readonly root?: unknown } | undefined)
                ?.root === 'string'
            ? (rec.focus as { readonly root?: string }).root
            : undefined;
    return raw === 'main' ? undefined : raw;
  };
  const extractTargetPathForReveal = (candidate: unknown): Path | null => {
    if (Array.isArray(candidate)) return candidate as Path;
    if (candidate && typeof candidate === 'object') {
      const rec = candidate as Record<string, unknown>;
      if (
        rec.anchor &&
        typeof rec.anchor === 'object' &&
        Array.isArray((rec.anchor as { readonly path?: unknown }).path)
      ) {
        return (rec.anchor as { readonly path: Path }).path;
      }
      if (Array.isArray(rec.path)) {
        return rec.path as Path;
      }
    }
    return null;
  };
  const tryRevealHiddenBoundary = (candidate: unknown): boolean => {
    if (hiddenBoundaryRegistry.entries.size === 0) return false;
    const targetPath = extractTargetPathForReveal(candidate);
    if (!targetPath || targetPath.length === 0) return false;
    let materialized = false;
    for (const entry of hiddenBoundaryRegistry.entries.values()) {
      if (isPathInHiddenBoundary(targetPath, entry)) {
        entry.onMaterialize?.({
          boundary: { boundaryId: entry.boundaryId },
          reason: 'reveal',
        });
        materialized = true;
      }
    }
    return materialized;
  };
  const shouldScroll = !(
    scrollOpts &&
    typeof scrollOpts === 'object' &&
    (scrollOpts as { readonly scroll?: unknown }).scroll === false
  );
  if (tryRevealExternalText(target)) return true;
  if (tryRevealHiddenBoundary(target)) return true;
  const targetPath = extractTargetPathForReveal(target);
  if (
    viewport &&
    typeof viewport.reveal === 'function' &&
    targetPath &&
    targetPath.length > 0 &&
    viewport.reveal(targetPath, 'auto')
  ) {
    return true;
  }
  const pagedPlan = isPagedVirtualized
    ? paginationBridge?.pagedViewportPlan
    : null;
  if (normViewRoot === undefined) {
    const targetRoot = extractTargetRootForReveal(target);
    if (targetRoot !== undefined) {
      const ownerIdx =
        unmountedCtrl?.resolveMainOwnerBlockIndex(targetRoot) ??
        findChildRootOwnerInEditor(editor, targetRoot)?.ownerPath[0] ??
        null;
      if (ownerIdx !== null) {
        if (pagedPlan) {
          setPromotedPagedIndexes([ownerIdx]);
          handle.pinBlock?.(ownerIdx, 'widget');
          pagedWidgetPinsRef.current.add(ownerIdx);
          if (shouldScroll) pagedPlan.scrollToPath([ownerIdx], 'center', 72);
          paginationBridge?.notifyMountedBlocksChanged();
        } else {
          unmountedCtrl?.syncSelectionPins([ownerIdx]);
          origPortReveal?.([ownerIdx], scrollOpts);
        }
      }
      const nestedViewport = getMountedRootViewport(editor, targetRoot);
      if (
        nestedViewport &&
        typeof nestedViewport.reveal === 'function' &&
        targetPath &&
        targetPath.length > 0 &&
        nestedViewport.reveal(targetPath, 'auto')
      ) {
        return true;
      }
      if (pagedPlan && ownerIdx !== null) return true;
    }
    if (
      pagedPlan &&
      targetPath &&
      targetPath.length > 0 &&
      typeof targetPath[0] === 'number'
    ) {
      const targetIdx = targetPath[0];
      setPromotedPagedIndexes([targetIdx]);
      handle.pinBlock?.(targetIdx, 'widget');
      pagedWidgetPinsRef.current.add(targetIdx);
      if (shouldScroll) pagedPlan.scrollToPath([targetIdx], 'center', 72);
      paginationBridge?.notifyMountedBlocksChanged();
      return true;
    }
  }
  return origPortReveal ? origPortReveal(target, scrollOpts) : false;
}

export function runExtendedScrollIntoView(
  ctx: ExtendedRevealContext,
  target: unknown,
  opts?: { readonly scrollMargin?: { readonly top?: number } }
): () => void {
  const {
    editor,
    el,
    externalTextRuntime,
    handle,
    hiddenBoundaryRegistry,
    isPagedVirtualized,
    normViewRoot,
    origPortReveal,
    origPortScrollIntoView,
    pagedWidgetPinsRef,
    paginationBridge,
    resolvedScrollContainer,
    setPromotedPagedIndexes,
    unmountedCtrl,
    viewport,
  } = ctx;
  const tryRevealExternalText = (
    t: unknown,
    o?: { readonly scrollMargin?: { readonly top?: number } }
  ) =>
    externalTextRuntime.getReal()
      ? tryRevealExternalTextOverlay(
          {
            el,
            externalTextRuntime,
            normViewRoot,
            origPortReveal,
            resolvedScrollContainer,
          },
          t,
          o
        )
      : false;
  const extractTargetRootForReveal = (
    candidate: unknown
  ): string | undefined => {
    if (!candidate || typeof candidate !== 'object') return undefined;
    const rec = candidate as Record<string, unknown>;
    const raw =
      typeof rec.root === 'string'
        ? rec.root
        : typeof (rec.anchor as { readonly root?: unknown } | undefined)
              ?.root === 'string'
          ? (rec.anchor as { readonly root?: string }).root
          : typeof (rec.focus as { readonly root?: unknown } | undefined)
                ?.root === 'string'
            ? (rec.focus as { readonly root?: string }).root
            : undefined;
    return raw === 'main' ? undefined : raw;
  };
  const extractTargetPathForReveal = (candidate: unknown): Path | null => {
    if (Array.isArray(candidate)) return candidate as Path;
    if (candidate && typeof candidate === 'object') {
      const rec = candidate as Record<string, unknown>;
      if (
        rec.anchor &&
        typeof rec.anchor === 'object' &&
        Array.isArray((rec.anchor as { readonly path?: unknown }).path)
      ) {
        return (rec.anchor as { readonly path: Path }).path;
      }
      if (Array.isArray(rec.path)) {
        return rec.path as Path;
      }
    }
    return null;
  };
  const tryRevealHiddenBoundary = (candidate: unknown): boolean => {
    if (hiddenBoundaryRegistry.entries.size === 0) return false;
    const targetPath = extractTargetPathForReveal(candidate);
    if (!targetPath || targetPath.length === 0) return false;
    let materialized = false;
    for (const entry of hiddenBoundaryRegistry.entries.values()) {
      if (isPathInHiddenBoundary(targetPath, entry)) {
        entry.onMaterialize?.({
          boundary: { boundaryId: entry.boundaryId },
          reason: 'reveal',
        });
        materialized = true;
      }
    }
    return materialized;
  };
  if (tryRevealExternalText(target, opts)) return () => {};
  tryRevealHiddenBoundary(target);
  const blockOpt = (opts as { readonly block?: unknown } | undefined)?.block;
  const revealAlign: 'auto' | 'center' | 'end' | 'start' =
    blockOpt === 'start' || blockOpt === 'center' || blockOpt === 'end'
      ? blockOpt
      : 'auto';
  const targetPath = extractTargetPathForReveal(target);
  if (
    viewport &&
    typeof viewport.reveal === 'function' &&
    targetPath &&
    targetPath.length > 0
  ) {
    viewport.reveal(targetPath, revealAlign);
  }
  const pagedPlan = isPagedVirtualized
    ? paginationBridge?.pagedViewportPlan
    : null;
  if (normViewRoot === undefined) {
    const targetRoot = extractTargetRootForReveal(target);
    if (targetRoot !== undefined) {
      const ownerIdx =
        unmountedCtrl?.resolveMainOwnerBlockIndex(targetRoot) ??
        findChildRootOwnerInEditor(editor, targetRoot)?.ownerPath[0] ??
        null;
      if (ownerIdx !== null) {
        if (pagedPlan) {
          setPromotedPagedIndexes([ownerIdx]);
          handle.pinBlock?.(ownerIdx, 'widget');
          pagedWidgetPinsRef.current.add(ownerIdx);
          pagedPlan.scrollToPath(
            [ownerIdx],
            'auto',
            opts?.scrollMargin?.top ?? 0
          );
          paginationBridge?.notifyMountedBlocksChanged();
        } else {
          unmountedCtrl?.syncSelectionPins([ownerIdx]);
          origPortReveal?.([ownerIdx]);
        }
      }
      const nestedViewport = getMountedRootViewport(editor, targetRoot);
      if (
        nestedViewport &&
        typeof nestedViewport.reveal === 'function' &&
        targetPath &&
        targetPath.length > 0
      ) {
        nestedViewport.reveal(targetPath, revealAlign);
      }
      if (pagedPlan) return () => {};
    }
    if (
      pagedPlan &&
      targetPath &&
      targetPath.length > 0 &&
      typeof targetPath[0] === 'number'
    ) {
      const targetIdx = targetPath[0];
      setPromotedPagedIndexes([targetIdx]);
      handle.pinBlock?.(targetIdx, 'widget');
      pagedWidgetPinsRef.current.add(targetIdx);
      pagedPlan.scrollToPath([targetIdx], 'auto', opts?.scrollMargin?.top ?? 0);
      paginationBridge?.notifyMountedBlocksChanged();
      return () => {};
    }
  }
  return origPortScrollIntoView
    ? origPortScrollIntoView(target, opts)
    : () => {};
}

export function computePagedRetainedIndexes(
  editor: Editor,
  mountedEditable: HTMLElement | null,
  emptyIndexes: readonly number[]
): readonly number[] {
  const next = new Set<number>();
  const resolveOwnerIdx = (childRoot: string): number | null => {
    let curRoot = childRoot;
    const seen = new Set<string>();
    while (curRoot && curRoot !== 'main' && !seen.has(curRoot)) {
      seen.add(curRoot);
      const owner = findChildRootOwnerInEditor(editor, curRoot);
      if (!owner || owner.ownerPath.length === 0) return null;
      if (owner.ownerRoot === 'main') return owner.ownerPath[0] ?? null;
      curRoot = owner.ownerRoot;
    }
    return null;
  };
  const sel = editor.read.selection();
  if (sel) {
    const selRoot =
      'root' in sel && typeof sel.root === 'string' && sel.root !== 'main'
        ? sel.root
        : undefined;
    if (selRoot !== undefined) {
      const ownerIdx = resolveOwnerIdx(selRoot);
      if (ownerIdx !== null) next.add(ownerIdx);
    } else if (sel.kind === 'text') {
      if (typeof sel.anchor.path[0] === 'number') {
        next.add(sel.anchor.path[0]);
      }
      if (typeof sel.focus.path[0] === 'number') {
        next.add(sel.focus.path[0]);
      }
    } else if (sel.kind === 'node') {
      for (const p of sel.paths) {
        if (typeof p[0] === 'number') next.add(p[0]);
      }
    }
  }
  const doc = mountedEditable?.ownerDocument;
  const activeEl = doc?.activeElement;
  if (activeEl instanceof HTMLElement && mountedEditable?.contains(activeEl)) {
    const nestedRootEl = activeEl.closest<HTMLElement>('[data-editor-root]');
    const nestedRootName = nestedRootEl?.getAttribute('data-editor-root');
    if (nestedRootName && nestedRootName !== 'main') {
      const ownerIdx = resolveOwnerIdx(nestedRootName);
      if (ownerIdx !== null) next.add(ownerIdx);
    }
  }
  if (next.size === 0) return emptyIndexes;
  return Array.from(next).sort((a, b) => a - b);
}

export function syncPagedViewportPins(
  handle: MountedEditorHandle,
  prevSet: Set<number>,
  nextIndexes: readonly number[],
  notifyMountedBlocksChanged: () => void
): void {
  const nextSet = new Set<number>(nextIndexes);
  let mutated = false;
  for (const prevIdx of prevSet) {
    if (!nextSet.has(prevIdx)) {
      handle.unpinBlock?.(prevIdx, 'widget');
      prevSet.delete(prevIdx);
      mutated = true;
    }
  }
  for (const idx of nextIndexes) {
    if (!prevSet.has(idx)) {
      handle.pinBlock?.(idx, 'widget');
      prevSet.add(idx);
      mutated = true;
    }
  }
  if (mutated) notifyMountedBlocksChanged();
}

export function attachNodeSelectionFocusHandlers(ctx: {
  readonly editor: Editor;
  readonly el: HTMLElement;
  readonly getNodeSelectionFocus: () => PlateViewProps['nodeSelectionFocus'];
  readonly inactiveCoordinator: {
    readonly resolveBlur: (
      store: InactiveSelectionStore,
      relatedTarget: EventTarget | null
    ) => void;
    readonly setVisible: (
      store: InactiveSelectionStore,
      visible: boolean
    ) => void;
  };
  readonly inactiveSelectionStore: InactiveSelectionStore;
  readonly isTargetWithinThisEditable: (target: EventTarget | null) => boolean;
  readonly setHadOwnFocus: (next: boolean) => void;
  readonly viewRootKey: string;
}): () => void {
  const {
    editor,
    el,
    getNodeSelectionFocus,
    inactiveCoordinator,
    inactiveSelectionStore,
    isTargetWithinThisEditable,
    setHadOwnFocus,
    viewRootKey,
  } = ctx;
  const onDocNodeFocusIn = (rawEv: Event) => {
    const nsf = resolveNodeSelectionFocusElement(getNodeSelectionFocus());
    if (
      !nsf ||
      !(rawEv.target instanceof Node) ||
      (rawEv.target !== nsf && !nsf.contains(rawEv.target))
    ) {
      return;
    }
    setHadOwnFocus(true);
    inactiveCoordinator.setVisible(inactiveSelectionStore, false);
    recordFocusedRootEditable(editor, viewRootKey, el);
    notifyRootFocusListeners(editor);
  };
  const onDocNodeFocusOut = (rawEv: Event) => {
    const nsf = resolveNodeSelectionFocusElement(getNodeSelectionFocus());
    if (
      !nsf ||
      !(rawEv.target instanceof Node) ||
      (rawEv.target !== nsf && !nsf.contains(rawEv.target))
    ) {
      return;
    }
    const ev = rawEv as FocusEvent;
    if (!isTargetWithinThisEditable(ev.relatedTarget)) {
      if (!(ev.target instanceof Node) || ev.target.isConnected) {
        setHadOwnFocus(false);
      }
      inactiveCoordinator.resolveBlur(inactiveSelectionStore, ev.relatedTarget);
    }
    notifyRootFocusListeners(editor);
  };
  el.ownerDocument.addEventListener('focusin', onDocNodeFocusIn, true);
  el.ownerDocument.addEventListener('focusout', onDocNodeFocusOut, true);
  return () => {
    el.ownerDocument.removeEventListener('focusin', onDocNodeFocusIn, true);
    el.ownerDocument.removeEventListener('focusout', onDocNodeFocusOut, true);
  };
}

export function applyRedrawBlocksToPortalState<
  T extends {
    readonly map: ReadonlyMap<NodeKey, WidgetHoleInfo>;
    readonly redrawAllGen: number;
    readonly redrawKeyGens: ReadonlyMap<string, number>;
  },
>(el: HTMLElement, prev: T, keys?: ReadonlyArray<string | number>): T {
  if (Array.isArray(keys) && keys.length > 0) {
    const keySet = new Set(keys.map(String));
    const nextGens = new Map(prev.redrawKeyGens);
    for (const ks of keySet) {
      nextGens.set(ks, (nextGens.get(ks) ?? 0) + 1);
    }
    for (const [holeKey, hole] of prev.map) {
      const holeKeyStr = String(holeKey);
      if (keySet.has(holeKeyStr)) continue;
      let cur: HTMLElement | null = hole.container.parentElement;
      while (cur && cur !== el) {
        const curKey =
          cur.getAttribute('data-editor-node-key') ??
          cur.getAttribute('data-widget-key') ??
          cur.getAttribute('data-node-key');
        if (curKey && keySet.has(curKey)) {
          nextGens.set(holeKeyStr, (nextGens.get(holeKeyStr) ?? 0) + 1);
          break;
        }
        cur = cur.parentElement;
      }
    }
    return { ...prev, redrawKeyGens: nextGens };
  }
  return { ...prev, redrawAllGen: prev.redrawAllGen + 1 };
}

export function snapshotPageGaps(el: HTMLElement): Map<string, string> | null {
  const gaps = new Map<string, string>();
  for (const child of Array.from(el.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const gapVal = child.getAttribute('data-editor-page-gap');
    if (gapVal === null) continue;
    const k =
      child.getAttribute('data-editor-node-key') ??
      child.getAttribute('data-widget-key') ??
      child.getAttribute('data-node-key');
    if (k) gaps.set(k, gapVal);
  }
  return gaps.size > 0 ? gaps : null;
}

export function restorePageGaps(
  el: HTMLElement,
  gaps: ReadonlyMap<string, string>
): void {
  for (const child of Array.from(el.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const k =
      child.getAttribute('data-editor-node-key') ??
      child.getAttribute('data-widget-key') ??
      child.getAttribute('data-node-key');
    const gap = k ? gaps.get(k) : undefined;
    if (gap !== undefined) {
      child.setAttribute('data-editor-page-gap', gap);
    }
  }
}

export function subscribePrintMedia(
  setIsPrinting: (next: boolean) => void
): () => void {
  const mql =
    typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
  const syncPrint = () => setIsPrinting(Boolean(mql?.matches));
  const onBeforePrint = () => setIsPrinting(true);
  const onAfterPrint = () => setIsPrinting(false);
  syncPrint();
  if (mql) {
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', syncPrint);
    } else {
      const legacyAdd: unknown = Reflect.get(mql, 'addListener');
      if (typeof legacyAdd === 'function') {
        (legacyAdd as (cb: () => void) => void).call(mql, syncPrint);
      }
    }
  }
  window.addEventListener('beforeprint', onBeforePrint);
  window.addEventListener('afterprint', onAfterPrint);
  return () => {
    if (mql) {
      if (typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', syncPrint);
      } else {
        const legacyRemove: unknown = Reflect.get(mql, 'removeListener');
        if (typeof legacyRemove === 'function') {
          (legacyRemove as (cb: () => void) => void).call(mql, syncPrint);
        }
      }
    }
    window.removeEventListener('beforeprint', onBeforePrint);
    window.removeEventListener('afterprint', onAfterPrint);
  };
}
