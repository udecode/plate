import {
  type Element,
  ElementApi,
  type ReadElement,
} from '../interfaces/element';
import type { LensElementContext, LensReadContext } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Text, TextApi } from '../interfaces/text';
import { jsonEqual } from './change/json';

type PrunedTextChildMapping = Readonly<{
  offsetDelta: number;
  viewChildIndex: number;
}>;

export type PrunedElementMapping = Readonly<{
  canonicalChildToViewChild: ReadonlyMap<number, number>;
  canonicalTextChildMap: ReadonlyMap<number, PrunedTextChildMapping>;
  hiddenChildIndices: ReadonlySet<number>;
  viewChildToCanonicalChild: readonly number[];
}>;

export type PrunedElementMappingStack = readonly PrunedElementMapping[];

const hasSameTextMarks = (left: Text, right: Text): boolean => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  for (const key of leftKeys) {
    if (key === 'text') continue;
    if (!Object.hasOwn(right, key)) return false;
    const lv = (left as Readonly<Record<string, unknown>>)[key];
    const rv = (right as Readonly<Record<string, unknown>>)[key];

    if (lv !== rv && !jsonEqual(lv, rv)) return false;
  }

  return true;
};

type PruneElementOutcome =
  | Readonly<{ hidden: true }>
  | Readonly<{
      element: Element;
      hidden: false;
      pruned: boolean;
    }>;

const pruneElementRecursive = (
  element: Element,
  stagePath: Path,
  canonicalPath: Path,
  where: (element: ReadElement, ctx: LensElementContext) => boolean,
  stageCtx: LensReadContext,
  hiddenDescendantPaths: Path[],
  onElementPruned: (
    upstreamEl: Element,
    projectedEl: Element,
    mapping: PrunedElementMapping
  ) => void,
  ownsHiddenRoot?: (el: Element) => boolean
): PruneElementOutcome => {
  const elCtx: LensElementContext = Object.freeze({
    ...stageCtx,
    path: Object.freeze(stagePath),
  });

  if (!where(element as ReadElement, elCtx)) {
    if (stagePath.length > 1) {
      hiddenDescendantPaths.push(Object.freeze(canonicalPath));
    }
    return { hidden: true };
  }

  let prunedAny = ownsHiddenRoot ? ownsHiddenRoot(element) : false;
  let hadElementChildren = false;
  let hadTextChildren = false;
  const hiddenChildIndices = new Set<number>();
  const keptEntries: Array<{
    child: Descendant;
    upstreamIndex: number;
  }> = [];

  for (let index = 0; index < element.children.length; index += 1) {
    const child = element.children[index];

    if (!child) continue;

    if (TextApi.isText(child)) {
      hadTextChildren = true;
      keptEntries.push({ child, upstreamIndex: index });
      continue;
    }

    hadElementChildren = true;
    const childOutcome = pruneElementRecursive(
      child,
      [...stagePath, index],
      [...canonicalPath, index],
      where,
      stageCtx,
      hiddenDescendantPaths,
      onElementPruned,
      ownsHiddenRoot
    );

    if (childOutcome.hidden) {
      prunedAny = true;
      hiddenChildIndices.add(index);
      continue;
    }

    if (childOutcome.pruned) {
      prunedAny = true;
    }

    keptEntries.push({ child: childOutcome.element, upstreamIndex: index });
  }

  if (keptEntries.length === 0 && element.children.length > 0) {
    if (hadElementChildren && !hadTextChildren) {
      if (stagePath.length > 1) {
        hiddenDescendantPaths.push(Object.freeze(canonicalPath));
      }
      return { hidden: true };
    }

    const emptyText = Object.freeze({ text: '' }) as Text;
    const projected = Object.freeze({
      ...element,
      children: Object.freeze([emptyText]),
    }) as Element;

    onElementPruned(
      element,
      projected,
      Object.freeze({
        canonicalChildToViewChild: new Map(),
        canonicalTextChildMap: new Map(),
        hiddenChildIndices,
        viewChildToCanonicalChild: Object.freeze([]),
      })
    );

    return { element: projected, hidden: false, pruned: true };
  }

  if (!prunedAny) {
    return { element, hidden: false, pruned: false };
  }

  // Merge adjacent compatible text leaves so projected containers are already
  // normalized when loaded into views or branches (preventing drift and adjacent-text oracles).
  const nextChildren: Descendant[] = [];
  const canonicalChildToViewChild = new Map<number, number>();
  const canonicalTextChildMap = new Map<number, PrunedTextChildMapping>();
  const viewChildToCanonicalChild: number[] = [];

  for (const entry of keptEntries) {
    const prevIdx = nextChildren.length - 1;
    const prev = prevIdx >= 0 ? nextChildren[prevIdx] : undefined;

    if (
      prev &&
      TextApi.isText(prev) &&
      TextApi.isText(entry.child) &&
      hasSameTextMarks(prev, entry.child)
    ) {
      const offsetDelta = prev.text.length;
      const merged = Object.freeze({
        ...prev,
        text: prev.text + entry.child.text,
      }) as Text;

      nextChildren[prevIdx] = merged;
      canonicalChildToViewChild.set(entry.upstreamIndex, prevIdx);
      canonicalTextChildMap.set(
        entry.upstreamIndex,
        Object.freeze({ offsetDelta, viewChildIndex: prevIdx })
      );
      continue;
    }

    const viewIdx = nextChildren.length;

    nextChildren.push(entry.child);
    canonicalChildToViewChild.set(entry.upstreamIndex, viewIdx);
    viewChildToCanonicalChild.push(entry.upstreamIndex);
    if (TextApi.isText(entry.child)) {
      canonicalTextChildMap.set(
        entry.upstreamIndex,
        Object.freeze({ offsetDelta: 0, viewChildIndex: viewIdx })
      );
    }
  }

  const projected = Object.freeze({
    ...element,
    children: Object.freeze(nextChildren),
  }) as Element;

  onElementPruned(
    element,
    projected,
    Object.freeze({
      canonicalChildToViewChild,
      canonicalTextChildMap,
      hiddenChildIndices,
      viewChildToCanonicalChild: Object.freeze(viewChildToCanonicalChild),
    })
  );

  return { element: projected, hidden: false, pruned: true };
};

