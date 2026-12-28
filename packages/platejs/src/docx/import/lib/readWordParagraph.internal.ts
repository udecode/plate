import {
  docxUnsupportedContent,
  docxLossyContent,
} from '../../internal/diagnostics';
import type {
  DocxImportBlockProps,
  DocxImportListInfo,
} from '../../internal/docxMappingTypes.internal';
import type { DocxListItem } from '../../internal/numbering';
import { dequal } from '../../internal/plateAdapter.internal';
import { isValidUserBookmarkSlug } from '../../internal/wordFields';
import { ommlElementToTex } from '../../internal/wordMath';
import { readParagraphFlowProps } from '../../internal/wordProperties';
import {
  readRevisionWrapperKind,
  isWordElement,
  wordAttr,
  xmlChildElements,
  xmlElements,
  type XmlElement,
  wordChild,
  xmlTextContent,
} from '../../internal/xmlTree';
import {
  handleBookmarkElement,
  registerRevisionWrapper,
  type ReadWordStoryContext,
  registerRevision,
  currentRevisions,
  dropProperty,
} from './readWordContext.internal';
import {
  isMathEl,
  hasParagraphBottomRule,
  normalizeSemanticAlign,
} from './readWordHelpers';
import { readInlineContainer } from './readWordInline.internal';
import type {
  ActiveWordRevision,
  WordBlockNode,
  WordInlineNode,
} from './readWordTypes';
import type { ResolvedParagraphStyle } from './wordStyles';

type ParagraphFlowProps = ReturnType<typeof readParagraphFlowProps> & {
  pageBreakAfter?: boolean;
};

const buildDocxBlockProps = (
  resolved: ResolvedParagraphStyle,
  flowProps: ParagraphFlowProps,
  extra?: Readonly<{
    bookmark?: string;
    list?: DocxImportListInfo;
  }>
): DocxImportBlockProps | undefined => {
  const out: DocxImportBlockProps = {
    ...(resolved.align ? { align: resolved.align } : {}),
    ...(extra?.bookmark !== undefined ? { bookmark: extra.bookmark } : {}),
    ...(resolved.firstLineIndentPx !== undefined
      ? { firstLineIndentPx: resolved.firstLineIndentPx }
      : {}),
    ...(resolved.indentEndPx !== undefined
      ? { indentEndPx: resolved.indentEndPx }
      : {}),
    ...(resolved.indentPx !== undefined ? { indentPx: resolved.indentPx } : {}),
    ...flowProps,
    ...(resolved.lineHeight !== undefined
      ? { lineHeight: resolved.lineHeight }
      : {}),
    ...(extra?.list ? { list: extra.list } : {}),
    ...(resolved.spaceAfterPx !== undefined
      ? { spaceAfterPx: resolved.spaceAfterPx }
      : {}),
    ...(resolved.spaceBeforePx !== undefined
      ? { spaceBeforePx: resolved.spaceBeforePx }
      : {}),
  };

  return Object.keys(out).length > 0 ? out : undefined;
};

const isCommentRefOnlyRun = (el: XmlElement): boolean => {
  if (!isWordElement(el, 'r')) return false;
  const kids = xmlChildElements(el).filter((c) => !isWordElement(c, 'rPr'));

  return (
    kids.length > 0 && kids.every((c) => isWordElement(c, 'commentReference'))
  );
};

const isIgnorableParaMeta = (el: XmlElement): boolean =>
  isWordElement(el, 'bookmarkStart') ||
  isWordElement(el, 'bookmarkEnd') ||
  isWordElement(el, 'proofErr');

const unwrapRevisedMathPara = (el: XmlElement): XmlElement | undefined => {
  if (!readRevisionWrapperKind(el)) return undefined;
  const inner = xmlChildElements(el).filter((c) => !isIgnorableParaMeta(c));

  return inner.length === 1 && isMathEl(inner[0], 'oMathPara')
    ? inner[0]
    : undefined;
};

