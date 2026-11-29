import type {
  ContentSlice,
  Descendant,
  Element,
  Point,
  Value,
} from '../../interfaces';
import { ElementApi, NodeApi } from '../../interfaces';
import type { DocumentIndex } from '../change/document-index';
import {
  PreparedTokenSlice,
  getPreparedDocumentSlice,
  type JsonNode,
} from '../change/tokens';
import {
  ContentSlice as ContentSliceValue,
  encodeContentSlice,
  encodeContentSliceContent,
  isDetachedContentSlice,
} from '../content-slice';
import { holdsNoContent } from '../is-empty-element';
import {
  uniquePropertiesOf,
  type CompiledEditorSchema,
} from '../schema-compiler';
import {
  storedElementIdOf,
  withoutStoredElementId,
} from '../stored-element-id';
import type { ContentFitter } from './content-fitting';
import type { PasteEdgePlan } from './edge-plan';
import type { SliceBoundaryCandidate, SliceFitCandidate } from './frontier';
import { FitOriginLog, type FitSource, sliceOrigins } from './origin';
import type { FitOpenToken, FitToken, SliceFitterDependencies } from './types';

export type LocalCandidateContext<V extends Value> = Readonly<{
  boundaries: readonly SliceBoundaryCandidate[];
  collapsed: boolean;
  contentFitter: ContentFitter;
  declarative: CompiledEditorSchema | null;
  deps: SliceFitterDependencies<V>;
  document: DocumentIndex;
  edgePlan: PasteEdgePlan | null;
  emptyCaretBlockPath: readonly number[] | null;
  end: Point;
  endsInInlineVoid: (slice: ContentSlice) => boolean;
  exactBounds: Readonly<{ from: number; to: number }> | undefined;
  exactFrom: number;
  exactTo: number;
  getContentEndOffset: (slice: PreparedTokenSlice) => number;
  getEndContext: () => FitOpenToken[];
  getLocalSyncPosition: () => number;
  getOpenContext: (position: number) => FitOpenToken[];
  getStartContext: () => FitOpenToken[];
  inputSlice: ContentSlice;
  isMove: boolean;
  leafBlocksShareContent: (left: FitOpenToken, right: FitOpenToken) => boolean;
  openContextsMatch: (left: FitOpenToken, right: FitOpenToken) => boolean;
  openTokenAt: WeakMap<FitOpenToken, number>;
  openTokenNode: (token: FitOpenToken) => Descendant;
  rootCanContain: (child: Descendant) => boolean;
  rootChildren: readonly Descendant[];
  sameTextPath: boolean;
  start: Point;
  targetHasInlineAncestor: boolean;
  targetParent: Descendant | null;
  targetText: JsonNode | null;
  tokenLength: (token: FitToken) => number;
}>;

