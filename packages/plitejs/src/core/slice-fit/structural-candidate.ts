import type {
  ContentSlice,
  Descendant,
  Element,
  Point,
  RootKey,
  Value,
} from '../../interfaces';
import { ElementApi, NodeApi } from '../../interfaces';
import { getDefined } from '../../internal/get-defined';
import { decodeNodes, type DocumentIndex } from '../change/document-index';
import type { RootChangeSection } from '../change/root-change';
import {
  PreparedTokenSlice,
  getPreparedDocumentSlice,
  type JsonNode,
} from '../change/tokens';
import { encodeContentSlice } from '../content-slice';
import { profileCoreDuration } from '../profiling';
import type {
  CompiledEditorSchema,
  CompiledSchemaContentProgram,
} from '../schema-compiler';
import { storedElementIdOf } from '../stored-element-id';
import type { ContentFitter } from './content-fitting';
import type { PasteEdgePlan } from './edge-plan';
import type {
  MaterializedSliceFitCandidate,
  SliceBoundaryCandidate,
  SliceFitCandidate,
  SliceFitSeed,
  SliceVariant,
  SliceVariantFamily,
} from './frontier';
import { FitOriginLog, sliceOrigins } from './origin';
import type {
  FitOpenToken,
  InternalSliceFitTarget,
  SliceFitterDependencies,
} from './types';

export type StructuralCandidateContext<V extends Value> = Readonly<{
  boundaries: readonly SliceBoundaryCandidate[];
  caretSplitsBlockContent: boolean;
  collapsed: boolean;
  contentFitter: ContentFitter;
  declarative: CompiledEditorSchema | null;
  deps: SliceFitterDependencies<V>;
  document: DocumentIndex;
  edgePlan: PasteEdgePlan | null;
  end: Point;
  endsInInlineVoid: (slice: ContentSlice) => boolean;
  exactBounds: Readonly<{ from: number; to: number }> | undefined;
  exactFrom: number;
  exactTo: number;
  getContentEndOffset: (slice: PreparedTokenSlice) => number;
  getOpenContext: (position: number) => FitOpenToken[];
  getTargetVariantFamilies: () => readonly SliceVariantFamily[];
  inputSlice: ContentSlice;
  openTokenNode: (token: FitOpenToken) => Descendant;
  restorePartiallyDeletedContext: (
    document: DocumentIndex,
    rootChildren: readonly Descendant[],
    start: Point,
    end: Point,
    boundary: SliceBoundaryCandidate,
    exactFrom: number,
    exactTo: number,
    insert: PreparedTokenSlice
  ) => {
    content: { from: number; to: number };
    insert: PreparedTokenSlice;
    origins: MaterializedSliceFitCandidate['origins'];
    selectionOffset: number;
  };
  root: RootKey;
  rootCanContain: (child: Descendant) => boolean;
  rootChildren: readonly Descendant[];
  sameTextPath: boolean;
  sourceSlice: ContentSlice;
  start: Point;
  targetHasInlineAncestor: boolean;
  targetKind: InternalSliceFitTarget['kind'];
  targetParent: Descendant | null;
  targetRootProgram: CompiledSchemaContentProgram | null;
  targetText: JsonNode | null;
}>;

