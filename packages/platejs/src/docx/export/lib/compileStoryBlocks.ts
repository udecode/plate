import {
  type Descendant,
  type ElementNode,
  isElementNode,
  type Path,
} from '../../../core';
import { docxUnsupportedContent } from '../../internal/diagnostics';
import type { DocxBlock } from '../../internal/docxMappingTypes.internal';
import { MAIN_ROOT_KEY } from '../../internal/plateAdapter.internal';
import type { PendingBlock } from './compileAstTypes';
import {
  attachBlockReviewRevisions,
  resolvePreviousBlockState,
} from './compileBlockReview';
import {
  compileVoidTextAnchors,
  coverVoidBlockReviewRuns,
  createEncodeContext,
  type EncodeListCallbacks,
} from './compileEncodeContext';
import { createInlineElementCompiler } from './compileInlineElements';
import { listItemOf } from './compileStoryHelpers';
import type { StoryLowerer } from './compileStoryLowering';
import type { StoryCompileState } from './compileStoryRuntime';
import { reviewTargetKey } from './reviewProjection';

export const createStoryBlockCompiler = (
  state: StoryCompileState,
  lowerer: StoryLowerer
) => {
  const {
    bumpDropped,
    defaultLevelStyles,
    diagnostics,
    droppedTextCounts,
    formats,
    listInstalled,
    nodeLocations,
    readBlockDecorations,
    review,
    storyName,
    storyRuntime,
  } = state;
  const {
    applyElementBlockProps,
    collectElementProperties,
    compileTextLeaf,
    lowerBlocks,
  } = lowerer;

  let callbacks: EncodeListCallbacks;
  const { compileInlineList } = createInlineElementCompiler(
    state,
    lowerer,
    () => callbacks
  );

  const compileBlockElement = (
    element: ElementNode,
    root: string,
    path: Path,
    occurrence: number,
    rootStack: readonly string[],
    rootsUsed: Set<string>
  ): PendingBlock[] => {
    rootsUsed.add(root);
    const readSchema = storyRuntime.schema;
    const isVoid = readSchema.isVoid(element);
    const blockProps = collectElementProperties(element, root, path);
    const listItem = listItemOf(
      listInstalled,
      () => storyRuntime.listOrdinal(root, element, path),
      element,
      {
        id: typeof element.listId === 'string' ? element.listId : '',
        root,
        story: storyName,
      },
      defaultLevelStyles
    );
    const elementTargetKey = reviewTargetKey(root, 'element', path);
    const structureRevision = review?.structuresByTarget.get(elementTargetKey);
    const structureKind = review?.structureKindByTarget.get(elementTargetKey);
    const structurePrevious =
      structureRevision && review
        ? review.structurePreviousByTarget.get(elementTargetKey)
        : undefined;
    const paragraphBreakRevision =
      review?.paragraphBreakByTarget.get(elementTargetKey);
    const { previousListItem, previousProps, previousStyle } =
      resolvePreviousBlockState(
        state,
        lowerer,
        element,
        root,
        path,
        structureKind,
        structurePrevious
      );
    const blockDecorations = readBlockDecorations(root, element, path);
    const textFormat = formats.elementTextFormats.get(element.type);

    if (textFormat) {
      bumpDropped(
        droppedTextCounts,
        element.type,
        textFormat.plugin,
        textFormat.dropped
      );
      const voidAnchors = isVoid
        ? compileVoidTextAnchors(
            state,
            element,
            root,
            path,
            occurrence,
            rootsUsed
          )
        : [];
      const renderedText = textFormat.text({ node: element });
      const blocks: PendingBlock[] = [
        {
          children: [
            ...voidAnchors,
            ...(renderedText
              ? [{ kind: 'text' as const, text: renderedText }]
              : []),
          ],
          kind: 'paragraph',
          roots: new Set([root]),
        },
      ];

      applyElementBlockProps(blocks, blockProps, listItem, structureRevision);

      return blocks;
    }

    const encoder = formats.elementEncoders.get(element.type);

    if (encoder) {
      if (isVoid) {
        coverVoidBlockReviewRuns(state, element, root, path);
      }
      const ctx = createEncodeContext(
        state,
        lowerer,
        callbacks,
        element,
        root,
        path,
        occurrence,
        rootStack,
        encoder,
        blockDecorations
      );
      const rawResult = storyRuntime.runInRoot(root, () => encoder.encode(ctx));

      if (rawResult === null || rawResult === undefined) {
        return [];
      }
      const list = Array.isArray(rawResult) ? rawResult : [rawResult];
      const blocks = lowerBlocks(list as DocxBlock[], rootsUsed, root);
      const firstBlock = blocks[0];
      const isCaptionlessBlockImage =
        !isVoid &&
        blocks.length === 1 &&
        firstBlock?.kind === 'blockImage' &&
        !firstBlock.caption;

      attachBlockReviewRevisions(state, {
        blocks,
        element,
        elementTargetKey,
        isCaptionlessBlockImage,
        isVoid,
        path,
        root,
        structurePrevious,
        structureRevision,
      });

      if ((isVoid || isCaptionlessBlockImage) && blocks.length > 0) {
        const voidAnchors = compileVoidTextAnchors(
          state,
          element,
          root,
          path,
          occurrence,
          rootsUsed
        );

        if (voidAnchors.length > 0) {
          if (blocks[0].kind === 'paragraph') {
            blocks[0].children.unshift(...voidAnchors);
          } else {
            blocks[0].voidAnchors = [
              ...(blocks[0].voidAnchors ?? []),
              ...voidAnchors,
            ];
          }
        }
      }
      applyElementBlockProps(
        blocks,
        blockProps,
        listItem,
        structureRevision,
        previousListItem,
        previousStyle,
        previousProps,
        paragraphBreakRevision
      );

      return blocks;
    }

    diagnostics.push(
      docxUnsupportedContent({
        action: isVoid ? 'dropped' : 'unwrapped',
        feature: element.type,
        impact: 'lossy',
        message: `Element "${element.type}" has no DOCX mapping, so it was ${isVoid ? 'dropped' : 'unwrapped'}.`,
        path,
        root,
      })
    );
    if (isVoid) return [];

    const hasBlockChild = element.children.some(
      (child) => isElementNode(child) && !readSchema.isInline(child)
    );

    if (hasBlockChild) {
      const blocks = compileBlockList(
        element.children,
        root,
        path,
        occurrence,
        rootStack,
        rootsUsed
      );

      applyElementBlockProps(blocks, blockProps, listItem, structureRevision);

      return blocks;
    }

    const inlines = compileInlineList(
      element.children,
      root,
      path,
      occurrence,
      rootStack,
      blockDecorations,
      rootsUsed
    );
    const blocks: PendingBlock[] = [
      { children: inlines, kind: 'paragraph', roots: new Set([root]) },
    ];

    applyElementBlockProps(blocks, blockProps, listItem, structureRevision);

    return blocks;
  };

  const compileBlockList = (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path,
    occurrence: number,
    rootStack: readonly string[],
    rootsUsed: Set<string>
  ): PendingBlock[] => {
    const out: PendingBlock[] = [];

    nodes.forEach((child, index) => {
      const loc = nodeLocations.get(child);
      const childPath =
        loc && loc.root === root ? loc.path : [...parentPath, index];

      if (isElementNode(child)) {
        const compiled = compileBlockElement(
          child,
          root,
          childPath,
          occurrence,
          rootStack,
          rootsUsed
        );

        for (const block of compiled) {
          if (block.sourcePath === undefined) {
            block.sourcePath = childPath;
            block.sourceRoot = root;
          }
          if (
            root === MAIN_ROOT_KEY &&
            parentPath.length === 0 &&
            block.mainBlockIndex === undefined
          ) {
            block.mainBlockIndex = childPath[0];
          }
        }
        out.push(...compiled);
      } else {
        const inlines = compileTextLeaf(
          child,
          root,
          childPath,
          occurrence,
          [],
          rootsUsed
        );

        if (inlines.length > 0) {
          out.push({
            children: inlines,
            kind: 'paragraph',
            roots: new Set([root]),
          });
        }
      }
    });

    return out;
  };

  callbacks = { compileBlockList, compileInlineList };

  return { compileBlockList };
};
