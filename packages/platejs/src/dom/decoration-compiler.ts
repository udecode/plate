import {
  blockAt as plateBlockAt,
  blockCount,
  childrenGet,
  decorationFacet,
  type Descendant,
  type Editor,
  editOnlyFacet,
  type ElementNode,
  facet,
  hasPlugin,
  HistoryReplayPort,
  injectFacet,
  type InjectFacetEntry,
  isElementNode,
  isTextNode,
  nodeElements,
  nodeGet,
  nodeNodes,
  nodeTexts,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  selectionGet,
  type TextNode,
  type TextSelection,
} from '../core';
import type { LeafDecorationSpan } from '../core/dom-html-shared';
import { editOnly } from '../core/edit-only';
import { asString, getOrInit, isObj } from '../core/plugin-utils';
import { resolveSanitizedAttrs, serializeStyle } from '../core/render-spec';
import { deleteExpandedTextRange } from '../core/tx-delete';
import { getTxDraft } from '../core/tx-internal';
import { getFlatTreeParentElement } from './clip-rect';
import { isComposingKeyEvent } from './composing-key';
import { isHotkey } from './hotkeys';
import {
  comparePoints,
  isCollapsedSelection,
  orderedSelectionPoints,
} from './input-helpers';
import { setExcludedCopyBlocks } from './input/points';
import {
  buildRuntimeDecoratorPluginCtx,
  createRuntimeDecorateTextLeaf,
  hasDecoratorKind,
  invalidateRuntimeItems,
  isRuntimeDecoratorObserved,
  readRuntimeItems,
  subscribeRuntimeDecoratorRefresh,
} from './mount-decorators';
import { getActiveElement } from './platform';
import { isEventOwnedByEditable } from './roots/state';
import type { MountedEditorHandle } from './types';

export interface ExternalTextDecoration {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly end: number;
  readonly key?: string;
  readonly start: number;
}

interface StructuralDecorationItem {
  readonly at?: Path | Point;
  readonly atomic?: boolean;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly block?: boolean;
  readonly className?: string;
  readonly copyPolicy?: 'exclude' | 'model';
  readonly from?: Path;
  readonly key?: string;
  readonly kind?: 'mark' | 'replace' | 'widget';
  readonly range?: { readonly anchor: Point; readonly focus: Point };
  readonly render?: () => unknown;
  readonly side?: number;
  readonly to?: Path;
  readonly [key: string]: unknown;
}

export interface StructuralDecorationSource {
  readonly observe?: (ctx: {
    readonly editor: Editor;
    readonly refresh: (hint?: unknown) => void;
  }) => (() => void) | void;
  readonly read?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [Descendant, Path];
  }) => readonly StructuralDecorationItem[] | void;
  readonly subscribe?: (
    refresh: (hint?: unknown) => void
  ) => (() => void) | void;
}

export interface CompiledBlockWidget {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly blockIndex: number;
  readonly key: string;
  readonly render: () => unknown;
  readonly side: number;
}

interface CompiledBlockFold {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly copyPolicy: 'exclude' | 'model';
  readonly fromIndex: number;
  readonly key: string;
  readonly render?: () => unknown;
  readonly toIndex: number;
}

interface CompiledInlineReplace {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly endOffset: number;
  readonly key: string;
  readonly path: Path;
  readonly render?: () => unknown;
  readonly startOffset: number;
}

interface CompiledInlineWidget {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly key: string;
  readonly offset: number;
  readonly path: Path;
  readonly render?: () => unknown;
  readonly side: number;
}

export interface BlockDecorationBundle {
  readonly afterWidgets: CompiledBlockWidget[];
  readonly beforeWidgets: CompiledBlockWidget[];
  fold: CompiledBlockFold | null;
  readonly hasInline: boolean;
  readonly inlineByRelPath: Map<
    string,
    { replaces: CompiledInlineReplace[]; widgets: CompiledInlineWidget[] }
  >;
  readonly version: number;
}

