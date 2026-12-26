import React, { createElement, Fragment, useLayoutEffect } from 'react';

import {
  blockAt as plateBlockAt,
  blockCount,
  childrenGet,
  decorationFacet,
  type Descendant,
  type Editor,
  type ElementNode,
  facet,
  isElementNode,
  nodeGet,
  nodeNodes,
  nodeTexts,
  type Path,
  pathEquals,
  type Point,
  selectionGet,
  type TextNode,
  type TextSelection,
} from '../../../core';
import {
  asObject,
  asString,
  getOrInit,
  isObj,
} from '../../../core/plugin-utils';
import type { DOMSpec, MountedEditorHandle } from '../../../dom';
import { orderedSelectionPoints } from '../../../dom/input-helpers';
import { fromDOMPoint } from '../../../dom/input/controller';
import { setExcludedCopyBlocks } from '../../../dom/input/points';
import {
  buildRuntimeDecoratorPluginCtx,
  createRuntimeDecorateTextLeaf,
  hasDecoratorKind,
  invalidateRuntimeItems,
  isRuntimeDecoratorObserved,
  readRuntimeItems,
  renderDecoratedLeaf,
  resolveDecoratorRefreshBlocks,
  runtimeDecoratorOps,
  serializeStyleAttr,
  subscribeRuntimeDecoratorRefresh,
  syncInlineDecorationPortals,
} from '../../../dom/mount-decorators';
import { writeDOMSelectionPoints } from '../../../dom/selection-writes';
import type { WidgetHoleInfo } from '../../../dom/types';
import {
  type BlockDecorationBundle,
  comparePoints,
  type CompiledBlockFold,
  type CompiledBlockWidget,
  type CompiledInlineReplace,
  type CompiledInlineWidget,
  type CompiledMarkSpan,
  type CompiledStructuralDecorations,
  getDocumentSelection,
  normalizeRoot,
  type StructuralDecorationItem,
  type StructuralDecorationSource,
} from '../../../react/plate-view-lazy-shared';
import type { ExternalTextDecorationLike as ExternalTextDecoration } from '../../../react/plate-view-shared';
import type { WidgetComponentProps } from '../../../react/widgets';
import { resolvePointDOM, sliceLeafRange } from './inactive-selection';

const setDisp = (el: HTMLElement, v: string) => {
  el.style.display = v;
};

const EMPTY_MAP =
  /*#__PURE__*/
  new Map();
const EMPTY_SET =
  /*#__PURE__*/
  new Set();
export const EMPTY_STRUCTURAL_DECORATIONS: CompiledStructuralDecorations = {
  atomicIntervals: [],
  blockBundles: EMPTY_MAP,
  decoratedBlockIndices: EMPTY_SET as ReadonlySet<number>,
  externalDecorationsByLeafPath: EMPTY_MAP,
  foldByBlockIndex: EMPTY_MAP,
  hasAny: false,
  markSignature: '',
  markSpansByLeafPath: EMPTY_MAP,
  version: 0,
};

export {
  renderDecoratedLeaf,
  resolveDecoratorRefreshBlocks,
  runtimeDecoratorOps,
};

const RUNTIME_STRUCTURAL_DECO_ADAPTERS =
  /*#__PURE__*/
  new WeakMap<object, Map<string, StructuralDecorationSource>>();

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
  const runtimeDecorators = facet(editor, decorationFacet);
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
  for (const [k, opts] of editor.state.plugins.pluginOptions) {
    addPluginAttrs(k, asObject(opts)?.decorate);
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
        const items = readRuntimeItems(
          editor,
          pluginKey,
          decorate,
          node,
          at,
          true,
          root
        );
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

export function createPlateRuntimeDecorateTextLeaf(
  editor: Editor,
  root?: string
): NonNullable<DOMSpec['decorateTextLeaf']> | undefined {
  return createRuntimeDecorateTextLeaf(editor, root);
}

export function createExternalRuntimeDecorationReader(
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
          isObj(item) &&
          item.block === true &&
          (item.kind === 'widget' || item.kind === 'replace')
      ),
  };
  byPlugin.set(cacheKey, adapted);
  return adapted;
}