export const createLocalTextCandidate = <V extends Value>(
  context: LocalCandidateContext<V>,
  variant: ContentSlice,
  cost: number,
  candidatePolicy: Readonly<{
    allowAsymmetricOpen?: boolean;
    allowSyncSkip?: boolean;
  }> = {}
): SliceFitCandidate | null => {
  const {
    boundaries,
    collapsed,
    contentFitter,
    declarative,
    deps,
    document,
    edgePlan,
    emptyCaretBlockPath,
    end,
    endsInInlineVoid,
    exactBounds,
    exactFrom,
    exactTo,
    getContentEndOffset,
    getEndContext,
    getLocalSyncPosition,
    getOpenContext,
    getStartContext,
    inputSlice,
    isMove,
    leafBlocksShareContent,
    openContextsMatch,
    openTokenAt,
    openTokenNode,
    rootCanContain,
    rootChildren,
    sameTextPath,
    start,
    targetHasInlineAncestor,
    targetParent,
    targetText,
    tokenLength,
  } = context;
  const {
    canContain,
    elementUsesInlineContent,
    generateReservedElementId,
    getCompiledElement,
    getDescendant,
    getElementBehavior,
    getElementSlicePolicy,
    getElementType,
    nodePropertiesEqual,
  } = deps;
  const { contentSchema, contextsShareContent, getSliceEdgeOpenDepth } =
    contentFitter;

  if (exactBounds || !targetText || !NodeApi.isText(targetText)) {
    return null;
  }
  if (
    !candidatePolicy.allowAsymmetricOpen &&
    inputSlice.openStart === inputSlice.openEnd &&
    variant.openStart !== variant.openEnd
  ) {
    return null;
  }

  if (
    collapsed &&
    emptyCaretBlockPath &&
    variant.openStart > start.path.length - 1 &&
    variant.openStart !== variant.openEnd
  ) {
    return null;
  }

  if (
    !collapsed &&
    sameTextPath &&
    variant.openStart === 0 &&
    variant.openEnd === 0 &&
    start.offset === 0 &&
    end.offset === targetText.text.length &&
    ElementApi.isElement(targetParent) &&
    targetParent.children.length === 1 &&
    variant.content.some(
      (node) => ElementApi.isElement(node) && !getElementBehavior(node).inline
    )
  ) {
    return null;
  }

  const preparedOpenBlockCandidate = (() => {
    if (
      (edgePlan?.head.kind === 'keep' &&
        edgePlan.head.propertyWrite !== null) ||
      variant.openStart !== 1 ||
      variant.openEnd !== 1 ||
      start.path.length !== 2 ||
      !sameTextPath
    ) {
      return null;
    }

    const targetPath = start.path.slice(0, -1);
    const targetBlock = getDescendant(rootChildren, targetPath);

    if (
      !targetBlock ||
      !ElementApi.isElement(targetBlock) ||
      targetBlock.children.length !== 1 ||
      targetBlock.children[0] !== targetText
    ) {
      return null;
    }

    const firstSourceBlock = variant.content[0];

    if (
      !firstSourceBlock ||
      !ElementApi.isElement(firstSourceBlock) ||
      !rootCanContain(firstSourceBlock)
    ) {
      return null;
    }
    const sourceBlocks = variant.content as readonly Element[];
    const hasElementIds = declarative?.everyElementHasId === true;
    const canFillPreparedIds =
      hasElementIds &&
      declarative?.reservedElementId != null &&
      generateReservedElementId !== undefined &&
      uniquePropertiesOf(declarative).size === 1 &&
      ![...declarative.properties.byId.values()].some(
        (property) => property.references
      ) &&
      !isMove &&
      sourceBlocks.every(
        (block, index) => index === 0 || !Object.hasOwn(block, 'id')
      );
    const targetProps = hasElementIds
      ? withoutStoredElementId(targetBlock)
      : targetBlock;
    const targetType = getElementType(targetBlock);
    const targetElementKeys = Object.keys(targetProps).filter(
      (key) => key !== 'children'
    );
    const targetTextKeys = Object.keys(targetText).filter(
      (key) => key !== 'text'
    );

    if (
      sourceBlocks.some((block) => {
        const text = ElementApi.isElement(block)
          ? block.children[0]
          : undefined;

        return (
          !NodeApi.isText(text) ||
          getElementType(block) !== targetType ||
          block.children.length !== 1 ||
          !nodePropertiesEqual(
            hasElementIds ? withoutStoredElementId(block) : block,
            targetProps,
            'children',
            targetElementKeys
          ) ||
          !nodePropertiesEqual(text, targetText, 'text', targetTextKeys)
        );
      })
    ) {
      return null;
    }
    const tailLevel =
      edgePlan?.tail.kind === 'split' ? edgePlan.tail.levels[0] : null;
    const tailProperties =
      tailLevel?.kind === 'element' ? tailLevel.splitProps : null;
    const tailProps =
      tailProperties && hasElementIds
        ? withoutStoredElementId(tailProperties)
        : tailProperties;

    if (
      tailProps &&
      !nodePropertiesEqual(
        targetProps,
        tailProps,
        'children',
        Object.keys(tailProps)
      )
    ) {
      return null;
    }

    const prefix = targetText.text.slice(0, start.offset);
    const suffix = targetText.text.slice(end.offset);

    if (!isDetachedContentSlice(variant)) return null;
    const lastSourceBlock = sourceBlocks.at(-1);
    const firstSourceText = firstSourceBlock.children[0];
    const lastSourceText = lastSourceBlock?.children[0];

    if (
      targetTextKeys.length > 0 &&
      NodeApi.isText(firstSourceText) &&
      NodeApi.isText(lastSourceText) &&
      (sourceBlocks.length === 1
        ? prefix.length === 0 &&
          suffix.length === 0 &&
          firstSourceText.text.length === 0
        : (prefix.length === 0 && firstSourceText.text.length === 0) ||
          (suffix.length === 0 && lastSourceText.text.length === 0))
    ) {
      return null;
    }
    const tailWithoutId =
      hasElementIds &&
      tailLevel?.kind === 'element' &&
      tailLevel.dropsIdentity &&
      tailProperties !== null &&
      sourceBlocks.length > 1 &&
      lastSourceBlock
        ? withoutStoredElementId(lastSourceBlock)
        : null;
    const targetBlockId = hasElementIds
      ? storedElementIdOf(targetBlock)
      : undefined;
    const fittedBlocks: readonly Element[] =
      canFillPreparedIds && sourceBlocks.length > 1
        ? sourceBlocks.map((block, index) => {
            if (index === 0) return block;
            const freshId = generateReservedElementId();

            return freshId === undefined
              ? block
              : Object.freeze({ ...block, id: freshId });
          })
        : lastSourceBlock && tailWithoutId && tailWithoutId !== lastSourceBlock
          ? [
              ...sourceBlocks.slice(0, -1),
              Object.freeze({
                ...tailWithoutId,
                children: lastSourceBlock.children,
                type: lastSourceBlock.type,
              }),
            ]
          : sourceBlocks;
    const fittedVariant =
      fittedBlocks === sourceBlocks
        ? variant
        : ContentSliceValue.withContent(variant, fittedBlocks, {
            open: 'preserve',
          });
    const fullInsert = encodeContentSliceContent(fittedVariant);

    if (!getPreparedDocumentSlice(fullInsert)) return null;
    const openInsert = encodeContentSlice(fittedVariant);
    const semanticInsert = openInsert.slice(1, openInsert.length - 1);
    const targetRange = document.nodeRange(targetPath);

    return Object.freeze({
      cost,
      from: targetRange.from,
      preparedOpenBlock: Object.freeze({
        filledIds: canFillPreparedIds,
        fullInsert,
        prefix,
        semanticInsert,
        sourceBlocks: Object.freeze(fittedBlocks),
        suffix,
        ...(targetBlockId === undefined ? {} : { targetBlockId }),
        targetPath: Object.freeze(targetPath),
      }),
      to: targetRange.to,
    });
  })();

  if (preparedOpenBlockCandidate) return preparedOpenBlockCandidate;

  let encoded = encodeContentSlice(variant);

  if (
    collapsed &&
    variant.openStart === 0 &&
    variant.openEnd === 0 &&
    start.path.length === 2 &&
    emptyCaretBlockPath !== null &&
    emptyCaretBlockPath.length === 1 &&
    emptyCaretBlockPath[0] === start.path[0] &&
    ElementApi.isElement(targetParent) &&
    holdsNoContent(targetParent, contentSchema) &&
    getPreparedDocumentSlice(encoded) &&
    variant.content.every(rootCanContain)
  ) {
    const targetRange = document.nodeRange(start.path.slice(0, -1));

    return Object.freeze({
      content: { from: 0, to: encoded.length },
      cost,
      from: targetRange.from,
      insert: encoded,
      origins: sliceOrigins(encoded),
      selectionOffset:
        encoded.length - getSliceEdgeOpenDepth(variant.content, 'end') - 1,
      to: targetRange.to,
    });
  }

  if (
    collapsed &&
    emptyCaretBlockPath &&
    variant.openStart === 0 &&
    variant.content.some(
      (node) => ElementApi.isElement(node) && !getElementBehavior(node).inline
    )
  ) {
    return null;
  }

  if (
    variant.openEnd === 0 &&
    start.offset === 0 &&
    start.offset === end.offset
  ) {
    const terminal = variant.content.at(-1);

    if (
      targetParent &&
      ElementApi.isElement(targetParent) &&
      terminal &&
      ElementApi.isElement(terminal) &&
      getElementType(targetParent) === getElementType(terminal) &&
      encoded.tokens.at(-1)?.kind === 'close'
    ) {
      encoded = encoded.slice(0, encoded.length - 1);
    }
  }

  if (encoded.length === 0) return null;

  const output: FitToken[] = [];
  const localStartContext = getStartContext();
  const localEndContext = getEndContext();
  const getProtectedDepth = (openContext: readonly FitOpenToken[]) =>
    openContext.findLastIndex((token) => {
      const node = openTokenNode(token);

      if (!ElementApi.isElement(node)) return false;
      const behavior = getElementBehavior(node);

      return (
        behavior.isolating ||
        behavior.void ||
        getElementSlicePolicy(node).preserveContext
      );
    }) + 1;
  const protectedDepth = getProtectedDepth(localStartContext);

  if (
    protectedDepth !== getProtectedDepth(localEndContext) ||
    start.path
      .slice(0, protectedDepth)
      .some((part, index) => part !== end.path[index])
  ) {
    return null;
  }
  const stack = [...localStartContext];
  const origins = new FitOriginLog();
  let outputPosition = 0;
  let selectionPosition: number | null = null;
  let contentStart: number | null = null;
  let startBlock: Readonly<{ from: number; length: number }> | null | undefined;
  const canTrimCollapsedClosedStart =
    collapsed &&
    variant.openStart === 0 &&
    ElementApi.isElement(variant.content[0]) &&
    ElementApi.isElement(inputSlice.content[0]) &&
    getElementType(variant.content[0]) ===
      getElementType(inputSlice.content[0]) &&
    !getElementBehavior(variant.content[0]).inline &&
    ElementApi.isElement(targetParent) &&
    !holdsNoContent(targetParent, contentSchema) &&
    !getElementBehavior(targetParent).object &&
    !getElementBehavior(targetParent).void &&
    (getCompiledElement(targetParent)?.contentRoots.size ?? 0) === 0;
  const findStartBlock = () => {
    for (const boundary of boundaries) {
      const isCollapsedStartBoundary =
        canTrimCollapsedClosedStart && boundary.to === boundary.from;

      if (
        boundary.from >= exactFrom ||
        (boundary.to !== exactTo && !isCollapsedStartBoundary)
      ) {
        continue;
      }
      const opened = document.tokens.slice(boundary.from, exactFrom).tokens;

      if (isCollapsedStartBoundary && opened.length !== output.length) {
        continue;
      }

      if (
        isCollapsedStartBoundary &&
        inputSlice.openStart > 0 &&
        declarative &&
        ElementApi.isElement(variant.content[0])
      ) {
        const boundaryContext = getOpenContext(boundary.from);
        const parentToken = boundaryContext.at(-1);
        const parentNode = parentToken ? openTokenNode(parentToken) : null;
        const parentProgram =
          parentNode && ElementApi.isElement(parentNode)
            ? (getCompiledElement(parentNode)?.content ?? null)
            : (deps.getDocumentRootProgram(declarative, start.root ?? 'main') ??
              null);
        const landingIndex = start.path[boundaryContext.length];

        if (
          parentProgram &&
          landingIndex !== undefined &&
          !deps.contentAllowsAt(
            declarative,
            parentProgram,
            variant.content[0],
            landingIndex,
            {
              ancestors: boundaryContext
                .map((token) => openTokenNode(token))
                .filter((node): node is Element => ElementApi.isElement(node))
                .reverse(),
              root: start.root ?? 'main',
            }
          )
        ) {
          continue;
        }
      }

      if (
        opened.length > 0 &&
        opened.every((token, index) => {
          const close = output[opened.length - 1 - index];

          return (
            token.kind === 'open' &&
            close?.kind === 'close' &&
            close.nodeKind === token.nodeKind
          );
        })
      ) {
        return { from: boundary.from, length: opened.length };
      }
    }

    return null;
  };
  const documentElementReopenedAt = (token: FitToken) => {
    const openAt = token.kind === 'open' ? openTokenAt.get(token) : undefined;

    return openAt !== undefined && startBlock && openAt >= startBlock.from
      ? openAt
      : undefined;
  };
  const append = (
    token: FitToken,
    kind: FitSource['kind'] = 'fit',
    sourceAt = 0
  ) => {
    if (startBlock === undefined && token.kind !== 'close') {
      startBlock = findStartBlock();
    }
    const length = tokenLength(token);
    const documentAt =
      kind === 'fit' ? documentElementReopenedAt(token) : undefined;
    let emittedToken = token;

    if (
      kind === 'fit' &&
      documentAt === undefined &&
      token.kind === 'open' &&
      token.nodeKind === 'element' &&
      openTokenAt.has(token) &&
      Object.hasOwn(token.props, 'id')
    ) {
      const { id: _id, ...restProps } = token.props;

      emittedToken = {
        kind: 'open',
        nodeKind: 'element',
        props: restProps,
      };
    }

    output.push(emittedToken);
    if (documentAt === undefined) {
      origins.add(length, kind, sourceAt);
    } else {
      origins.add(length, 'document', documentAt);
    }
    outputPosition += length;
  };
  const closeTop = (kind: FitSource['kind'] = 'fit', sourceAt = 0) => {
    if (stack.length <= protectedDepth) return false;
    const top = stack.pop();

    if (!top) return false;

    append({ kind: 'close', nodeKind: top.nodeKind }, kind, sourceAt);

    return true;
  };
  const canCurrentContain = (child: Descendant) => {
    const parentToken = stack.at(-1);

    if (!parentToken) return rootCanContain(child);
    if (parentToken.nodeKind === 'text') return false;

    const parent = openTokenNode(parentToken);

    if (!ElementApi.isElement(parent)) return false;

    const blockTypes = parent.children
      .filter(
        (current): current is Element =>
          ElementApi.isElement(current) && !getElementBehavior(current).inline
      )
      .map((current) => getElementType(current));
    const homogeneousType = blockTypes[0];

    if (
      !getCompiledElement(parent)?.content &&
      homogeneousType &&
      parent.children.some(
        (current) =>
          ElementApi.isElement(current) &&
          getElementType(current) === homogeneousType &&
          elementUsesInlineContent(current)
      ) &&
      blockTypes.every((type) => type === homogeneousType) &&
      ElementApi.isElement(child) &&
      !getElementBehavior(child).inline
    ) {
      return getElementType(child) === homogeneousType;
    }

    return canContain(parent, child);
  };
  const openFitted = (
    token: FitOpenToken,
    kind: FitSource['kind'] = 'fit',
    sourceAt = 0
  ) => {
    const child = openTokenNode(token);

    while (!canCurrentContain(child)) {
      if (!closeTop()) {
        return false;
      }
    }

    append(token, kind, sourceAt);
    stack.push(token);

    return true;
  };

  if (variant.openStart > 0) {
    let children = variant.content;
    let preferred: Element | null = null;

    for (let depth = 0; depth < variant.openStart; depth++) {
      const node = children[0];

      if (!node || !ElementApi.isElement(node)) return null;
      preferred = node;
      ({ children } = node);
    }

    const targetDepth = start.path
      .slice(0, -1)
      .map((_part, index) =>
        getDescendant(rootChildren, start.path.slice(0, index + 1))
      )
      .findLastIndex(
        (node) =>
          preferred &&
          ElementApi.isElement(node) &&
          contextsShareContent(node, preferred)
      );

    if (targetDepth === -1) return null;

    while (stack.length > targetDepth + 1) {
      if (!closeTop()) return null;
    }
  }

  if (
    variant.openStart === 0 &&
    variant.openEnd === 0 &&
    targetHasInlineAncestor &&
    (!collapsed ||
      targetText.text.length > 0 ||
      variant.content.some((node) => ElementApi.isElement(node)))
  ) {
    while (stack.length > 0) {
      const top = openTokenNode(stack.at(-1) as FitOpenToken);

      if (
        NodeApi.isText(top) ||
        (ElementApi.isElement(top) && getElementBehavior(top).inline)
      ) {
        if (!closeTop()) return null;
        continue;
      }

      break;
    }
  }

  const endTextToken = localEndContext.findLast(
    (token) => token.nodeKind === 'text'
  );
  const ensureTextContext = () => {
    if (stack.at(-1)?.nodeKind === 'text') return true;

    if (stack.length === 0) {
      for (const token of localEndContext) {
        if (!openFitted(token)) return false;
        if (token.nodeKind === 'text') return true;
      }
    }

    const token = endTextToken ?? {
      kind: 'open',
      nodeKind: 'text',
      props: {},
    };

    return openFitted(token);
  };
  const openEndContextFor = (child: Descendant) => {
    if (
      !collapsed ||
      stack.length > 0 ||
      !ElementApi.isElement(child) ||
      !getElementBehavior(child).inline
    ) {
      return true;
    }

    for (const token of localEndContext) {
      if (token.nodeKind === 'text') return true;
      if (!openFitted(token)) return false;
      if (canCurrentContain(child)) return true;
    }

    return true;
  };
  const syncPosition = getLocalSyncPosition();
  const tail = document.tokens.slice(exactTo, syncPosition).tokens;
  const tailOnlyCloses = tail.every((token) => token.kind === 'close');
  const process = (
    token: FitToken,
    kind: 'document' | 'slice',
    sourceAt = 0
  ) => {
    if (token.kind === 'open') {
      return (
        openEndContextFor(openTokenNode(token)) &&
        openFitted(token, kind, sourceAt)
      );
    }
    if (token.kind === 'close') {
      const top = stack.at(-1);

      if (!top) return true;

      return kind === 'document' && top.nodeKind !== token.nodeKind
        ? closeTop()
        : closeTop(kind, sourceAt);
    }
    if (!ensureTextContext()) return false;

    append(token, kind, sourceAt);

    return true;
  };
  const selectionFollowsInlineVoid = endsInInlineVoid(variant);
  const contentEnd = selectionFollowsInlineVoid
    ? encoded.length
    : getContentEndOffset(encoded);
  let insertedPosition = 0;

  for (const token of encoded.tokens) {
    const appended = output.length;

    if (!process(token, 'slice')) return null;
    if (output.length > appended) {
      contentStart ??= outputPosition - tokenLength(token);
    }

    insertedPosition += tokenLength(token);
    if (selectionPosition === null && insertedPosition >= contentEnd) {
      selectionPosition = outputPosition - (insertedPosition - contentEnd);
    }
  }

  selectionPosition ??= outputPosition;
  const content = {
    from: contentStart ?? outputPosition,
    to: outputPosition,
  };

  const expected =
    syncPosition === exactTo ? localEndContext : getOpenContext(syncPosition);
  const sourceAlreadyAtSync =
    Boolean(candidatePolicy.allowSyncSkip) &&
    tailOnlyCloses &&
    stack.length === expected.length &&
    stack.every((token, index) => openContextsMatch(token, expected[index]));

  const closedEnd = inputSlice.openEnd === 0 && tailOnlyCloses;

  if (collapsed && !tailOnlyCloses && variant.openEnd > 0) {
    const isBlockOpenToken = (token: FitOpenToken) => {
      if (token.nodeKind !== 'element') return false;
      const node = openTokenNode(token);

      return ElementApi.isElement(node) && !getElementBehavior(node).inline;
    };
    const stackBlocks = stack.filter(isBlockOpenToken);
    const endBlocks = localEndContext.filter(isBlockOpenToken);

    if (
      stackBlocks.length > endBlocks.length &&
      variant.openEnd > endBlocks.length
    ) {
      return null;
    }
  }

  if (
    !sourceAlreadyAtSync &&
    !closedEnd &&
    stack.length > 0 &&
    stack.length < localEndContext.length &&
    stack.every((token, index) =>
      index < stack.length - 1
        ? openContextsMatch(token, localEndContext[index])
        : leafBlocksShareContent(token, localEndContext[index])
    )
  ) {
    for (let index = stack.length; index < localEndContext.length; index++) {
      append(localEndContext[index]);
      stack.push(localEndContext[index]);
    }
  }

  if (!sourceAlreadyAtSync && !closedEnd) {
    let tailPosition = exactTo;

    for (const token of tail) {
      if (!process(token, 'document', tailPosition)) return null;
      tailPosition += tokenLength(token);
    }
  }

  let shared = 0;

  while (shared < stack.length && shared < expected.length) {
    if (!openContextsMatch(stack[shared], expected[shared])) break;
    shared += 1;
  }

  while (stack.length > shared) {
    const depth = stack.length - 1;
    const top = stack[depth];
    const endToken =
      closedEnd && depth >= expected.length && depth < localEndContext.length
        ? localEndContext[depth]
        : undefined;
    const docClose =
      endToken !== undefined &&
      openTokenAt.get(top) !== undefined &&
      openTokenAt.get(top) === openTokenAt.get(endToken);

    if (
      !(docClose
        ? closeTop('document', exactTo + (localEndContext.length - 1 - depth))
        : closeTop())
    ) {
      return null;
    }
  }
  for (let index = shared; index < expected.length; index++) {
    append(expected[index]);
    stack.push(expected[index]);
  }

  if (startBlock === undefined) startBlock = findStartBlock();
  const candidateFrom = startBlock?.from ?? exactFrom;
  const removedPrefixLength = startBlock?.length ?? 0;
  const candidateOutput = output.slice(removedPrefixLength);

  origins.dropStart(removedPrefixLength);

  const insert = PreparedTokenSlice.fromTokens(candidateOutput);

  return Object.freeze({
    content: {
      from: Math.max(0, content.from - removedPrefixLength),
      to: Math.max(0, content.to - removedPrefixLength),
    },
    cost,
    from: candidateFrom,
    insert,
    origins: origins.seal(insert),
    ...(selectionFollowsInlineVoid ? { selectionAssociation: 1 as const } : {}),
    selectionOffset: selectionPosition - removedPrefixLength,
    to: syncPosition,
  });
};