export interface CompiledStructuralDecorations {
  readonly atomicIntervals: readonly CompiledInlineReplace[];
  readonly blockBundles: ReadonlyMap<number, BlockDecorationBundle>;
  readonly decoratedBlockIndices: ReadonlySet<number>;
  readonly externalDecorationsByLeafPath: ReadonlyMap<
    string,
    readonly ExternalTextDecoration[]
  >;
  readonly foldByBlockIndex: ReadonlyMap<number, CompiledBlockFold>;
  readonly hasAny: boolean;
  readonly markSignature: string;
  readonly markSpansByLeafPath: ReadonlyMap<
    string,
    readonly LeafDecorationSpan[]
  >;
  readonly version: number;
}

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

const normRoot = (root?: string) => (root === 'main' ? undefined : root);

function sliceLeafRange(
  path: Path,
  len: number,
  start: Point,
  end: Point
): readonly [number, number] | null {
  if (pathCompare(path, start.path) < 0 || pathCompare(path, end.path) > 0) {
    return null;
  }
  const from = pathEquals(path, start.path)
    ? Math.max(0, Math.min(start.offset, len))
    : 0;
  const to = pathEquals(path, end.path)
    ? Math.max(0, Math.min(end.offset, len))
    : len;
  return to > from ? [from, to] : null;
}

type Attributes = Readonly<Record<string, unknown>>;
type Mark = {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly key?: string;
  readonly rawAttributes?: Attributes;
};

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
        const css = serializeStyle(v);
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

/** Reads runtime leaf decorations for external-text surfaces via the single DOM leaf compiler. */
export function createExternalRuntimeDecorationReader(
  editor: Editor,
  root?: string
): (leaf: TextNode, path: Path) => readonly ExternalTextDecoration[] {
  const leafDeco = createRuntimeDecorateTextLeaf(editor, root);
  if (!leafDeco) return () => [];
  return (leaf, path) => {
    const out: ExternalTextDecoration[] = [];
    for (const s of leafDeco(leaf, path)) {
      if (s.kind && s.kind !== 'mark') continue;
      const start = Math.min(s.anchorOffset, s.focusOffset);
      const end = Math.max(s.anchorOffset, s.focusOffset);
      const rawAttributes = withClass(s.attrs, s.className);
      const d = externalDecoration(start, end, {
        key: s.key,
        rawAttributes,
      });
      if (d) out.push(d);
    }
    return out;
  };
}

const RUNTIME_BLOCK_ADAPTERS =
  /*#__PURE__*/
  new WeakMap<object, Map<string, StructuralDecorationSource>>();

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
    RUNTIME_BLOCK_ADAPTERS,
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

export function resolveDecorationSources(
  editor: Editor,
  rawSources: readonly StructuralDecorationSource[] | null,
  extraSource: StructuralDecorationSource | null,
  prev: readonly StructuralDecorationSource[]
): readonly StructuralDecorationSource[] {
  const next: StructuralDecorationSource[] = rawSources ? [...rawSources] : [];
  for (const e of facet(editor, decorationFacet)) {
    const a = adaptRuntimeBlockDecorator(e.decorate, e.pluginKey);
    if (a) next.push(a);
  }
  if (extraSource) next.push(extraSource);
  return prev.length === next.length && prev.every((s, i) => s === next[i])
    ? prev
    : next;
}

