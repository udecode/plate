import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type TextNode,
} from '../../../core';
import {
  docxUnsupportedContent,
  docxLossyContent,
  docxResourceOmitted,
} from '../../internal/diagnostics';
import type {
  DocxInline,
  DocxEncodedFragment,
  DocxFormatDiagnosticInput,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import {
  type PendingInline,
  readFragment,
  type TextProvenance,
} from './compileAstTypes';
import {
  compileVoidTextAnchors,
  coverVoidBlockReviewRuns,
  createEncodeContext,
  type EncodeListCallbacks,
} from './compileEncodeContext';
import {
  attachReviewRunToInlines,
  mergeInlineMarks,
  mergeMarks,
  resolveSyntaxStyle,
} from './compileStoryHelpers';
import type { StoryLowerer } from './compileStoryLowering';
import type { DecorationSlice, StoryCompileState } from './compileStorySync';
import { reviewTargetKey } from './reviewProjection';
import type { DocxRunStyle } from './styles';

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

export const createInlineLowerer = (state: StoryCompileState) => {
  const {
    bumpDropped,
    diagnostics,
    droppedMarkCounts,
    droppedTextCounts,
    formats,
    readFormatContext,
    reportedMissingMarks,
    review,
    sharedOrderCounter,
    storyName,
    styles,
  } = state;

  const pushFormatDiagnostic = (
    input: DocxFormatDiagnosticInput,
    root: string,
    path: Path
  ) => {
    switch (input.code) {
      case 'lossy-content': {
        diagnostics.push(
          docxLossyContent({
            feature: input.feature,
            message: input.message,
            path,
            root,
          })
        );
        break;
      }
      case 'property-dropped': {
        const feature = input.feature ?? 'property';
        const key = `${feature}\0${input.message}`;
        const existing = droppedTextCounts.get(key);

        if (existing) {
          existing.count += 1;
        } else {
          droppedTextCounts.set(key, {
            count: 1,
            dropped: input.message,
            plugin: feature,
          });
        }
        break;
      }
      case 'resource-omitted': {
        diagnostics.push(
          docxResourceOmitted({
            feature: input.feature,
            impact: input.impact ?? 'lossy',
            message: input.message,
            path,
            root,
          })
        );
        break;
      }
      case 'unsupported-content': {
        diagnostics.push(
          docxUnsupportedContent({
            action: input.action ?? 'dropped',
            feature: input.feature,
            impact: input.impact ?? 'lossy',
            message: input.message,
            path,
            root,
          })
        );
        break;
      }
    }
  };

  const resolveTextLeafMarks = (
    textNode: TextNode,
    root: string,
    path: Path,
    silent = false
  ): DocxRunMarks | undefined => {
    const marks: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(textNode)) {
      if (key === 'text' || key === 'authored') continue;
      if (value === undefined || value === false) continue;

      const markEncoder = formats.markEncoders.get(key);

      if (markEncoder) {
        const formatContext = readFormatContext(root, markEncoder.owner);
        const encoded = markEncoder.encode({
          ...formatContext,
          node: textNode,
          report: silent
            ? () => {}
            : (input: DocxFormatDiagnosticInput) =>
                pushFormatDiagnostic(input, root, path),
          value,
        });

        if (encoded) Object.assign(marks, encoded);
        continue;
      }

      if (silent) continue;

      const droppedMark = formats.markDropped.get(key);

      if (droppedMark) {
        bumpDropped(
          droppedMarkCounts,
          key,
          droppedMark.plugin,
          droppedMark.dropped
        );
        continue;
      }

      const ownerPlugin = formats.schemaMarks.get(key);

      if (
        ownerPlugin &&
        !reportedMissingMarks.has(`${storyName}:${ownerPlugin}`)
      ) {
        reportedMissingMarks.add(`${storyName}:${ownerPlugin}`);
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: ownerPlugin,
            impact: 'lossy',
            message: `Plugin "${ownerPlugin}" has no DOCX mark mapping, so its formatting was dropped.`,
            path,
            root,
          })
        );
      }
    }

    return Object.keys(marks).length > 0 ? marks : undefined;
  };

  const compileTextLeaf = (
    textNode: TextNode,
    root: string,
    path: Path,
    occurrence: number,
    decorations: readonly DecorationSlice[],
    rootsUsed: Set<string>
  ): PendingInline[] => {
    rootsUsed.add(root);
    const pathKey = path.join(',');
    sharedOrderCounter.value += 1;
    const order = sharedOrderCounter.value;
    const provenance: TextProvenance = {
      length: textNode.text.length,
      occurrence,
      order,
      path,
      pathKey,
      root,
    };

    const resolvedMarks = resolveTextLeafMarks(textNode, root, path);
    const reviewRun = review?.runsByTarget.get(
      reviewTargetKey(root, 'text', path)
    );
    const previousMarks = reviewRun?.format
      ? resolveTextLeafMarks(
          { ...textNode, ...reviewRun.format.previous },
          root,
          path,
          true
        )
      : undefined;
    const leafDecorations = decorations.filter((d) => d.pathKey === pathKey);

    if (leafDecorations.length === 0 || textNode.text.length === 0) {
      return [
        {
          kind: 'text',
          ...(resolvedMarks ? { marks: resolvedMarks } : {}),
          ...(previousMarks ? { previousMarks } : {}),
          provenance,
          ...(reviewRun ? { reviewRun } : {}),
          sliceEnd: textNode.text.length,
          sliceStart: 0,
          text: textNode.text,
        },
      ];
    }

    const boundaries = new Set<number>([0, textNode.text.length]);

    for (const decoration of leafDecorations) {
      boundaries.add(
        Math.max(0, Math.min(textNode.text.length, decoration.start))
      );
      boundaries.add(
        Math.max(0, Math.min(textNode.text.length, decoration.end))
      );
    }
    const sorted = [...boundaries].sort((a, b) => a - b);
    const runs: PendingInline[] = [];

    for (let i = 0; i < sorted.length - 1; i += 1) {
      const start = sorted[i];
      const end = sorted[i + 1];

      if (start === end) continue;
      let lookMarks: DocxRunStyle | undefined;

      for (const decoration of leafDecorations) {
        if (decoration.start < end && decoration.end > start) {
          const matched = resolveSyntaxStyle(
            decoration.className,
            styles?.codeBlock?.syntax
          );

          if (matched) {
            lookMarks = lookMarks ? { ...lookMarks, ...matched } : matched;
          }
        }
      }

      runs.push({
        kind: 'text',
        ...(lookMarks ? { lookMarks } : {}),
        ...(resolvedMarks ? { marks: resolvedMarks } : {}),
        ...(previousMarks ? { previousMarks } : {}),
        provenance,
        ...(reviewRun ? { reviewRun } : {}),
        sliceEnd: end,
        sliceStart: start,
        text: textNode.text.slice(start, end),
      });
    }

    return runs;
  };

  const lowerInlines = (
    items: readonly DocxInline[],
    rootsUsed: Set<string>,
    inheritedMarks?: DocxRunMarks
  ): PendingInline[] => {
    const out: PendingInline[] = [];

    for (const item of items) {
      const fragment = readFragment(item);

      if (fragment) {
        for (const r of fragment.rootsUsed) rootsUsed.add(r);
        if (fragment.kind === 'inlines') {
          out.push(
            ...(inheritedMarks
              ? mergeInlineMarks(fragment.inlines, inheritedMarks)
              : fragment.inlines)
          );
        } else {
          // Block fragment placed in inline slot: flatten paragraph inlines.
          for (const block of fragment.blocks) {
            if (block.kind === 'paragraph') {
              out.push(
                ...(inheritedMarks
                  ? mergeInlineMarks(block.children, inheritedMarks)
                  : block.children)
              );
            }
          }
        }
        continue;
      }

      const inline = item as Exclude<DocxInline, DocxEncodedFragment>;

      switch (inline.kind) {
        case 'text': {
          const merged = mergeMarks(inheritedMarks, inline.marks);

          out.push({
            kind: 'text',
            ...(merged ? { marks: merged } : {}),
            ...(inline.placeholder !== undefined
              ? { placeholder: inline.placeholder }
              : {}),
            text: inline.text,
          });
          break;
        }
        case 'link': {
          out.push({
            children: lowerInlines(inline.children, rootsUsed, inheritedMarks),
            kind: 'link',
            url: inline.url,
          });
          break;
        }
        case 'inlineEquation': {
          out.push({ kind: 'inlineEquation', latex: inline.latex });
          break;
        }
        case 'lineBreak': {
          out.push({ kind: 'lineBreak' });
          break;
        }
        case 'inlineImage': {
          out.push({
            ...(inline.alt !== undefined ? { alt: inline.alt } : {}),
            ...(inline.heightPx !== undefined
              ? { heightPx: inline.heightPx }
              : {}),
            kind: 'inlineImage',
            url: inline.url,
            ...(inline.widthPx !== undefined
              ? { widthPx: inline.widthPx }
              : {}),
          });
          break;
        }
        case 'inlineGroup': {
          out.push(
            ...lowerInlines(
              inline.children,
              rootsUsed,
              mergeMarks(inheritedMarks, inline.marks)
            )
          );
          break;
        }
        case 'footnoteReference': {
          out.push({
            kind: 'footnoteReference',
            ref: inline.ref,
          });
          break;
        }
        case 'wordField': {
          if (!isAllowedDynamicWordFieldInstruction(inline.instruction)) {
            diagnostics.push(
              docxUnsupportedContent({
                action: 'replaced',
                feature: 'field-instruction',
                impact: 'lossy',
                message: `DOCX export omitted unsupported Word field instruction "${inline.instruction}" and kept its cached text.`,
              })
            );
            const fallbackText = inline.text ?? '';

            if (fallbackText.length > 0) {
              out.push({
                kind: 'text',
                marks: inheritedMarks,
                text: fallbackText,
              });
            }
            break;
          }
          out.push({
            instruction: inline.instruction,
            kind: 'wordField',
            text: inline.text ?? '',
          });
          break;
        }
        case 'mention': {
          out.push({
            kind: 'mention',
            ...(inline.label !== undefined ? { label: inline.label } : {}),
            ref: inline.ref,
          });
          break;
        }
      }
    }

    return out;
  };

  return {
    compileTextLeaf,
    lowerInlines,
    pushFormatDiagnostic,
    resolveTextLeafMarks,
  };
};
