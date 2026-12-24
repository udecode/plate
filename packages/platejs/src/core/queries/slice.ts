import {
  cloneValue,
  comparePoints,
  getNodeAt,
  isSafeObjectKey,
} from '../clone';
import { findElement } from '../commit-pipeline';
import type { Editor } from '../editor-types';
import { facet } from '../facet';
import { runReadHooks, sliceExportFacet } from '../facets';
import { fitNodesToParent } from '../node-query';
import { isObj, isString } from '../plugin-utils';
import { type Reader, readStateOf } from '../reader';
import { extractSlice } from '../schema';
import { explicitRootOf } from '../selection-root';
import type { ContentSlice } from '../tree';
import { getTxDraft, TX_DRAFT } from '../tx-internal';
import type { Transaction } from '../tx-types';
import type { Descendant, ElementNode, Path, Selection } from '../types';
import { childrenGet, nodeGet } from './nodes';
import { selectionGet } from './selection';

const mkSlice = (content: readonly Descendant[]): ContentSlice => ({
  content,
  openEnd: 0,
  openStart: 0,
});

function buildSelectionSlice(
  reader: Reader,
  selection: Selection | null
): ContentSlice {
  const nodes = childrenGet(reader, explicitRootOf(selection));
  if (selection?.kind === 'node') {
    return mkSlice(
      selection.paths.flatMap((p) => {
        const n = getNodeAt(nodes, p);
        return n ? [cloneValue(n)] : [];
      })
    );
  }
  if (selection && (selection.kind === 'text' || !selection.kind)) {
    const { anchor, focus } = selection;
    if (comparePoints(anchor, focus)) {
      const { fragment, openEnd, openStart } = extractSlice(
        nodes,
        anchor,
        focus,
        readStateOf(reader).schema
      );
      return { content: fragment, openEnd, openStart };
    }
    const blk = nodes[anchor.path[0] ?? 0];
    return mkSlice(blk ? [cloneValue(blk)] : []);
  }
  return mkSlice(cloneValue(nodes));
}

/** Exports a visible `ContentSlice` (including referenced visible child roots) at `at` or the current selection. */
export function sliceExport(
  reader: Reader,
  options?: { readonly at?: Selection }
): ContentSlice {
  const state = readStateOf(reader);
  if (state.destroyed) return mkSlice([]);
  const at = options?.at;
  const selection =
    at && !at.kind
      ? { ...at, kind: 'text' as const }
      : (at ?? selectionGet(reader));
  const raw = (): ContentSlice => {
    const slice = buildSelectionSlice(reader, selection);
    const source = state.doc.roots ?? {};
    const roots: Record<string, readonly Descendant[]> = { ...slice.roots };
    const collect = (nodes: readonly Descendant[]) => {
      findElement(nodes, (node) => {
        for (const key of Object.values(node.childRoots ?? {})) {
          if (
            isString(key) &&
            isSafeObjectKey(key) &&
            Object.hasOwn(source, key) &&
            !Object.hasOwn(roots, key)
          ) {
            collect((roots[key] = cloneValue(source[key])));
          }
        }
        return null;
      });
    };
    collect(slice.content);
    return Object.keys(roots).length ? { ...slice, roots } : slice;
  };
  const ed =
    TX_DRAFT in reader
      ? state.isProjected
        ? undefined
        : (getTxDraft(reader as unknown as Transaction)?.params.editor as
            | Editor
            | undefined)
      : (reader as Editor);
  const hooks = ed ? facet(ed, sliceExportFacet) : [];
  return ed && hooks.length
    ? runReadHooks(hooks, ed, { selection }, () => raw())
    : raw();
}

/** Fits slice/fragment nodes to the allowed content model of `parent` / `parentType`. */
export function sliceFitContent(
  reader: Reader,
  input: unknown,
  options?: {
    readonly parent?: ElementNode | string;
    readonly parentType?: string;
  }
): readonly Descendant[] {
  const raw: readonly Descendant[] = Array.isArray(input)
    ? input
    : isObj(input) && Array.isArray(input.content)
      ? (input.content as readonly Descendant[])
      : [];
  return fitNodesToParent(
    readStateOf(reader).schema,
    raw,
    options?.parentType ??
      (isString(options?.parent)
        ? options.parent
        : (options?.parent?.type ?? 'root'))
  );
}

/** Extracts the visible descendant fragment for `at` (path, selection, or whole root). */
export function fragmentGet(
  reader: Reader,
  at?: Selection | Path
): readonly Descendant[] {
  const target = at ?? selectionGet(reader);
  if (Array.isArray(target)) {
    if (!target.length) return childrenGet(reader);
    const n = nodeGet(reader, target);
    return n ? [cloneValue(n)] : [];
  }
  return target
    ? buildSelectionSlice(reader, target as Selection).content
    : childrenGet(reader);
}