export function observeDecorationSources(
  sources: readonly StructuralDecorationSource[],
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
  for (const s of sources) {
    const { observe } = s;
    if (typeof observe === 'function') {
      attach(() => observe({ editor, refresh: triggerRefresh }));
    }
    const { subscribe } = s;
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

const LAST_COMPILED =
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
export const COMPILED_PATCHED_BLOCKS =
  /*#__PURE__*/
  new WeakMap<CompiledStructuralDecorations, readonly number[] | null>();

function blockHasTextHost(editor: Editor, node: Descendant): boolean {
  if (isTextNode(node)) return true;
  if (editor.state.schema.isVoid(node.type)) return false;
  return node.children.some((c) => blockHasTextHost(editor, c));
}

/** Single unified structural decoration compiler (block widgets, folds, inline widgets/replaces/marks). */
export function compileStructuralDecorations(
  editor: Editor,
  root: string | undefined,
  sources: readonly StructuralDecorationSource[],
  version: number,
  dirtyBlocks?: readonly number[] | null,
  updateCache = true
): CompiledStructuralDecorations {
  const cacheKey = normRoot(root) ?? '';
  const editorCache = getOrInit(LAST_COMPILED, editor, () => new Map());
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
  const blockBundles = new Map<number, BlockDecorationBundle>();
  const foldByBlockIndex = new Map<number, CompiledBlockFold>();
  const atomicIntervals: CompiledInlineReplace[] = [];
  const markSpansByLeafPath = new Map<string, LeafDecorationSpan[]>();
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
    const id = autoKey;
    autoKey += 1;
    return `${p}-${id}`;
  };
  const validIdx = (i: number) => i >= 0 && i < totalBlocks;
  const blockAtBundle = (i: number) =>
    getOrInit(blockBundles, i, (): BlockDecorationBundle => ({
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
          const b = blockAtBundle(idx);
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
              blockAtBundle(i).fold = fold;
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
          const { anchor, focus } = (item.range ??
            item) as Partial<TextSelection>;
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
          const mark: Mark = {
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

  // Refuse folds that hide every text host in the root.
  if (foldByBlockIndex.size > 0 && totalBlocks > 0) {
    const list = children ?? childrenGet(editor, root);
    let anyTextHost = false;
    let anyUnfoldedTextHost = false;
    for (let i = 0; i < list.length; i += 1) {
      if (blockHasTextHost(editor, list[i])) {
        anyTextHost = true;
        if (!foldByBlockIndex.has(i)) {
          anyUnfoldedTextHost = true;
          break;
        }
      }
    }
    if (anyTextHost && !anyUnfoldedTextHost) {
      for (const idx of foldByBlockIndex.keys()) {
        const b = blockBundles.get(idx);
        if (b) {
          b.fold = null;
          if (
            !b.beforeWidgets.length &&
            !b.afterWidgets.length &&
            !b.hasInline
          ) {
            blockBundles.delete(idx);
          }
        }
      }
      foldByBlockIndex.clear();
    }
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
    if (!dirtySet || dirtySet.has(idx)) {
      bundle.beforeWidgets.sort((a, b) => a.side - b.side);
      bundle.afterWidgets.sort((a, b) => a.side - b.side);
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

export function shouldRefreshDecorationsOnCommit(
  editor: Editor,
  root: string | undefined,
  sources: readonly StructuralDecorationSource[],
  prev: CompiledStructuralDecorations,
  dirtyBlocks?: readonly number[] | null
): boolean {
  if (!sources.length) return false;
  if (
    prev.hasAny ||
    prev.markSpansByLeafPath.size > 0 ||
    prev.externalDecorationsByLeafPath.size > 0
  ) {
    return true;
  }
  const next = compileStructuralDecorations(
    editor,
    root,
    sources,
    prev.version + 1,
    dirtyBlocks,
    false
  );
  return (
    next.hasAny ||
    prev.markSignature !== next.markSignature ||
    next.externalDecorationsByLeafPath.size > 0
  );
}

const consumeEv = (
  ev: Event,
  stop: 'immediate' | 'none' | 'prop' = 'immediate'
) => {
  // native-override: block native browser handling when a decoration widget or fold intercepts the event
  ev.preventDefault();
  if (stop === 'immediate') ev.stopImmediatePropagation();
  else if (stop === 'prop') ev.stopPropagation();
};

const getBlockEdgePoint = (
  editor: Editor,
  idx: number,
  root: string | undefined,
  end: boolean
): Point | null => {
  const block = plateBlockAt(editor, idx, root);
  if (!block) return null;
  let result: Point | null = null;
  for (const [leaf, relPath] of nodeTexts([block])) {
    const pt: Point = {
      offset: end ? leaf.text.length : 0,
      path: [idx, ...relPath.slice(1)],
    };
    if (!end) return pt;
    result = pt;
  }
  return result;
};

export interface DecoHandlersEnv {
  readonly compiledDecorationsRef: {
    readonly current: CompiledStructuralDecorations;
  };
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: { readonly current: boolean };
  readonly el: HTMLDivElement;
  readonly getContractDisposed: () => boolean;
  readonly isComposingRef: { readonly current: boolean };
  readonly isNativeTextControl: (el: HTMLElement) => boolean;
  readonly isPreviewOnlyRef: { readonly current: boolean };
  readonly restoreFocusAfterVoidHistory?: (
    editor: Editor,
    targetRootKey: string,
    isBtn: boolean
  ) => void;
  readonly root: string | undefined;
}

/** Attaches DOM-level fold navigation, excluded-fold copy/cut, preview write guard, and void-history handlers. */
export function attachDecoHandlers(ctx: DecoHandlersEnv) {
  const {
    compiledDecorationsRef,
    editor,
    effectiveReadOnlyRef,
    el,
    isComposingRef,
    isNativeTextControl,
    isPreviewOnlyRef,
    restoreFocusAfterVoidHistory,
    root,
  } = ctx;
  const nr = normRoot(root);
  const caret = (pt: Point): TextSelection => ({
    anchor: pt,
    focus: pt,
    kind: 'text',
    ...(nr !== undefined ? { root: nr } : {}),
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
    consumeEv(ev);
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
      const target = getBlockEdgePoint(editor, idx, nr, !down) ?? {
        offset: 0,
        path: [idx, 0],
      };
      consumeEv(ev);
      editor.tx((tx) => tx.setSelection(caret(target)), {
        origin: down ? 'input:decoArrowDownFold' : 'input:decoArrowUpFold',
        save: false,
      });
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
    const first = fold && getBlockEdgePoint(editor, blockIdx, nr, false)?.path;
    if (!fold || !first || !pathEquals(first, pt.path)) return;
    consumeEv(ev);
    editor.tx(
      (tx) => {
        tx.removeNodes(
          [],
          fold.fromIndex,
          fold.toIndex - fold.fromIndex + 1,
          nr
        );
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
          (cur instanceof HTMLElement && isNativeTextControl(cur)) ||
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
    consumeEv(ev, 'prop');
    if (isRedo) historyPort.redo();
    else historyPort.undo();
    const selAfter = selectionGet(editor);
    if (!selAfter) return;
    const targetRootKey = selAfter.root ?? 'main';
    const isBtn = Boolean(
      rawTarget instanceof Element &&
      rawTarget.closest('button,[role="button"]')
    );
    restoreFocusAfterVoidHistory?.(editor, targetRootKey, isBtn);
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
      normRoot(sel.root) !== nr ||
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
    consumeEv(ev);
    const runs: Array<readonly [Point, Point]> = [];
    let runStart = -1;
    const flush = (runEnd: number) => {
      if (runStart < 0) return;
      const a =
        runStart === start
          ? from
          : (getBlockEdgePoint(editor, runStart, nr, false) ?? {
              offset: 0,
              path: [runStart, 0],
            });
      const b =
        runEnd === end
          ? to
          : (getBlockEdgePoint(editor, runEnd, nr, true) ?? {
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
    const blocks = childrenGet(editor, nr);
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
          const draft = getTxDraft(tx);
          for (let i = runs.length - 1; i >= 0; i -= 1) {
            const [a, b] = runs[i];
            if (draft) deleteExpandedTextRange(draft, a, b, nr);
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

const PROTECTED_INJECT_ATTRS =
  /*#__PURE__*/
  new Set([
    'data-editor-keep-lines-together',
    'data-editor-keep-with-next',
    'data-editor-page-break-before',
    'data-editor-widow-control',
  ]);

/** Synchronizes dynamic and keyed `injectFacet` node props onto native DOM elements. */
export function createNativeInjectController(ctx: {
  readonly editor: Editor;
  readonly el: HTMLDivElement;
  readonly handle: MountedEditorHandle;
  readonly matchesTarget: (
    targets: readonly unknown[] | undefined,
    type: string
  ) => boolean;
  readonly resolveNode: (node: ElementNode, path: Path) => HTMLElement | null;
  readonly root: string | undefined;
  readonly viewRootKey: string;
}) {
  const { editor, matchesTarget, resolveNode, root, viewRootKey } = ctx;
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
      const targets =
        entry.targetPlugins ??
        (entry.inject.targetPlugins as readonly unknown[] | undefined);
      if (!matchesTarget(targets, node.type)) continue;
      domNode ??= resolveNode(node, path);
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
          if (k === 'className' && typeof extra[k] === 'string') {
            for (const c of extra[k].split(/\s+/)) {
              if (c) domNode.classList.remove(c);
            }
          } else if (k === 'style' && isObj(extra[k])) {
            for (const sk of Object.keys(extra[k])) {
              domNode.style.removeProperty(
                sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
              );
            }
          } else if (!PROTECTED_INJECT_ATTRS.has(k)) {
            domNode.removeAttribute(k);
          }
        }
        continue;
      }
      const d = getOrInit(desiredMap, domNode, () => ({
        attrs: new Map(),
        classes: new Set(),
        styles: new Map(),
      }));
      const rawAttrs: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(extra)) {
        if (v == null || v === false || k === 'className' || k === 'style') {
          continue;
        }
        rawAttrs[k] =
          v === true
            ? ''
            : typeof v === 'string' || typeof v === 'number'
              ? String(v)
              : undefined;
      }
      const san = resolveSanitizedAttrs(
        rawAttrs,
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
        const css = serializeStyle(extra.style);
        for (const part of css.split(';')) {
          const idx = part.indexOf(':');
          if (idx > 0) {
            d.styles.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
          }
        }
      }
    }
  };

  const restoreMap = (applied: Map<HTMLElement, AppliedRec>) => {
    for (const [node, rec] of applied) {
      for (const c of rec.addedClasses) node.classList.remove(c);
      for (const [k, prev] of rec.prevAttrs) {
        if (prev === null) node.removeAttribute(k);
        else node.setAttribute(k, prev);
      }
      for (const [k, prev] of rec.prevStyles) {
        if (prev) node.style.setProperty(k, prev);
        else node.style.removeProperty(k);
      }
    }
    applied.clear();
  };

  const reconcile = (
    applied: Map<HTMLElement, AppliedRec>,
    desired: Map<HTMLElement, Desired>
  ) => {
    for (const [node, rec] of [...applied]) {
      if (desired.has(node)) continue;
      for (const c of rec.addedClasses) node.classList.remove(c);
      for (const [k, prev] of rec.prevAttrs) {
        if (prev === null) node.removeAttribute(k);
        else node.setAttribute(k, prev);
      }
      for (const [k, prev] of rec.prevStyles) {
        if (prev) node.style.setProperty(k, prev);
        else node.style.removeProperty(k);
      }
      applied.delete(node);
    }
    for (const [node, d] of desired) {
      const rec = getOrInit(applied, node, () => ({
        addedClasses: [],
        prevAttrs: new Map(),
        prevStyles: new Map(),
      }));
      for (const c of d.classes) {
        if (!node.classList.contains(c)) {
          node.classList.add(c);
          rec.addedClasses.push(c);
        }
      }
      for (const [k, v] of d.attrs) {
        if (!rec.prevAttrs.has(k)) rec.prevAttrs.set(k, node.getAttribute(k));
        if (node.getAttribute(k) !== v) node.setAttribute(k, v);
      }
      for (const [k, v] of d.styles) {
        if (!rec.prevStyles.has(k)) {
          rec.prevStyles.set(k, node.style.getPropertyValue(k));
        }
        if (node.style.getPropertyValue(k) !== v) node.style.setProperty(k, v);
      }
    }
  };

  return {
    restore: () => {
      restoreMap(appliedDynamic);
      restoreMap(appliedKeyed);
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
        const visit = (
          list: InjectFacetEntry[],
          target: typeof desired | null
        ) => {
          if (!list.length) return;
          for (const [n, p] of nodeElements(childrenGet(editor, root))) {
            collect(target, n, p, list);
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