const tryReadStandaloneMathBlock = (
  ctx: ReadWordStoryContext,
  paragraph: XmlElement,
  resolved: ResolvedParagraphStyle,
  revisions: readonly ActiveWordRevision[],
  flowProps: ParagraphFlowProps,
  listItem: DocxListItem | undefined,
  paragraphBookmark: string | undefined,
  blockBindings: ReadonlySet<string>
): WordBlockNode[] | null => {
  const directChildren = xmlChildElements(paragraph).filter(
    (child) => !isWordElement(child, 'pPr') && !isIgnorableParaMeta(child)
  );

  let standaloneMathPara: XmlElement | undefined;
  let mathWrapperRevisionEl: XmlElement | undefined;
  const eqCommentStarts: string[] = [];
  const eqCommentEnds: string[] = [];

  if (directChildren.length === 1) {
    const sole = directChildren[0];

    if (isMathEl(sole, 'oMathPara')) {
      standaloneMathPara = sole;
    } else {
      standaloneMathPara = unwrapRevisedMathPara(sole);
      if (standaloneMathPara) mathWrapperRevisionEl = sole;
    }
  } else {
    const nonCommentChildren = directChildren.filter(
      (child) =>
        !isWordElement(child, 'commentRangeStart') &&
        !isWordElement(child, 'commentRangeEnd') &&
        !isCommentRefOnlyRun(child)
    );
    const sole =
      nonCommentChildren.length === 1 ? nonCommentChildren[0] : undefined;
    const revisedMath = sole ? unwrapRevisedMathPara(sole) : undefined;

    if (revisedMath && sole) {
      standaloneMathPara = revisedMath;
      mathWrapperRevisionEl = sole;
      for (const child of directChildren) {
        const id = wordAttr(child, 'id');

        if (!id) continue;
        if (isWordElement(child, 'commentRangeStart')) eqCommentStarts.push(id);
        else if (isWordElement(child, 'commentRangeEnd')) {
          eqCommentEnds.push(id);
        }
      }
    }
  }

  if (
    !standaloneMathPara ||
    resolved.headingLevel !== undefined ||
    resolved.isBlockquote ||
    resolved.indentPx !== undefined ||
    resolved.dropped.includes('indent') ||
    revisions.length > 0 ||
    xmlElements(standaloneMathPara).some(
      (el) =>
        isWordElement(el, 'commentRangeStart') ||
        isWordElement(el, 'commentRangeEnd')
    )
  ) {
    return null;
  }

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
    const revKind = readRevisionWrapperKind(mathWrapperRevisionEl) ?? 'ins';
    const rev = registerRevisionWrapper(ctx, mathWrapperRevisionEl, revKind);

    if (rev) eqRevisions.push(rev);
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

  if (!tex.trim()) return null;

  const bindings = blockBindings.size > 0 ? [...blockBindings] : undefined;
  const eqProps = buildDocxBlockProps(resolved, flowProps, {
    bookmark: paragraphBookmark,
    list: listItem,
  });

  return [
    {
      ...(bindings ? { bindingIds: bindings } : {}),
      ...(eqCommentEnds.length > 0 ? { commentEnds: eqCommentEnds } : {}),
      ...(eqCommentStarts.length > 0 ? { commentStarts: eqCommentStarts } : {}),
      kind: 'blockEquation',
      latex: tex,
      ...(eqProps ? { props: eqProps } : {}),
      revisions: eqRevisions,
    },
  ];
};

type ParagraphBreakRevision = Readonly<{
  mode: 'delete' | 'insert';
  revision: ActiveWordRevision;
}>;

