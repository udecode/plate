import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
} from '../../../core';
import { docxUnsupportedContent } from '../../internal/diagnostics';
import type { DocxInline } from '../../internal/docxMappingTypes.internal';
import type { PendingInline } from './compileAstTypes';
import {
  compileVoidTextAnchors,
  coverVoidBlockReviewRuns,
  createEncodeContext,
  type EncodeListCallbacks,
} from './compileEncodeContext';
import { attachReviewRunToInlines } from './compileStoryHelpers';
import type { StoryLowerer } from './compileStoryLowering';
import type { DecorationSlice, StoryCompileState } from './compileStoryRuntime';
import { reviewTargetKey } from './reviewProjection';

export const createInlineElementCompiler = (
  state: StoryCompileState,
  lowerer: StoryLowerer,
  getCallbacks: () => EncodeListCallbacks
) => {
  const {
    bumpDropped,
    diagnostics,
    droppedTextCounts,
    formats,
    nodeLocations,
    review,
    storyRuntime,
  } = state;
  const { compileTextLeaf, lowerInlines, resolveTextLeafMarks } = lowerer;

  const resolveMarkableVoidMarks = (
    element: ElementNode,
    root: string,
    path: Path
  ) =>
    storyRuntime.schema.isMarkableVoid(element) &&
    element.children.length === 1 &&
    isTextNode(element.children[0])
      ? resolveTextLeafMarks(element.children[0], root, [...path, 0])
      : undefined;

  const compileInlineElement = (
    element: ElementNode,
    root: string,
    path: Path,
    occurrence: number,
    rootStack: readonly string[],
    decorations: readonly DecorationSlice[],
    rootsUsed: Set<string>
  ): PendingInline[] => {
    rootsUsed.add(root);
    const isVoid = storyRuntime.schema.isVoid(element);
    const reviewRun = isVoid
      ? review?.runsByTarget.get(reviewTargetKey(root, 'element', path))
      : undefined;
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
    const finishVoidInline = (items: PendingInline[]): PendingInline[] =>
      attachReviewRunToInlines([...voidAnchors, ...items], reviewRun);

    const textFormat = formats.elementTextFormats.get(element.type);

    if (textFormat) {
      bumpDropped(
        droppedTextCounts,
        element.type,
        textFormat.plugin,
        textFormat.dropped
      );
      const renderedText = textFormat.text({ node: element });
      const voidMarks = resolveMarkableVoidMarks(element, root, path);

      return finishVoidInline(
        renderedText
          ? [
              {
                kind: 'text',
                ...(voidMarks ? { marks: voidMarks } : {}),
                text: renderedText,
              },
            ]
          : []
      );
    }

    const encoder = formats.elementEncoders.get(element.type);

    if (encoder) {
      if (isVoid) coverVoidBlockReviewRuns(state, element, root, path);
      const ctx = createEncodeContext(
        state,
        lowerer,
        getCallbacks(),
        element,
        root,
        path,
        occurrence,
        rootStack,
        encoder,
        decorations
      );
      const rawResult = storyRuntime.runInRoot(root, () => encoder.encode(ctx));

      if (rawResult === null || rawResult === undefined) return voidAnchors;
      const list = Array.isArray(rawResult) ? rawResult : [rawResult];
      const lowered = lowerInlines(
        list as DocxInline[],
        rootsUsed,
        resolveMarkableVoidMarks(element, root, path)
      );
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
      const prevLatex = reviewRun?.format?.previous?.latex;

      if (typeof prevLatex === 'string') {
        for (const item of lowered) {
          if (item.kind === 'inlineEquation' && prevLatex !== item.latex) {
            item.previousLatex = prevLatex;
          }
        }
      }

      return finishVoidInline(lowered);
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

      out.push(
        ...(isElementNode(child)
          ? compileInlineElement(
              child,
              root,
              childPath,
              occurrence,
              rootStack,
              decorations,
              rootsUsed
            )
          : compileTextLeaf(
              child,
              root,
              childPath,
              occurrence,
              decorations,
              rootsUsed
            ))
      );
    });

    return out;
  };

  return { compileInlineElement, compileInlineList };
};
