import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { DocxImportBlockProps } from '../../internal/docxMappingTypes.internal';
import type { DocxListItem } from '../../internal/readDocxNumbering';
import { isValidUserBookmarkSlug } from '../../internal/wordFields';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  dropProperty,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  hasParagraphBottomRule,
  readParagraphFlowProps,
} from './readWordHelpers';
import { readInlineContainer } from './readWordInline.internal';
import {
  resolveParagraphBreakRevisions,
  type ParagraphBreakRevision,
} from './readWordParagraphFormat.internal';
import {
  buildDocxBlockProps,
  tryReadStandaloneMathBlock,
} from './readWordParagraphMath.internal';
import type { WordBlockNode, WordInlineNode } from './readWordTypes';

const isCommentInline = (item: WordInlineNode): boolean =>
  item.kind === 'commentStart' ||
  item.kind === 'commentEnd' ||
  item.kind === 'commentRef';

const collectCommentIds = (items: readonly WordInlineNode[]) => {
  const starts: string[] = [];
  const ends: string[] = [];

  for (const item of items) {
    if (item.kind === 'commentStart') starts.push(item.id);
    else if (item.kind === 'commentEnd') ends.push(item.id);
  }

  return { ends, starts };
};

const findParagraphUserBookmark = (
  ctx: ReadWordStoryContext,
  paragraph: XmlElement
): string | undefined => {
  for (const child of xmlChildElements(paragraph)) {
    if (isWordElement(child, 'bookmarkStart')) {
      const name = wordAttr(child, 'name');

      if (
        name &&
        !ctx.bindingBookmarks?.has(name) &&
        isValidUserBookmarkSlug(name)
      ) {
        return name;
      }
      continue;
    }
    if (
      isWordElement(child, 'pPr') ||
      isWordElement(child, 'tbl') ||
      isWordElement(child, 'txbxContent')
    ) {
      continue;
    }
    const nested = findParagraphUserBookmark(ctx, child);

    if (nested !== undefined) return nested;
  }

  return undefined;
};