export const createStructuralHelpers = <V extends Value>(
  context: StructuralCandidateContext<V>
) => {
  const {
    boundaries,
    caretSplitsBlockContent,
    collapsed,
    contentFitter,
    declarative,
    deps,
    document,
    edgePlan,
    end,
    endsInInlineVoid,
    exactBounds,
    exactFrom,
    exactTo,
    getContentEndOffset,
    getOpenContext,
    getTargetVariantFamilies,
    inputSlice,
    openTokenNode,
    restorePartiallyDeletedContext,
    root,
    rootCanContain,
    rootChildren,
    sameTextPath,
    sourceSlice,
    start,
    targetHasInlineAncestor,
    targetKind,
    targetParent,
    targetRootProgram,
    targetText,
  } = context;
  const {
    canContain,
    contentAllowsAt,
    getCompiledElement,
    getDescendant,
    getElementAncestors,
    getElementBehavior,
    getElementSlicePolicy,
    getElementType,
  } = deps;
  const { acceptsReplacement, contextsShareContent, isGridCell } =
    contentFitter;

  const sourceEdges = [inputSlice.content[0], inputSlice.content.at(-1)];
  const sourceSharesTargetContent =
    ElementApi.isElement(targetParent) &&
    sourceEdges.some((edge, index) => {
      if (!ElementApi.isElement(edge)) return false;
      if (getElementType(edge) === getElementType(targetParent)) return true;

      const edgeOpen = index === 0 ? inputSlice.openStart : inputSlice.openEnd;

      if (edgeOpen === 0 && getElementBehavior(edge).object) return false;

      return (
        NodeApi.string(edge).length > 0 &&
        contextsShareContent(targetParent, edge)
      );
    });
  const preserveClosedInlineBoundary =
    inputSlice.openStart === 0 &&
    inputSlice.openEnd === 0 &&
    targetHasInlineAncestor;
  const preserveClosedStructuralBoundary =
    sourceSlice.openStart === 0 &&
    sourceSlice.openEnd === 0 &&
    inputSlice.content.every(rootCanContain) &&
    !sourceSharesTargetContent;
  const preferOpenVariants =
    !preserveClosedInlineBoundary &&
    !preserveClosedStructuralBoundary &&
    (!collapsed ||
      (start.offset > 0 &&
        targetText &&
        NodeApi.isText(targetText) &&
        start.offset < targetText.text.length) ||
      caretSplitsBlockContent ||
      sourceSharesTargetContent);

  const getInsertionContent = (variant: ContentSlice) => {
    if (variant.openStart !== variant.openEnd) return null;

    let { content } = variant;

    for (let depth = 0; depth < variant.openStart; depth++) {
      const node = content.length === 1 ? content[0] : null;

      if (!node || !ElementApi.isElement(node)) return null;
      content = node.children;
    }

    return content;
  };

  const canInsertContentAtBoundary = (
    boundary: SliceBoundaryCandidate,
    content: readonly Descendant[]
  ) => {
    if (content.length === 0) return true;
    if (
      !exactBounds &&
      boundary.from === exactFrom &&
      boundary.to === exactTo &&
      sameTextPath
    ) {
      const parent = getDescendant(rootChildren, start.path.slice(0, -1));

      return (
        Boolean(parent && ElementApi.isElement(parent)) &&
        content.every((child) => canContain(parent as Element, child))
      );
    }

    const from = document.childBoundaryAt(boundary.from);
    const to = document.childBoundaryAt(boundary.to);

    if (
      !from ||
      !to ||
      from.parentPath.length !== to.parentPath.length ||
      from.parentPath.some((part, index) => part !== to.parentPath[index])
    ) {
      return false;
    }
    const parent =
      from.parentPath.length === 0
        ? null
        : getDescendant(rootChildren, from.parentPath);
    const parentChildren = parent
      ? ElementApi.isElement(parent)
        ? parent.children
        : null
      : rootChildren;

    if (!parentChildren) return false;

    if (!declarative) {
      if (parent) {
        if (!ElementApi.isElement(parent)) return false;

        return content.every((child) => canContain(parent, child));
      }

      if (targetKind === 'root') return true;

      return content.every((child) => {
        if (!ElementApi.isElement(child)) return false;

        return !getElementBehavior(child).inline;
      });
    }

    if (parent && !ElementApi.isElement(parent)) return false;
    const parentType = parent ? getElementType(parent) : null;
    const program = parentType
      ? declarative.elements.byType.get(parentType)?.content
      : targetRootProgram;

    if (!program) return !parent && content.every(rootCanContain);

    return acceptsReplacement(
      declarative,
      program,
      parentChildren,
      from.index,
      to.index,
      content,
      {
        ancestors:
          parent && ElementApi.isElement(parent)
            ? getElementAncestors(rootChildren, from.parentPath, {
                includeTarget: true,
              })
            : [],
        root,
      }
    );
  };

  const canApplyLocalOpenBlockCandidate = (variant: ContentSlice) => {
    if (
      variant.openStart !== 1 ||
      variant.openEnd !== 1 ||
      variant.content.length <= 1 ||
      sameTextPath
    ) {
      return true;
    }

    const startBlockPath = start.path.slice(0, -1);
    const endBlockPath = end.path.slice(0, -1);
    const parentPath = startBlockPath.slice(0, -1);
    const endParentPath = endBlockPath.slice(0, -1);
    const targetBlock = getDescendant(rootChildren, startBlockPath);
    const sourceBlocks = variant.content;

    if (
      parentPath.length !== endParentPath.length ||
      parentPath.some((part, index) => part !== endParentPath[index]) ||
      !targetBlock ||
      !ElementApi.isElement(targetBlock) ||
      sourceBlocks.some((child) => !ElementApi.isElement(child))
    ) {
      return true;
    }

    return canInsertContentAtBoundary(
      {
        cost: 0,
        from: document.nodeRange(startBlockPath).from,
        to: document.nodeRange(endBlockPath).to,
      },
      [targetBlock, ...sourceBlocks.slice(1)]
    );
  };

  const materializeCandidate = (
    candidate: SliceFitCandidate
  ): MaterializedSliceFitCandidate => {
    if ('insert' in candidate) return candidate;
    const { preparedOpenBlock, ...base } = candidate;
    const {
      filledIds,
      fullInsert,
      prefix,
      semanticInsert,
      sourceBlocks,
      suffix,
      targetBlockId,
      targetPath,
    } = preparedOpenBlock;
    const mergeText = (block: Element, text: string): Element => {
      const sourceText = block.children[0];

      if (!sourceText || !NodeApi.isText(sourceText)) {
        throw new Error('Prepared open block fit requires one text leaf.');
      }

      const children: Descendant[] = [Object.freeze({ ...sourceText, text })];

      Object.freeze(children);

      return Object.freeze({ ...block, children });
    };
    const first = sourceBlocks[0];
    const last = sourceBlocks.at(-1);

    if (!first || !last) {
      throw new Error('Prepared open block fit requires source blocks.');
    }
    const firstText = first.children[0];
    const lastText = last.children[0];

    if (
      !firstText ||
      !lastText ||
      !NodeApi.isText(firstText) ||
      !NodeApi.isText(lastText)
    ) {
      throw new Error('Prepared open block fit requires text boundaries.');
    }

    const firstWithId =
      filledIds &&
      targetBlockId !== undefined &&
      storedElementIdOf(first) !== targetBlockId
        ? Object.freeze({ ...first, id: targetBlockId })
        : first;
    const preparedContent: readonly Descendant[] =
      prefix.length === 0 && suffix.length === 0
        ? firstWithId === first
          ? sourceBlocks
          : [firstWithId, ...sourceBlocks.slice(1)]
        : sourceBlocks.length === 1
          ? [mergeText(firstWithId, prefix + firstText.text + suffix)]
          : [
              mergeText(firstWithId, prefix + firstText.text),
              ...sourceBlocks.slice(1, -1),
              mergeText(last, lastText.text + suffix),
            ];

    Object.freeze(preparedContent);
    const insert =
      prefix.length === 0 && suffix.length === 0 && firstWithId === first
        ? fullInsert
        : PreparedTokenSlice.fromPreparedNodes(preparedContent);
    const targetIndex = targetPath[0];
    const lastIndex = targetIndex + preparedContent.length - 1;
    const runtimeCandidatePaths: Array<readonly number[]> = [
      Object.freeze([targetIndex]),
      Object.freeze([targetIndex, 0]),
    ];

    if (lastIndex !== targetIndex) {
      runtimeCandidatePaths.push(
        Object.freeze([lastIndex]),
        Object.freeze([lastIndex, 0])
      );
    }
    Object.freeze(runtimeCandidatePaths);

    const textBlockEdge = 2;
    const selectionOffset = insert.length - suffix.length - textBlockEdge;
    const content = {
      from: prefix.length + textBlockEdge,
      to: selectionOffset,
    };
    const closeAtHead =
      edgePlan?.head.kind === 'keep' &&
      edgePlan.head.closeAt === 'head-end' &&
      sourceBlocks.length > 1;
    const origins = new FitOriginLog();
    let semanticChange: MaterializedSliceFitCandidate['semanticChange'];

    if (closeAtHead) {
      const firstEnd = content.from + firstText.text.length;
      const afterHeadClose = firstEnd + textBlockEdge;

      origins.add(content.from, 'document', base.from);
      origins.add(firstText.text.length, 'slice');
      origins.add(textBlockEdge, 'document', exactTo);
      origins.add(insert.length - afterHeadClose, 'slice');

      const semanticSections: RootChangeSection[] = [];

      if (exactFrom !== exactTo || firstText.text.length > 0) {
        semanticSections.push(
          Object.freeze({
            from: exactFrom,
            insert:
              firstText.text.length > 0
                ? PreparedTokenSlice.fromJSON([
                    { kind: 'text', text: firstText.text },
                  ])
                : PreparedTokenSlice.empty,
            to: exactTo,
          })
        );
      }
      semanticSections.push(
        Object.freeze({
          from: base.to,
          insert: insert.slice(afterHeadClose),
          to: base.to,
        })
      );
      semanticChange = Object.freeze(semanticSections);
    } else {
      origins.add(content.from, 'document', base.from);
      origins.add(content.to - content.from, 'slice');
      origins.add(insert.length - content.to, 'document', exactTo);
      semanticChange = Object.freeze({
        from: exactFrom,
        insert: semanticInsert,
        to: exactTo,
      });
    }

    const hasElementIds = declarative != null;
    const trustCanonical = !hasElementIds || filledIds === true;

    return Object.freeze({
      ...base,
      content,
      insert,
      origins: origins.seal(insert),
      runtimeCandidatePaths,
      semanticChange,
      selectionOffset,
      ...(trustCanonical ? { trustedCanonical: true } : {}),
    });
  };

  const getStructuralContext = (position: number) =>
    document
      .openContextAt(position)
      .filter((entry) => entry.from < position && position < entry.to);
  // A grid cell that holds its text directly never closes to fit more
  // blocks, so a candidate that replaces past the innermost one, or whose
  // tokens close it, is refused.
  const textCell = (() => {
    const openContext = getStructuralContext(exactFrom);

    for (let level = openContext.length - 1; level >= 0; level -= 1) {
      const node = getDescendant(rootChildren, openContext[level].path);

      if (
        ElementApi.isElement(node) &&
        isGridCell(node) &&
        getCompiledElement(node)?.content?.allowsText
      ) {
        return { depth: level + 1, ...openContext[level] };
      }
    }

    return null;
  })();
  const getChildCountsThrough = (
    openContext: ReturnType<typeof getStructuralContext>,
    position: number
  ) => [
    ...openContext.map(({ path }) => getDefined(path.at(-1)) + 1),
    document.childBoundaryAt(position)?.index ?? 0,
  ];

  const isStructurallyApplicable = (candidate: SliceFitCandidate) => {
    if (
      textCell &&
      (candidate.from <= textCell.from || candidate.to >= textCell.to)
    ) {
      return false;
    }
    if ('preparedOpenBlock' in candidate) {
      const from = document.childBoundaryAt(candidate.from);
      const to = document.childBoundaryAt(candidate.to);

      if (
        !from ||
        !to ||
        from.parentPath.length !== to.parentPath.length ||
        from.parentPath.some((part, index) => part !== to.parentPath[index])
      ) {
        return false;
      }

      return canInsertContentAtBoundary(
        candidate,
        candidate.preparedOpenBlock.sourceBlocks
      );
    }

    const prepared = getPreparedDocumentSlice(candidate.insert);

    if (prepared) {
      const from = document.childBoundaryAt(candidate.from);
      const to = document.childBoundaryAt(candidate.to);

      if (
        !from ||
        !to ||
        from.parentPath.length !== to.parentPath.length ||
        from.parentPath.some((part, index) => part !== to.parentPath[index])
      ) {
        return false;
      }

      return (
        prepared.nodes.every(NodeApi.isDescendant) &&
        canInsertContentAtBoundary(candidate, prepared.nodes)
      );
    }

    const from = document.childBoundaryAt(candidate.from);
    const to = document.childBoundaryAt(candidate.to);

    if (
      from &&
      to &&
      from.parentPath.length === to.parentPath.length &&
      from.parentPath.every((part, index) => part === to.parentPath[index])
    ) {
      try {
        const inserted = decodeNodes(candidate.insert).nodes;

        if (
          inserted.every(NodeApi.isDescendant) &&
          !canInsertContentAtBoundary(candidate, inserted)
        ) {
          return false;
        }
      } catch {
        // Relative candidates are validated against their open token context below.
      }
    }

    const fromContext = getStructuralContext(candidate.from);
    const stack = fromContext.map((entry) => entry.kind);
    // Construction never drops a block, so a block container this insert
    // re-children past its `max` would fail only at commit. Text content is
    // checked after construction, which merges its leaves.
    const programs = [
      targetRootProgram,
      ...fromContext.map(({ path }) => {
        const node = getDescendant(rootChildren, path);

        return ElementApi.isElement(node)
          ? (getCompiledElement(node)?.content ?? null)
          : null;
      }),
    ];
    const counts = getChildCountsThrough(fromContext, candidate.from);
    const exceedsBlockMax = (
      program: CompiledSchemaContentProgram | null | undefined,
      count: number
    ) =>
      !!program &&
      !program.allowsText &&
      program.max !== null &&
      count > program.max;

    const checkBlockTypes =
      declarative !== null &&
      getTargetVariantFamilies().length > 1 &&
      getTargetVariantFamilies().some(
        (family) => family.index > 0 && family.priority === 0
      );
    const ancestors: Element[] = checkBlockTypes
      ? fromContext
          .map(({ path }) => getDescendant(rootChildren, path))
          .filter((node): node is Element => ElementApi.isElement(node))
          .reverse()
      : [];

    for (const token of candidate.insert.tokens) {
      if (token.kind === 'open') {
        if (stack.at(-1) === 'text') return false;
        const parentProgram = programs[stack.length];

        counts[stack.length] += 1;
        if (
          checkBlockTypes &&
          parentProgram &&
          !parentProgram.allowsText &&
          token.nodeKind === 'element'
        ) {
          const opened = openTokenNode(token);

          if (
            ElementApi.isElement(opened) &&
            !contentAllowsAt(
              declarative,
              parentProgram,
              opened,
              counts[stack.length] - 1,
              { ancestors, root }
            )
          ) {
            return false;
          }
        }
        stack.push(token.nodeKind);
        if (checkBlockTypes && token.nodeKind === 'element') {
          const opened = openTokenNode(token);

          if (ElementApi.isElement(opened)) ancestors.unshift(opened);
        }
        programs.push(getCompiledElement(token.props)?.content ?? null);
        counts.push(0);
        continue;
      }
      if (token.kind === 'text') {
        if (stack.at(-1) !== 'text') return false;
        continue;
      }
      if (stack.length === textCell?.depth) return false;
      if (stack.pop() !== token.nodeKind) return false;
      if (checkBlockTypes && token.nodeKind === 'element') {
        ancestors.shift();
      }
      if (exceedsBlockMax(programs.pop(), getDefined(counts.pop()))) {
        return false;
      }
    }

    const toContext = getStructuralContext(candidate.to);

    if (
      stack.length !== toContext.length ||
      stack.some((kind, index) => kind !== toContext[index].kind)
    ) {
      return false;
    }

    const toCounts = getChildCountsThrough(toContext, candidate.to);

    return counts.every((count, level) => {
      const parent =
        level === 0
          ? null
          : getDescendant(rootChildren, toContext[level - 1].path);
      const childCount =
        level === 0
          ? rootChildren.length
          : ElementApi.isElement(parent)
            ? parent.children.length
            : 0;

      return !exceedsBlockMax(
        programs[level],
        count + childCount - toCounts[level]
      );
    });
  };

  const createSeeds = () =>
    profileCoreDuration('slice-fit-candidate-scoring', () => {
      const result: SliceFitSeed[] = [];
      const skipHalfClosedLocal =
        (inputSlice.openStart === 0) !== (inputSlice.openEnd === 0) &&
        start.path.length <= 2 &&
        sameTextPath &&
        !targetHasInlineAncestor;
      const endLeaf =
        !sameTextPath && start.offset === 0 && end.path.length > 0
          ? document.node(end.path)
          : null;
      const wholeBlockCrossTextRange =
        endLeaf !== null &&
        NodeApi.isText(endLeaf) &&
        end.offset === endLeaf.text.length;

      for (const family of getTargetVariantFamilies()) {
        if (
          !exactBounds &&
          !skipHalfClosedLocal &&
          inputSlice.content.length > 0
        ) {
          const deferAfterStructural =
            wholeBlockCrossTextRange &&
            family.source.content.some(
              (node) =>
                ElementApi.isElement(node) && !getElementBehavior(node).inline
            );

          result.push({
            boundary: null,
            boundaryIndex: -1,
            costOffset:
              preserveClosedStructuralBoundary && family.priority === 0 ? 4 : 0,
            deferAfterStructural,
            family,
            kind: 'local',
            openEnd: preferOpenVariants
              ? family.maxOpenEnd
              : family.baseOpenEnd,
            openStart: preferOpenVariants
              ? family.maxOpenStart
              : family.baseOpenStart,
          });
        }

        boundaries.forEach((boundary, boundaryIndex) => {
          result.push({
            boundary,
            boundaryIndex,
            family,
            kind: 'structural',
            openEnd: family.baseOpenEnd,
            openStart: family.baseOpenStart,
          });
        });
      }

      return result;
    });

  const createStructuralCandidates = (
    boundary: SliceBoundaryCandidate,
    variant: SliceVariant,
    cost: number
  ) => {
    const sourceSpine = (depth: number, edge: 'end' | 'start'): Element[] => {
      const result: Element[] = [];
      let children = variant.slice.content;

      for (let index = 0; index < depth; index++) {
        const node = edge === 'start' ? children[0] : children.at(-1);

        if (!node || !ElementApi.isElement(node)) return [];
        result.push(node);
        ({ children } = node);
      }

      return result;
    };
    const matchesTargetContext = (
      depth: number,
      edge: 'end' | 'start',
      position: number
    ) => {
      if (depth === 0) return true;
      const source = sourceSpine(depth, edge);
      const target = getOpenContext(position)
        .map(openTokenNode)
        .filter((node): node is Element => ElementApi.isElement(node));

      if (source.length !== depth) {
        return false;
      }
      const preferred = source.at(-1) as Element;

      return target.some((targetNode) => {
        const sameType =
          getElementType(targetNode) === getElementType(preferred);

        return (
          contextsShareContent(targetNode, preferred) &&
          (!getElementSlicePolicy(targetNode).preserveContext || sameType)
        );
      });
    };

    if (
      !matchesTargetContext(variant.slice.openStart, 'start', boundary.from) ||
      !matchesTargetContext(variant.slice.openEnd, 'end', boundary.to)
    ) {
      return [];
    }

    const insertionContent = getInsertionContent(variant.slice);

    if (
      insertionContent &&
      !canInsertContentAtBoundary(boundary, insertionContent)
    ) {
      return [];
    }

    const encoded = encodeContentSlice(variant.slice);
    const contextInsert = restorePartiallyDeletedContext(
      document,
      rootChildren,
      start,
      end,
      boundary,
      exactFrom,
      exactTo,
      encoded
    );
    const inserts =
      contextInsert.insert === encoded
        ? [contextInsert]
        : [
            contextInsert,
            {
              content: { from: 0, to: encoded.length },
              insert: encoded,
              origins: sliceOrigins(encoded),
              selectionOffset: getContentEndOffset(encoded),
            },
          ];

    if (
      boundary.from === exactFrom &&
      boundary.to === exactTo &&
      sameTextPath &&
      targetText &&
      NodeApi.isText(targetText)
    ) {
      const { text: _text, ...properties } = targetText;
      const closeTarget = PreparedTokenSlice.fromJSON([
        { kind: 'close', nodeKind: 'text' },
      ]);
      const openTarget = PreparedTokenSlice.fromJSON([
        { kind: 'open', nodeKind: 'text', props: properties },
      ]);
      const insert = PreparedTokenSlice.concat([
        closeTarget,
        encoded,
        openTarget,
      ]);
      const origins = new FitOriginLog();

      origins.add(closeTarget.length, 'fit');
      origins.add(encoded.length, 'slice');
      origins.add(openTarget.length, 'fit');
      inserts.unshift({
        content: {
          from: closeTarget.length,
          to: closeTarget.length + encoded.length,
        },
        insert,
        origins: origins.seal(insert),
        selectionOffset: closeTarget.length + getContentEndOffset(encoded),
      });
    }

    return (
      endsInInlineVoid(variant.slice)
        ? inserts.map(({ content, insert, origins }) => ({
            content,
            insert,
            origins,
            selectionAssociation: 1 as const,
            selectionOffset: insert.length,
          }))
        : inserts
    ).map(
      ({ content, insert, origins, selectionOffset }): SliceFitCandidate => ({
        content,
        cost,
        from: boundary.from,
        insert,
        origins,
        selectionOffset,
        to: boundary.to,
      })
    );
  };

  return {
    canApplyLocalOpenBlockCandidate,
    createSeeds,
    createStructuralCandidates,
    getInsertionContent,
    isStructurallyApplicable,
    materializeCandidate,
    preferOpenVariants,
    textCell,
  };
};