export const projectTopLevelBlockWithElementsWhere = (
  block: Element,
  stageIndex: number,
  canonicalPath: Path,
  where: (element: ReadElement, ctx: LensElementContext) => boolean,
  stageCtx: LensReadContext,
  hiddenDescendantPaths: Path[],
  onElementPruned: (
    upstreamEl: Element,
    projectedEl: Element,
    mapping: PrunedElementMapping
  ) => void,
  ownsHiddenRoot?: (el: Element) => boolean
): PruneElementOutcome =>
  pruneElementRecursive(
    block,
    [stageIndex],
    canonicalPath,
    where,
    stageCtx,
    hiddenDescendantPaths,
    onElementPruned,
    ownsHiddenRoot
  );

export const mapCanonicalChildThroughPrunedStack = (
  stack: PrunedElementMappingStack,
  canonicalChildIndex: number,
  canonicalOffset?: number
): Readonly<{ childIndex: number; offset: number | undefined }> | null => {
  let childIdx = canonicalChildIndex;
  let offset = canonicalOffset;

  for (const mapping of stack) {
    if (mapping.hiddenChildIndices.has(childIdx)) return null;
    if (offset !== undefined) {
      const textMap = mapping.canonicalTextChildMap.get(childIdx);

      if (textMap) {
        childIdx = textMap.viewChildIndex;
        offset += textMap.offsetDelta;
        continue;
      }
    }
    const nextIdx = mapping.canonicalChildToViewChild.get(childIdx);

    if (nextIdx === undefined) return null;
    childIdx = nextIdx;
  }

  return { childIndex: childIdx, offset };
};

export const mapViewChildThroughPrunedStack = (
  stack: PrunedElementMappingStack,
  viewChildIndex: number
): number | null => {
  let idx = viewChildIndex;

  for (let s = stack.length - 1; s >= 0; s -= 1) {
    const mapping = stack[s];

    if (!mapping) continue;
    const prevIdx = mapping.viewChildToCanonicalChild[idx];

    if (prevIdx === undefined) return null;
    idx = prevIdx;
  }

  return idx;
};

export const isPathHiddenByDescendants = (
  canonicalPath: Path,
  hiddenDescendantPaths: readonly Path[]
): boolean => {
  for (const hPath of hiddenDescendantPaths) {
    if (PathApi.isCommon(hPath, canonicalPath)) {
      return true;
    }
  }

  return false;
};

export const doesRangeTouchHiddenDescendants = (
  startCanonicalPath: Path,
  endCanonicalPath: Path,
  hiddenDescendantPaths: readonly Path[]
): boolean => {
  if (hiddenDescendantPaths.length === 0) return false;

  const [first, second] =
    PathApi.compare(startCanonicalPath, endCanonicalPath) <= 0
      ? [startCanonicalPath, endCanonicalPath]
      : [endCanonicalPath, startCanonicalPath];

  for (const hPath of hiddenDescendantPaths) {
    if (
      PathApi.isCommon(hPath, first) ||
      PathApi.isCommon(hPath, second) ||
      PathApi.isCommon(first, hPath) ||
      PathApi.isCommon(second, hPath) ||
      (PathApi.isBefore(first, hPath) && PathApi.isBefore(hPath, second))
    ) {
      return true;
    }
  }

  return false;
};

const collectAuthoredIdsFromValue = (
  value: unknown,
  out: Set<string>
): void => {
  if (Array.isArray(value)) {
    for (const item of value) collectAuthoredIdsFromValue(item, out);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const rec = value as Readonly<Record<string, unknown>>;

  if (typeof rec.change === 'string' && rec.change.length > 0) {
    out.add(rec.change);
  }
  if (typeof rec.id === 'string' && rec.id.length > 0 && 'change' in rec) {
    out.add(rec.id);
  }
};

export const collectAuthoredIdsInNodes = (
  nodes: readonly Descendant[],
  out: Set<string>
): void => {
  for (const node of nodes) {
    const { authored } = node as Readonly<{ authored?: unknown }>;

    if (authored !== undefined) collectAuthoredIdsFromValue(authored, out);
    if (ElementApi.isElement(node)) {
      collectAuthoredIdsInNodes(node.children, out);
    }
  }
};
