import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxImportBlockProps,
  DocxImportListInfo,
} from '../../internal/docxMappingTypes.internal';
import { dequal } from '../../internal/plateAdapter.internal';
import type { DocxListItem } from '../../internal/readDocxNumbering';
import { isValidUserBookmarkSlug } from '../../internal/wordFields';
import { ommlElementToTex } from '../../internal/wordMath';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  dropProperty,
  handleBookmarkElement,
  registerRevision,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  hasParagraphBottomRule,
  isMathEl,
  normalizeSemanticAlign,
  readParagraphFlowProps,
} from './readWordHelpers';
import { readInlineContainer } from './readWordInline.internal';
import type {
  ActiveWordRevision,
  WordBlockNode,
  WordInlineNode,
} from './readWordTypes';

const findParagraphUserBookmark = (
  ctx: ReadWordStoryContext,
  paragraph: XmlElement
): string | undefined => {
  const walk = (node: XmlElement): string | undefined => {
    for (const child of xmlChildElements(node)) {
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
      const nested = walk(child);

      if (nested !== undefined) return nested;
    }

    return undefined;
  };

  return walk(paragraph);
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
  const hasFlowProps = Object.keys(flowProps).length > 0;
  const paragraphBookmark =
    findParagraphUserBookmark(ctx, paragraph) ?? leadingUserBookmark;
  const blockBindings = new Set<string>(ctx.activeBookmarks.values());
  const revisions = currentRevisions(ctx);

  ctx.blockBindingsStack.push(blockBindings);
  try {
    for (const feature of resolved.dropped) {
      dropProperty(ctx, feature);
    }

    // Check for standalone display equation (`m:oMathPara`) with no other content.
    const directChildren = xmlChildElements(paragraph).filter(
      (child) =>
        !isWordElement(child, 'pPr') &&
        !isWordElement(child, 'bookmarkStart') &&
        !isWordElement(child, 'bookmarkEnd') &&
        !isWordElement(child, 'proofErr')
    );
    const isCommentRefOnlyRun = (el: XmlElement): boolean => {
      if (!isWordElement(el, 'r')) return false;
      const kids = xmlChildElements(el).filter((c) => !isWordElement(c, 'rPr'));

      return (
        kids.length > 0 &&
        kids.every((c) => isWordElement(c, 'commentReference'))
      );
    };
    const unwrapRevisedMathPara = (el: XmlElement): XmlElement | undefined => {
      if (
        !isWordElement(el, 'ins') &&
        !isWordElement(el, 'del') &&
        !isWordElement(el, 'moveTo') &&
        !isWordElement(el, 'moveFrom')
      ) {
        return undefined;
      }
      const inner = xmlChildElements(el).filter(
        (child) =>
          !isWordElement(child, 'bookmarkStart') &&
          !isWordElement(child, 'bookmarkEnd') &&
          !isWordElement(child, 'proofErr')
      );

      return inner.length === 1 && isMathEl(inner[0], 'oMathPara')
        ? inner[0]
        : undefined;
    };

    let standaloneMathPara: XmlElement | undefined;
    let mathWrapperRevisionEl: XmlElement | undefined;
    const eqCommentStarts: string[] = [];
    const eqCommentEnds: string[] = [];

    if (directChildren.length === 1) {
      const sole = directChildren[0];

      if (isMathEl(sole, 'oMathPara')) {
        standaloneMathPara = sole;
      } else {
        const revisedMath = unwrapRevisedMathPara(sole);

        if (revisedMath) {
          standaloneMathPara = revisedMath;
          mathWrapperRevisionEl = sole;
        }
      }
    } else {
      const nonCommentChildren = directChildren.filter(
        (child) =>
          !isWordElement(child, 'commentRangeStart') &&
          !isWordElement(child, 'commentRangeEnd') &&
          !isCommentRefOnlyRun(child)
      );

      if (nonCommentChildren.length === 1) {
        const sole = nonCommentChildren[0];
        const revisedMath = unwrapRevisedMathPara(sole);

        if (revisedMath) {
          standaloneMathPara = revisedMath;
          mathWrapperRevisionEl = sole;
          for (const child of directChildren) {
            if (isWordElement(child, 'commentRangeStart')) {
              const id = wordAttr(child, 'id');

              if (id) eqCommentStarts.push(id);
            } else if (isWordElement(child, 'commentRangeEnd')) {
              const id = wordAttr(child, 'id');

              if (id) eqCommentEnds.push(id);
            }
          }
        }
      }
    }

    if (
      standaloneMathPara &&
      resolved.headingLevel === undefined &&
      !resolved.isBlockquote &&
      resolved.indentPx === undefined &&
      !resolved.dropped.includes('indent') &&
      revisions.length === 0 &&
      !xmlElements(standaloneMathPara).some(
        (el) =>
          isWordElement(el, 'commentRangeStart') ||
          isWordElement(el, 'commentRangeEnd')
      )
    ) {
      for (const child of xmlChildElements(paragraph)) {
        if (
          isWordElement(child, 'bookmarkStart') ||
          isWordElement(child, 'bookmarkEnd')
        ) {
          handleBookmarkElement(ctx, child);
        }
      }
      const eqRevisions: ActiveWordRevision[] = [...revisions];

      if (mathWrapperRevisionEl) {
        const kind =
          mathWrapperRevisionEl.local === 'ins' ||
          mathWrapperRevisionEl.local === 'moveTo' ||
          mathWrapperRevisionEl.local === 'del' ||
          mathWrapperRevisionEl.local === 'moveFrom'
            ? mathWrapperRevisionEl.local
            : 'ins';
        const revId = registerRevision(ctx, mathWrapperRevisionEl, kind);

        if (revId) {
          eqRevisions.push({
            id: revId,
            mode: kind === 'ins' || kind === 'moveTo' ? 'insert' : 'delete',
          });
        }
      }
      const { flattenedRevisions, tex } = ommlElementToTex(
        standaloneMathPara,
        () => {
          ctx.sawEquationSimplified = true;
        }
      );

      if (flattenedRevisions > 0) {
        ctx.diagnostics.push(
          docxUnsupportedContent({
            action: 'replaced',
            feature: 'tracked-revision',
            impact: 'lossy',
            message: 'A tracked revision inside an equation was flattened.',
            part: ctx.part,
          })
        );
      }
      if (tex.trim()) {
        const bindings =
          blockBindings.size > 0 ? [...blockBindings] : undefined;
        const eqProps: DocxImportBlockProps | undefined =
          resolved.align !== undefined ||
          resolved.firstLineIndentPx !== undefined ||
          resolved.indentEndPx !== undefined ||
          resolved.indentPx !== undefined ||
          resolved.lineHeight !== undefined ||
          resolved.spaceAfterPx !== undefined ||
          resolved.spaceBeforePx !== undefined ||
          paragraphBookmark !== undefined ||
          hasFlowProps ||
          listItem !== undefined
            ? {
                ...(resolved.align ? { align: resolved.align } : {}),
                ...(paragraphBookmark !== undefined
                  ? { bookmark: paragraphBookmark }
                  : {}),
                ...(resolved.firstLineIndentPx === undefined
                  ? {}
                  : { firstLineIndentPx: resolved.firstLineIndentPx }),
                ...(resolved.indentEndPx === undefined
                  ? {}
                  : { indentEndPx: resolved.indentEndPx }),
                ...(resolved.indentPx === undefined
                  ? {}
                  : { indentPx: resolved.indentPx }),
                ...flowProps,
                ...(resolved.lineHeight === undefined
                  ? {}
                  : { lineHeight: resolved.lineHeight }),
                ...(listItem ? { list: listItem } : {}),
                ...(resolved.spaceAfterPx === undefined
                  ? {}
                  : { spaceAfterPx: resolved.spaceAfterPx }),
                ...(resolved.spaceBeforePx === undefined
                  ? {}
                  : { spaceBeforePx: resolved.spaceBeforePx }),
              }
            : undefined;

        return [
          {
            ...(bindings ? { bindingIds: bindings } : {}),
            ...(eqCommentEnds.length > 0 ? { commentEnds: eqCommentEnds } : {}),
            ...(eqCommentStarts.length > 0
              ? { commentStarts: eqCommentStarts }
              : {}),
            kind: 'blockEquation',
            latex: tex,
            ...(eqProps ? { props: eqProps } : {}),
            revisions: eqRevisions,
          },
        ];
      }
    }

    const inlines: WordInlineNode[] = [];

    readInlineContainer(ctx, paragraph, inlines, resolved, false);

    const bindings = blockBindings.size > 0 ? [...blockBindings] : undefined;

    if (
      inlines.every(
        (item) =>
          item.kind === 'commentStart' ||
          item.kind === 'commentEnd' ||
          item.kind === 'commentRef'
      ) &&
      !resolved.isCodeBlock &&
      hasParagraphBottomRule(pPr)
    ) {
      const commentStarts: string[] = [];
      const commentEnds: string[] = [];

      for (const item of inlines) {
        if (item.kind === 'commentStart') commentStarts.push(item.id);
        else if (item.kind === 'commentEnd') commentEnds.push(item.id);
      }

      return [
        {
          ...(bindings ? { bindingIds: bindings } : {}),
          ...(commentEnds.length > 0 ? { commentEnds } : {}),
          ...(commentStarts.length > 0 ? { commentStarts } : {}),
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
      (!bindings || bindings.length === 0) &&
      paragraphBookmark === undefined &&
      flowProps.pageBreakBefore !== true
    ) {
      if (resolved.align !== undefined) {
        dropProperty(ctx, 'alignment');
      }
      if (
        resolved.indentPx !== undefined ||
        resolved.indentEndPx !== undefined ||
        resolved.firstLineIndentPx !== undefined
      ) {
        dropProperty(ctx, 'indent');
      }
      if (resolved.lineHeight !== undefined) {
        dropProperty(ctx, 'line-height');
      }
      if (
        resolved.spaceBeforePx !== undefined ||
        resolved.spaceAfterPx !== undefined
      ) {
        dropProperty(ctx, 'paragraph-spacing');
      }

      return [];
    }

    const listProps: DocxImportListInfo | undefined = listItem;
    const nonListProps: DocxImportBlockProps | undefined =
      resolved.align !== undefined ||
      resolved.firstLineIndentPx !== undefined ||
      resolved.indentEndPx !== undefined ||
      resolved.indentPx !== undefined ||
      resolved.lineHeight !== undefined ||
      resolved.spaceAfterPx !== undefined ||
      resolved.spaceBeforePx !== undefined ||
      hasFlowProps
        ? {
            ...(resolved.align ? { align: resolved.align } : {}),
            ...(resolved.firstLineIndentPx !== undefined
              ? { firstLineIndentPx: resolved.firstLineIndentPx }
              : {}),
            ...(resolved.indentEndPx !== undefined
              ? { indentEndPx: resolved.indentEndPx }
              : {}),
            ...(resolved.indentPx !== undefined
              ? { indentPx: resolved.indentPx }
              : {}),
            ...flowProps,
            ...(resolved.lineHeight !== undefined
              ? { lineHeight: resolved.lineHeight }
              : {}),
            ...(resolved.spaceAfterPx !== undefined
              ? { spaceAfterPx: resolved.spaceAfterPx }
              : {}),
            ...(resolved.spaceBeforePx !== undefined
              ? { spaceBeforePx: resolved.spaceBeforePx }
              : {}),
          }
        : undefined;
    const props: DocxImportBlockProps | undefined =
      nonListProps !== undefined ||
      listProps !== undefined ||
      paragraphBookmark !== undefined
        ? {
            ...nonListProps,
            ...(paragraphBookmark !== undefined
              ? { bookmark: paragraphBookmark }
              : {}),
            ...(listProps ? { list: listProps } : {}),
          }
        : undefined;

    const pPrSectPr = wordChild(pPr, 'sectPr');

    if (wordChild(pPrSectPr, 'sectPrChange')) {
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

    const pPrRPr = wordChild(pPr, 'rPr');
    const pBreakEls = pPrRPr
      ? xmlChildElements(pPrRPr).filter(
          (child) =>
            isWordElement(child, 'del') ||
            isWordElement(child, 'ins') ||
            isWordElement(child, 'moveFrom') ||
            isWordElement(child, 'moveTo')
        )
      : [];
    let paragraphBreak:
      | Readonly<{ mode: 'delete' | 'insert'; revision: ActiveWordRevision }>
      | undefined;
    let blockRevisions: readonly ActiveWordRevision[] = revisions;

    if (pBreakEls.length > 0 && revisions.length === 0) {
      const visibleInlines = inlines.filter(
        (item) =>
          item.kind !== 'commentStart' &&
          item.kind !== 'commentEnd' &&
          item.kind !== 'commentRef'
      );
      const matchedBlockRevisions: ActiveWordRevision[] = [];

      for (const pBreakEl of pBreakEls) {
        const breakKind =
          pBreakEl.local === 'del' ||
          pBreakEl.local === 'ins' ||
          pBreakEl.local === 'moveFrom' ||
          pBreakEl.local === 'moveTo'
            ? pBreakEl.local
            : 'del';
        const revId = registerRevision(ctx, pBreakEl, breakKind);

        if (!revId) continue;
        const mode: 'delete' | 'insert' =
          breakKind === 'ins' || breakKind === 'moveTo' ? 'insert' : 'delete';
        const allInlinesHaveSameRev =
          visibleInlines.length > 0 &&
          visibleInlines.every((item) => {
            const itemRevs =
              item.kind === 'link'
                ? [
                    ...item.revisions,
                    ...item.children.flatMap((c) => c.revisions),
                  ]
                : item.revisions;

            return itemRevs.some((r) => r.id === revId && r.mode === mode);
          });

        if (allInlinesHaveSameRev) {
          matchedBlockRevisions.push({ id: revId, mode });
        } else if (!paragraphBreak) {
          paragraphBreak = { mode, revision: { id: revId, mode } };
        } else {
          ctx.diagnostics.push(
            docxLossyContent({
              feature: 'tracked-revision',
              message:
                'Additional tracked paragraph-break revision on the same paragraph could not be preserved.',
              part: ctx.part,
            })
          );
        }
      }
      if (matchedBlockRevisions.length > 0) {
        blockRevisions = matchedBlockRevisions;
      }
    }

    const buildTextBlock = (
      segmentInlines: readonly WordInlineNode[],
      segmentProps: DocxImportBlockProps | undefined,
      segmentBindings: readonly string[] | undefined,
      segmentBreak:
        | Readonly<{
            mode: 'delete' | 'insert';
            revision: ActiveWordRevision;
          }>
        | undefined = paragraphBreak
    ): WordBlockNode => {
      if (resolved.headingLevel !== undefined) {
        return {
          ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
          children: segmentInlines,
          kind: 'heading',
          level: resolved.headingLevel,
          ...(segmentBreak ? { paragraphBreak: segmentBreak } : {}),
          ...(segmentProps ? { props: segmentProps } : {}),
          revisions: blockRevisions,
        };
      }

      if (
        resolved.isCodeBlock &&
        !resolved.isBlockquote &&
        segmentInlines.every(
          (item) =>
            item.kind === 'text' ||
            item.kind === 'commentStart' ||
            item.kind === 'commentEnd' ||
            item.kind === 'commentRef'
        )
      ) {
        const codeInlines: WordInlineNode[] = segmentInlines.map((item) =>
          item.kind === 'text'
            ? {
                ...item,
                marks: {},
              }
            : item
        );

        return {
          ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
          children: codeInlines,
          kind: 'codeBlock',
          ...(segmentProps ? { props: segmentProps } : {}),
          revisions: blockRevisions,
        };
      }

      const paragraphBlock: WordBlockNode = {
        ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
        children: segmentInlines,
        kind: 'paragraph',
        ...(segmentBreak ? { paragraphBreak: segmentBreak } : {}),
        ...(segmentProps ? { props: segmentProps } : {}),
        revisions: blockRevisions,
      };

      if (resolved.isBlockquote) {
        const quoteProps: DocxImportBlockProps | undefined = segmentProps?.list
          ? { list: segmentProps.list }
          : undefined;

        return {
          ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
          children: [paragraphBlock],
          kind: 'blockquote',
          ...(quoteProps ? { props: quoteProps } : {}),
          revisions: blockRevisions,
        };
      }

      return paragraphBlock;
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
    ): DocxImportBlockProps | undefined => {
      if (!breakBefore && !breakAfter) return base;
      return {
        ...base,
        ...(breakBefore ? { pageBreakBefore: true } : {}),
        ...(breakAfter ? { pageBreakAfter: true } : {}),
      };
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
    const hasVisibleInlines = (items: readonly WordInlineNode[]) =>
      items.some(
        (item) =>
          item.kind !== 'commentStart' &&
          item.kind !== 'commentEnd' &&
          item.kind !== 'commentRef'
      );

    const flushTextSegment = (isTrailing = false) => {
      if (!hasVisibleInlines(currentText)) return;
      const isFirst = emitted.length === 0;
      const segProps = withPageBreakProps(
        isFirst ? props : nonListProps,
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
      currentText = [];
    };

    const drainCommentMarkers = () => {
      const starts: string[] = [];
      const ends: string[] = [];

      for (const marker of currentText) {
        if (marker.kind === 'commentStart') starts.push(marker.id);
        else if (marker.kind === 'commentEnd') ends.push(marker.id);
      }
      currentText = [];

      return { ends, starts };
    };

    for (const item of inlines) {
      if (item.kind === 'pageBreak') {
        flushTextSegment();
        pendingPageBreakBefore = true;
      } else if (item.kind === 'inlineImageBlock') {
        flushTextSegment();
        const leadingComments = drainCommentMarkers();
        const isFirstOrAfterDeleted = emitted.every((b) =>
          b.revisions.some((r) => r.mode === 'delete')
        );
        const imgProps = withPageBreakProps(
          isFirstOrAfterDeleted ? props : nonListProps,
          pendingPageBreakBefore
        );
        pendingPageBreakBefore = false;
        const imgRevisions = item.revisions;

        emitted.push({
          ...(item.alt ? { alt: item.alt } : {}),
          ...(bindings ? { bindingIds: bindings } : {}),
          ...(leadingComments.ends.length > 0
            ? { commentEnds: leadingComments.ends }
            : {}),
          ...(leadingComments.starts.length > 0
            ? { commentStarts: leadingComments.starts }
            : {}),
          ...(item.heightPx === undefined ? {} : { heightPx: item.heightPx }),
          kind: 'blockImage',
          ...(imgProps ? { props: imgProps } : {}),
          revisions: imgRevisions,
          url: item.url,
          ...(item.widthPx === undefined ? {} : { widthPx: item.widthPx }),
        });
      } else {
        currentText.push(item);
      }
    }
    flushTextSegment(true);
    if (pendingPageBreakBefore) {
      const prevBlock = emitted.at(-1);
      if (prevBlock) {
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

    // Attach trailing comment markers after the last image to that image
    // block so comment endpoints stay anchored across mixed/image paragraphs.
    if (currentText.length > 0) {
      const last = emitted.at(-1);

      if (last?.kind === 'blockImage') {
        const trailingComments = drainCommentMarkers();

        emitted[emitted.length - 1] = {
          ...last,
          ...(trailingComments.ends.length > 0 || last.commentEnds
            ? {
                commentEnds: [
                  ...(last.commentEnds ?? []),
                  ...trailingComments.ends,
                ],
              }
            : {}),
          ...(trailingComments.starts.length > 0 || last.commentStarts
            ? {
                commentStarts: [
                  ...(last.commentStarts ?? []),
                  ...trailingComments.starts,
                ],
              }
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

export const readParagraphWithFormatChange = (
  ctx: ReadWordStoryContext,
  child: XmlElement,
  pPr: XmlElement | undefined,
  pPrChange: XmlElement,
  listItem: DocxListItem | undefined
): WordBlockNode[] | null => {
  const oldPPr = wordChild(pPrChange, 'pPr');
  const hasDrawing = xmlElements(child).some((el) => el.local === 'drawing');
  const isEmptyNonDrawing = !hasDrawing && xmlTextContent(child).length === 0;
  const oldListItem = ctx.resolveListItem
    ? ctx.resolveListItem(oldPPr)
    : listItem;
  const oldIsHr = hasParagraphBottomRule(oldPPr);
  const newIsHr = hasParagraphBottomRule(pPr);
  const oldResolved = ctx.styles.resolveParagraph(
    oldPPr,
    oldListItem !== undefined
  );
  const newResolved = ctx.styles.resolveParagraph(pPr, listItem !== undefined);
  const isSemanticNoop =
    oldIsHr === newIsHr &&
    dequal(oldListItem, listItem) &&
    oldResolved.headingLevel === newResolved.headingLevel &&
    oldResolved.isBlockquote === newResolved.isBlockquote &&
    oldResolved.isCodeBlock === newResolved.isCodeBlock &&
    normalizeSemanticAlign(oldResolved.align) ===
      normalizeSemanticAlign(newResolved.align) &&
    oldResolved.indentPx === newResolved.indentPx &&
    oldResolved.indentEndPx === newResolved.indentEndPx &&
    oldResolved.firstLineIndentPx === newResolved.firstLineIndentPx &&
    oldResolved.lineHeight === newResolved.lineHeight &&
    oldResolved.spaceBeforePx === newResolved.spaceBeforePx &&
    oldResolved.spaceAfterPx === newResolved.spaceAfterPx;

  if (isSemanticNoop) return null;

  const revId = registerRevision(ctx, pPrChange, 'pPrChange');

  if (!revId) return null;

  if (isEmptyNonDrawing) {
    if (oldIsHr && !newIsHr) {
      const pPrRPrEl = wordChild(pPr, 'rPr');
      const insertedIds: string[] = [];

      if (pPrRPrEl) {
        for (const mark of xmlChildElements(pPrRPrEl)) {
          if (isWordElement(mark, 'ins') || isWordElement(mark, 'moveTo')) {
            const insRevId = registerRevision(
              ctx,
              mark,
              mark.local === 'ins' ? 'ins' : 'moveTo'
            );

            if (insRevId) {
              insertedIds.push(insRevId);
              ctx.activeRevisions.push({
                id: insRevId,
                mode: 'insert',
              });
            }
          }
        }
      }
      ctx.activeRevisions.push({ id: revId, mode: 'delete' });
      const blocks = readSingleParagraph(ctx, child, oldPPr, oldListItem);

      ctx.activeRevisions.pop();
      ctx.activeRevisions.length -= insertedIds.length;

      return blocks;
    }
    if (!oldIsHr && newIsHr) {
      ctx.activeRevisions.push({ id: revId, mode: 'insert' });
      const blocks = readSingleParagraph(ctx, child, pPr, listItem);

      ctx.activeRevisions.pop();

      return blocks;
    }
  }

  const isCompatibleParagraphFormatChange =
    !oldIsHr &&
    !newIsHr &&
    !oldResolved.isBlockquote &&
    !newResolved.isBlockquote &&
    !oldResolved.isCodeBlock &&
    !newResolved.isCodeBlock &&
    !hasDrawing;

  if (isCompatibleParagraphFormatChange) {
    const emitted = readSingleParagraph(ctx, child, pPr, listItem);

    if (
      emitted.length === 1 &&
      (emitted[0].kind === 'paragraph' || emitted[0].kind === 'heading')
    ) {
      const prevProps: DocxImportBlockProps | undefined =
        oldResolved.align !== undefined ||
        oldResolved.indentPx !== undefined ||
        oldResolved.lineHeight !== undefined ||
        oldListItem !== undefined
          ? {
              ...(oldResolved.align ? { align: oldResolved.align } : {}),
              ...(oldResolved.indentPx !== undefined
                ? { indentPx: oldResolved.indentPx }
                : {}),
              ...(oldResolved.lineHeight !== undefined
                ? { lineHeight: oldResolved.lineHeight }
                : {}),
              ...(oldListItem ? { list: oldListItem } : {}),
            }
          : undefined;

      return [
        {
          ...emitted[0],
          formatRevision: {
            id: revId,
            previousKind:
              oldResolved.headingLevel !== undefined ? 'heading' : 'paragraph',
            ...(oldResolved.headingLevel !== undefined
              ? { previousLevel: oldResolved.headingLevel }
              : {}),
            ...(prevProps ? { previousProps: prevProps } : {}),
          },
        },
      ];
    }
  }

  const blocks: WordBlockNode[] = [];

  ctx.activeRevisions.push({ id: revId, mode: 'delete' });
  ctx.inFormatChangeDeletePass += 1;
  blocks.push(...readSingleParagraph(ctx, child, oldPPr, oldListItem));
  ctx.inFormatChangeDeletePass -= 1;
  ctx.activeRevisions.pop();

  ctx.activeRevisions.push({ id: revId, mode: 'insert' });
  blocks.push(...readSingleParagraph(ctx, child, pPr, listItem));
  ctx.activeRevisions.pop();

  return blocks;
};
