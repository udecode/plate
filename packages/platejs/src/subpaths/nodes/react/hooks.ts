import React, { useContext, useCallback, useRef } from 'react';

import {
  type Path,
  type Descendant,
  type ElementNode,
  isElementNode,
  pathCompare,
  pathEquals,
  type NodeKey,
  blockAt,
  nodeGet,
  nodesGet,
  nodesPath,
  pluginElementType,
  selectionGet,
} from '../../../core';
import { useStore, NOOP } from '../../../react/dom-state';
import type { UnwrapReactElementType } from '../../../react/element';
import {
  ElementIdentity,
  MissingElementError,
} from '../../../react/plate-view-shared';
import {
  ElementContext,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../../react/primitives';
import {
  useEditorSelector,
  useEditorSub,
  resolveStoreEquality,
  useCachedExternalStore,
} from '../../../react/selectors';
import {
  isPluginHandleLike,
  type StoreEqOption,
} from '../../store/react/hooks';

const DEFAULT_ELEMENT_PATH: Path = [0];

const FRAGMENT_PROP_NO_MATCH = Symbol('fragment-prop-no-match');

/** Computes a shared property value across all blocks intersecting the current selection. */
export function useSelectionFragmentProp<T>(options: {
  readonly defaultValue?: T;
  readonly getProp: (node: Descendant) => T | undefined;
}): T | undefined {
  return useEditorSelector(
    (ed) => {
      const sel = selectionGet(ed);
      const evalBlocks = (
        blocks: readonly Descendant[]
      ): T | undefined | typeof FRAGMENT_PROP_NO_MATCH => {
        let matched = false;
        let shared: T | undefined;
        for (const block of blocks) {
          const val = options.getProp(block);
          if (!matched) {
            matched = true;
            shared = val;
          } else if (!Object.is(shared, val)) {
            return options.defaultValue;
          }
        }
        return matched
          ? (shared ?? options.defaultValue)
          : FRAGMENT_PROP_NO_MATCH;
      };
      const isBlockElement = (node: Descendant): node is ElementNode =>
        isElementNode(node) && !ed.state.schema.isInline(node.type);
      const collectDescendantBlocks = (
        node: Descendant,
        out: ElementNode[]
      ): void => {
        if (!isElementNode(node)) return;
        const childBlocks = node.children.filter(isBlockElement);
        if (childBlocks.length > 0) {
          for (const child of childBlocks) {
            collectDescendantBlocks(child, out);
          }
          return;
        }
        out.push(node);
      };
      if (sel?.kind === 'text') {
        const a = sel.anchor.path[0] ?? 0;
        const b = sel.focus.path[0] ?? 0;
        const minTop = Math.min(a, b);
        const maxTop = Math.max(a, b);
        const cmp = pathCompare(sel.anchor.path, sel.focus.path);
        const startPath = cmp <= 0 ? sel.anchor.path : sel.focus.path;
        const endPath = cmp <= 0 ? sel.focus.path : sel.anchor.path;
        const isPrefixOf = (prefix: Path, target: Path): boolean =>
          prefix.length <= target.length &&
          prefix.every((v, idx) => target[idx] === v);
        const pathIntersects = (p: Path): boolean =>
          isPrefixOf(p, startPath) ||
          isPrefixOf(p, endPath) ||
          (pathCompare(startPath, p) <= 0 && pathCompare(p, endPath) <= 0);
        const blocks: ElementNode[] = [];
        const collectLowestInRange = (
          node: Descendant,
          path: Path
        ): boolean => {
          if (!isBlockElement(node) || !pathIntersects(path)) return false;
          let childMatched = false;
          for (let idx = 0; idx < node.children.length; idx += 1) {
            if (collectLowestInRange(node.children[idx], [...path, idx])) {
              childMatched = true;
            }
          }
          if (!childMatched) blocks.push(node);
          return true;
        };
        for (let i = minTop; i <= maxTop; i += 1) {
          const block = blockAt(ed, i, sel.root);
          if (block) collectLowestInRange(block, [i]);
        }
        const result = evalBlocks(blocks);
        if (result !== FRAGMENT_PROP_NO_MATCH) return result;
      } else if (sel?.kind === 'grid') {
        const selRoot = typeof sel.root === 'string' ? sel.root : undefined;
        const extraPaths = (sel as { readonly paths?: readonly Path[] }).paths;
        const cellPaths: Path[] = [];
        if (Array.isArray(extraPaths) && extraPaths.length > 0) {
          for (const p of extraPaths) cellPaths.push(p);
        } else if (Array.isArray(sel.tablePath)) {
          const minRow = Math.min(sel.anchorCell[0], sel.focusCell[0]);
          const maxRow = Math.max(sel.anchorCell[0], sel.focusCell[0]);
          const minCol = Math.min(sel.anchorCell[1], sel.focusCell[1]);
          const maxCol = Math.max(sel.anchorCell[1], sel.focusCell[1]);
          for (let r = minRow; r <= maxRow; r += 1) {
            for (let c = minCol; c <= maxCol; c += 1) {
              cellPaths.push([...sel.tablePath, r, c]);
            }
          }
        }
        const blocks: ElementNode[] = [];
        for (const p of cellPaths) {
          const node = nodeGet(ed, p, selRoot);
          if (node) collectDescendantBlocks(node, blocks);
        }
        const result = evalBlocks(blocks);
        if (result !== FRAGMENT_PROP_NO_MATCH) return result;
      } else if (
        sel?.kind === 'node' &&
        Array.isArray(sel.paths) &&
        sel.paths.length > 0
      ) {
        const selRoot = typeof sel.root === 'string' ? sel.root : undefined;
        const blocks: ElementNode[] = [];
        for (const p of sel.paths) {
          const node = nodeGet(ed, p, selRoot);
          if (node) collectDescendantBlocks(node, blocks);
        }
        const result = evalBlocks(blocks);
        if (result !== FRAGMENT_PROP_NO_MATCH) return result;
      }
      return options.defaultValue;
    },
    { dependsOn: ['document', 'selection', 'configuration'] }
  );
}

const FALLBACK_ELEMENT: ElementNode = Object.freeze({
  children: Object.freeze([{ text: '' }]),
  type: 'paragraph',
});

/** Returns the current ElementNode rendered by the nearest element context. */
export function useElement(): ElementNode;

export function useElement<T>(plugin: T): UnwrapReactElementType<T>;

export function useElement<T = ElementNode>(
  _plugin?: T
): UnwrapReactElementType<T> {
  return useElementProjection(
    'useElement',
    _plugin,
    (node) => node,
    Object.is
  ) as UnwrapReactElementType<T>;
}

function isPathCoveredBySelection(
  path: Path,
  sel: import('../../../core').Selection | null
): boolean {
  if (!sel) return false;
  if (sel.kind === 'node') return sel.paths.some((p) => pathEquals(p, path));
  if (sel.kind === 'text') {
    const cmp = pathCompare(sel.anchor.path, sel.focus.path);
    const startPath = cmp <= 0 ? sel.anchor.path : sel.focus.path;
    const endPath = cmp <= 0 ? sel.focus.path : sel.anchor.path;
    const isPrefixOf = (prefix: Path, target: Path) =>
      prefix.length <= target.length &&
      prefix.every((v, idx) => target[idx] === v);
    return (
      isPrefixOf(path, startPath) ||
      isPrefixOf(path, endPath) ||
      (pathCompare(startPath, path) <= 0 && pathCompare(path, endPath) <= 0)
    );
  }
  if (sel.kind === 'multi-range') {
    return sel.ranges.some((r) =>
      isPathCoveredBySelection(path, {
        anchor: r.anchor,
        focus: r.focus,
        kind: 'text',
        ...(sel.root !== undefined ? { root: sel.root } : {}),
      })
    );
  }
  return false;
}

/** Selection matching strategy used by useElementSelected. */
export type UseElementSelectedMode =
  | 'block'
  | 'collapsed'
  | 'element'
  | 'intersects'
  | 'node'
  | 'object'
  | 'text';

/** Optional target location and matching mode for useElementSelected. */
export interface UseElementSelectedOptions {
  readonly at?: NodeKey | Path | null;
  readonly mode?: UseElementSelectedMode;
}

/** Subscribes to whether the current or specified element intersects the editor selection. */
export function useElementSelected(
  options?: UseElementSelectedOptions
): boolean {
  const ctx = useContext(ElementContext);
  const ctxElement = ctx?.element;
  const ctxNodeKey = ctx?.nodeKey;
  const ctxPath = ctx?.path ?? null;
  const ctxRoot = ctx?.root;
  const editor = useCoreOptionalEditor();
  const mode = options?.mode;
  const explicitAt = options?.at;

  return useStore(useEditorSub(editor), () => {
    if (!editor) return false;
    const sel = selectionGet(editor);
    if (!sel || sel.kind === 'record') return false;
    const selRoot = sel.root === 'main' ? undefined : sel.root;
    const targetRoot = ctxRoot === 'main' ? undefined : ctxRoot;
    if (selRoot !== targetRoot) return false;
    const path =
      (Array.isArray(explicitAt)
        ? explicitAt
        : explicitAt !== null && explicitAt !== undefined
          ? nodesPath(editor, explicitAt, targetRoot)
          : null) ??
      (ctxNodeKey !== null && ctxNodeKey !== undefined
        ? nodesPath(editor, ctxNodeKey, targetRoot)
        : null) ??
      (ctxElement ? nodesPath(editor, ctxElement, targetRoot) : null) ??
      ctxPath;
    if (!path || path.length === 0) return false;
    if (mode === 'node' || mode === 'object') {
      return sel.kind === 'node' && sel.paths.some((p) => pathEquals(p, path));
    }
    if (mode === 'collapsed') {
      if (sel.kind === 'node') {
        return sel.paths.some((p) => pathEquals(p, path));
      }
      if (sel.kind === 'text') {
        return (
          pathEquals(sel.anchor.path, sel.focus.path) &&
          sel.anchor.offset === sel.focus.offset &&
          isPathCoveredBySelection(path, sel)
        );
      }
      return false;
    }
    if (mode === 'text') {
      if (sel.kind !== 'text' && sel.kind !== 'multi-range') return false;
      return isPathCoveredBySelection(path, sel);
    }
    return isPathCoveredBySelection(path, sel);
  });
}

/** Subscribes to a derived slice of the current element node with equality checking. */
export function useElementSelector<T>(
  selector: (element: ElementNode) => T,
  options?: { readonly equalityFn?: (next: T, previous: T) => boolean }
): T;

export function useElementSelector<P, T>(
  plugin: P,
  selector: (element: UnwrapReactElementType<P>) => T,
  options?: { readonly equalityFn?: (next: T, previous: T) => boolean }
): T;

export function useElementSelector<T>(
  selectorOrPlugin: any,
  maybeSelectorOrOptions?: any,
  maybeOptions?: any
): T {
  const direct = typeof selectorOrPlugin === 'function';
  return useElementProjection(
    'useElementSelector',
    direct ? undefined : selectorOrPlugin,
    direct ? selectorOrPlugin : maybeSelectorOrOptions,
    resolveStoreEquality<T>(direct ? maybeSelectorOrOptions : maybeOptions)
  );
}

function useElementProjection<T>(
  hook: string,
  plugin: unknown,
  selector: (node: ElementNode, path: Path) => T,
  eq: (a: T, b: T) => boolean
): T {
  const identity = useContext(ElementIdentity);
  const editor = useCoreOptionalEditor();
  const fallback =
    identity?.nodeKey != null && editor ? null : React.use(ElementContext);
  const { nodeKey, root } = identity ?? fallback ?? {};
  const type = isPluginHandleLike(plugin)
    ? editor
      ? (pluginElementType(editor, plugin) ?? plugin.key)
      : plugin.key
    : undefined;
  const readEntry = () => {
    const entry =
      nodeKey != null
        ? editor
          ? nodesGet(editor, nodeKey, root)
          : undefined
        : undefined;
    let node = entry?.[0] ?? fallback?.element;
    let path = entry?.[1] ?? fallback?.path ?? DEFAULT_ELEMENT_PATH;
    while (node && isElementNode(node)) {
      if (!type || node.type === type) break;
      path = path.slice(0, -1);
      node = path.length
        ? ((editor ? nodeGet(editor, path, root) : undefined) ?? undefined)
        : undefined;
    }
    if (!node || !isElementNode(node)) {
      if ((!identity && !fallback && hook === 'useElementSelector') || type) {
        throw new MissingElementError(
          `${hook}(${type ?? 'nearest'}) must be used inside the matching element provider.`
        );
      }
      node = FALLBACK_ELEMENT;
    }
    return { node, path };
  };
  const pathOnly = hook === 'usePath';
  const subscribe = useCallback(
    (notify: () => void) =>
      editor?.subscribe((commit) => {
        if (
          commit.sessionSwapped ||
          (pathOnly
            ? commit.changed.hasAny('structure', 'replace')
            : commit.docChanged)
        ) {
          notify();
        }
      }) ?? NOOP,
    [editor, pathOnly]
  );
  const last = useRef<{
    node: ElementNode;
    path: Path;
    selector: typeof selector;
    value: T;
  } | null>(null);
  return useCachedExternalStore(
    subscribe,
    () => {
      const { node, path } = readEntry();
      const prev = last.current;
      if (
        prev?.selector === selector &&
        (pathOnly ? pathEquals(prev.path, path) : node === prev.node)
      ) {
        return prev.value;
      }
      const value = selector(node, path);
      last.current = { node, path, selector, value };
      return value;
    },
    eq,
    nodeKey ?? fallback,
    selector,
    () => editor?.state.version
  );
}

/** Subscribes to the rendered node's position or a derived part of it. */
export function usePath(): Path;

export function usePath<T>(
  selector: (path: Path) => T,
  options?: StoreEqOption<T>
): T;

export function usePath<T = Path>(
  selector?: (path: Path) => T,
  options?: StoreEqOption<T>
): Path | T {
  const select = useCallback(
    (_: ElementNode, path: Path) => (selector ? selector(path) : path),
    [selector]
  );
  return useElementProjection(
    'usePath',
    undefined,
    select,
    resolveStoreEquality<Path | T>(options)
  );
}

export const DEFAULT_CHILD_ROOT_SLOT = 'default';
