import React, {
  createElement,
  Fragment,
  useLayoutEffect,
  useMemo,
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
  type TextSelection,
  nodeElements,
  nodeNodes,
  nodeTexts,
  blockAt as plateBlockAt,
  blockCount,
  childrenGet,
  insertClipboardData,
  nodeGet,
  selectionGet,
  textDeleteAt,
  textInsertAt,
  nodesReplaceChildren,
} from '../../../core';
import {
  asObject,
  asString,
  getOrInit,
  isObj,
} from '../../../core/plugin-utils';
import {
  type DOMSpec,
  fromDOMPoint,
  getActiveElement,
  isComposingKeyEvent,
  isHotkey,
  type MountedBlockSlotView,
  type MountedEditorHandle,
  type WidgetHoleInfo,
} from '../../../dom';
import {
  createViewportRect,
  cutViewportRect,
  getFlatTreeParentElement,
  readOverlayClipRect,
  toViewportRect,
  type ViewportRect,
} from '../../../dom/clip-rect';
import {
  isCollapsedSelection,
  orderedSelectionPoints,
} from '../../../dom/input-helpers';
import { bindDecoratedPoints } from '../../../dom/input/decorated-points';
import {
  buildRuntimeDecoratorPluginCtx,
  hasDecoratorKind,
  invalidateRuntimeItems,
  isRuntimeDecoratorObserved,
  readRuntimeItems,
  renderDecoratedLeaf,
  resolveDecoratorRefreshBlocks,
  runtimeDecoratorOps,
  serializeStyleAttr,
  subscribeRuntimeDecoratorRefresh,
} from '../../../dom/mount-decorators';
import { caretPointFromCoords } from '../../../dom/pointer';
import { toDOMPoint } from '../../../dom/reconciler';
import { writeDOMSelectionPoints } from '../../../dom/selection-writes';
import { resolveSanitizedAttrs } from '../../../html/core-html';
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
  getBlockFirstPoint,
  getBlockLastPoint,
  getDocumentSelection,
  getFocusedContentRootCopy,
  getMountedRootViewport,
  getPreferredMountedRootEditable,
  getRootFirstPoint,
  getRootLastPoint,
  type HiddenBoundaryRegistry,
  type InactiveSelectionCoordinator,
  type InactiveSelectionStore,
  isEventOwnedByEditable,
  isInjectEntryDisabledInReadOnly,
  isNativeTextControlElement,
  isPathInHiddenBoundary,
  isStruckAuthoredNode,
  keepsSelectionVisibleTarget,
  matchesInjectTargetPlugin,
  MOUNTED_HANDLE_BY_EDITABLE,
  normalizeRoot,
  notifyRootFocusListeners,
  type PlateViewProps,
  recordFocusedRootEditable,
  resolveNodeSelectionFocusElement,
  setElementDisplay,
  type StructuralDecorationItem,
  type StructuralDecorationSource,
  writeSelectionToMountedEditable,
} from '../../../react/plate-view-lazy-shared';
import type {
  ExternalTextDecorationLike as ExternalTextDecoration,
  ExternalTextSelectionLike as ExternalTextSelection,
} from '../../../react/plate-view-shared';
import type { WidgetComponentProps } from '../../../react/widgets';
import {
  mainOwnerBlockIndex,
  resolveNativeNode,
} from '../../roots/react/view-interactions';
import { ManagedSlotHost } from './managed-slot-host';
import { OverlayLayer, PaginationBridgeSync } from './overlay-layer';

const RUNTIME_STRUCTURAL_DECO_ADAPTERS = new WeakMap<
  object,
  Map<string, StructuralDecorationSource>
>();
const PROTECTED_INJECT_ATTRS = new Set([
  'data-editor-keep-lines-together',
  'data-editor-keep-with-next',
  'data-editor-page-break-before',
  'data-editor-widow-control',
]);
const SCROLL_OV = /^(auto|scroll|overlay)$/;

