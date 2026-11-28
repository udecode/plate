import type {
  ContentSlice,
  Descendant,
  Element,
  Point,
  Range,
  Value,
} from '../../interfaces';
import { ElementApi, NodeApi, RangeApi } from '../../interfaces';
import { getDefined } from '../../internal/get-defined';
import type { DocumentIndex } from '../change/document-index';
import { holdsNoContent } from '../is-empty-element';
import type { CompiledSchemaContentProgram } from '../schema-compiler';
import type { ContentFitter } from './content-fitting';
import type { SliceBoundaryCandidate } from './frontier';
import { getTextEdge, pointsEqual } from './provenance';
import type {
  SliceFitRuntimeTargetOptions,
  SliceFitterDependencies,
} from './types';

export const createBoundaryFinder = <V extends Value>(
  deps: SliceFitterDependencies<V>,
  contentFitter: ContentFitter
) => {
  const {
    canContain,
    contentAllows,
    contentAllowsAt,
    getDescendant,
    getElementAncestors,
    getElementBehavior,
    getElementSlicePolicy,
    getElementType,
    schema,
  } = deps;
  const { contentSchema, contextsShareContent } = contentFitter;
  const getDeclarativeSchema = () => schema;

  const getCaretOutsideInlineEdge = (
    slice: ContentSlice,
    at: Range,
    rootChildren: readonly Descendant[]
  ): Range | null => {
    if (
      !RangeApi.isCollapsed(at) ||
      slice.content.length === 0 ||
      !slice.content.every(
        (node) => ElementApi.isElement(node) && !getElementBehavior(node).inline
      )
    ) {
      return null;
    }

    const typesSliceOpensInto = new Set<string | null>();

    for (const edge of ['start', 'end'] as const) {
      let children = slice.content;
      const depth = edge === 'start' ? slice.openStart : slice.openEnd;

      for (let level = 0; level < depth; level++) {
        const node = edge === 'start' ? children[0] : children.at(-1);

        if (!node || !ElementApi.isElement(node)) break;
        typesSliceOpensInto.add(getElementType(node));
        ({ children } = node);
      }
    }

    const sliceClosesInline = (inline: Element) => {
      const behavior = getElementBehavior(inline);

      return (
        behavior.inline &&
        !behavior.isolating &&
        !behavior.void &&
        !getElementSlicePolicy(inline).preserveContext &&
        !typesSliceOpensInto.has(getElementType(inline))
      );
    };
    let { offset, path } = at.anchor;

    while (true) {
      const inlinePath = path.slice(0, -1);
      const inline = getDescendant(rootChildren, inlinePath);

      if (
        !inline ||
        !ElementApi.isElement(inline) ||
        !sliceClosesInline(inline)
      ) {
        break;
      }

      const startEdge = getTextEdge(inline, inlinePath, 'start');
      const endEdge = getTextEdge(inline, inlinePath, 'end');
      const step =
        startEdge && pointsEqual({ offset, path }, startEdge)
          ? -1
          : endEdge && pointsEqual({ offset, path }, endEdge)
            ? 1
            : 0;

      if (step === 0) break;
      const siblingPath = [
        ...inlinePath.slice(0, -1),
        getDefined(inlinePath.at(-1)) + step,
      ];
      const sibling = getDescendant(rootChildren, siblingPath);

      if (!sibling || !NodeApi.isText(sibling)) break;
      offset = step < 0 ? sibling.text.length : 0;
      path = siblingPath;
    }

    if (path === at.anchor.path) return null;
    const point = { ...at.anchor, offset, path };

    return { anchor: point, focus: point };
  };

  const getPrefixInsertionBoundary = (
    at: Range,
    rootChildren: readonly Descendant[],
    document: DocumentIndex,
    source: ContentSlice,
    targetRootProgram: CompiledSchemaContentProgram | null,
    allowSelected = false
  ): number | null => {
    const declarative = getDeclarativeSchema();
    const [start, end] = RangeApi.edges(at);
    const targetParent = getDescendant(rootChildren, start.path.slice(0, -1));

    if (
      ElementApi.isElement(targetParent) &&
      source.content.every(
        (child) =>
          ElementApi.isElement(child) &&
          contextsShareContent(targetParent, child)
      )
    ) {
      return null;
    }

    if (
      !declarative ||
      (!allowSelected &&
        document.positionAt(start) !== document.positionAt(end)) ||
      source.openStart !== 0 ||
      source.openEnd !== 0 ||
      source.content.length === 0
    ) {
      return null;
    }

    for (let depth = start.path.length - 1; depth >= 0; depth--) {
      const ownerPath = start.path.slice(0, depth);
      const owner = ownerPath.length
        ? getDescendant(rootChildren, ownerPath)
        : null;
      const ownerType =
        owner && ElementApi.isElement(owner) ? getElementType(owner) : null;
      const content = ownerType
        ? declarative.elements.byType.get(ownerType)?.content
        : depth === 0
          ? targetRootProgram
          : null;
      const prefix = content?.prefix;
      const remainder = content?.remainder;
      const children =
        owner && ElementApi.isElement(owner) ? owner.children : rootChildren;
      const options: SliceFitRuntimeTargetOptions = {
        ancestors: ownerType
          ? getElementAncestors(rootChildren, ownerPath, {
              includeTarget: true,
            })
          : [],
        root: start.root ?? 'main',
      };

      if (
        !prefix ||
        !remainder ||
        start.path[depth] === undefined ||
        start.path[depth] >= prefix.length ||
        !source.content.every((child) =>
          contentAllows(declarative, remainder, child)
        ) ||
        !prefix.every(
          (_slot, index) =>
            children[index] &&
            contentAllowsAt(
              declarative,
              content,
              children[index],
              index,
              options
            )
        )
      ) {
        continue;
      }

      return document.nodeRange([...ownerPath, prefix.length - 1]).to;
    }

    return null;
  };

  const getBoundaryCandidates = (
    at: Range,
    rootChildren: readonly Descendant[],
    document: DocumentIndex,
    source: ContentSlice,
    targetRootProgram: CompiledSchemaContentProgram | null,
    contentBounds?: Readonly<{ from: number; to: number }>,
    exactBounds?: Readonly<{ from: number; to: number }>,
    emptyCaretBlockPath?: readonly number[] | null
  ) => {
    const [start, end] = RangeApi.edges(at);
    const from = exactBounds?.from ?? document.positionAt(start);
    const to = exactBounds?.to ?? document.positionAt(end);
    const candidates = new Map<string, SliceBoundaryCandidate>();
    const add = (candidate: SliceBoundaryCandidate) => {
      if (candidate.from > candidate.to) return;
      if (
        contentBounds &&
        (candidate.from < contentBounds.from || candidate.to > contentBounds.to)
      ) {
        return;
      }

      const key = `${candidate.from}:${candidate.to}`;
      const previous = candidates.get(key);

      if (!previous || candidate.cost < previous.cost) {
        candidates.set(key, candidate);
      }
    };

    add({ cost: 0, from, to });

    if (exactBounds) return [...candidates.values()];

    const collapsed = from === to;
    const boundary = getPrefixInsertionBoundary(
      at,
      rootChildren,
      document,
      source,
      targetRootProgram
    );

    if (boundary !== null) {
      add({ cost: -1, from: boundary, to: boundary });
    }

    const startBounds = [{ cost: 0, position: from }];
    const endBounds = [{ cost: 0, position: to }];
    const deleting = source.content.length === 0;
    const directSourceContexts = (() => {
      const contexts: Descendant[] = [];
      let { content } = source;

      for (let depth = 0; depth <= source.openStart; depth++) {
        const node = content[0];

        if (!node) break;
        contexts.push(node);
        if (!ElementApi.isElement(node)) break;
        if (depth < source.openStart) {
          const behavior = getElementBehavior(node);

          if (behavior.void || getElementSlicePolicy(node).preserveContext) {
            return [];
          }
        }
        content = node.children;
      }

      return contexts;
    })();
    const canReplaceCoveredNode = (path: readonly number[]) => {
      if (deleting) return true;
      if (directSourceContexts.length === 0) return false;
      const parentPath = path.slice(0, -1);
      const parent =
        parentPath.length > 0 ? getDescendant(rootChildren, parentPath) : null;

      if (parent) {
        return (
          ElementApi.isElement(parent) &&
          directSourceContexts.some((candidate) =>
            canContain(parent, candidate)
          )
        );
      }

      const declarative = getDeclarativeSchema();
      const rootContent = targetRootProgram;

      return directSourceContexts.some((candidate) =>
        declarative && rootContent
          ? contentAllows(declarative, rootContent, candidate)
          : ElementApi.isElement(candidate) &&
            !getElementBehavior(candidate).inline
      );
    };
    const coveredCost = (depth: number, distance: number) => {
      if (deleting) return -distance;

      return -2 + 1 / (depth + 1);
    };

    const pathCoversPoint = (path: readonly number[], point: Point) =>
      point.path.length > path.length &&
      path.every((part, index) => part === point.path[index]);

    for (let depth = start.path.length - 1; depth > 0; depth--) {
      const path = start.path.slice(0, depth);
      const node = getDescendant(rootChildren, path);

      if (!node || !ElementApi.isElement(node)) continue;

      const range = document.nodeRange(path);
      const startEdge = getTextEdge(node, path, 'start');
      const endEdge = getTextEdge(node, path, 'end');
      const cost = start.path.length - depth + 2;
      const { preserveContext, replaceWhenCovered } =
        getElementSlicePolicy(node);
      const endOutsideNode = !collapsed && !pathCoversPoint(path, end);

      if (getElementBehavior(node).isolating && !endOutsideNode) break;

      if (startEdge && pointsEqual(start, startEdge)) {
        // At the exact start of a selected container, replace that container
        // instead of retaining its type around content from the far edge.
        if (
          !collapsed &&
          (replaceWhenCovered || endOutsideNode) &&
          canReplaceCoveredNode(path)
        ) {
          startBounds.push({
            cost: coveredCost(depth, cost),
            position: range.from,
          });
        }
        if (collapsed) add({ cost, from: range.from, to: range.from });
      }
      if (collapsed && endEdge && pointsEqual(start, endEdge)) {
        add({ cost, from: range.to, to: range.to });
      }
      if (collapsed && holdsNoContent(node, contentSchema)) {
        const isReplaceableEmpty =
          emptyCaretBlockPath !== null &&
          emptyCaretBlockPath !== undefined &&
          emptyCaretBlockPath.length === path.length &&
          emptyCaretBlockPath.every((part, index) => part === path[index]);

        add({
          cost: isReplaceableEmpty ? -1 + 1 / (depth + 1) : cost - 2,
          from: range.from,
          to: range.to,
        });
      }
      if (preserveContext && !endOutsideNode) break;
    }

    if (!collapsed) {
      for (let depth = end.path.length - 1; depth > 0; depth--) {
        const path = end.path.slice(0, depth);
        const node = getDescendant(rootChildren, path);

        if (!node || !ElementApi.isElement(node)) continue;

        const range = document.nodeRange(path);
        const endEdge = getTextEdge(node, path, 'end');

        const { preserveContext, replaceWhenCovered } =
          getElementSlicePolicy(node);
        const startOutsideNode = !pathCoversPoint(path, start);

        if (getElementBehavior(node).isolating && !startOutsideNode) break;

        if (
          (replaceWhenCovered || startOutsideNode) &&
          endEdge &&
          pointsEqual(end, endEdge) &&
          canReplaceCoveredNode(path)
        ) {
          endBounds.push({
            cost: coveredCost(depth, end.path.length - depth + 2),
            position: range.to,
          });
        }
        if (preserveContext && !startOutsideNode) break;
      }

      for (const startBound of startBounds) {
        for (const endBound of endBounds) {
          add({
            cost: startBound.cost + endBound.cost,
            from: startBound.position,
            to: endBound.position,
          });
        }
      }
    }

    return [...candidates.values()].sort(
      (left, right) => left.cost - right.cost
    );
  };

  return {
    getBoundaryCandidates,
    getCaretOutsideInlineEdge,
    getPrefixInsertionBoundary,
  };
};