export const readSingleParagraph = (
  ctx: ReadWordStoryContext,
  paragraph: XmlElement,
  pPr: XmlElement | undefined,
  listItem: DocxListItem | undefined,
  leadingUserBookmark?: string
): WordBlockNode[] => {
  const resolved = ctx.styles.resolveParagraph(pPr, listItem !== undefined);
  const flowProps = readParagraphFlowProps(pPr);
  const paragraphBookmark =
    findParagraphUserBookmark(ctx, paragraph) ?? leadingUserBookmark;
  const blockBindings = new Set<string>(ctx.activeBookmarks.values());
  const revisions = currentRevisions(ctx);

  ctx.blockBindingsStack.push(blockBindings);
  try {
    for (const feature of resolved.dropped) {
      dropProperty(ctx, feature);
    }

    const standaloneMath = tryReadStandaloneMathBlock(
      ctx,
      paragraph,
      resolved,
      revisions,
      flowProps,
      listItem,
      paragraphBookmark,
      blockBindings
    );

    if (standaloneMath) return standaloneMath;

    const inlines: WordInlineNode[] = [];

    readInlineContainer(ctx, paragraph, inlines, resolved, false);

    const bindings = blockBindings.size > 0 ? [...blockBindings] : undefined;

    if (
      inlines.every(isCommentInline) &&
      !resolved.isCodeBlock &&
      hasParagraphBottomRule(pPr)
    ) {
      const { ends, starts } = collectCommentIds(inlines);

      return [
        {
          ...(bindings ? { bindingIds: bindings } : {}),
          ...(ends.length > 0 ? { commentEnds: ends } : {}),
          ...(starts.length > 0 ? { commentStarts: starts } : {}),
          kind: 'horizontalRule',
          revisions,
        },
      ];
    }

    if (
      inlines.length === 0 &&
      !listItem &&
      resolved.headingLevel === undefined &&
      !resolved.isBlockquote &&
      !resolved.isCodeBlock &&
      revisions.length === 0 &&
      !bindings &&
      paragraphBookmark === undefined &&
      flowProps.pageBreakBefore !== true
    ) {
      if (resolved.align !== undefined) dropProperty(ctx, 'alignment');
      if (
        resolved.indentPx !== undefined ||
        resolved.indentEndPx !== undefined ||
        resolved.firstLineIndentPx !== undefined
      ) {
        dropProperty(ctx, 'indent');
      }
      if (resolved.lineHeight !== undefined) dropProperty(ctx, 'line-height');
      if (
        resolved.spaceBeforePx !== undefined ||
        resolved.spaceAfterPx !== undefined
      ) {
        dropProperty(ctx, 'paragraph-spacing');
      }

      return [];
    }

    const nonListProps = buildDocxBlockProps(resolved, flowProps);
    const props = buildDocxBlockProps(resolved, flowProps, {
      bookmark: paragraphBookmark,
      list: listItem,
    });

    if (wordChild(wordChild(pPr, 'sectPr'), 'sectPrChange')) {
      ctx.diagnostics.push(
        docxUnsupportedContent({
          action: 'dropped',
          feature: 'tracked-revision',
          impact: 'lossy',
          message:
            'Unsupported Word tracked revision "sectPrChange" was omitted.',
          part: ctx.part,
        })
      );
    }

    const { blockRevisions, paragraphBreak } = resolveParagraphBreakRevisions(
      ctx,
      pPr,
      inlines,
      revisions
    );

    const buildTextBlock = (
      segmentInlines: readonly WordInlineNode[],
      segmentProps: DocxImportBlockProps | undefined,
      segmentBindings: readonly string[] | undefined,
      segmentBreak: ParagraphBreakRevision | undefined = paragraphBreak
    ): WordBlockNode => {
      const common = {
        ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
        ...(segmentProps ? { props: segmentProps } : {}),
        revisions: blockRevisions,
      };

      if (resolved.headingLevel !== undefined) {
        return {
          ...common,
          children: segmentInlines,
          kind: 'heading',
          level: resolved.headingLevel,
          ...(segmentBreak ? { paragraphBreak: segmentBreak } : {}),
        };
      }

      if (
        resolved.isCodeBlock &&
        !resolved.isBlockquote &&
        segmentInlines.every(
          (item) => item.kind === 'text' || isCommentInline(item)
        )
      ) {
        return {
          ...common,
          children: segmentInlines.map((item) =>
            item.kind === 'text' ? { ...item, marks: {} } : item
          ),
          kind: 'codeBlock',
        };
      }

      const paragraphBlock: WordBlockNode = {
        ...common,
        children: segmentInlines,
        kind: 'paragraph',
        ...(segmentBreak ? { paragraphBreak: segmentBreak } : {}),
      };

      return resolved.isBlockquote
        ? {
            ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
            children: [paragraphBlock],
            kind: 'blockquote',
            ...(segmentProps?.list
              ? { props: { list: segmentProps.list } }
              : {}),
            revisions: blockRevisions,
          }
        : paragraphBlock;
    };

    const hasInlineImageOrPageBreak = inlines.some(
      (item) => item.kind === 'inlineImageBlock' || item.kind === 'pageBreak'
    );

    if (!hasInlineImageOrPageBreak) {
      const single = buildTextBlock(inlines, props, bindings);

      if (
        paragraphBreak &&
        single.kind !== 'paragraph' &&
        single.kind !== 'heading'
      ) {
        ctx.diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'DOCX paragraph-break tracked revision on a non-paragraph block could not be preserved losslessly.',
            part: ctx.part,
          })
        );
      }

      return [single];
    }

    // Split mixed text + image + inline page-break paragraphs into ordered
    // blocks, attaching list membership (`props.list`) only to the first block.
    const emitted: WordBlockNode[] = [];
    let currentText: WordInlineNode[] = [];
    let pendingPageBreakBefore = false;
    const withPageBreakProps = (
      base: DocxImportBlockProps | undefined,
      breakBefore: boolean,
      breakAfter = false
    ): DocxImportBlockProps | undefined =>
      !breakBefore && !breakAfter
        ? base
        : {
            ...base,
            ...(breakBefore ? { pageBreakBefore: true } : {}),
            ...(breakAfter ? { pageBreakAfter: true } : {}),
          };
    const attachTrailingPageBreak = (block: WordBlockNode): WordBlockNode => {
      if (block.kind === 'blockquote' && block.children.length > 0) {
        const lastIdx = block.children.length - 1;
        const lastChild = block.children[lastIdx];
        if (lastChild.kind === 'paragraph') {
          const nextChildren = block.children.slice();
          nextChildren[lastIdx] = {
            ...lastChild,
            props: withPageBreakProps(lastChild.props, false, true),
          };
          return { ...block, children: nextChildren };
        }
      }
      if (
        block.kind === 'paragraph' ||
        block.kind === 'heading' ||
        block.kind === 'codeBlock' ||
        block.kind === 'blockImage'
      ) {
        return {
          ...block,
          props: withPageBreakProps(block.props, false, true),
        };
      }
      return block;
    };

    let hasEmittedContent = false;
    const flushTextSegment = (isTrailing = false) => {
      if (!currentText.some((item) => !isCommentInline(item))) return;
      const segProps = withPageBreakProps(
        !hasEmittedContent ? props : nonListProps,
        pendingPageBreakBefore
      );
      pendingPageBreakBefore = false;

      emitted.push(
        buildTextBlock(
          currentText,
          segProps,
          bindings,
          isTrailing ? paragraphBreak : undefined
        )
      );
      hasEmittedContent = true;
      currentText = [];
    };

    for (const item of inlines) {
      if (item.kind === 'pageBreak') {
        if (pendingPageBreakBefore && currentText.length === 0) {
          emitted.push(
            buildTextBlock(
              [],
              withPageBreakProps(nonListProps, true),
              undefined
            )
          );
        } else {
          flushTextSegment();
        }
        pendingPageBreakBefore = true;
      } else if (item.kind === 'inlineImageBlock') {
        flushTextSegment();
        const { ends, starts } = collectCommentIds(currentText);

        currentText = [];
        const isFirstOrAfterDeleted =
          !hasEmittedContent ||
          emitted.every((b) => b.revisions.some((r) => r.mode === 'delete'));
        const imgProps = withPageBreakProps(
          isFirstOrAfterDeleted ? props : nonListProps,
          pendingPageBreakBefore
        );
        pendingPageBreakBefore = false;

        emitted.push({
          ...(item.alt ? { alt: item.alt } : {}),
          ...(bindings ? { bindingIds: bindings } : {}),
          ...(ends.length > 0 ? { commentEnds: ends } : {}),
          ...(starts.length > 0 ? { commentStarts: starts } : {}),
          ...(item.heightPx === undefined ? {} : { heightPx: item.heightPx }),
          kind: 'blockImage',
          ...(imgProps ? { props: imgProps } : {}),
          revisions: item.revisions,
          url: item.url,
          ...(item.widthPx === undefined ? {} : { widthPx: item.widthPx }),
        });
        hasEmittedContent = true;
      } else {
        currentText.push(item);
      }
    }
    flushTextSegment(true);
    if (pendingPageBreakBefore) {
      const prevBlock = emitted.at(-1);
      if (prevBlock && !hasEmittedContent) {
        emitted[emitted.length - 1] = buildTextBlock(
          currentText,
          withPageBreakProps(props, true, true),
          bindings
        );
        currentText = [];
      } else if (prevBlock) {
        emitted[emitted.length - 1] = attachTrailingPageBreak(prevBlock);
      } else {
        emitted.push(
          buildTextBlock(
            currentText,
            withPageBreakProps(props, false, true),
            bindings
          )
        );
        currentText = [];
      }
      pendingPageBreakBefore = false;
    }
    const lastEmitted = emitted.at(-1);

    if (
      paragraphBreak &&
      (!lastEmitted ||
        (lastEmitted.kind !== 'paragraph' && lastEmitted.kind !== 'heading'))
    ) {
      ctx.diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message:
            'DOCX paragraph-break tracked revision on a mixed image paragraph could not be preserved losslessly.',
          part: ctx.part,
        })
      );
    }

    if (currentText.length > 0) {
      const last = emitted.at(-1);

      if (last?.kind === 'blockImage') {
        const { ends, starts } = collectCommentIds(currentText);

        emitted[emitted.length - 1] = {
          ...last,
          ...(ends.length > 0 || last.commentEnds
            ? { commentEnds: [...(last.commentEnds ?? []), ...ends] }
            : {}),
          ...(starts.length > 0 || last.commentStarts
            ? { commentStarts: [...(last.commentStarts ?? []), ...starts] }
            : {}),
        };
      } else if (emitted.length === 0) {
        emitted.push(buildTextBlock(currentText, props, bindings));
      }
    }

    return emitted;
  } finally {
    ctx.blockBindingsStack.pop();
  }
};
