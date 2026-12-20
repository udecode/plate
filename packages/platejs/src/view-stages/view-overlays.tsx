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
  NodeApi,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type TextNode,
  type TextSelection,
} from '../core';
import { asObject, asString, getOrInit, isObj } from '../core/plugin-utils';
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
import {
  createViewportRect,
  cutViewportRect,
  readOverlayClipRect,
  toViewportRect,
  type ViewportRect,
} from '../dom/clip-rect';
import {
  orderedSelectionPoints,
  isCollapsedSelection,
} from '../dom/input-helpers';
import { bindDecoratedPoints } from '../dom/input/decorated-points';
import {
  buildRuntimeDecoratorPluginCtx,
  hasDecoratorKind,
  invalidateRuntimeItems,
  readRuntimeItems,
  serializeStyleAttr,
} from '../dom/mount-decorators';
import { toDOMPoint } from '../dom/reconciler';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import { resolveSanitizedAttrs } from '../html/core-html';
import type {
  ExternalTextDecoration,
  ExternalTextSelection,
} from '../react/external-text-host';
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
  getFocusedContentRootCopy,
  getPreferredMountedRootEditable,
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
  normalizeRoot,
  type PlateViewProps,
  notifyRootFocusListeners,
  recordFocusedRootEditable,
  resolveNodeSelectionFocusElement,
  setElementDisplay,
  type StructuralDecorationItem,
  type StructuralDecorationSource,
  writeSelectionToMountedEditable,
} from '../react/plate-view-lazy-shared';
import type { WidgetComponentProps } from '../react/widgets';
import { ManagedSlotHost } from './managed-slot-host';
import {
  mainOwnerBlockIndex,
  readCaretAt,
  resolveNativeNode,
} from './view-interactions';

export { OverlayLayer, PaginationBridgeSync } from './overlay-layer';

const RUNTIME_STRUCTURAL_DECO_ADAPTERS = new WeakMap<
  object,
  Map<string, StructuralDecorationSource>
>();

type Attributes = Readonly<Record<string, unknown>>;
type Mark = Pick<CompiledMarkSpan, 'attrs' | 'className'> & {
  readonly key?: string;
  readonly rawAttributes?: Attributes;
};
function mergeDecoratorAttrRecords(
  base?: Attributes,
  override?: Attributes
): Attributes | undefined {
  if (!base) return override ? { ...override } : undefined;
  if (!override) return { ...base };
  const merged: Record<string, unknown> = { ...base, ...override };
  const className = [
    asString(base.className)?.trim(),
    asString(override.className)?.trim(),
  ]
    .filter(Boolean)
    .join(' ');
  if (className) merged.className = className;
  if (isObj(base.style) && isObj(override.style)) {
    merged.style = { ...base.style, ...override.style };
  }
  return merged;
}

function collectPluginDecoratorAttrs(editor: Editor) {
  const byPlugin = new Map<string, Attributes>();
  const collect = (key: string, decorate: unknown) => {
    const attrs = asObject(asObject(decorate)?.attributes);
    if (!attrs) return;
    const merged = mergeDecoratorAttrRecords(byPlugin.get(key), attrs);
    if (merged) byPlugin.set(key, merged);
  };
  for (const entry of editor._runtimeDecorators ?? []) {
    if (entry) collect(entry.pluginKey, entry.decorate);
  }
  for (const [key, plugin] of editor.kit.pluginsByKey) {
    collect(key, asObject(plugin.options)?.decorate);
  }
  return byPlugin;
}