const resolveParagraphBreakRevisions = (
  ctx: ReadWordStoryContext,
  pPr: XmlElement | undefined,
  inlines: readonly WordInlineNode[],
  revisions: readonly ActiveWordRevision[]
): Readonly<{
  blockRevisions: readonly ActiveWordRevision[];
  paragraphBreak?: ParagraphBreakRevision;
}> => {
  const pPrRPr = wordChild(pPr, 'rPr');
  if (!pPrRPr || revisions.length) return { blockRevisions: revisions };
  const visibleInlines = inlines.filter(
    (item) =>
      item.kind !== 'commentStart' &&
      item.kind !== 'commentEnd' &&
      item.kind !== 'commentRef'
  );
  const matchedBlockRevisions: ActiveWordRevision[] = [];
  let paragraphBreak: ParagraphBreakRevision | undefined;

  for (const mark of xmlChildElements(pPrRPr)) {
    const kind = readRevisionWrapperKind(mark);
    if (!kind) continue;
    const revision = registerRevisionWrapper(ctx, mark, kind);
    if (!revision) continue;
    const { id: revId, mode } = revision;
    const allInlinesHaveSameRev =
      visibleInlines.length > 0 &&
      visibleInlines.every((item) => {
        const itemRevs =
          item.kind === 'link'
            ? [...item.revisions, ...item.children.flatMap((c) => c.revisions)]
            : item.revisions;

        return itemRevs.some((r) => r.id === revId && r.mode === mode);
      });

    if (allInlinesHaveSameRev) {
      matchedBlockRevisions.push(revision);
    } else if (!paragraphBreak) {
      paragraphBreak = { mode, revision };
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

  return {
    blockRevisions:
      matchedBlockRevisions.length > 0 ? matchedBlockRevisions : revisions,
    ...(paragraphBreak ? { paragraphBreak } : {}),
  };
};

type SingleParagraphReader = (
  ctx: ReadWordStoryContext,
  paragraph: XmlElement,
  pPr: XmlElement | undefined,
  listItem: DocxListItem | undefined
) => WordBlockNode[];

const paragraphSemanticSlice = (
  resolved: ResolvedParagraphStyle,
  isHr: boolean,
  listItem: DocxListItem | undefined
) => [
  isHr,
  listItem,
  resolved.headingLevel,
  resolved.isBlockquote,
  resolved.isCodeBlock,
  normalizeSemanticAlign(resolved.align),
  resolved.indentPx,
  resolved.indentEndPx,
  resolved.firstLineIndentPx,
  resolved.lineHeight,
  resolved.spaceBeforePx,
  resolved.spaceAfterPx,
];

export const readParagraphFormatChange = (
  ctx: ReadWordStoryContext,
  child: XmlElement,
  pPr: XmlElement | undefined,
  pPrChange: XmlElement,
  listItem: DocxListItem | undefined,
  readSingleParagraph: SingleParagraphReader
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

  if (
    dequal(
      paragraphSemanticSlice(oldResolved, oldIsHr, oldListItem),
      paragraphSemanticSlice(newResolved, newIsHr, listItem)
    )
  ) {
    return null;
  }

  const revId = registerRevision(ctx, pPrChange, 'pPrChange');

  if (!revId) return null;

  if (isEmptyNonDrawing) {
    if (oldIsHr && !newIsHr) {
      const pPrRPrEl = wordChild(pPr, 'rPr');
      let insertedCount = 0;

      if (pPrRPrEl) {
        for (const mark of xmlChildElements(pPrRPrEl)) {
          if (isWordElement(mark, 'ins') || isWordElement(mark, 'moveTo')) {
            const insRevId = registerRevision(
              ctx,
              mark,
              mark.local === 'ins' ? 'ins' : 'moveTo'
            );

            if (insRevId) {
              insertedCount += 1;
              ctx.activeRevisions.push({ id: insRevId, mode: 'insert' });
            }
          }
        }
      }
      ctx.activeRevisions.push({ id: revId, mode: 'delete' });
      const blocks = readSingleParagraph(ctx, child, oldPPr, oldListItem);

      ctx.activeRevisions.length -= insertedCount + 1;

      return blocks;
    }
    if (!oldIsHr && newIsHr) {
      ctx.activeRevisions.push({ id: revId, mode: 'insert' });
      const blocks = readSingleParagraph(ctx, child, pPr, listItem);

      ctx.activeRevisions.pop();

      return blocks;
    }
  }

  if (
    !oldIsHr &&
    !newIsHr &&
    !oldResolved.isBlockquote &&
    !newResolved.isBlockquote &&
    !oldResolved.isCodeBlock &&
    !newResolved.isCodeBlock &&
    !hasDrawing
  ) {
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

    const emitVoidPageBreaks =
      ctx.preservePageBreaks && ctx.inTableCellDepth === 0;

    for (const item of inlines) {
      if (item.kind === 'pageBreak') {
        if (emitVoidPageBreaks) {
          flushTextSegment();
          const { ends, starts } = collectCommentIds(currentText);
          currentText = [];
          emitted.push({
            ...(bindings ? { bindingIds: bindings } : {}),
            ...(ends.length > 0 ? { commentEnds: ends } : {}),
            ...(starts.length > 0 ? { commentStarts: starts } : {}),
            kind: 'pageBreak',
            revisions:
              item.revisions.length > 0 ? item.revisions : blockRevisions,
          });
        } else {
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
        }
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