type Attributes = Readonly<Record<string, unknown>>;
type Mark = Pick<CompiledMarkSpan, 'attrs' | 'className'> & {
  readonly key?: string;
  readonly rawAttributes?: Attributes;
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

const consume = (
  ev: Event,
  stop: 'immediate' | 'none' | 'prop' = 'immediate'
) => {
  // native-override: overlay, preview, decoration, and void-history handlers own these events
  ev.preventDefault();
  if (stop === 'immediate') ev.stopImmediatePropagation();
  else if (stop === 'prop') ev.stopPropagation();
};

function sliceLeafRange(
  path: Path,
  textLen: number,
  start: Point,
  end: Point
): readonly [number, number] | null {
  if (pathCompare(path, start.path) < 0 || pathCompare(path, end.path) > 0) {
    return null;
  }
  const a = pathEquals(path, start.path)
    ? Math.max(0, Math.min(start.offset, textLen))
    : 0;
  const b = pathEquals(path, end.path)
    ? Math.max(0, Math.min(end.offset, textLen))
    : textLen;
  return b > a ? [a, b] : null;
}

function resolvePointDOM(
  editable: HTMLElement,
  editor: Editor,
  normRoot: string | undefined,
  pt: Point,
  handle?: MountedEditorHandle | null
): readonly [Node, number] | null {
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
}

function mergeAttrRecords(
  base?: Attributes,
  override?: Attributes
): Attributes | undefined {
  if (!base) return override ? { ...override } : undefined;
  if (!override) return { ...base };
  const merged: Record<string, unknown> = { ...base, ...override };
  const cn = [
    asString(base.className)?.trim(),
    asString(override.className)?.trim(),
  ]
    .filter(Boolean)
    .join(' ');
  if (cn) merged.className = cn;
  if (isObj(base.style) && isObj(override.style)) {
    merged.style = { ...base.style, ...override.style };
  }
  return merged;
}

function readMarkAttrs(
  raw: Attributes | undefined,
  extraClass: unknown,
  runtime = false
) {
  let attrs: Record<string, string> | undefined;
  let className: string | undefined;
  const addClass = (v: string) => {
    if (!v.trim()) return;
    const n = runtime ? v.trim() : v;
    className = className ? `${className} ${n}` : n;
  };
  if (raw) {
    for (const [k, v] of Object.entries(raw)) {
      if (v == null || v === false) continue;
      if (k === 'className' && typeof v === 'string') addClass(v);
      else if (runtime && k === 'style' && isObj(v)) {
        const css = serializeStyleAttr(v);
        if (css) (attrs ??= {}).style = css;
      } else if (
        !(runtime && k === 'className') &&
        (typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean')
      ) {
        (attrs ??= {})[k] = String(v);
      }
    }
  }
  if (typeof extraClass === 'string') addClass(extraClass);
  return { attrs, className };
}

const withClass = (attrs: Attributes | undefined, cn: unknown) =>
  cn && !(attrs && 'className' in attrs) ? { ...attrs, className: cn } : attrs;

function externalDecoration(
  start: number,
  end: number,
  { key, rawAttributes }: Mark
): ExternalTextDecoration | null {
  if (
    end <= start ||
    (rawAttributes && 'data-editor-view-selection' in rawAttributes)
  ) {
    return null;
  }
  return {
    ...(rawAttributes && { attributes: rawAttributes }),
    end,
    ...(key !== undefined && { key }),
    start,
  };
}

function readMergedRuntimeLeafDecorations(
  editor: Editor,
  leaf: TextNode,
  path: Path,
  root?: string
) {
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  if (!runtimeDecorators.length) return [];
  const byPlugin = new Map<string, Attributes>();
  const addPluginAttrs = (key: string, dec: unknown) => {
    const attrs = asObject(asObject(dec)?.attributes);
    if (attrs) {
      const m = mergeAttrRecords(byPlugin.get(key), attrs);
      if (m) byPlugin.set(key, m);
    }
  };
  for (const e of runtimeDecorators) {
    if (e) addPluginAttrs(e.pluginKey, e.decorate);
  }
  for (const [k, p] of editor.kit.pluginsByKey) {
    addPluginAttrs(k, asObject(p.options)?.decorate);
  }

  let ancestors: Array<readonly [ElementNode, Path]> | null = null;
  const getAncestors = () => {
    if (ancestors) return ancestors;
    ancestors = [];
    for (let len = 1; len < path.length; len += 1) {
      const p = path.slice(0, len);
      const n = nodeGet(editor, p, root);
      if (n && isElementNode(n)) ancestors.push([n, p]);
    }
    return ancestors;
  };

  const out: Array<CompiledMarkSpan & Mark> = [];
  for (const entry of runtimeDecorators) {
    if (!entry) continue;
    const { decorate, pluginKey } = entry;
    const batches: Array<readonly unknown[]> = [];
    const collect = (node: Descendant, at: Path) => {
      try {
        const items = readRuntimeItems(editor, pluginKey, decorate, node, at);
        if (items.length) batches.push(items);
      } catch {
        // isolate failing plugin decorator
      }
    };
    collect(leaf, path);
    if (pluginKey !== 'code-highlight' && path.length > 1) {
      for (const [n, p] of getAncestors()) collect(n, p);
    }
    if (!batches.length) continue;
    const specAttrs = mergeAttrRecords(
      byPlugin.get(pluginKey),
      asObject(asObject(decorate)?.attributes)
    );
    const seen = batches.length > 1 ? new Set<string>() : null;
    for (const batch of batches) {
      for (const rec of batch) {
        if (
          !isObj(rec) ||
          rec.block === true ||
          rec.kind === 'widget' ||
          rec.kind === 'replace'
        ) {
          continue;
        }
        const { anchor, focus } = (rec.range ?? rec) as Partial<TextSelection>;
        if (
          typeof anchor?.offset !== 'number' ||
          typeof focus?.offset !== 'number'
        ) {
          continue;
        }
        let aOff = anchor.offset;
        let fOff = focus.offset;
        if (Array.isArray(anchor.path) && Array.isArray(focus.path)) {
          const [start, end] = orderedSelectionPoints({ anchor, focus });
          const sliced = sliceLeafRange(path, leaf.text.length, start, end);
          if (!sliced) continue;
          [aOff, fOff] = sliced;
        }
        const merged = mergeAttrRecords(
          specAttrs,
          asObject(rec.attributes ?? rec.attrs)
        );
        const { attrs, className } = readMarkAttrs(merged, rec.className, true);
        if (seen) {
          const dk =
            typeof rec.key === 'string'
              ? `k:${rec.key}:${aOff}:${fOff}`
              : `r:${aOff}:${fOff}:${className ?? ''}:${attrs ? JSON.stringify(attrs) : ''}`;
          if (seen.has(dk)) continue;
          seen.add(dk);
        }
        const rawAttributes = withClass(merged, className);
        out.push({
          anchorOffset: aOff,
          ...(attrs && { attrs }),
          ...(className && { className }),
          focusOffset: fOff,
          ...(typeof rec.key === 'string' && { key: rec.key }),
          ...(rawAttributes && { rawAttributes }),
        });
      }
    }
  }
  return out;
}

function createPlateRuntimeDecorateTextLeaf(
  editor: Editor,
  root?: string
): NonNullable<DOMSpec['decorateTextLeaf']> | undefined {
  if (!editor._runtimeDecorators?.length) return undefined;
  return (leaf, path) =>
    readMergedRuntimeLeafDecorations(editor, leaf, path, root);
}

function createExternalRuntimeDecorationReader(
  editor: Editor,
  root?: string
): (leaf: TextNode, path: Path) => readonly ExternalTextDecoration[] {
  return (leaf, path) => {
    const out: ExternalTextDecoration[] = [];
    for (const s of readMergedRuntimeLeafDecorations(
      editor,
      leaf,
      path,
      root
    )) {
      const d = externalDecoration(
        Math.min(s.anchorOffset, s.focusOffset),
        Math.max(s.anchorOffset, s.focusOffset),
        s
      );
      if (d) out.push(d);
    }
    return out;
  };
}

function adaptRuntimeBlockDecorator(
  decorate: unknown,
  pluginKey?: string
): StructuralDecorationSource | null {
  if (
    !decorate ||
    (typeof decorate !== 'object' && typeof decorate !== 'function')
  ) {
    return null;
  }
  const byPlugin = getOrInit(
    RUNTIME_STRUCTURAL_DECO_ADAPTERS,
    decorate,
    () => new Map<string, StructuralDecorationSource>()
  );
  const cacheKey = pluginKey ?? '';
  const cached = byPlugin.get(cacheKey);
  if (cached) return cached;
  const dec = decorate as StructuralDecorationSource;
  if (
    (!hasDecoratorKind(dec, 'widget') && !hasDecoratorKind(dec, 'replace')) ||
    (typeof decorate !== 'function' && typeof dec.read !== 'function')
  ) {
    return null;
  }
  const adapted: StructuralDecorationSource = {
    ...(typeof dec === 'object' && (dec.observe || dec.subscribe)
      ? {
          observe: ({ editor, refresh }) => {
            if (isRuntimeDecoratorObserved(editor, decorate)) {
              return subscribeRuntimeDecoratorRefresh(editor, (src, opts) => {
                if (src === decorate) refresh(opts);
              });
            }
            const invalidate = (opts?: unknown) => {
              invalidateRuntimeItems(editor, decorate, opts);
              refresh(opts);
            };
            const c1 = dec.observe?.({
              ...buildRuntimeDecoratorPluginCtx(editor, pluginKey),
              editor,
              refresh: invalidate,
            });
            const c2 = dec.subscribe?.(invalidate);
            return () => {
              c1?.();
              c2?.();
            };
          },
        }
      : {}),
    read: ({ editor, entry }) =>
      readRuntimeItems(editor, pluginKey, decorate, ...entry).filter(
        (item): item is StructuralDecorationItem =>
          isObj(item) && (item.kind === 'widget' || item.kind === 'replace')
      ),
  };
  byPlugin.set(cacheKey, adapted);
  return adapted;
}

function shouldBypassOverlayRefresh(
  editor: Editor,
  root: string | undefined,
  sources: readonly StructuralDecorationSource[],
  prev: CompiledStructuralDecorations,
  dirtyBlocks: readonly number[]
): boolean {
  if (
    prev.hasAny ||
    prev.markSpansByLeafPath.size > 0 ||
    prev.externalDecorationsByLeafPath.size > 0
  ) {
    return false;
  }
  for (const idx of dirtyBlocks) {
    const block = plateBlockAt(editor, idx, root);
    if (!block) continue;
    for (const [node, relPath] of nodeNodes([block])) {
      const path: Path = [idx, ...relPath.slice(1)];
      for (const source of sources) {
        if (typeof source.read !== 'function') continue;
        try {
          const items = source.read({ editor, entry: [node, path] });
          if (Array.isArray(items) && items.length > 0) return false;
        } catch {
          // ignore failing source
        }
      }
    }
  }
  return true;
}

const LAST_COMPILED_DECORATIONS = new WeakMap<
  Editor,
  Map<
    string,
    {
      readonly blockTotal: number;
      readonly compiled: CompiledStructuralDecorations;
      readonly sources: readonly StructuralDecorationSource[];
    }
  >
>();

function compileStructuralDecorations(
  editor: Editor,
  root: string | undefined,
  sources: readonly StructuralDecorationSource[],
  version: number,
  dirtyBlocks?: readonly number[] | null
): CompiledStructuralDecorations {
  const cacheKey = normalizeRoot(root) ?? '';
  const editorCache = getOrInit(
    LAST_COMPILED_DECORATIONS,
    editor,
    () => new Map()
  );
  if (!sources.length) {
    editorCache.delete(cacheKey);
    return EMPTY_STRUCTURAL_DECORATIONS;
  }
  const totalBlocks = blockCount(editor, root);
  const prevEntry = editorCache.get(cacheKey);
  const canPatch = Boolean(
    dirtyBlocks &&
    dirtyBlocks.length > 0 &&
    prevEntry &&
    prevEntry.sources === sources &&
    prevEntry.blockTotal === totalBlocks &&
    dirtyBlocks.every((idx) => !prevEntry.compiled.foldByBlockIndex.has(idx))
  );
  const children = canPatch ? null : childrenGet(editor, root);
  type Inline = {
    replaces: CompiledInlineReplace[];
    widgets: CompiledInlineWidget[];
  };
  type Bundle = {
    afterWidgets: CompiledBlockWidget[];
    beforeWidgets: CompiledBlockWidget[];
    fold: CompiledBlockFold | null;
    hasInline: boolean;
    inlineByRelPath: Map<string, Inline>;
    version: number;
  };
  const blockBundles = new Map<number, Bundle>();
  const foldByBlockIndex = new Map<number, CompiledBlockFold>();
  const atomicIntervals: CompiledInlineReplace[] = [];
  const markSpansByLeafPath = new Map<string, CompiledMarkSpan[]>();
  const externalDecorationsByLeafPath = new Map<
    string,
    ExternalTextDecoration[]
  >();
  const dirtySet = canPatch && dirtyBlocks ? new Set(dirtyBlocks) : null;
  if (dirtySet && prevEntry) {
    const prev = prevEntry.compiled;
    for (const [idx, bundle] of prev.blockBundles) {
      if (!dirtySet.has(idx)) {
        blockBundles.set(idx, bundle);
      }
    }
    for (const [idx, fold] of prev.foldByBlockIndex) {
      if (!dirtySet.has(idx)) foldByBlockIndex.set(idx, fold);
    }
    for (const [leafKey, spans] of prev.markSpansByLeafPath) {
      const bi = Number(leafKey.split(',', 1)[0]);
      if (!dirtySet.has(bi)) markSpansByLeafPath.set(leafKey, [...spans]);
    }
    for (const [leafKey, exts] of prev.externalDecorationsByLeafPath) {
      const bi = Number(leafKey.split(',', 1)[0]);
      if (!dirtySet.has(bi)) {
        externalDecorationsByLeafPath.set(leafKey, [...exts]);
      }
    }
  }
  const pending: Array<Mark & { end: Point; start: Point }> = [];
  let autoKey = 0;
  const nextKey = (p: string) => {
    autoKey += 1;
    return `${p}-${autoKey - 1}`;
  };
  const validIdx = (i: number) => i >= 0 && i < totalBlocks;
  const blockAt = (i: number) =>
    getOrInit(blockBundles, i, (): Bundle => ({
      afterWidgets: [],
      beforeWidgets: [],
      fold: null,
      hasInline: false,
      inlineByRelPath: new Map(),
      version,
    }));
  const inlineAt = (path: Path) => {
    const b = blockAt(path[0]);
    b.hasInline = true;
    return getOrInit(
      b.inlineByRelPath,
      path.slice(1).join(','),
      (): Inline => ({ replaces: [], widgets: [] })
    );
  };
  const addMark = (path: Path, start: number, end: number, mark: Mark) => {
    if (end <= start) return;
    const key = path.join(',');
    const { attrs, className } = mark;
    if (attrs || className) {
      getOrInit(markSpansByLeafPath, key, () => []).push({
        anchorOffset: start,
        ...(attrs && { attrs }),
        ...(className && { className }),
        focusOffset: end,
      });
    }
    const ext = externalDecoration(start, end, mark);
    if (ext) getOrInit(externalDecorationsByLeafPath, key, () => []).push(ext);
  };

  const entriesToWalk = (function* entriesToWalk(): Generator<
    readonly [Descendant, Path]
  > {
    if (dirtySet) {
      for (const idx of dirtySet) {
        const block = plateBlockAt(editor, idx, root);
        if (!block) continue;
        for (const [node, relPath] of nodeNodes([block])) {
          yield [node, [idx, ...relPath.slice(1)]];
        }
      }
      return;
    }
    if (children) {
      for (const entry of nodeNodes(children)) yield entry;
    }
  })();

  let needsFullRecompile = false;
  for (const [node, path] of entriesToWalk) {
    for (const source of sources) {
      if (typeof source.read !== 'function') continue;
      let items: readonly StructuralDecorationItem[] | void;
      try {
        items = source.read({ editor, entry: [node, path] });
      } catch {
        continue;
      }
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const { kind } = item;
        const side = typeof item.side === 'number' ? item.side : 1;
        if (kind === 'widget' && item.block === true) {
          const atPath = Array.isArray(item.at) ? item.at : path;
          const idx = atPath.length === 1 ? atPath[0] : -1;
          if (!validIdx(idx) || typeof item.render !== 'function') continue;
          if (dirtySet && !dirtySet.has(idx)) {
            needsFullRecompile = true;
            break;
          }
          const b = blockAt(idx);
          (side < 0 ? b.beforeWidgets : b.afterWidgets).push({
            attributes: item.attributes,
            blockIndex: idx,
            key: item.key ?? nextKey('bw'),
            render: item.render,
            side,
          });
        } else if (kind === 'replace' && item.block === true) {
          const fp = Array.isArray(item.from)
            ? item.from
            : item.range?.anchor?.path;
          const tp = Array.isArray(item.to) ? item.to : item.range?.focus?.path;
          if (!fp?.length || !tp?.length) continue;
          const fromIndex = Math.max(0, Math.min(fp[0], tp[0]));
          const toIndex = Math.min(totalBlocks - 1, Math.max(fp[0], tp[0]));
          if (fromIndex > toIndex) continue;
          if (dirtySet) {
            needsFullRecompile = true;
            break;
          }
          const fold: CompiledBlockFold = {
            attributes: item.attributes,
            copyPolicy: item.copyPolicy === 'exclude' ? 'exclude' : 'model',
            fromIndex,
            key: item.key ?? nextKey('fold'),
            render: item.render,
            toIndex,
          };
          for (let i = fromIndex; i <= toIndex; i += 1) {
            if (!foldByBlockIndex.has(i)) {
              foldByBlockIndex.set(i, fold);
              blockAt(i).fold = fold;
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
            typeof item.render !== 'function' ||
            !validIdx(atPt.path[0])
          ) {
            continue;
          }
          if (dirtySet && !dirtySet.has(atPt.path[0])) {
            needsFullRecompile = true;
            break;
          }
          inlineAt(atPt.path).widgets.push({
            attributes: item.attributes,
            key: item.key ?? nextKey('iw'),
            offset: atPt.offset,
            path: atPt.path,
            render: item.render,
            side,
          });
        } else if (kind === 'replace' && !item.block) {
          const { range } = item;
          if (!range?.anchor || !range?.focus) continue;
          const [start, end] = orderedSelectionPoints(range);
          if (
            !pathEquals(start.path, end.path) ||
            start.path.length < 2 ||
            end.offset <= start.offset ||
            !validIdx(start.path[0])
          ) {
            continue;
          }
          if (dirtySet && !dirtySet.has(start.path[0])) {
            needsFullRecompile = true;
            break;
          }
          const rep = {
            attributes: item.attributes,
            endOffset: end.offset,
            key: item.key ?? nextKey('ir'),
            path: start.path,
            render: item.render,
            startOffset: start.offset,
          };
          inlineAt(start.path).replaces.push(rep);
        } else if (kind === undefined || kind === 'mark') {
          const { anchor, focus } = item.range ?? item;
          if (!Array.isArray(anchor?.path) || !Array.isArray(focus?.path)) {
            continue;
          }
          const [start, end] = orderedSelectionPoints({ anchor, focus });
          const { attrs, className } = readMarkAttrs(
            item.attributes,
            item.className
          );
          if (
            !attrs &&
            !className &&
            (!item.attributes || !Object.keys(item.attributes).length)
          ) {
            continue;
          }
          const single = pathEquals(start.path, end.path);
          if (
            dirtySet &&
            (!dirtySet.has(start.path[0]) || !dirtySet.has(end.path[0]))
          ) {
            needsFullRecompile = true;
            break;
          }
          const mark = {
            attrs,
            className,
            key: item.key,
            rawAttributes: withClass(
              item.attributes,
              single ? item.className : className
            ),
          };
          if (single) addMark(start.path, start.offset, end.offset, mark);
          else pending.push({ ...mark, end, start });
        }
      }
      if (needsFullRecompile) break;
    }
    if (needsFullRecompile) break;
  }
  if (needsFullRecompile) {
    return compileStructuralDecorations(editor, root, sources, version, null);
  }

  if (pending.length) {
    const walkChildren = children ?? childrenGet(editor, root);
    for (const mark of pending) {
      for (const [leaf, path] of nodeTexts(walkChildren, {
        from: mark.start.path,
        to: mark.end.path,
      })) {
        const sliced = sliceLeafRange(
          path,
          leaf.text.length,
          mark.start,
          mark.end
        );
        if (sliced) addMark(path, sliced[0], sliced[1], mark);
      }
    }
  }

  const decoratedBlockIndices = new Set(blockBundles.keys());
  if (
    !decoratedBlockIndices.size &&
    !markSpansByLeafPath.size &&
    !externalDecorationsByLeafPath.size
  ) {
    editorCache.set(cacheKey, {
      blockTotal: totalBlocks,
      compiled: EMPTY_STRUCTURAL_DECORATIONS,
      sources,
    });
    return EMPTY_STRUCTURAL_DECORATIONS;
  }

  const parts: string[] = [];
  for (const [leafKey, spans] of markSpansByLeafPath) {
    for (const s of spans) {
      const aSig = s.attrs
        ? Object.entries(s.attrs)
            .map(([k, v]) => `${k}=${v ?? ''}`)
            .join(',')
        : '';
      parts.push(
        `${leafKey}:${s.anchorOffset}-${s.focusOffset}:${s.className ?? ''}:${aSig}`
      );
    }
  }

  for (const [idx, bundle] of blockBundles) {
    const shouldSort = !dirtySet || dirtySet.has(idx);
    if (shouldSort) {
      bundle.beforeWidgets.sort((a, b) => a.side - b.side);
      bundle.afterWidgets.sort((a, b) => a.side - b.side);
    }
    for (const inline of bundle.inlineByRelPath.values()) {
      if (shouldSort) {
        inline.widgets.sort((a, b) => a.offset - b.offset || a.side - b.side);
        inline.replaces.sort(
          (a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset
        );
        let cursor = -1;
        inline.replaces = inline.replaces.filter((rep) => {
          if (rep.startOffset < cursor) return false;
          cursor = rep.endOffset;
          return true;
        });
      }
      for (const rep of inline.replaces) atomicIntervals.push(rep);
    }
  }

  const compiled: CompiledStructuralDecorations = {
    atomicIntervals,
    blockBundles,
    decoratedBlockIndices,
    externalDecorationsByLeafPath,
    foldByBlockIndex,
    hasAny: decoratedBlockIndices.size > 0,
    markSignature: parts.join('|'),
    markSpansByLeafPath,
    version,
  };
  editorCache.set(cacheKey, {
    blockTotal: totalBlocks,
    compiled,
    sources,
  });
  return compiled;
}

function renderDecoratedLeafPieces(
  text: string,
  relPathStr: string,
  replaces: readonly CompiledInlineReplace[],
  widgets: readonly CompiledInlineWidget[]
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const emitWidgets = (pos: number, before: boolean) => {
    for (const w of widgets) {
      if (w.offset === pos && (before ? w.side < 0 : w.side >= 0)) {
        out.push(
          createElement(
            'span',
            decoHostProps(w.key, {
              'data-editor-decoration-offset': w.offset,
              'data-editor-decoration-side': w.side,
              'data-editor-decoration-widget': 'true',
              'data-editor-leaf-rel-path': relPathStr,
              key: `iw-${w.key}`,
            }),
            w.render()
          )
        );
      }
    }
  };
  const pushSlice = (key: string, slice: string, child: React.ReactNode) =>
    out.push(
      createElement(
        'span',
        {
          'data-editor-leaf-rel-path': relPathStr,
          'data-editor-leaf-slice': slice,
          key,
        },
        child
      )
    );

  if (!text.length) {
    emitWidgets(0, true);
    pushSlice(
      `sl-${relPathStr}-0`,
      '0:0',
      createElement('br', { 'data-editor-br': 'true' })
    );
    emitWidgets(0, false);
    return out;
  }

  let pos = 0;
  let repIdx = 0;
  while (pos < text.length) {
    emitWidgets(pos, true);
    const rep =
      repIdx < replaces.length && replaces[repIdx].startOffset === pos
        ? replaces[repIdx]
        : null;
    if (rep) {
      repIdx += 1;
      out.push(
        createElement(
          'span',
          decoHostProps(rep.key, {
            'data-editor-decoration-replace': 'true',
            'data-editor-leaf-rel-path': relPathStr,
            'data-editor-replace-end': rep.endOffset,
            'data-editor-replace-start': rep.startOffset,
            key: `ir-${rep.key}`,
          }),
          rep.render?.() ?? null
        )
      );
      pos = Math.min(text.length, rep.endOffset);
      if (pos < text.length) emitWidgets(pos, false);
      continue;
    }
    let next = text.length;
    if (repIdx < replaces.length && replaces[repIdx].startOffset > pos) {
      next = Math.min(next, replaces[repIdx].startOffset);
    }
    for (const w of widgets) {
      if (w.offset > pos && w.offset < next) next = w.offset;
    }
    if (next <= pos) break;
    pushSlice(
      `sl-${relPathStr}-${pos}-${next}`,
      `${pos}:${next}`,
      text.slice(pos, next)
    );
    pos = next;
    if (pos < text.length) emitWidgets(pos, false);
  }
  emitWidgets(text.length, true);
  emitWidgets(text.length, false);
  return out;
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
    w.render()
  );

function DecoratedBlockPortal({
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
  const isFoldCont = Boolean(fold && blockIndex > fold.fromIndex);
  const detachContent = Boolean(fold || hasInline);

  useLayoutEffect(() => {
    if (!detachContent) return undefined;
    const detachable =
      contentDOM &&
      contentDOM.getAttribute('data-editor-decorated-content') !== 'true';
    const prevParent = detachable ? contentDOM.parentNode : null;
    const prevNext = detachable ? contentDOM.nextSibling : null;
    if (detachable && prevParent) contentDOM.remove();
    let prevDisplay = '';
    const unbind =
      hostEl && hasInline && !fold ? bindDecoratedPoints(hostEl) : undefined;
    if (hostEl) {
      if (fold) {
        hostEl.setAttribute('data-editor-void', 'true');
        hostEl.setAttribute('contenteditable', 'false');
        if (isFoldCont) {
          prevDisplay = hostEl.style.display;
          setElementDisplay(hostEl, 'none');
        }
      } else if (hasInline) {
        hostEl.setAttribute('data-editor-decorated-block', 'true');
      }
    }
    return () => {
      unbind?.();
      if (hostEl) {
        if (fold) {
          hostEl.removeAttribute('data-editor-void');
          hostEl.removeAttribute('contenteditable');
          if (isFoldCont) setElementDisplay(hostEl, prevDisplay);
        } else if (hasInline) {
          hostEl.removeAttribute('data-editor-decorated-block');
        }
      }
      if (contentDOM && prevParent && !contentDOM.parentNode) {
        if (prevNext?.parentNode === prevParent) prevNext.before(contentDOM);
        else prevParent.appendChild(contentDOM);
      }
    };
  }, [contentDOM, detachContent, fold, hasInline, hostEl, isFoldCont]);

  if (isFoldCont) return null;
  let content: React.ReactNode;
  if (fold) {
    content = createElement(
      'div',
      decoHostProps(fold.key, {
        ...fold.attributes,
        'data-editor-decoration-block': 'true',
        'data-editor-decoration-replace': 'true',
        key: `fold-${fold.key}`,
      }),
      fold.render?.() ?? null
    );
  } else if (hasInline) {
    const inlineChildren: React.ReactNode[] = [];
    for (const [leaf, path] of nodeTexts(hole.node.children)) {
      const key = path.join(',');
      const entry = blockDeco.inlineByRelPath.get(key);
      inlineChildren.push(
        ...renderDecoratedLeafPieces(
          leaf.text,
          key,
          entry?.replaces ?? [],
          entry?.widgets ?? []
        )
      );
    }
    content = createElement(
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
    );
  } else {
    content = createElement(WidgetComponent, {
      contentDOM: hole.contentDOM,
      editor,
      node: hole.node,
      nodeKey: hole.key,
    });
  }
  return createElement(
    Fragment,
    null,
    ...blockDeco.beforeWidgets.map(renderBlockWidgetEl),
    content,
    ...blockDeco.afterWidgets.map(renderBlockWidgetEl)
  );
}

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
        } else {
          setTimeout(() => check(false), 0);
        }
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

function InactiveSelectionOverlay({
  editable,
  editor,
  root,
}: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly root: string | undefined;
}): React.ReactElement | null {
  const portalHost = useMemo(() => new ManagedSlotHost(editable), [editable]);
  const [state, setState] = useState<{
    readonly clipRect: ViewportRect;
    readonly rect: ViewportRect;
  } | null>(null);

  useLayoutEffect(() => {
    const normRoot = normalizeRoot(root);
    const measure = () => {
      const sel = editable.isConnected ? selectionGet(editor) : null;
      const clipRect =
        sel?.kind === 'text' &&
        normalizeRoot(sel.root) === normRoot &&
        isCollapsedSelection(sel) &&
        readOverlayClipRect(editable);
      const aDom =
        clipRect && resolvePointDOM(editable, editor, normRoot, sel.anchor);
      if (!clipRect || !aDom) {
        setState(null);
        return;
      }
      const range = editable.ownerDocument.createRange();
      try {
        range.setStart(aDom[0], aDom[1]);
        range.setEnd(aDom[0], aDom[1]);
      } catch {
        setState(null);
        return;
      }
      const raw =
        Array.from(range.getClientRects()).find(
          (r) => r.height > 0 || r.width > 0
        ) ?? range.getBoundingClientRect();
      let box: ViewportRect | null = null;
      if (raw && (raw.height > 0 || raw.width > 0)) {
        box = toViewportRect(raw);
      } else {
        const hostEl =
          aDom[0].nodeType === 1
            ? (aDom[0] as HTMLElement)
            : aDom[0].parentElement;
        const hr = hostEl?.getBoundingClientRect();
        if (hr && hr.height > 0) {
          box = createViewportRect(hr.left, hr.top, hr.left, hr.bottom);
        }
      }
      setState(
        box && cutViewportRect(box, clipRect) ? { clipRect, rect: box } : null
      );
    };
    return portalHost.mount(measure, (refresh) => editor.subscribe(refresh));
  }, [editable, editor, portalHost, root]);

  if (!state) return null;
  const { clipRect, rect } = state;
  return createPortal(
    createElement('span', {
      'aria-hidden': 'true',
      contentEditable: false,
      'data-editor-inactive-selection-caret': '',
      'data-editor-root-chrome-ignore': 'true',
      style: {
        clipPath: `inset(${clipRect.top - rect.top}px calc(100% - ${clipRect.right - rect.left}px) calc(100% - ${clipRect.bottom - rect.top}px) ${clipRect.left - rect.left}px)`,
        height: Math.max(rect.height, 1),
        left: rect.left,
        pointerEvents: 'none',
        position: 'fixed',
        top: rect.top,
      },
    }),
    portalHost.element,
    'inactive-selection-caret'
  );
}

function observeDecorationSources(
  decorationSources: readonly StructuralDecorationSource[],
  editor: Editor,
  triggerRefresh: (hint?: unknown) => void,
  triggerInitialRefresh?: () => void
): () => void {
  const cleanups: Array<() => void> = [];
  let hasObserver = false;
  const attach = (fn: () => (() => void) | void) => {
    try {
      hasObserver = true;
      const d = fn();
      if (typeof d === 'function') cleanups.push(d);
    } catch {
      // isolate source observer errors
    }
  };
  for (const s of decorationSources) {
    const { observe, subscribe } = s;
    if (typeof observe === 'function') {
      attach(() => observe({ editor, refresh: triggerRefresh }));
    }
    if (typeof subscribe === 'function') {
      attach(() => subscribe(triggerRefresh));
    }
  }
  if (hasObserver) (triggerInitialRefresh ?? triggerRefresh)();
  return () => {
    for (const d of cleanups) {
      try {
        d();
      } catch {
        // ignore cleanup errors
      }
    }
  };
}

type FlushDecoratedEditableCtx = {
  readonly dirtyBlockIndices?: readonly number[] | null;
  readonly editor: Editor;
  readonly el: HTMLDivElement | null;
  readonly handle: MountedEditorHandle | null;
  readonly inactiveSelectionActive: boolean;
  readonly inactiveSelectionJustCleared: boolean;
  readonly pointerDownInEditable: boolean;
  readonly root: string | undefined;
  readonly syncNativeInjectNodeProps: ((syncKeyed?: boolean) => void) | null;
};

function flushDecoratedEditable(
  ctx: FlushDecoratedEditableCtx
): (() => void) | undefined {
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
  const normRoot = normalizeRoot(root);
  const { docVersion } = editor.state;
  const readModel = () => {
    const sel = selectionGet(editor);
    return sel?.kind === 'text' && normalizeRoot(sel.root) === normRoot
      ? sel
      : null;
  };
  const getBlock = (i: number) => plateBlockAt(editor, i, normRoot);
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
  const { dirtyBlockIndices } = ctx;
  if (dirtyBlockIndices?.length) {
    handle?.flush({ blockIndices: dirtyBlockIndices });
  } else {
    handle?.flush();
    syncNativeInjectNodeProps?.(true);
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
    const aDom = resolvePointDOM(el, editor, normRoot, saved.anchor, handle);
    const fDom = resolvePointDOM(el, editor, normRoot, saved.focus, handle);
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

interface DecoAndAuthoredHandlersContext {
  readonly compiledDecorationsRef: React.RefObject<CompiledStructuralDecorations>;
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: React.RefObject<boolean>;
  readonly el: HTMLDivElement;
  readonly getContractDisposed: () => boolean;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly isPreviewOnlyRef: React.RefObject<boolean>;
  readonly root: string | undefined;
}

interface DecoAndAuthoredHandlersController {
  readonly cleanup: () => void;
  readonly runVoidHistoryKeyDown: (rawEv: Event) => void;
}

function attachDecoAndAuthoredHandlers(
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

  const onAuthoredNavKeyDown = (ev: KeyboardEvent) => {
    if (
      ev.defaultPrevented ||
      isComposingRef.current ||
      !isEventOwnedByEditable(el, ev.target)
    ) {
      return;
    }
    const { altKey, ctrlKey, key, metaKey, shiftKey } = ev;
    const docEdge =
      ctrlKey && !metaKey && !altKey && (key === 'Home' || key === 'End');
    if (
      !docEdge &&
      (ctrlKey ||
        metaKey ||
        altKey ||
        shiftKey ||
        (key !== 'ArrowLeft' && key !== 'ArrowRight'))
    ) {
      return;
    }
    const sel = selectionGet(editor);
    if (sel?.kind !== 'text' || normalizeRoot(sel.root) !== normRoot) return;
    let edge: Point | null;
    if (docEdge) {
      edge = (key === 'Home' ? getRootFirstPoint : getRootLastPoint)(
        editor,
        normRoot
      );
      if (!edge) return;
    } else {
      if (isCollapsedSelection(sel)) return;
      const right = key === 'ArrowRight';
      edge = orderedSelectionPoints(sel)[right ? 1 : 0];
      const idx = edge.path.at(-1) ?? 0;
      if (right) {
        if (edge.offset !== 0 || !idx) return;
      } else {
        const leaf = nodeGet(editor, edge.path, normRoot);
        if (!leaf || !isTextNode(leaf) || edge.offset !== leaf.text.length) {
          return;
        }
      }
      const neighbor = [...edge.path.slice(0, -1), idx + (right ? -1 : 1)];
      if (!isStruckAuthoredNode(nodeGet(editor, neighbor, normRoot))) return;
    }
    consume(ev);
    editor.tx(
      (tx) =>
        tx.setSelection({
          anchor: shiftKey ? sel.anchor : edge,
          focus: edge,
          kind: 'text',
          ...(normRoot !== undefined ? { root: normRoot } : {}),
        }),
      {
        origin: docEdge ? 'input:docEdgeNav' : 'input:collapseStruck',
        save: false,
      }
    );
  };

  const onDecoCopy = (ev: ClipboardEvent) => {
    const decos = compiledDecorationsRef.current;
    const sel =
      !ev.defaultPrevented && decos.hasAny ? selectionGet(editor) : null;
    if (
      sel?.kind !== 'text' ||
      isCollapsedSelection(sel) ||
      !ev.clipboardData
    ) {
      return;
    }
    const [from, to] = orderedSelectionPoints(sel);
    ev.clipboardData.setData(
      'text/plain',
      extractModelPlainTextForRange(
        childrenGet(editor, root),
        from,
        to,
        decos.foldByBlockIndex
      )
    );
    consume(ev, 'none');
  };

  const onDecoKeyDown = (ev: KeyboardEvent) => {
    const decos = compiledDecorationsRef.current;
    if (
      isComposingRef.current ||
      !decos.hasAny ||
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

    const remove = key === 'Delete' || key === 'Backspace';
    if (
      remove
        ? effectiveReadOnlyRef.current
        : key !== 'ArrowLeft' && key !== 'ArrowRight'
    ) {
      return;
    }
    const forward = key === 'ArrowRight' || key === 'Delete';
    const hit = decos.atomicIntervals.find(
      (iv) =>
        (forward ? iv.startOffset : iv.endOffset) === pt.offset &&
        pathEquals(iv.path, pt.path)
    );
    if (hit) {
      const { endOffset, path, startOffset } = hit;
      if (!remove) {
        move(
          { offset: forward ? endOffset : startOffset, path },
          forward ? 'input:decoArrowRight' : 'input:decoArrowLeft'
        );
        return;
      }
      consume(ev);
      editor.tx(
        (tx) => {
          textDeleteAt(
            tx,
            { offset: startOffset, path },
            endOffset - startOffset,
            root
          );
          tx.setSelection(caret({ offset: startOffset, path }));
        },
        {
          origin: forward
            ? 'input:decoDeleteAtomic'
            : 'input:decoBackspaceAtomic',
        }
      );
      return;
    }
    if (key !== 'Backspace' || pt.offset !== 0 || blockIdx <= 0) return;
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

  const ac = new AbortController();
  const cap = { capture: true, signal: ac.signal };
  for (const name of ['keydown', 'beforeinput', 'paste', 'cut', 'drop']) {
    el.addEventListener(name, onPreviewWriteGuard, cap);
  }
  el.addEventListener('keydown', onAuthoredNavKeyDown, cap);
  el.addEventListener('copy', onDecoCopy, cap);
  el.addEventListener('keydown', onDecoKeyDown, cap);
  el.addEventListener('keydown', onVoidHistoryKeyDown, { signal: ac.signal });
  return {
    cleanup: () => ac.abort(),
    runVoidHistoryKeyDown: onVoidHistoryKeyDown,
  };
}

interface NativeInjectController {
  readonly restore: () => void;
  readonly sync: (syncKeyed?: boolean) => void;
}

function createNativeInjectController(ctx: {
  readonly editor: Editor;
  readonly el: HTMLDivElement;
  readonly handle: MountedEditorHandle;
  readonly root: string | undefined;
  readonly viewRootKey: string;
}): NativeInjectController {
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
  type Injection = CompiledKit['injects'][number];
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
      for (const entry of editor.kit.injects ?? []) {
        const cfg = getCfg(entry);
        if (typeof cfg?.transformProps !== 'function') continue;
        const strip =
          ro && isInjectEntryDisabledInReadOnly(editor, entry.pluginKey);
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

type ExternalDrop = Pick<DragEvent, 'clientX' | 'clientY'> & {
  readonly dataTransfer: DataTransfer;
  readonly html: string;
  readonly text: string;
};

function applyExternalDrop(
  ctx: ViewOverlaysHostContext,
  { clientX, clientY, dataTransfer, text }: ExternalDrop
) {
  const { editor, el, normViewRoot: root } = ctx;
  const doc = el.ownerDocument;
  let dropPt: Point | null = null;
  if (clientX || clientY) {
    const hit = caretPointFromCoords(doc, clientX, clientY);
    if (hit && el.contains(hit.node) && isEventOwnedByEditable(el, hit.node)) {
      dropPt = fromDOMPoint(
        el,
        (i) => plateBlockAt(editor, i, root),
        hit.node,
        hit.offset
      );
    }
  }
  const sel = selectionGet(editor);
  const target = dropPt ??
    (sel?.kind === 'text' && normalizeRoot(sel.root) === root
      ? sel.anchor
      : null) ?? { offset: 0, path: [0, 0] };
  const focus = () => {
    if (doc.activeElement !== el) el.focus({ preventScroll: true });
  };
  const prepare = () => {
    const active = doc.activeElement;
    if (active instanceof HTMLElement && active !== el && el.contains(active)) {
      active.blur();
    }
    focus();
  };
  const caret = (pt: Point): TextSelection => ({
    anchor: pt,
    focus: pt,
    kind: 'text',
    ...(root !== undefined ? { root } : {}),
  });
  let inserted = false;
  prepare();
  if (dropPt) {
    editor.tx((tx) => tx.setSelection(caret(dropPt)), {
      origin: 'dom:drop',
      save: false,
    });
  }
  const before = editor.state.docVersion;
  inserted =
    insertClipboardData(editor, dataTransfer) ||
    editor.state.docVersion !== before;
  if (!inserted) {
    if (
      !text ||
      ctx.getContractDisposed() ||
      ctx.effectiveReadOnlyRef.current
    ) {
      return;
    }
    prepare();
    editor.tx(
      (tx) => {
        textInsertAt(
          tx,
          { offset: target.offset, path: target.path },
          text,
          root
        );
        tx.setSelection(
          caret({ offset: target.offset + text.length, path: target.path })
        );
      },
      { origin: 'dom:drop', tags: ['drop'] }
    );
  }
  focus();
  queueMicrotask(() => {
    if (el.isConnected) focus();
  });
}

function tryRevealExternalTextOverlay(
  ctx: ViewOverlaysHostContext,
  revealTarget: unknown,
  targetRoot: string | undefined,
  marginTop: number
): boolean {
  const { el, externalTextRuntime, normViewRoot } = ctx;
  const { origPortReveal, resolvedScrollContainer } = ctx.hostState;
  let targetPath: Path | null = null;
  let extSel: ExternalTextSelection | null = null;
  if (Array.isArray(revealTarget) && typeof revealTarget[0] === 'number') {
    targetPath = revealTarget as Path;
    extSel = { anchor: 0, focus: 0 };
  } else if (isObj(revealTarget)) {
    const a = asObject(revealTarget.anchor) as
      | (Point & { root?: string })
      | undefined;
    const f = asObject(revealTarget.focus) as
      | (Point & { root?: string })
      | undefined;
    if (a && f && targetRoot === normViewRoot && Array.isArray(a.path)) {
      if (Array.isArray(f.path) && pathEquals(a.path, f.path)) {
        targetPath = a.path;
        extSel = { anchor: a.offset, focus: f.offset };
      } else if (externalTextRuntime.real?.hasEntryAtLeafPath(a.path)) {
        targetPath = a.path;
        extSel = { anchor: a.offset, focus: a.offset };
      }
    } else if (
      Array.isArray(revealTarget.path) &&
      typeof revealTarget.offset === 'number'
    ) {
      targetPath = revealTarget.path as Path;
      extSel = { anchor: revealTarget.offset, focus: revealTarget.offset };
    }
  }
  if (
    !targetPath?.length ||
    !extSel ||
    (!externalTextRuntime.real?.hasEntryAtLeafPath(targetPath) &&
      !(
        targetPath.length === 1 &&
        externalTextRuntime.real?.hasEntryAtLeafPath([targetPath[0], 0])
      ))
  ) {
    return false;
  }
  origPortReveal?.([targetPath[0]]);
  const rect = externalTextRuntime.real?.scrollIntoView(targetPath, extSel);
  if (!rect) return true;

  const win = el.ownerDocument.defaultView;
  let curTop = rect.top;
  let curBot = rect.bottom;
  const scrollers = new Set<HTMLElement>();
  if (
    resolvedScrollContainer &&
    resolvedScrollContainer !== el.ownerDocument.documentElement
  ) {
    scrollers.add(resolvedScrollContainer);
  }
  if (win?.getComputedStyle) {
    for (
      let cur: HTMLElement | null = el;
      cur &&
      cur !== el.ownerDocument.body &&
      cur !== el.ownerDocument.documentElement;
      cur = cur.parentElement
    ) {
      if (
        SCROLL_OV.test(win.getComputedStyle(cur).overflowY) &&
        cur.scrollHeight > cur.clientHeight + 1
      ) {
        scrollers.add(cur);
      }
    }
  }
  for (const s of scrollers) {
    const sr = s.getBoundingClientRect();
    const vTop = sr.top + s.clientTop + marginTop;
    const vBot = sr.top + s.clientTop + s.clientHeight;
    const delta =
      curTop < vTop
        ? -(vTop - curTop + 8)
        : curBot > vBot
          ? curBot - vBot + 8
          : 0;
    if (delta) {
      const prev = s.scrollTop;
      s.scrollTop = Math.max(0, prev + delta);
      const moved = s.scrollTop - prev;
      curTop -= moved;
      curBot -= moved;
    }
  }
  if (win) {
    if (curTop < marginTop) win.scrollBy(0, -(marginTop - curTop + 8));
    else if (curBot > win.innerHeight) {
      win.scrollBy(0, curBot - win.innerHeight + 8);
    }
  }
  return true;
}

function createInactiveSelectionDecorationSource(
  editor: Editor,
  root: string | undefined
): StructuralDecorationSource {
  const normRoot = normalizeRoot(root);
  return {
    id: '__editor_inactive_selection__',
    observe: ({ refresh }) =>
      editor.subscribe((c) => {
        if (c.selectionChanged || c.docChanged) refresh();
      }),
    read: ({ entry: [node, path] }) => {
      if (!isTextNode(node)) return [];
      const sel = selectionGet(editor);
      if (
        sel?.kind !== 'text' ||
        normalizeRoot(sel.root) !== normRoot ||
        isCollapsedSelection(sel)
      ) {
        return [];
      }
      const [start, end] = orderedSelectionPoints(sel);
      const sliced = sliceLeafRange(path, node.text.length, start, end);
      return sliced
        ? [
            {
              attributes: { 'data-editor-inactive-selection': '' },
              key: `__editor_inactive_selection__:${path.join(',')}`,
              range: {
                anchor: { offset: sliced[0], path },
                focus: { offset: sliced[1], path },
              },
            },
          ]
        : [];
    },
  };
}

type ScrollOptions = { readonly scrollMargin?: { readonly top?: number } };
function runReveal(
  ctx: ViewOverlaysHostContext,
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
  if (
    ctx.externalTextRuntime.real &&
    tryRevealExternalTextOverlay(ctx, target, targetRoot, margin)
  ) {
    return handled;
  }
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

function syncPagedViewportPins(
  handle: MountedEditorHandle,
  prevSet: Set<number>,
  nextIndexes: readonly number[],
  notifyMountedBlocksChanged: () => void
): void {
  const nextSet = new Set(nextIndexes);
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

type PageGapSnapshot = Readonly<{
  margin: string;
  token: string;
}>;

function snapshotPageGaps(
  el: HTMLElement
): Map<string, PageGapSnapshot> | null {
  const gaps = new Map<string, PageGapSnapshot>();
  for (const ch of el.children) {
    const token = ch.getAttribute('data-editor-page-gap');
    const k = token !== null ? readDomNodeKeyAttr(ch) : null;
    if (k && token !== null) {
      const margin =
        ch instanceof HTMLElement
          ? ch.style.getPropertyValue('--editor-page-gap')
          : '';
      gaps.set(k, { margin, token });
    }
  }
  return gaps.size ? gaps : null;
}

function restorePageGaps(
  el: HTMLElement,
  gaps: ReadonlyMap<string, PageGapSnapshot>
): void {
  for (const ch of el.children) {
    const k = readDomNodeKeyAttr(ch);
    const gap = k ? gaps.get(k) : undefined;
    if (!gap) continue;
    ch.setAttribute('data-editor-page-gap', gap.token);
    if (gap.margin && ch instanceof HTMLElement) {
      ch.style.setProperty('--editor-page-gap', gap.margin);
    }
  }
}

function subscribePagedRetainedIndexes(
  editor: Editor,
  mountedEditable: HTMLElement | null,
  emptyIndexes: readonly number[],
  setRetained: React.Dispatch<React.SetStateAction<readonly number[]>>
): () => void {
  const syncRetained = () => {
    const next = new Set<number>();
    const addOwner = (r: string) => {
      const i = mainOwnerBlockIndex(editor, r);
      if (i !== null) next.add(i);
    };
    const addPath = ([i]: Path) => {
      if (typeof i === 'number') next.add(i);
    };
    const sel = selectionGet(editor);
    const root = sel && 'root' in sel ? normalizeRoot(sel.root) : undefined;
    if (root) addOwner(root);
    else if (sel?.kind === 'text') {
      addPath(sel.anchor.path);
      addPath(sel.focus.path);
    } else if (sel?.kind === 'node') {
      for (const p of sel.paths) addPath(p);
    }
    const active = mountedEditable?.ownerDocument.activeElement;
    if (active instanceof HTMLElement && mountedEditable?.contains(active)) {
      const focusedRoot = active
        .closest('[data-editor-root]')
        ?.getAttribute('data-editor-root');
      if (focusedRoot && focusedRoot !== root) addOwner(focusedRoot);
    }
    const sorted = next.size
      ? Array.from(next).sort((a, b) => a - b)
      : emptyIndexes;
    setRetained((prev) =>
      prev.length === sorted.length && prev.every((v, i) => v === sorted[i])
        ? prev
        : sorted
    );
  };
  syncRetained();
  const unsub = editor.subscribe(syncRetained);
  const doc = mountedEditable?.ownerDocument;
  doc?.addEventListener('focusin', syncRetained, true);
  return () => {
    unsub();
    doc?.removeEventListener('focusin', syncRetained, true);
  };
}

function resolveDecorationSources(
  editor: Editor,
  rawDecorationSources: readonly StructuralDecorationSource[] | null,
  inactiveSelectionDecorationSource: StructuralDecorationSource | null,
  prev: readonly StructuralDecorationSource[]
): readonly StructuralDecorationSource[] {
  const next: StructuralDecorationSource[] = rawDecorationSources
    ? [...rawDecorationSources]
    : [];
  for (const entry of editor._runtimeDecorators ?? []) {
    const adapted =
      entry && adaptRuntimeBlockDecorator(entry.decorate, entry.pluginKey);
    if (adapted) next.push(adapted);
  }
  if (inactiveSelectionDecorationSource) {
    next.push(inactiveSelectionDecorationSource);
  }
  return prev.length === next.length && prev.every((s, i) => s === next[i])
    ? prev
    : next;
}

function shouldRefreshDecorationsOnCommit(
  editor: Editor,
  root: string | undefined,
  decorationSources: readonly StructuralDecorationSource[],
  prevDecos: CompiledStructuralDecorations
): boolean {
  if (prevDecos.hasAny || prevDecos.externalDecorationsByLeafPath.size) {
    return true;
  }
  const next = compileStructuralDecorations(
    editor,
    root,
    decorationSources,
    prevDecos.version + 1
  );
  return (
    next.hasAny ||
    prevDecos.markSignature !== next.markSignature ||
    next.externalDecorationsByLeafPath.size > 0
  );
}

function syncCompiledDecorationsEffect(
  ctx: FlushDecoratedEditableCtx & {
    readonly compiledDecorations: CompiledStructuralDecorations;
    readonly isComposing: boolean;
    readonly prevStateRef: React.RefObject<{
      blocksKey: string | null;
      markSig: string | null;
      refreshSeq: number;
    }>;
    readonly runtimeRefreshSeq: number;
  }
): (() => void) | undefined {
  const { decoratedBlockIndices, markSignature } = ctx.compiledDecorations;
  const blocksKey = Array.from(decoratedBlockIndices)
    .sort((a, b) => a - b)
    .join(',');
  const prev = ctx.prevStateRef.current;
  const refreshSeq = ctx.runtimeRefreshSeq;
  const blocksChanged = blocksKey !== (prev.blocksKey ?? '');
  const changed =
    blocksChanged ||
    markSignature !== (prev.markSig ?? '') ||
    refreshSeq !== prev.refreshSeq;
  ctx.prevStateRef.current = { blocksKey, markSig: markSignature, refreshSeq };
  return changed && !ctx.isComposing
    ? flushDecoratedEditable(
        blocksChanged ? { ...ctx, dirtyBlockIndices: null } : ctx
      )
    : undefined;
}

export interface ViewOverlaysHostState {
  hadOwnFocus: boolean;
  handle: MountedEditorHandle | null;
  origPortReveal?: (target: unknown, options?: unknown) => boolean;
  origPortScrollIntoView?: (
    target?: unknown,
    opts?: ScrollOptions
  ) => () => void;
  resolvedScrollContainer?: HTMLElement | null;
}

export interface ViewOverlaysHostContext extends DecoAndAuthoredHandlersContext {
  readonly externalTextRuntime: import('../../../react/plate-view-shared').ExternalTextBridgeLike;
  readonly getUnmountedCtrl: () => Pick<
    import('../../pagination/react/unmounted-boundary-runtime').UnmountedBoundaryController,
    'resolveMainOwnerBlockIndex' | 'syncSelectionPins'
  > | null;
  readonly hiddenBoundaryRegistry: HiddenBoundaryRegistry;
  readonly hostState: ViewOverlaysHostState;
  readonly inactiveSelectionStore: InactiveSelectionStore;
  readonly isPagedVirtualizedRef: React.RefObject<boolean>;
  readonly isTargetWithinThisEditable: (target: EventTarget | null) => boolean;
  readonly normViewRoot: string | undefined;
  readonly pagedWidgetPinsRef: React.RefObject<Set<number>>;
  readonly paginationBridgeRef: import('../../../react/plate-view').ViewSession['paginationBridgeRef'];
  readonly propsRef: React.RefObject<PlateViewProps>;
  readonly setPortalState: React.Dispatch<React.SetStateAction<any>>;
  readonly setPromotedPagedIndexes: React.Dispatch<
    React.SetStateAction<readonly number[]>
  >;
  readonly viewRootKey: string;
}

function createViewOverlaysHost(ctx: ViewOverlaysHostContext) {
  let decoCtrl: DecoAndAuthoredHandlersController | null = null;
  let inactiveCoord: InactiveSelectionCoordinator | null = null;
  let unregInactive: (() => void) | null = null;
  let nativeInject: NativeInjectController | null = null;
  let nsfAc: AbortController | null = null;

  const ensureDeco = () => (decoCtrl ??= attachDecoAndAuthoredHandlers(ctx));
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
    applyExternalDrop: (payload: ExternalDrop) =>
      applyExternalDrop(ctx, payload),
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

export const overlayHost = {
  DecoratedBlockPortal,
  InactiveSelectionOverlay,
  OverlayLayer,
  PaginationBridgeSync,
  compileStructuralDecorations,
  createExternalRuntimeDecorationReader,
  createInactiveSelectionDecorationSource,
  createPlateRuntimeDecorateTextLeaf,
  createViewOverlaysHost,
  observeDecorationSources,
  renderDecoratedLeaf,
  resolveDecorationSources,
  resolveDecoratorRefreshBlocks,
  restorePageGaps,
  runtimeDecoratorOps,
  shouldBypassOverlayRefresh,
  shouldRefreshDecorationsOnCommit,
  snapshotPageGaps,
  subscribePagedRetainedIndexes,
  syncCompiledDecorationsEffect,
  syncPagedViewportPins,
};