function readMarkAttrs(
  raw: Attributes | undefined,
  extraClass: unknown,
  runtime = false
) {
  let attrs: Record<string, string> | undefined;
  let className: string | undefined;
  const addClass = (value: string) => {
    if (!value.trim()) return;
    const name = runtime ? value.trim() : value;
    className = className ? `${className} ${name}` : name;
  };
  if (raw) {
    for (const [key, value] of Object.entries(raw)) {
      if (value == null || value === false) continue;
      if (key === 'className' && typeof value === 'string') addClass(value);
      else if (runtime && key === 'style' && isObj(value)) {
        const css = serializeStyleAttr(value);
        if (css) (attrs ??= {}).style = css;
      } else if (
        !(runtime && key === 'className') &&
        (typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean')
      ) {
        (attrs ??= {})[key] = String(value);
      }
    }
  }
  if (typeof extraClass === 'string') addClass(extraClass);
  return { attrs, className };
}

function withClass(attributes: Attributes | undefined, className: unknown) {
  return className && !(attributes && 'className' in attributes)
    ? { ...attributes, className }
    : attributes;
}

function externalDecoration(
  start: number,
  end: number,
  { rawAttributes, key }: Mark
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
  const pluginAttrsMap = collectPluginDecoratorAttrs(editor);
  const out: Array<CompiledMarkSpan & Mark> = [];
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
    const { decorate, pluginKey } = entry;
    const rawBatches: Array<readonly unknown[]> = [];
    const collect = (node: Descendant, at: Path) => {
      try {
        const items = readRuntimeItems(editor, pluginKey, decorate, node, at);
        if (items.length) rawBatches.push(items);
      } catch {
        // A failed decorator must not suppress the other plugins.
      }
    };
    collect(leaf, path);
    if (pluginKey !== 'code-highlight' && path.length > 1) {
      for (const [node, at] of getAncestorEntries()) collect(node, at);
    }
    if (!rawBatches.length) continue;
    const specAttrs = mergeDecoratorAttrRecords(
      pluginAttrsMap.get(pluginKey),
      asObject(asObject(decorate)?.attributes)
    );
    const seenInEntry = rawBatches.length > 1 ? new Set<string>() : null;

    for (const rawRanges of rawBatches) {
      for (const rec of rawRanges) {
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
        let anchorOffset = anchor.offset;
        let focusOffset = focus.offset;
        if (Array.isArray(anchor.path) && Array.isArray(focus.path)) {
          const [start, end] = orderedSelectionPoints({ anchor, focus });
          if (
            pathCompare(path, start.path) < 0 ||
            pathCompare(path, end.path) > 0
          ) {
            continue;
          }
          anchorOffset = pathEquals(path, start.path)
            ? Math.max(0, Math.min(start.offset, leaf.text.length))
            : 0;
          focusOffset = pathEquals(path, end.path)
            ? Math.max(0, Math.min(end.offset, leaf.text.length))
            : leaf.text.length;
          if (focusOffset <= anchorOffset) continue;
        }
        const mergedAttrs = mergeDecoratorAttrRecords(
          specAttrs,
          asObject(rec.attributes ?? rec.attrs)
        );
        const { attrs: cleanAttrs, className } = readMarkAttrs(
          mergedAttrs,
          rec.className,
          true
        );
        if (seenInEntry) {
          const dedupeKey =
            typeof rec.key === 'string'
              ? `k:${rec.key}:${anchorOffset}:${focusOffset}`
              : `r:${anchorOffset}:${focusOffset}:${className ?? ''}:${cleanAttrs ? JSON.stringify(cleanAttrs) : ''}`;
          if (seenInEntry.has(dedupeKey)) continue;
          seenInEntry.add(dedupeKey);
        }

        const rawAttributes = withClass(mergedAttrs, className);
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
    const out: ExternalTextDecoration[] = [];
    for (const span of spans) {
      const { anchorOffset, focusOffset } = span;
      const deco = externalDecoration(
        Math.min(anchorOffset, focusOffset),
        Math.max(anchorOffset, focusOffset),
        span
      );
      if (deco) out.push(deco);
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
  const cacheKey = pluginKey ?? '';
  const byPlugin = getOrInit(
    RUNTIME_STRUCTURAL_DECO_ADAPTERS,
    decorate,
    () => new Map<string, StructuralDecorationSource>()
  );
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
            const invalidate = (opts?: unknown) => {
              invalidateRuntimeItems(editor, decorate);
              refresh(opts);
            };
            const cleanup = dec.observe?.({
              ...buildRuntimeDecoratorPluginCtx(editor, pluginKey),
              editor,
              refresh: invalidate,
            });
            const unsubscribe = dec.subscribe?.(invalidate);
            return () => {
              cleanup?.();
              unsubscribe?.();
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

export function compileStructuralDecorations(
  editor: Editor,
  root: string | undefined,
  sources: readonly StructuralDecorationSource[],
  version: number
): CompiledStructuralDecorations {
  if (sources.length === 0) return EMPTY_STRUCTURAL_DECORATIONS;
  const children = editor.read.children(root);
  type Inline = {
    replaces: CompiledInlineReplace[];
    widgets: CompiledInlineWidget[];
  };
  type Bundle = {
    beforeWidgets: CompiledBlockWidget[];
    afterWidgets: CompiledBlockWidget[];
    inlineByRelPath: Map<string, Inline>;
    fold: CompiledBlockFold | null;
    hasInline: boolean;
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
  const pending: Array<Mark & { start: Point; end: Point }> = [];
  let autoKey = 0;
  const nextAutoKey = (prefix: string) => {
    const key = `${prefix}-${autoKey}`;
    autoKey += 1;
    return key;
  };
  const blockAt = (index: number) =>
    getOrInit(blockBundles, index, (): Bundle => ({
      beforeWidgets: [],
      afterWidgets: [],
      inlineByRelPath: new Map(),
      fold: null,
      hasInline: false,
      version,
    }));
  const inlineAt = (path: Path) => {
    const bundle = blockAt(path[0]);
    bundle.hasInline = true;
    return getOrInit(
      bundle.inlineByRelPath,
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
    const external = externalDecoration(start, end, mark);
    if (external) {
      getOrInit(externalDecorationsByLeafPath, key, () => []).push(external);
    }
  };
  for (const [node, path] of NodeApi.nodes(children)) {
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
          const bundle = blockAt(blockIdx);
          const side = typeof item.side === 'number' ? item.side : 1;
          const list = side < 0 ? bundle.beforeWidgets : bundle.afterWidgets;
          list.push({
            attributes: item.attributes,
            blockIndex: blockIdx,
            key: item.key ?? nextAutoKey('bw'),
            render: item.render,
            side,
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
              blockAt(idx).fold = fold;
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
          inlineAt(atPt.path).widgets.push({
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
          const [start, end] = orderedSelectionPoints(range);
          if (
            !pathEquals(start.path, end.path) ||
            start.path.length < 2 ||
            end.offset <= start.offset
          ) {
            continue;
          }
          const blockIdx = start.path[0];
          if (blockIdx < 0 || blockIdx >= children.length) continue;
          const replace = {
            attributes: item.attributes,
            endOffset: end.offset,
            key: item.key ?? nextAutoKey('ir'),
            path: start.path,
            render: item.render,
            startOffset: start.offset,
          };
          inlineAt(start.path).replaces.push(replace);
          atomicIntervals.push(replace);
        } else if (kind === undefined || kind === 'mark') {
          const { anchor, focus } = item.range ?? item;
          if (
            !anchor ||
            !focus ||
            !Array.isArray(anchor.path) ||
            !Array.isArray(focus.path)
          ) {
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
          else pending.push({ ...mark, start, end });
        }
      }
    }
  }
  for (const mark of pending) {
    const { start, end } = mark;
    for (const [leaf, path] of NodeApi.texts(children, {
      from: start.path,
      to: end.path,
    })) {
      addMark(
        path,
        pathEquals(path, start.path) ? start.offset : 0,
        pathEquals(path, end.path) ? end.offset : leaf.text.length,
        mark
      );
    }
  }
  const decoratedBlockIndices = new Set(blockBundles.keys());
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

  const bySide = (a: CompiledBlockWidget, b: CompiledBlockWidget) =>
    a.side - b.side;
  for (const {
    beforeWidgets,
    afterWidgets,
    inlineByRelPath,
  } of blockBundles.values()) {
    beforeWidgets.sort(bySide);
    afterWidgets.sort(bySide);
    for (const inline of inlineByRelPath.values()) {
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
    const unbindPoints =
      hostEl && hasInline && !fold ? bindDecoratedPoints(hostEl) : undefined;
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
      unbindPoints?.();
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

  if (isFoldContinuation) return null;
  const before = blockDeco.beforeWidgets.map(renderBlockWidgetEl);
  let content: React.ReactNode;
  if (fold) {
    content = createElement(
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
    );
  } else if (hasInline) {
    const inlineChildren: React.ReactNode[] = [];
    for (const [leaf, path] of NodeApi.texts(hole.node.children)) {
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
    ...before,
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

type OverlayBoxRect = ViewportRect;

export function InactiveSelectionOverlay({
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
    readonly clipRect: OverlayBoxRect;
    readonly rect: OverlayBoxRect;
  } | null>(null);

  useLayoutEffect(() => {
    const normRoot = normalizeRoot(root);
    const measure = () => {
      const sel = editable.isConnected && editor.read.selection();
      const clipRect =
        sel &&
        sel.kind === 'text' &&
        normalizeRoot(sel.root) === normRoot &&
        isCollapsedSelection(sel) &&
        readOverlayClipRect(editable);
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
      const aDom = toDOMPoint(slotView, sel.anchor, null, getBlock);
      if (!aDom || !aDom[0].isConnected || !editable.contains(aDom[0])) {
        setState(null);
        return;
      }
      const doc = editable.ownerDocument;
      const range = doc.createRange();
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
      let caretBox: OverlayBoxRect | null = null;
      if (raw && (raw.height > 0 || raw.width > 0)) {
        caretBox = toViewportRect(raw);
      } else {
        const hostEl =
          aDom[0].nodeType === 1
            ? (aDom[0] as HTMLElement)
            : aDom[0].parentElement;
        const hostRect = hostEl?.getBoundingClientRect();
        if (hostRect && hostRect.height > 0) {
          caretBox = createViewportRect(
            hostRect.left,
            hostRect.top,
            hostRect.left,
            hostRect.bottom
          );
        }
      }
      setState(
        caretBox && cutViewportRect(caretBox, clipRect)
          ? { clipRect, rect: caretBox }
          : null
      );
    };

    return portalHost.mount(measure, (refresh) => editor.subscribe(refresh));
  }, [editable, editor, portalHost, root]);

  if (!state) return null;

  const { clipRect, rect } = state;
  return createPortal(
    React.createElement('span', {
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

export function observeDecorationSources(
  decorationSources: readonly StructuralDecorationSource[],
  editor: Editor,
  triggerRefresh: (hint?: unknown) => void,
  triggerInitialRefresh?: () => void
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
    (triggerInitialRefresh ?? triggerRefresh)();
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

function flushDecoratedEditable(ctx: {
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
  const normRoot = normalizeRoot(root);
  const docVersion = editor.read.docVersion();
  const readModel = () => {
    const sel = editor.read.selection();
    return sel?.kind === 'text' && normalizeRoot(sel.root) === normRoot
      ? sel
      : null;
  };
  const getBlock = (idx: number) => editor.read.blockAt(idx, normRoot);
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
  const same = (a: TextSelection | null, b: TextSelection | null) =>
    !!a &&
    !!b &&
    comparePoints(a.anchor, b.anchor) === 0 &&
    comparePoints(a.focus, b.focus) === 0;
  const before = readModel();
  const preferLive = pointerDownInEditable || inactiveSelectionJustCleared;
  let saved: TextSelection | null = null;
  if (el && handle && !inactiveSelectionActive) {
    const sel = getDocumentSelection(el.ownerDocument);
    if (
      sel?.rangeCount &&
      el.contains(sel.anchorNode) &&
      el.contains(sel.focusNode)
    ) {
      // A command may have updated the model before the browser applied its selection.
      saved = before && !preferLive ? before : (readDOM(sel) ?? before);
    } else if (
      el.ownerDocument.activeElement === el &&
      !pointerDownInEditable
    ) {
      saved = before;
    }
  }
  handle?.flush();
  syncNativeInjectNodeProps?.(true);
  if (!el || !handle || !saved) return undefined;
  const { anchor: savedAnchor, focus: savedFocus } = saved;
  const restoreDisturbedSelection = () => {
    const doc = el.ownerDocument;
    if (doc.hasFocus() && !el.contains(doc.activeElement)) return;
    if (editor.read.docVersion() !== docVersion) return;
    const current = readModel();
    if (
      current &&
      !same(current, saved) &&
      !(preferLive && same(current, before))
    ) {
      return;
    }
    const afterSel = getDocumentSelection(doc);
    if (!afterSel || same(readDOM(afterSel), saved)) return;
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
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) restoreDisturbedSelection();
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

export interface DecoAndAuthoredHandlersController {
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
  const isEventOwnedByThisEditable = (target: EventTarget | null): boolean =>
    isEventOwnedByEditable(el, target);

  const normRoot = normalizeRoot(root);
  const onPreviewWriteGuard = (ev: Event) => {
    if (!isPreviewOnlyRef.current || !isEventOwnedByThisEditable(ev.target)) {
      return;
    }
    if (ev.type === 'keydown') {
      const { key, metaKey, ctrlKey, altKey } = ev as KeyboardEvent;
      if (typeof key !== 'string') return;
      const mod = ctrlKey || metaKey;
      const lower = key.toLowerCase();
      const editing =
        key === 'Backspace' ||
        key === 'Delete' ||
        key === 'Enter' ||
        (!mod && key.length === 1) ||
        (mod && !altKey && (lower === 'x' || lower === 'v')) ||
        (ctrlKey &&
          !metaKey &&
          !altKey &&
          ['h', 'd', 'k', 'o', 't'].includes(lower));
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
    // native-override: prevent writes in preview, including clipboard and readline shortcuts
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };
  const onAuthoredNavKeyDown = (ev: KeyboardEvent) => {
    if (
      ev.defaultPrevented ||
      isComposingRef.current ||
      !isEventOwnedByThisEditable(ev.target)
    ) {
      return;
    }
    const { key, ctrlKey, metaKey, altKey, shiftKey } = ev;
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
    const sel = editor.read.selection();
    if (sel?.kind !== 'text' || normalizeRoot(sel.root) !== normRoot) return;
    let edge: Point | null;
    if (docEdge) {
      const children = editor.read.children(normRoot);
      if (key === 'Home') {
        const path = findFirstLeafPath(children);
        edge = path && { offset: 0, path };
      } else edge = findLastLeafPoint(children);
      if (!edge) return;
    } else {
      if (isCollapsedSelection(sel)) return;
      const right = key === 'ArrowRight';
      edge = orderedSelectionPoints(sel)[right ? 1 : 0];
      const index = edge.path.at(-1) ?? 0;
      if (right) {
        if (edge.offset !== 0 || !index) return;
      } else {
        const leaf = editor.read.node(edge.path, normRoot);
        if (!leaf || !isTextNode(leaf) || edge.offset !== leaf.text.length) {
          return;
        }
      }
      const neighbor = [...edge.path.slice(0, -1), index + (right ? -1 : 1)];
      if (!isStruckAuthoredNode(editor.read.node(neighbor, normRoot))) return;
    }
    // native-override: move to a document edge or collapse past a struck authored node
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const next = {
      anchor: shiftKey ? sel.anchor : edge,
      focus: edge,
      kind: 'text' as const,
      ...(normRoot !== undefined ? { root: normRoot } : {}),
    };
    editor.tx((tx) => tx.setSelection(next), {
      origin: docEdge ? 'input:docEdgeNav' : 'input:collapseStruck',
      save: false,
    });
  };
  const onDecoCopy = (rawEv: Event) => {
    if (rawEv.defaultPrevented) return;
    const decos = compiledDecorationsRef.current;
    if (!decos.hasAny) return;
    const sel = editor.read.selection();
    if (sel?.kind !== 'text' || isCollapsedSelection(sel)) return;
    const [from, to] = orderedSelectionPoints(sel);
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
    if (sel?.kind !== 'text' || !isCollapsedSelection(sel)) return;
    const { key } = ev;
    const pt = sel.focus;
    const blockIndex = pt.path[0] ?? 0;
    const caret = (point: Point): TextSelection => ({
      anchor: point,
      focus: point,
      kind: 'text',
      ...(root ? { root } : {}),
    });
    const move = (point: Point, origin: string) => {
      // native-override: step over a folded block or atomic replacement as one unit
      ev.preventDefault();
      ev.stopImmediatePropagation();
      editor.tx((tx) => tx.setSelection(caret(point)), { origin, save: false });
    };
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const down = key === 'ArrowDown';
      const step = down ? 1 : -1;
      let index = blockIndex + step;
      let fold = decos.foldByBlockIndex.get(index);
      if (!fold) return;
      while (fold) {
        index = (down ? fold.toIndex : fold.fromIndex) + step;
        fold = decos.foldByBlockIndex.get(index);
      }
      if (index < 0 || index >= editor.read.blockCount(root)) return;
      const block = editor.read.blockAt(index, root);
      const origin = down ? 'input:decoArrowDownFold' : 'input:decoArrowUpFold';
      if (!block || !isElementNode(block)) {
        move({ offset: 0, path: [index, 0] }, origin);
      } else if (down) {
        const path = findFirstLeafPath(block.children, [index]);
        if (path) move({ offset: 0, path }, origin);
      } else {
        const point = findLastLeafPoint(block.children, [index]);
        if (point) move(point, origin);
      }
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
      const { path, startOffset, endOffset } = hit;
      if (!remove) {
        move(
          { offset: forward ? endOffset : startOffset, path },
          forward ? 'input:decoArrowRight' : 'input:decoArrowLeft'
        );
        return;
      }
      // native-override: delete the entire atomic range from either edge
      ev.preventDefault();
      ev.stopImmediatePropagation();
      editor.tx(
        (tx) => {
          tx.deleteText(path, startOffset, endOffset - startOffset, root);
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
    if (key !== 'Backspace' || pt.offset !== 0 || blockIndex <= 0) return;
    const fold = decos.foldByBlockIndex.get(blockIndex - 1);
    if (!fold) return;
    const block = editor.read.blockAt(blockIndex, root);
    const first =
      block &&
      isElementNode(block) &&
      findFirstLeafPath(block.children, [blockIndex]);
    if (!first || !pathEquals(first, pt.path)) return;
    // native-override: remove the preceding fold from the start of the next block
    ev.preventDefault();
    ev.stopImmediatePropagation();
    editor.tx(
      (tx) => {
        tx.removeNodes(
          [],
          fold.fromIndex,
          fold.toIndex - fold.fromIndex + 1,
          root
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
    const isUndo = !isRedo && isHotkey('mod+z', ev);
    if (!isUndo && !isRedo) return;
    const rawTarget = rawEv.target;
    if (!(rawTarget instanceof Node)) return;
    const acceptsHistory = (start: Element | null, active: boolean) => {
      let insideVoid = false;
      for (let cur = start; cur && cur !== el;) {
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
        const tree = active && !cur.parentElement && cur.getRootNode();
        cur =
          tree &&
          typeof ShadowRoot !== 'undefined' &&
          tree instanceof ShadowRoot
            ? tree.host
            : cur.parentElement;
      }
      return active || insideVoid;
    };
    if (
      !acceptsHistory(getActiveElement(el.ownerDocument), true) ||
      !acceptsHistory(
        rawTarget instanceof HTMLElement ? rawTarget : rawTarget.parentElement,
        false
      )
    ) {
      return;
    }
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

  const controller = new AbortController();
  const { signal } = controller;
  const capture = { capture: true, signal };
  for (const name of ['keydown', 'beforeinput', 'paste', 'cut', 'drop']) {
    el.addEventListener(name, onPreviewWriteGuard, capture);
  }
  el.addEventListener('keydown', onAuthoredNavKeyDown, capture);
  el.addEventListener('copy', onDecoCopy, capture);
  el.addEventListener('keydown', onDecoKeyDown, capture);
  el.addEventListener('keydown', onVoidHistoryKeyDown, { signal });
  return {
    cleanup: () => controller.abort(),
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
  type DesiredNativeInject = {
    readonly attrs: Map<string, string>;
    readonly classes: Set<string>;
    readonly styles: Map<string, string>;
  };
  type Injection = CompiledKit['injects'][number];
  const config = (entry: Injection) =>
    entry.inject.nodeProps as
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly transformProps: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
  const collect = (
    desiredMap: Map<HTMLElement, DesiredNativeInject> | null,
    node: ElementNode,
    path: Path,
    entries: Injection[]
  ) => {
    const props: Record<string, unknown> = {};
    let domNode: HTMLElement | null = null;
    let desired: DesiredNativeInject | undefined;
    for (const entry of entries) {
      const cfg = config(entry);
      if (!cfg) continue;
      const nodeValue =
        cfg.nodeKey === undefined ? undefined : node[cfg.nodeKey];
      if (cfg.nodeKey !== undefined && nodeValue === undefined) continue;
      const targets =
        entry.targetPlugins ??
        (entry.inject.targetPlugins as readonly unknown[] | undefined);
      if (!matchesInjectTargetPlugin(targets, node.type)) continue;
      if (!domNode) {
        domNode = resolveNativeNode(editor, el, handle, root, node, path);
        if (!domNode) return;
        desired = desiredMap?.get(domNode);
      }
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
        for (const [k, v] of Object.entries(extra)) {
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
        continue;
      }
      const rawAttrs: Record<string, string | undefined> = {};
      let protectedAttrs: Record<string, string | undefined> | undefined;
      let rawClassName: string | undefined;
      let rawStyle: Record<string, string | number | undefined> | undefined;
      for (const [k, v] of Object.entries(extra)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className' && typeof v === 'string') {
          rawClassName = v;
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
          const val = v === true ? '' : String(v);
          const lower = k.toLowerCase();
          if (
            lower.startsWith('data-editor-authored-') ||
            lower === 'data-editor-keep-with-next' ||
            lower === 'data-editor-keep-lines-together' ||
            lower === 'data-editor-page-break-before' ||
            lower === 'data-editor-widow-control'
          ) {
            (protectedAttrs ??= {})[k] = val;
          } else {
            rawAttrs[k] = val;
          }
        }
      }
      const sanitized = resolveSanitizedAttrs(
        rawAttrs,
        rawClassName,
        rawStyle,
        protectedAttrs
      );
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
    desiredMap = new Map<HTMLElement, DesiredNativeInject>()
  ) => {
    for (const [domEl, rec] of targetMap) {
      const desired = desiredMap.get(domEl);
      for (let i = rec.addedClasses.length - 1; i >= 0; i -= 1) {
        const cls = rec.addedClasses[i];
        if (!desired?.classes.has(cls)) {
          domEl.classList.remove(cls);
          rec.addedClasses.splice(i, 1);
        }
      }
      for (const [attr, prev] of rec.prevAttrs) {
        if (!desired?.attrs.has(attr)) {
          if (prev === null) domEl.removeAttribute(attr);
          else domEl.setAttribute(attr, prev);
          rec.prevAttrs.delete(attr);
        }
      }
      for (const [prop, prev] of rec.prevStyles) {
        if (!desired?.styles.has(prop)) {
          if (prev) domEl.style.setProperty(prop, prev);
          else domEl.style.removeProperty(prop);
          rec.prevStyles.delete(prop);
        }
      }
      if (!desired) targetMap.delete(domEl);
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
  const sync = (syncKeyed = false) => {
    const readOnly =
      el.getAttribute('aria-readonly') === 'true' ||
      el.getAttribute('contenteditable') === 'false' ||
      editor.read.readOnly?.();
    const keyed: Injection[] = [];
    const disabled: Injection[] = [];
    const dynamic: Injection[] = [];
    for (const entry of editor.kit.injects ?? []) {
      const cfg = config(entry);
      if (typeof cfg?.transformProps !== 'function') continue;
      const strip =
        readOnly && isInjectEntryDisabledInReadOnly(editor, entry.pluginKey);
      if (cfg.nodeKey === undefined) {
        if (!strip) dynamic.push(entry);
      } else if (
        syncKeyed &&
        typeof cfg.nodeKey === 'string' &&
        cfg.nodeKey.length
      ) {
        (strip ? disabled : keyed).push(entry);
      }
    }
    const desired = new Map<HTMLElement, DesiredNativeInject>();
    if (syncKeyed) {
      const visit = (entries: Injection[], target: typeof desired | null) => {
        if (!entries.length) return;
        for (const [node, path] of NodeApi.elements(
          editor.read.children(root)
        )) {
          collect(target, node, path, entries);
        }
      };
      visit(keyed, desired);
      reconcileNativeInjectMap(appliedNativeKeyedInjects, desired);
      desired.clear();
      // Strip read-only props after restoring any previously applied attributes.
      visit(disabled, null);
    }
    const sel = dynamic.length ? editor.read.selection() : null;
    if (sel?.kind === 'text' && (sel.root ?? 'main') === viewRootKey) {
      for (let len = sel.anchor.path.length - 1; len > 0; len--) {
        const path = sel.anchor.path.slice(0, len);
        const node = editor.read.node(path, root);
        if (node && isElementNode(node)) collect(desired, node, path, dynamic);
      }
    }
    reconcileNativeInjectMap(appliedNativeDynamicInjects, desired);
  };
  return {
    restore() {
      reconcileNativeInjectMap(appliedNativeDynamicInjects);
      reconcileNativeInjectMap(appliedNativeKeyedInjects);
    },
    sync,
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
    const hit = readCaretAt(doc, clientX, clientY);
    if (hit && el.contains(hit.node) && isEventOwnedByEditable(el, hit.node)) {
      dropPt = fromDOMPoint(
        el,
        (idx) => editor.read.blockAt(idx, root),
        hit.node,
        hit.offset
      );
    }
  }
  const sel = editor.read.selection();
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
  const caret = (point: Point): TextSelection => ({
    anchor: point,
    focus: point,
    kind: 'text',
    ...(root !== undefined ? { root } : {}),
  });
  const insertData = editor.api?.dom?.clipboard?.insertData;
  let inserted = false;
  if (typeof insertData === 'function') {
    prepare();
    if (dropPt) {
      const selection = caret(dropPt);
      editor.tx((tx) => tx.setSelection(selection), {
        origin: 'dom:drop',
        save: false,
      });
    }
    const before = editor.read.docVersion();
    inserted =
      insertData(dataTransfer) === true || editor.read.docVersion() !== before;
  }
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
        tx.insertText(target.path, target.offset, text, root);
        tx.setSelection(
          caret({ path: target.path, offset: target.offset + text.length })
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
  const isScrollableOverflow = (ov: string) =>
    ov === 'auto' || ov === 'scroll' || ov === 'overlay';
  let targetPath: Path | null = null;
  let extSel: ExternalTextSelection | null = null;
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
      const tRoot = targetRoot;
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
}

export function createInactiveSelectionDecorationSource(
  editor: Editor,
  root: string | undefined
): StructuralDecorationSource {
  const normRoot = root === 'main' ? undefined : root;
  return {
    id: '__editor_inactive_selection__',
    observe: ({ refresh }) =>
      editor.subscribe((commit) => {
        if (commit.selectionChanged || commit.docChanged) refresh();
      }),
    read: ({ entry: [node, path] }) => {
      if (!isTextNode(node)) return [];
      const sel = editor.read.selection();
      if (!sel || sel.kind !== 'text') return [];
      const selRoot = sel.root === 'main' ? undefined : sel.root;
      if (selRoot !== normRoot) return [];
      const cmp = comparePoints(sel.anchor, sel.focus);
      if (cmp === 0) return [];
      const start = cmp <= 0 ? sel.anchor : sel.focus;
      const end = cmp <= 0 ? sel.focus : sel.anchor;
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
          attributes: { 'data-editor-inactive-selection': '' },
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
    normViewRoot,
    hiddenBoundaryRegistry,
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
  const path = Array.isArray(target)
    ? target
    : Array.isArray(anchor?.path)
      ? anchor.path
      : rec?.path;
  const targetPath: Path | null =
    Array.isArray(path) && path.length ? path : null;
  if (
    ctx.externalTextRuntime.getReal() &&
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
    if (materialized && !scroll) return true;
    if (viewport?.reveal?.(targetPath, align) && !scroll) return true;
  }
  // A virtual owner can move after a nested editor mounts. Wait for its
  // position to settle, whether the parent or the child received the request.
  const alignNested = (root: string) => {
    const win = el.ownerDocument.defaultView;
    if (!win || !origPortScrollIntoView) return () => {};
    let lastTop: number | undefined;
    let frames = 0;
    let cleanup: (() => void) | undefined;
    const waitForLayout = () => {
      if (!el.isConnected) return;
      const nested =
        normViewRoot === undefined
          ? getPreferredMountedRootEditable(editor, root, null)
          : el;
      const top = nested?.getBoundingClientRect().top;
      frames += 1;
      if (frames < 8 && (top === undefined || lastTop !== top)) {
        lastTop = top;
        frame = win.requestAnimationFrame(waitForLayout);
        return;
      }
      cleanup = origPortScrollIntoView(target, scrollOpts);
    };
    let frame = win.requestAnimationFrame(waitForLayout);
    return () => {
      win.cancelAnimationFrame(frame);
      cleanup?.();
    };
  };
  if (scroll && normViewRoot !== undefined && viewport) {
    return alignNested(normViewRoot);
  }
  const promote = (index: number) => {
    ctx.setPromotedPagedIndexes([index]);
    handle?.pinBlock?.(index, 'widget');
    pagedWidgetPinsRef.current.add(index);
    if (scroll || asObject(opts)?.scroll !== false) {
      pagedPlan?.scrollToPath(
        [index],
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

function computePagedRetainedIndexes(
  editor: Editor,
  mountedEditable: HTMLElement | null,
  emptyIndexes: readonly number[]
): readonly number[] {
  const next = new Set<number>();
  const retainOwner = (root: string) => {
    const index = mainOwnerBlockIndex(editor, root);
    if (index !== null) next.add(index);
  };
  const retain = ([index]: Path) => {
    if (typeof index === 'number') next.add(index);
  };
  const sel = editor.read.selection();
  const root = sel && 'root' in sel ? normalizeRoot(sel.root) : undefined;
  if (root) retainOwner(root);
  else if (sel?.kind === 'text') {
    retain(sel.anchor.path);
    retain(sel.focus.path);
  } else if (sel?.kind === 'node') {
    for (const path of sel.paths) retain(path);
  }
  const active = mountedEditable?.ownerDocument.activeElement;
  if (active instanceof HTMLElement && mountedEditable?.contains(active)) {
    const focusedRoot = active
      .closest('[data-editor-root]')
      ?.getAttribute('data-editor-root');
    if (focusedRoot && focusedRoot !== root) retainOwner(focusedRoot);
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

function attachNodeSelectionFocusHandlers(ctx: {
  readonly editor: Editor;
  readonly el: HTMLElement;
  readonly getNodeSelectionFocus: () => PlateViewProps['nodeSelectionFocus'];
  readonly inactiveSelectionStore: InactiveSelectionStore;
  readonly isTargetWithinThisEditable: (target: EventTarget | null) => boolean;
  readonly setHadOwnFocus: (next: boolean) => void;
  readonly viewRootKey: string;
}): () => void {
  const {
    editor,
    el,
    getNodeSelectionFocus,
    inactiveSelectionStore,
    isTargetWithinThisEditable,
    setHadOwnFocus,
    viewRootKey,
  } = ctx;
  const inactiveCoordinator = getInactiveSelectionCoordinator(el.ownerDocument);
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

function applyRedrawBlocksToPortalState<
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

export function subscribePagedRetainedIndexes(
  editor: Editor,
  mountedEditable: HTMLElement | null,
  emptyIndexes: readonly number[],
  setRetained: React.Dispatch<React.SetStateAction<readonly number[]>>
): () => void {
  const syncRetained = () => {
    const next = computePagedRetainedIndexes(
      editor,
      mountedEditable,
      emptyIndexes
    );
    setRetained((prev) =>
      prev.length === next.length && prev.every((v, i) => v === next[i])
        ? prev
        : next
    );
  };
  syncRetained();
  const unsubCommit = editor.subscribe(syncRetained);
  const doc = mountedEditable?.ownerDocument;
  doc?.addEventListener('focusin', syncRetained, true);
  return () => {
    unsubCommit();
    doc?.removeEventListener('focusin', syncRetained, true);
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
  const runtimeDecorators = editor._runtimeDecorators;
  if (Array.isArray(runtimeDecorators) && runtimeDecorators.length > 0) {
    for (const entry of runtimeDecorators) {
      if (!entry) continue;
      const adapted = adaptRuntimeBlockDecorator(
        entry.decorate,
        entry.pluginKey
      );
      if (adapted) next.push(adapted);
    }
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
  prevDecos: CompiledStructuralDecorations
): boolean {
  if (prevDecos.hasAny || prevDecos.externalDecorationsByLeafPath.size) {
    return true;
  }
  const nextDecos = compileStructuralDecorations(
    editor,
    root,
    decorationSources,
    prevDecos.version + 1
  );
  return (
    nextDecos.hasAny ||
    prevDecos.markSignature !== nextDecos.markSignature ||
    nextDecos.externalDecorationsByLeafPath.size > 0
  );
}

export function syncCompiledDecorationsEffect(ctx: {
  readonly compiledDecorations: CompiledStructuralDecorations;
  readonly editor: Editor;
  readonly el: HTMLDivElement | null;
  readonly handle: MountedEditorHandle | null;
  readonly inactiveSelectionActive: boolean;
  readonly inactiveSelectionJustCleared: boolean;
  readonly isComposing: boolean;
  readonly pointerDownInEditable: boolean;
  readonly prevStateRef: React.RefObject<{
    blocksKey: string | null;
    markSig: string | null;
    refreshSeq: number;
  }>;
  readonly root: string | undefined;
  readonly runtimeRefreshSeq: number;
  readonly syncNativeInjectNodeProps: ((syncKeyed?: boolean) => void) | null;
}): (() => void) | undefined {
  const { decoratedBlockIndices, markSignature } = ctx.compiledDecorations;
  const blocksKey = Array.from(decoratedBlockIndices)
    .sort((a, b) => a - b)
    .join(',');
  const prev = ctx.prevStateRef.current;
  const refreshSeq = ctx.runtimeRefreshSeq;
  const changed =
    blocksKey !== (prev.blocksKey ?? '') ||
    markSignature !== (prev.markSig ?? '') ||
    refreshSeq !== prev.refreshSeq;
  ctx.prevStateRef.current = { blocksKey, markSig: markSignature, refreshSeq };
  return changed && !ctx.isComposing ? flushDecoratedEditable(ctx) : undefined;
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
  readonly externalTextRuntime: {
    readonly getReal: () => unknown;
    readonly hasEntryAtLeafPath: (path: Path) => boolean;
    readonly scrollIntoView: (
      path: Path,
      selection: ExternalTextSelection
    ) => DOMRect | null;
  };
  readonly getUnmountedCtrl: () => Pick<
    import('./unmounted-boundary-runtime').UnmountedBoundaryController,
    'resolveMainOwnerBlockIndex' | 'syncSelectionPins'
  > | null;
  readonly hiddenBoundaryRegistry: HiddenBoundaryRegistry;
  readonly hostState: ViewOverlaysHostState;
  readonly inactiveSelectionStore: InactiveSelectionStore;
  readonly isPagedVirtualizedRef: React.RefObject<boolean>;
  readonly isTargetWithinThisEditable: (target: EventTarget | null) => boolean;
  readonly normViewRoot: string | undefined;
  readonly pagedWidgetPinsRef: React.RefObject<Set<number>>;
  readonly paginationBridgeRef: import('../react/plate-view').ViewSession['paginationBridgeRef'];
  readonly propsRef: React.RefObject<PlateViewProps>;
  readonly setPortalState: React.Dispatch<React.SetStateAction<any>>;
  readonly setPromotedPagedIndexes: React.Dispatch<
    React.SetStateAction<readonly number[]>
  >;
  readonly viewRootKey: string;
}

export function createViewOverlaysHost(ctx: ViewOverlaysHostContext) {
  let decoCtrl: DecoAndAuthoredHandlersController | null = null;
  let inactiveCoord: InactiveSelectionCoordinator | null = null;
  let unregInactive: (() => void) | null = null;
  let nativeInject: NativeInjectController | null = null;
  let cleanupNodeSelFocus: (() => void) | null = null;

  const ensureDeco = () => {
    if (!decoCtrl) decoCtrl = attachDecoAndAuthoredHandlers(ctx);
    return decoCtrl;
  };
  const ensureInactive = () => {
    if (!inactiveCoord) {
      inactiveCoord = getInactiveSelectionCoordinator(ctx.el.ownerDocument);
      unregInactive = inactiveCoord.register(ctx.inactiveSelectionStore);
    }
    return inactiveCoord;
  };
  const ensureNodeSelFocus = () => {
    if (!cleanupNodeSelFocus && ctx.propsRef.current.nodeSelectionFocus) {
      cleanupNodeSelFocus = attachNodeSelectionFocusHandlers({
        editor: ctx.editor,
        el: ctx.el,
        getNodeSelectionFocus: () => ctx.propsRef.current.nodeSelectionFocus,
        inactiveSelectionStore: ctx.inactiveSelectionStore,
        isTargetWithinThisEditable: ctx.isTargetWithinThisEditable,
        setHadOwnFocus: (next) => {
          ctx.hostState.hadOwnFocus = next;
        },
        viewRootKey: ctx.viewRootKey,
      });
    }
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
      cleanupNodeSelFocus?.();
      cleanupNodeSelFocus = null;
      nativeInject?.restore();
      nativeInject = null;
    },
    ensureDeco,
    ensureInactive,
    ensureNodeSelFocus,
    hasDeco: () => Boolean(decoCtrl),
    redrawBlocks: (keys?: ReadonlyArray<string | number>) => {
      ctx.setPortalState((prev: any) =>
        applyRedrawBlocksToPortalState(ctx.el, prev, keys)
      );
    },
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
      } else nativeInject?.sync(syncKeyed);
    },
  };
}