export function shouldBypassOverlayRefresh(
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

const LAST_COMPILED_DECORATIONS =
  /*#__PURE__*/
  new WeakMap<
    Editor,
    Map<
      string,
      {
        readonly blockTotal: number;
        readonly compiled: CompiledStructuralDecorations;
        readonly sources: readonly StructuralDecorationSource[];
        readonly version: number;
      }
    >
  >();
const COMPILED_PATCHED_BLOCKS =
  /*#__PURE__*/
  new WeakMap<CompiledStructuralDecorations, readonly number[] | null>();

export function compileStructuralDecorations(
  editor: Editor,
  root: string | undefined,
  sources: readonly StructuralDecorationSource[],
  version: number,
  dirtyBlocks?: readonly number[] | null,
  updateCache = true
): CompiledStructuralDecorations {
  const cacheKey = normalizeRoot(root) ?? '';
  const editorCache = getOrInit(
    LAST_COMPILED_DECORATIONS,
    editor,
    () => new Map()
  );
  if (!sources.length) {
    if (updateCache) {
      editorCache.delete(cacheKey);
      setExcludedCopyBlocks(editor, root, null);
    }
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
    prevEntry.version !== version &&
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
      if (!dirtySet.has(idx)) blockBundles.set(idx, bundle);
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
            !validIdx(atPt.path[0])
          ) {
            continue;
          }
          if (dirtySet && !dirtySet.has(atPt.path[0])) {
            needsFullRecompile = true;
            break;
          }
          const { attrs, className } = readMarkAttrs(
            item.attributes,
            item.className,
            true
          );
          const key = item.key ?? nextKey('iw');
          getOrInit(markSpansByLeafPath, atPt.path.join(','), () => []).push({
            anchorOffset: atPt.offset,
            ...(attrs && { attrs }),
            ...(className && { className }),
            focusOffset: atPt.offset,
            key,
            kind: 'widget',
            ...(typeof item.render === 'function' && { render: item.render }),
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
          const { attrs, className } = readMarkAttrs(
            item.attributes,
            item.className,
            true
          );
          const key = item.key ?? nextKey('ir');
          const atomic = item.atomic !== false;
          getOrInit(markSpansByLeafPath, start.path.join(','), () => []).push({
            anchorOffset: start.offset,
            atomic,
            ...(attrs && { attrs }),
            ...(className && { className }),
            focusOffset: end.offset,
            key,
            kind: 'replace',
            ...(typeof item.render === 'function' && { render: item.render }),
          });
          if (atomic) {
            atomicIntervals.push({
              attributes: item.attributes,
              endOffset: end.offset,
              key,
              path: start.path,
              render: item.render,
              startOffset: start.offset,
            });
          }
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
    return compileStructuralDecorations(
      editor,
      root,
      sources,
      version,
      null,
      updateCache
    );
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
    if (updateCache) {
      editorCache.set(cacheKey, {
        blockTotal: totalBlocks,
        compiled: EMPTY_STRUCTURAL_DECORATIONS,
        sources,
        version,
      });
      setExcludedCopyBlocks(editor, root, null);
    }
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
        `${leafKey}:${s.kind ?? 'm'}:${s.key ?? ''}:${s.anchorOffset}-${s.focusOffset}:${s.side ?? ''}:${s.className ?? ''}:${aSig}`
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
  COMPILED_PATCHED_BLOCKS.set(compiled, dirtySet ? [...dirtySet] : null);
  if (updateCache) {
    editorCache.set(cacheKey, {
      blockTotal: totalBlocks,
      compiled,
      sources,
      version,
    });
    const excluded = new Set<number>();
    for (const [idx, fold] of foldByBlockIndex) {
      if (fold.copyPolicy === 'exclude') excluded.add(idx);
    }
    setExcludedCopyBlocks(editor, root, excluded);
  }
  return compiled;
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

export function DecoratedBlockPortal({
  blockDeco,
  blockIndex,
  editor,
  hole,
  readOnly: _readOnly,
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
  const { fold } = blockDeco;
  const { contentDOM } = hole;
  const hostEl = hole.container.parentElement;
  const isFoldCont = Boolean(fold && blockIndex > fold.fromIndex);

  useLayoutEffect(() => {
    if (!fold) return undefined;
    const prevParent = contentDOM ? contentDOM.parentNode : null;
    const prevNext = contentDOM ? contentDOM.nextSibling : null;
    if (contentDOM && prevParent) contentDOM.remove();
    let prevDisplay = '';
    if (hostEl) {
      hostEl.setAttribute('data-editor-void', 'true');
      hostEl.setAttribute('contenteditable', 'false');
      if (fold.copyPolicy === 'exclude') {
        hostEl.setAttribute('data-editor-dom-coverage-copy-policy', 'exclude');
      }
      if (isFoldCont) {
        prevDisplay = hostEl.style.display;
        setDisp(hostEl, 'none');
      }
    }
    return () => {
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
        fold.render?.() ?? null
      )
    : createElement(WidgetComponent, {
        contentDOM: hole.contentDOM,
        editor,
        node: hole.node,
        nodeKey: hole.key,
      });
  return createElement(
    Fragment,
    null,
    ...blockDeco.beforeWidgets.map(renderBlockWidgetEl),
    content,
    ...blockDeco.afterWidgets.map(renderBlockWidgetEl)
  );
}

export function observeDecorationSources(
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

export type FlushDecoratedEditableCtx = {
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

export function resolveDecorationSources(
  editor: Editor,
  rawDecorationSources: readonly StructuralDecorationSource[] | null,
  inactiveSelectionDecorationSource: StructuralDecorationSource | null,
  prev: readonly StructuralDecorationSource[]
): readonly StructuralDecorationSource[] {
  const next: StructuralDecorationSource[] = rawDecorationSources
    ? [...rawDecorationSources]
    : [];
  for (const e of facet(editor, decorationFacet)) {
    const a = adaptRuntimeBlockDecorator(e.decorate, e.pluginKey);
    if (a) next.push(a);
  }
  if (inactiveSelectionDecorationSource) {
    next.push(inactiveSelectionDecorationSource);
  }
  return prev.length === next.length && prev.every((s, i) => s === next[i])
    ? prev
    : next;
}

export function shouldRefreshDecorationsOnCommit(
  editor: Editor,
  root: string | undefined,
  decorationSources: readonly StructuralDecorationSource[],
  prevDecos: CompiledStructuralDecorations,
  dirtyBlocks?: readonly number[] | null
): boolean {
  if (!decorationSources.length) return false;
  if (
    prevDecos.hasAny ||
    prevDecos.markSpansByLeafPath.size > 0 ||
    prevDecos.externalDecorationsByLeafPath.size > 0
  ) {
    return true;
  }
  const next = compileStructuralDecorations(
    editor,
    root,
    decorationSources,
    prevDecos.version + 1,
    dirtyBlocks,
    false
  );
  return (
    next.hasAny ||
    prevDecos.markSignature !== next.markSignature ||
    next.externalDecorationsByLeafPath.size > 0
  );
}

export function syncCompiledDecorationsEffect(
  ctx: FlushDecoratedEditableCtx & {
    readonly compiledDecorations: CompiledStructuralDecorations;
    readonly isComposing: boolean;
    readonly onFlushed?: () => void;
    readonly prevStateRef: React.RefObject<{
      blocksKey: string | null;
      markSig: string | null;
      refreshSeq: number;
    }>;
    readonly runtimeRefreshSeq: number;
  }
): (() => void) | undefined {
  const { decoratedBlockIndices, markSignature } = ctx.compiledDecorations;
  if (ctx.isComposing) return undefined;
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
  ctx.onFlushed?.();
  if (!changed) return undefined;
  ctx.prevStateRef.current = { blocksKey, markSig: markSignature, refreshSeq };
  const dirtyBlockIndices = blocksChanged
    ? null
    : (COMPILED_PATCHED_BLOCKS.get(ctx.compiledDecorations) ?? null);
  return flushDecoratedEditable({ ...ctx, dirtyBlockIndices });
}
