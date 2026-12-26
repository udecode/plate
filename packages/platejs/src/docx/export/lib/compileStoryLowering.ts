import type { ElementNode, Path, TextNode } from '../../../core';
import {
  docxLossyContent,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxBlock,
  DocxBlockProps,
  DocxEncodedFragment,
  DocxFormatDiagnosticInput,
  DocxInline,
  DocxRunMarks,
  DocxTableCell,
  DocxTableRow,
} from '../../internal/docxMappingTypes.internal';
import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import {
  type CompiledParagraph,
  type DocxListItem,
  type PendingBlock,
  type PendingInline,
  type PendingTableRow,
  readFragment,
  type TextProvenance,
} from './compileAstTypes';
import {
  type DecorationSlice,
  mergeBlockProps,
  mergeInlineMarks,
  mergeMarks,
  resolveSyntaxStyle,
  type StoryCompileState,
} from './compileStoryRuntime';
import {
  type DocxRevision,
  type ParagraphBreakRevision,
  reviewTargetKey,
} from './reviewProjection';
import type { DocxRunStyle } from './styles';

export const createStoryLowerer = (state: StoryCompileState) => {
  const {
    bumpDropped,
    diagnostics,
    droppedMarkCounts,
    droppedPropertyCounts,
    droppedTextCounts,
    formats,
    readFormatContext,
    reportedMissingMarks,
    review,
    sharedOrderCounter,
    storyName,
    styles,
  } = state;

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

  const collectElementProperties = (
    element: ElementNode,
    root: string,
    path: Path
  ): DocxBlockProps => {
    let props: DocxBlockProps = {};

    for (const [property, encoders] of formats.propertyEncoders) {
      const value = element[property];

      if (value === undefined) continue;
      for (const entry of encoders) {
        const formatContext = readFormatContext(root, entry.owner);
        const encoded = entry.encode({
          ...formatContext,
          key: property,
          node: element,
          report: (input: DocxFormatDiagnosticInput) =>
            pushFormatDiagnostic(input, root, path),
          value,
        });

        props = mergeBlockProps(props, encoded);
      }
    }

    for (const dropped of formats.propertyDropped) {
      const value = element[dropped.property];

      if (value !== undefined && value !== false) {
        bumpDropped(
          droppedPropertyCounts,
          `${dropped.plugin}:${dropped.property}`,
          dropped.plugin,
          dropped.dropped
        );
      }
    }

    return props;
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

  const lowerBlocks = (
    items: readonly DocxBlock[],
    rootsUsed: Set<string>,
    defaultRoot: string
  ): PendingBlock[] => {
    const out: PendingBlock[] = [];

    for (const item of items) {
      const fragment = readFragment(item);

      if (fragment) {
        for (const r of fragment.rootsUsed) rootsUsed.add(r);
        if (fragment.kind === 'blocks') {
          out.push(...fragment.blocks);
        } else if (fragment.inlines.length > 0) {
          out.push({
            children: fragment.inlines,
            kind: 'paragraph',
            roots: new Set(fragment.rootsUsed),
          });
        }
        continue;
      }

      const block = item as Exclude<DocxBlock, DocxEncodedFragment>;
      const blockRoots = new Set<string>([defaultRoot]);

      switch (block.kind) {
        case 'paragraph': {
          const children = lowerInlines(block.children, blockRoots);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            ...(block.align !== undefined ? { align: block.align } : {}),
            ...(block.bookmark !== undefined
              ? { bookmark: block.bookmark }
              : {}),
            ...(block.bookmarkAliases !== undefined
              ? { bookmarkAliases: block.bookmarkAliases }
              : {}),
            children,
            ...(block.codeLanguage !== undefined
              ? { codeLanguage: block.codeLanguage }
              : {}),
            ...(block.firstLineIndentPx !== undefined
              ? { firstLineIndentPx: block.firstLineIndentPx }
              : {}),
            ...(block.indentEndPx !== undefined
              ? { indentEndPx: block.indentEndPx }
              : {}),
            ...(block.indentPx !== undefined
              ? { indentPx: block.indentPx }
              : {}),
            ...(block.isCodeBlock ? { isCodeBlock: true } : {}),
            ...(block.keepLines !== undefined
              ? { keepLines: block.keepLines }
              : {}),
            ...(block.keepNext !== undefined
              ? { keepNext: block.keepNext }
              : {}),
            kind: 'paragraph',
            ...(block.lineHeight !== undefined
              ? { lineHeight: block.lineHeight }
              : {}),
            ...(block.spaceAfterPx !== undefined
              ? { spaceAfterPx: block.spaceAfterPx }
              : {}),
            ...(block.spaceBeforePx !== undefined
              ? { spaceBeforePx: block.spaceBeforePx }
              : {}),
            ...(block.namedBookmark !== undefined
              ? { namedBookmark: block.namedBookmark }
              : {}),
            ...(block.pageBreakAfter !== undefined
              ? { pageBreakAfter: block.pageBreakAfter }
              : {}),
            ...(block.pageBreakBefore !== undefined
              ? { pageBreakBefore: block.pageBreakBefore }
              : {}),
            roots: blockRoots,
            ...(block.style !== undefined ? { style: block.style } : {}),
            ...(block.tabStops !== undefined
              ? { tabStops: block.tabStops }
              : {}),
            ...(block.widowControl !== undefined
              ? { widowControl: block.widowControl }
              : {}),
          });
          break;
        }
        case 'callout': {
          const bodyBlocks = lowerBlocks(
            block.children,
            blockRoots,
            defaultRoot
          );
          const icon = block.icon?.trim();
          const bodyCell = {
            ...(block.backgroundColor
              ? { backgroundColor: block.backgroundColor }
              : {}),
            children:
              bodyBlocks.length > 0
                ? bodyBlocks
                : [
                    {
                      children: [],
                      kind: 'paragraph' as const,
                      roots: new Set([defaultRoot]),
                    },
                  ],
          };

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            borders: 'none',
            ...(block.variant ? { calloutVariant: block.variant } : {}),
            columnWidthsPx: icon ? [30, 594] : [624],
            isCallout: true,
            kind: 'table',
            roots: blockRoots,
            rows: [
              {
                cells: icon
                  ? [
                      {
                        ...(block.backgroundColor
                          ? { backgroundColor: block.backgroundColor }
                          : {}),
                        children: [
                          {
                            children: [{ kind: 'text', text: icon }],
                            kind: 'paragraph',
                            roots: new Set([defaultRoot]),
                          },
                        ],
                        isCalloutIcon: true,
                        widthPx: 30,
                      },
                      bodyCell,
                    ]
                  : [bodyCell],
              },
            ],
          });
          break;
        }
        case 'table': {
          const rows: PendingTableRow[] = block.rows.map(
            (row: DocxTableRow) => ({
              cells: row.cells.map((cell: DocxTableCell) => {
                const cellRoots = new Set<string>([defaultRoot]);
                const cellChildren = lowerBlocks(
                  cell.children,
                  cellRoots,
                  defaultRoot
                );

                for (const r of cellRoots) blockRoots.add(r);

                return {
                  ...(cell.backgroundColor !== undefined
                    ? { backgroundColor: cell.backgroundColor }
                    : {}),
                  ...(cell.borders !== undefined
                    ? { borders: cell.borders }
                    : {}),
                  children: cellChildren,
                  ...(cell.colSpan !== undefined
                    ? { colSpan: cell.colSpan }
                    : {}),
                  ...(cell.header ? { header: true } : {}),
                  ...(cell.rowSpan !== undefined
                    ? { rowSpan: cell.rowSpan }
                    : {}),
                  ...(cell.verticalAlign !== undefined
                    ? { verticalAlign: cell.verticalAlign }
                    : {}),
                  ...(cell.widthPct !== undefined
                    ? { widthPct: cell.widthPct }
                    : {}),
                  ...(cell.widthPx !== undefined
                    ? { widthPx: cell.widthPx }
                    : {}),
                };
              }),
              ...(row.cantSplit ? { cantSplit: true } : {}),
              ...(row.header ? { header: true } : {}),
              ...(row.minHeightPx !== undefined
                ? { minHeightPx: row.minHeightPx }
                : {}),
            })
          );

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            ...(block.borders !== undefined ? { borders: block.borders } : {}),
            ...(block.columnWidthsPx !== undefined
              ? { columnWidthsPx: block.columnWidthsPx }
              : {}),
            kind: 'table',
            ...(block.marginLeftPx !== undefined
              ? { marginLeftPx: block.marginLeftPx }
              : {}),
            roots: blockRoots,
            rows,
          });
          break;
        }
        case 'blockImage': {
          const caption = block.caption
            ? lowerInlines(block.caption, blockRoots)
            : undefined;

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            ...(block.alt !== undefined ? { alt: block.alt } : {}),
            ...(caption ? { caption } : {}),
            ...(block.heightPx !== undefined
              ? { heightPx: block.heightPx }
              : {}),
            kind: 'blockImage',
            roots: blockRoots,
            url: block.url,
            ...(block.widthPx !== undefined ? { widthPx: block.widthPx } : {}),
          });
          break;
        }
        case 'blockEquation': {
          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            kind: 'blockEquation',
            latex: block.latex,
            roots: blockRoots,
          });
          break;
        }
        case 'horizontalRule': {
          for (const r of blockRoots) rootsUsed.add(r);
          out.push({ kind: 'horizontalRule', roots: blockRoots });
          break;
        }
        case 'pageBreak': {
          for (const r of blockRoots) rootsUsed.add(r);
          out.push({ kind: 'pageBreak', roots: blockRoots });
          break;
        }
        case 'blockquote': {
          const children = lowerBlocks(block.children, blockRoots, defaultRoot);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            children,
            kind: 'blockquote',
            roots: blockRoots,
          });
          break;
        }
        case 'group': {
          const children = lowerBlocks(block.children, blockRoots, defaultRoot);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push(...children);
          break;
        }
        case 'footnoteDefinition': {
          const children = lowerBlocks(block.children, blockRoots, defaultRoot);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            children,
            kind: 'footnoteDefinition',
            ref: block.ref,
            roots: blockRoots,
          });
          break;
        }
        case 'toc': {
          const children = lowerBlocks(block.children, blockRoots, defaultRoot);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            ...(block.captionCategory !== undefined
              ? { captionCategory: block.captionCategory }
              : {}),
            children,
            kind: 'toc',
            roots: blockRoots,
          });
          break;
        }
      }
    }

    return out;
  };

  const applyElementBlockProps = (
    blocks: PendingBlock[],
    props: DocxBlockProps,
    listItem: DocxListItem | undefined,
    structureRevision: DocxRevision | undefined,
    previousListItem?: DocxListItem,
    previousStyle?: CompiledParagraph['previousStyle'],
    previousProps?: DocxBlockProps,
    paragraphBreakRevision?: ParagraphBreakRevision
  ) => {
    let appliedBookmark = false;

    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        if (props.align !== undefined && block.align === undefined) {
          block.align = props.align;
        }
        if (
          !appliedBookmark &&
          props.bookmark !== undefined &&
          block.namedBookmark === undefined
        ) {
          block.namedBookmark = props.bookmark;
          appliedBookmark = true;
        }
        if (
          props.firstLineIndentPx !== undefined &&
          block.firstLineIndentPx === undefined
        ) {
          block.firstLineIndentPx = props.firstLineIndentPx;
        }
        if (
          props.indentEndPx !== undefined &&
          block.indentEndPx === undefined
        ) {
          block.indentEndPx = props.indentEndPx;
        }
        if (props.indentPx !== undefined && block.indentPx === undefined) {
          block.indentPx = props.indentPx;
        }
        if (props.keepLines !== undefined && block.keepLines === undefined) {
          block.keepLines = props.keepLines;
        }
        if (props.keepNext !== undefined && block.keepNext === undefined) {
          block.keepNext = props.keepNext;
        }
        if (props.lineHeight !== undefined && block.lineHeight === undefined) {
          block.lineHeight = props.lineHeight;
        }
        if (
          props.pageBreakAfter !== undefined &&
          block.pageBreakAfter === undefined
        ) {
          block.pageBreakAfter = props.pageBreakAfter;
        }
        if (
          props.pageBreakBefore !== undefined &&
          block.pageBreakBefore === undefined
        ) {
          block.pageBreakBefore = props.pageBreakBefore;
        }
        if (
          props.spaceAfterPx !== undefined &&
          block.spaceAfterPx === undefined
        ) {
          block.spaceAfterPx = props.spaceAfterPx;
        }
        if (
          props.spaceBeforePx !== undefined &&
          block.spaceBeforePx === undefined
        ) {
          block.spaceBeforePx = props.spaceBeforePx;
        }
        if (props.tabStops !== undefined && block.tabStops === undefined) {
          block.tabStops = props.tabStops;
        }
        if (
          props.widowControl !== undefined &&
          block.widowControl === undefined
        ) {
          block.widowControl = props.widowControl;
        }
        if (structureRevision && !block.structureRevision) {
          block.structureRevision = structureRevision;
          if (previousListItem) block.previousListItem = previousListItem;
          if (previousStyle) block.previousStyle = previousStyle;
          if (previousProps?.align !== undefined) {
            block.previousAlign = previousProps.align;
          }
          if (previousProps?.firstLineIndentPx !== undefined) {
            block.previousFirstLineIndentPx = previousProps.firstLineIndentPx;
          }
          if (previousProps?.indentEndPx !== undefined) {
            block.previousIndentEndPx = previousProps.indentEndPx;
          }
          if (previousProps?.indentPx !== undefined) {
            block.previousIndentPx = previousProps.indentPx;
          }
          if (previousProps?.lineHeight !== undefined) {
            block.previousLineHeight = previousProps.lineHeight;
          }
          if (previousProps?.spaceAfterPx !== undefined) {
            block.previousSpaceAfterPx = previousProps.spaceAfterPx;
          }
          if (previousProps?.spaceBeforePx !== undefined) {
            block.previousSpaceBeforePx = previousProps.spaceBeforePx;
          }
        }
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        const childProps =
          block.kind === 'toc' || appliedBookmark
            ? { ...props, bookmark: undefined }
            : props;

        applyElementBlockProps(
          block.children,
          childProps,
          undefined,
          structureRevision,
          undefined,
          previousStyle,
          previousProps
        );
        if (block.kind === 'blockquote' && props.bookmark !== undefined) {
          appliedBookmark = true;
        }
      }
    }
    if (paragraphBreakRevision && blocks.length > 0) {
      const last = blocks.at(-1);

      if (last?.kind === 'paragraph') {
        last.paragraphBreakRevision = paragraphBreakRevision;
      } else if (last?.kind === 'blockquote' && last.children.length > 0) {
        const lastInner = last.children.at(-1);

        if (lastInner?.kind === 'paragraph') {
          lastInner.paragraphBreakRevision = paragraphBreakRevision;
        }
      }
    }
    if (listItem && blocks.length > 0) {
      blocks[0].listItem = listItem;
      const isCheckedTask =
        listItem.marker.kind === 'task' &&
        listItem.marker.checked &&
        listItem.marker.strikethrough;

      if (blocks.length > 1) {
        for (let i = 1; i < blocks.length; i += 1) {
          const b = blocks[i];

          if (isCheckedTask) {
            b.isCheckedTaskContinuation = true;
          }
          if (b.kind === 'paragraph' && b.indentPx === undefined) {
            b.indentPx = (listItem.level + 1) * 24;
          }
        }
      }
    }
  };

  return {
    applyElementBlockProps,
    collectElementProperties,
    compileTextLeaf,
    lowerBlocks,
    lowerInlines,
    pushFormatDiagnostic,
    resolveTextLeafMarks,
  };
};

export type StoryLowerer = ReturnType<typeof createStoryLowerer>;
