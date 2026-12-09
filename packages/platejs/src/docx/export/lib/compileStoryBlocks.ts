import {
  type Descendant,
  type Element,
  ElementApi,
  type Path,
  TextApi,
} from '../../../core';
import { MAIN_ROOT_KEY, readNamedRootChildren } from '../../../facade';
import { createPluginFormatModelView } from '../../../internal/plugin/pluginFormatOperation';
import type {
  DocxBlock,
  DocxBlockProps,
  DocxEncodeContext,
  DocxFormatDiagnosticInput,
  DocxInline,
} from '../../../lib/plugin/DocxNodeMapping';
import type { PluginReference } from '../../../lib/plugin/PluginDefinition';
import { docxUnsupportedContent } from '../../internal/diagnostics';
import {
  type CompiledParagraph,
  createFragment,
  type DocxListItem,
  type ElementEncoderEntry,
  type PendingBlock,
  type PendingInline,
} from './compileAstTypes';
import type { StoryLowerer } from './compileStoryLowering';
import {
  attachReviewRunToInlines,
  type DecorationSlice,
  indexStoryTree,
  listItemOf,
  type StoryCompileState,
} from './compileStoryRuntime';
import { reviewTargetKey } from './reviewProjection';

export const createStoryBlockCompiler = (
  state: StoryCompileState,
  lowerer: StoryLowerer
) => {
  const {
    bumpDropped,
    childrenLocations,
    defaultLevelStyles,
    diagnostics,
    droppedTextCounts,
    formats,
    listInstalled,
    nextOccurrence,
    nodeLocations,
    readBlockDecorations,
    readFormatContext,
    review,
    runtime,
    sharedOrderCounter,
    storyDocument,
    storyName,
    storyRuntime,
    voidCoveredReviewRuns,
  } = state;
  const {
    applyElementBlockProps,
    collectElementProperties,
    compileTextLeaf,
    lowerBlocks,
    lowerInlines,
    pushFormatDiagnostic,
    resolveTextLeafMarks,
  } = lowerer;

  const coverVoidBlockReviewRuns = (
    element: Element,
    root: string,
    path: Path
  ) => {
    if (!review) return;
    const visit = (nodes: readonly Descendant[], parentPath: Path) => {
      nodes.forEach((child, index) => {
        const childPath = [...parentPath, index];

        if (ElementApi.isElement(child)) {
          visit(child.children, childPath);
        } else {
          const run = review.runsByTarget.get(
            reviewTargetKey(root, 'text', childPath)
          );

          if (run) voidCoveredReviewRuns.add(run);
        }
      });
    };

    visit(element.children, path);
  };

  const compileVoidTextAnchors = (
    element: Element,
    root: string,
    path: Path,
    occurrence: number,
    rootsUsed: Set<string>
  ): PendingInline[] => {
    const anchors: PendingInline[] = [];
    const visit = (nodes: readonly Descendant[], parentPath: Path) => {
      nodes.forEach((child, index) => {
        const childPath = [...parentPath, index];

        if (ElementApi.isElement(child)) {
          visit(child.children, childPath);
        } else {
          rootsUsed.add(root);
          sharedOrderCounter.value += 1;
          const order = sharedOrderCounter.value;

          anchors.push({
            kind: 'voidAnchor',
            provenance: {
              length: child.text.length,
              occurrence,
              order,
              path: childPath,
              pathKey: childPath.join(','),
              root,
            },
          });
        }
      });
    };

    visit(element.children, path);

    return anchors;
  };

  const createEncodeContext = (
    element: Element,
    root: string,
    path: Path,
    occurrence: number,
    rootStack: readonly string[],
    encoder: ElementEncoderEntry,
    decorations: readonly DecorationSlice[]
  ): DocxEncodeContext => {
    const readSchema = storyRuntime.schema;
    const resolveChildrenLocation = (
      children: readonly Descendant[] | undefined
    ): Readonly<{
      nodes: readonly Descendant[];
      occ: number;
      parentPath: Path;
      root: string;
      stack: readonly string[];
    }> => {
      const targetNodes = children ?? element.children;
      const loc = childrenLocations.get(targetNodes);

      if (loc) {
        const targetRoot = loc.root;
        const isNewRoot = targetRoot !== root;

        return {
          nodes: targetNodes,
          occ: isNewRoot ? nextOccurrence(targetRoot) : occurrence,
          parentPath: loc.parentPath,
          root: targetRoot,
          stack: isNewRoot ? [...rootStack, targetRoot] : rootStack,
        };
      }

      if (targetNodes.length > 0) {
        const firstLoc = nodeLocations.get(targetNodes[0]);

        if (firstLoc) {
          const targetRoot = firstLoc.root;
          const isNewRoot = targetRoot !== root;

          return {
            nodes: targetNodes,
            occ: isNewRoot ? nextOccurrence(targetRoot) : occurrence,
            parentPath: firstLoc.path.slice(0, -1),
            root: targetRoot,
            stack: isNewRoot ? [...rootStack, targetRoot] : rootStack,
          };
        }
      }

      return {
        nodes: targetNodes,
        occ: occurrence,
        parentPath: path,
        root,
        stack: rootStack,
      };
    };

    const formatContext = readFormatContext(root, encoder.owner);
    const modelView = createPluginFormatModelView(
      storyDocument,
      element,
      path,
      root
    );

    return {
      ...formatContext,
      ...modelView,
      contentRoot: (slot: string) => {
        const targetRoot = readSchema.getElementContentRoots(element)[slot];

        if (!targetRoot) {
          throw new Error(
            `Element "${element.type}" does not own content root slot "${slot}".`
          );
        }
        if (rootStack.includes(targetRoot)) {
          throw new Error(
            `Content root "${targetRoot}" cannot recursively render itself.`
          );
        }
        const rootNodes = readNamedRootChildren(
          storyDocument.roots,
          targetRoot
        );

        if (!rootNodes) return [];
        if (!childrenLocations.has(rootNodes)) {
          indexStoryTree(
            rootNodes,
            targetRoot,
            [],
            nodeLocations,
            childrenLocations
          );
        }

        return rootNodes;
      },
      encodeBlocks: (children?: readonly Descendant[]) => {
        const resolved = resolveChildrenLocation(children);
        const rootsUsed = new Set<string>();
        const blocks = compileBlockList(
          resolved.nodes,
          resolved.root,
          resolved.parentPath,
          resolved.occ,
          resolved.stack,
          rootsUsed
        );

        return blocks.length > 0
          ? [createFragment({ blocks, kind: 'blocks', rootsUsed })]
          : [];
      },
      encodeInlines: (children?: readonly Descendant[]) => {
        const resolved = resolveChildrenLocation(children);
        const rootsUsed = new Set<string>();
        const inlines = compileInlineList(
          resolved.nodes,
          resolved.root,
          resolved.parentPath,
          resolved.occ,
          resolved.stack,
          decorations,
          rootsUsed
        );

        return inlines.length > 0
          ? [createFragment({ inlines, kind: 'inlines', rootsUsed })]
          : [];
      },
      key: (target?: Descendant) => storyRuntime.key(root, target ?? element),
      node: element,
      readPlugin: ((plugin?: PluginReference) =>
        storyRuntime.readPlugin(
          root,
          plugin ?? runtime.plugins[encoder.plugin]
        )) as DocxEncodeContext['readPlugin'],
      report: (input: DocxFormatDiagnosticInput) =>
        pushFormatDiagnostic(input, root, path),
    };
  };

  const compileInlineElement = (
    element: Element,
    root: string,
    path: Path,
    occurrence: number,
    rootStack: readonly string[],
    decorations: readonly DecorationSlice[],
    rootsUsed: Set<string>
  ): PendingInline[] => {
    rootsUsed.add(root);
    const readSchema = storyRuntime.schema;
    const isVoid = readSchema.isVoid(element);
    const reviewRun = isVoid
      ? review?.runsByTarget.get(reviewTargetKey(root, 'element', path))
      : undefined;
    const voidAnchors = isVoid
      ? compileVoidTextAnchors(element, root, path, occurrence, rootsUsed)
      : [];

    const textFormat = formats.elementTextFormats.get(element.type);

    if (textFormat) {
      bumpDropped(
        droppedTextCounts,
        element.type,
        textFormat.plugin,
        textFormat.dropped
      );
      const renderedText = textFormat.text({ node: element });
      const voidMarks =
        readSchema.isMarkableVoid(element) &&
        element.children.length === 1 &&
        TextApi.isText(element.children[0])
          ? resolveTextLeafMarks(element.children[0], root, [...path, 0])
          : undefined;
      const base: PendingInline[] = [
        ...voidAnchors,
        ...(renderedText
          ? [
              {
                kind: 'text' as const,
                ...(voidMarks ? { marks: voidMarks } : {}),
                text: renderedText,
              },
            ]
          : []),
      ];

      return reviewRun ? attachReviewRunToInlines(base, reviewRun) : base;
    }

    const encoder = formats.elementEncoders.get(element.type);

    if (encoder) {
      if (isVoid) {
        coverVoidBlockReviewRuns(element, root, path);
      }
      const ctx = createEncodeContext(
        element,
        root,
        path,
        occurrence,
        rootStack,
        encoder,
        decorations
      );
      const rawResult = storyRuntime.runInRoot(root, () => encoder.encode(ctx));

      if (rawResult === null || rawResult === undefined) {
        return voidAnchors;
      }
      const list = Array.isArray(rawResult) ? rawResult : [rawResult];
      const voidMarks =
        readSchema.isMarkableVoid(element) &&
        element.children.length === 1 &&
        TextApi.isText(element.children[0])
          ? resolveTextLeafMarks(element.children[0], root, [...path, 0])
          : undefined;
      const lowered = lowerInlines(list as DocxInline[], rootsUsed, voidMarks);
      const inlineTargetKey = reviewTargetKey(root, 'element', path);
      const inlineStructureRev = !isVoid
        ? review?.structuresByTarget.get(inlineTargetKey)
        : undefined;

      if (inlineStructureRev && review) {
        const structureKind = review.structureKindByTarget.get(inlineTargetKey);
        const structurePrev =
          review.structurePreviousByTarget.get(inlineTargetKey);

        for (const item of lowered) {
          if (item.kind !== 'link') continue;
          if (structureKind === 'wrap' || structureKind === 'unwrap') {
            item.linkRevision = {
              kind: structureKind,
              revision: inlineStructureRev,
            };
          } else if (
            typeof structurePrev?.url === 'string' &&
            structurePrev.url !== item.url
          ) {
            item.linkRevision = {
              kind: 'urlChange',
              previousUrl: structurePrev.url,
              revision: inlineStructureRev,
            };
          }
        }
      }
      if (reviewRun?.format?.previous) {
        const prevLatex = reviewRun.format.previous.latex;

        if (typeof prevLatex === 'string') {
          for (const item of lowered) {
            if (item.kind === 'inlineEquation' && prevLatex !== item.latex) {
              item.previousLatex = prevLatex;
            }
          }
        }
      }
      const combined = [...voidAnchors, ...lowered];

      return reviewRun
        ? attachReviewRunToInlines(combined, reviewRun)
        : combined;
    }

    // Unmapped inline element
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
    if (isVoid) return voidAnchors;

    return compileInlineList(
      element.children,
      root,
      path,
      occurrence,
      rootStack,
      decorations,
      rootsUsed
    );
  };

  const compileInlineList = (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path,
    occurrence: number,
    rootStack: readonly string[],
    decorations: readonly DecorationSlice[],
    rootsUsed: Set<string>
  ): PendingInline[] => {
    const out: PendingInline[] = [];

    nodes.forEach((child, index) => {
      const loc = nodeLocations.get(child);
      const childPath =
        loc && loc.root === root ? loc.path : [...parentPath, index];

      if (ElementApi.isElement(child)) {
        out.push(
          ...compileInlineElement(
            child,
            root,
            childPath,
            occurrence,
            rootStack,
            decorations,
            rootsUsed
          )
        );
      } else {
        out.push(
          ...compileTextLeaf(
            child,
            root,
            childPath,
            occurrence,
            decorations,
            rootsUsed
          )
        );
      }
    });

    return out;
  };

  const compileBlockElement = (
    element: Element,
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
    let previousListItem: DocxListItem | undefined;
    let previousStyle: CompiledParagraph['previousStyle'] | undefined;
    let previousProps: DocxBlockProps | undefined;

    if (structurePrevious) {
      const prevRecord: Record<string, unknown> = { ...element };

      for (const [key, value] of Object.entries(structurePrevious)) {
        if (value === undefined) {
          delete prevRecord[key];
        } else {
          prevRecord[key] = value;
        }
      }
      const prevElement = prevRecord as Element;

      previousProps = collectElementProperties(prevElement, root, path);
      previousListItem = listItemOf(
        listInstalled,
        () => storyRuntime.listOrdinal(root, element, path),
        prevElement,
        {
          id: typeof prevElement.listId === 'string' ? prevElement.listId : '',
          root,
          story: storyName,
        },
        defaultLevelStyles
      );
      if (structureKind === 'wrap' && element.type === 'blockquote') {
        previousStyle = 'Normal';
      } else if (
        prevElement.type === 'heading' &&
        typeof prevElement.level === 'number' &&
        prevElement.level >= 1 &&
        prevElement.level <= 6
      ) {
        previousStyle =
          `Heading${prevElement.level}` as CompiledParagraph['previousStyle'];
      } else if (prevElement.type === 'blockquote') {
        previousStyle = 'Quote';
      } else if (prevElement.type === 'codeBlock') {
        previousStyle = 'HTMLPreformatted';
      } else {
        previousStyle = 'Normal';
      }
    }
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
        ? compileVoidTextAnchors(element, root, path, occurrence, rootsUsed)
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
        coverVoidBlockReviewRuns(element, root, path);
      }
      const ctx = createEncodeContext(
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

      if (blocks.length === 1 && review && firstBlock?.kind === 'paragraph') {
        const elementRun = review.runsByTarget.get(elementTargetKey);

        if (elementRun) {
          firstBlock.reviewRun = elementRun;
        }
      }

      if (blocks.length === 1 && review && firstBlock?.kind === 'table') {
        const gridRev = review.tableGridRevisionByTarget.get(elementTargetKey);

        if (gridRev) {
          firstBlock.gridRevision = gridRev;
        }
        const tablePropRev =
          review.tablePropertyRevisionByTarget.get(elementTargetKey);

        if (tablePropRev) {
          firstBlock.propertyRevision = tablePropRev;
        }
        firstBlock.rows.forEach((row, rowIndex) => {
          const rowKey = reviewTargetKey(root, 'element', [...path, rowIndex]);
          const rowRev = review.rowRevisionsByTarget.get(rowKey);

          if (rowRev) {
            row.rowRevision = rowRev;
          }
          const rowPropRev = review.rowPropertyRevisionByTarget.get(rowKey);

          if (rowPropRev) {
            row.propertyRevision = rowPropRev;
          }
          row.cells.forEach((cell, cellIndex) => {
            const cellKey = reviewTargetKey(root, 'element', [
              ...path,
              rowIndex,
              cellIndex,
            ]);
            const cellRev = review.cellRevisionsByTarget.get(cellKey);

            if (cellRev) {
              cell.cellRevision = cellRev;
            }
            const cellPropRev =
              review.cellPropertyRevisionByTarget.get(cellKey);

            if (cellPropRev) {
              cell.propertyRevision = cellPropRev;
            }
          });
        });
      }

      if (
        blocks.length === 1 &&
        review &&
        (firstBlock?.kind === 'blockImage' ||
          (isVoid &&
            (firstBlock?.kind === 'horizontalRule' ||
              firstBlock?.kind === 'blockEquation' ||
              firstBlock?.kind === 'pageBreak' ||
              firstBlock?.kind === 'toc')))
      ) {
        const elementRun = review.runsByTarget.get(elementTargetKey);
        const voidRun =
          elementRun ??
          (isCaptionlessBlockImage || isVoid
            ? review.runsByTarget.get(
                reviewTargetKey(root, 'text', [...path, 0])
              )
            : undefined);

        if (voidRun) {
          if (isCaptionlessBlockImage || isVoid) {
            coverVoidBlockReviewRuns(element, root, path);
          }
          firstBlock.reviewRun = voidRun;
        }
        if (structureRevision) {
          if (firstBlock.kind === 'blockImage') {
            firstBlock.structureRevision = structureRevision;
            if (
              typeof structurePrevious?.url === 'string' &&
              structurePrevious.url !== firstBlock.url
            ) {
              firstBlock.previousUrl = structurePrevious.url;
            }
            if (
              typeof structurePrevious?.width === 'number' &&
              structurePrevious.width !== firstBlock.widthPx
            ) {
              firstBlock.previousWidthPx = structurePrevious.width;
            }
            const prevNaturalWidth =
              typeof structurePrevious?.naturalWidth === 'number'
                ? structurePrevious.naturalWidth
                : typeof (element as Record<string, unknown>).naturalWidth ===
                    'number'
                  ? ((element as Record<string, unknown>)
                      .naturalWidth as number)
                  : undefined;
            const prevNaturalHeight =
              typeof structurePrevious?.naturalHeight === 'number'
                ? structurePrevious.naturalHeight
                : typeof (element as Record<string, unknown>).naturalHeight ===
                    'number'
                  ? ((element as Record<string, unknown>)
                      .naturalHeight as number)
                  : undefined;

            if (
              typeof structurePrevious?.height === 'number' &&
              structurePrevious.height !== firstBlock.heightPx
            ) {
              firstBlock.previousHeightPx = structurePrevious.height;
            } else if (
              firstBlock.previousWidthPx !== undefined &&
              prevNaturalWidth &&
              prevNaturalHeight
            ) {
              firstBlock.previousHeightPx = Math.round(
                (firstBlock.previousWidthPx / prevNaturalWidth) *
                  prevNaturalHeight
              );
            }
          } else if (firstBlock.kind === 'blockEquation') {
            firstBlock.structureRevision = structureRevision;
            if (
              typeof structurePrevious?.latex === 'string' &&
              structurePrevious.latex !== firstBlock.latex
            ) {
              firstBlock.previousLatex = structurePrevious.latex;
            }
          }
        }
      }

      if ((isVoid || isCaptionlessBlockImage) && blocks.length > 0) {
        const voidAnchors = compileVoidTextAnchors(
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

    // Unmapped block element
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

    // Check if children are block elements or inline content.
    const hasBlockChild = element.children.some(
      (child) => ElementApi.isElement(child) && !readSchema.isInline(child)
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

      if (ElementApi.isElement(child)) {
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

  return { compileBlockList };
};
