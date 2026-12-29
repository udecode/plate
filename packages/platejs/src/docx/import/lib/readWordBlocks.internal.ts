import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxImportBlockProps,
  DocxImportListInfo,
} from '../../internal/docxMappingTypes.internal';
import type { DocxListItem } from '../../internal/numbering';
import { dequal } from '../../internal/plateAdapter.internal';
import {
  coalescePairedBodySpans,
  type DocxRawBodySpan,
} from '../../internal/sourceEnvelope';
import { isValidUserBookmarkSlug } from '../../internal/wordFields';
import { ommlElementToTex } from '../../internal/wordMath';
import { readParagraphFlowProps } from '../../internal/wordProperties';
import {
  isWordElement,
  readRevisionWrapperKind,
  wordAttr,
  wordChild,
  wordValue,
  xmlChildElements,
  type XmlElement,
  xmlElements,
  xmlTextContent,
} from '../../internal/xmlTree';
import {
  type ActiveWordRevision,
  currentRevisions,
  dropProperty,
  handleBookmarkElement,
  handleMoveRangeElement,
  hasParagraphBottomRule,
  isMathEl,
  normalizeSemanticAlign,
  type ReadWordStoryContext,
  recordConsumedElement,
  registerRevision,
  registerRevisionWrapper,
  sameRevisions,
  type WordBlockNode,
  type WordInlineNode,
} from './readWordDocument';
import { readInlineContainer } from './readWordInline.internal';
import { readTable } from './readWordTable.internal';
import {
  emitTocBlock,
  isCleanPlateToc,
  parsePlateTocTag,
  tryReadParagraphToc,
} from './readWordToc.internal';
import { coalesceMappedBodySpans } from './reviewRestore';
import type { ResolvedParagraphStyle } from './wordStyles';

type FlowProps = ReturnType<typeof readParagraphFlowProps> & {
  pageBreakAfter?: boolean;
};
type ParaBreakRev = Readonly<{
  mode: 'delete' | 'insert';
  revision: ActiveWordRevision;
}>;

const isCommentInline = (i: WordInlineNode) =>
  i.kind === 'commentStart' ||
  i.kind === 'commentEnd' ||
  i.kind === 'commentRef';
const isIgnorableMeta = (el: XmlElement) =>
  isWordElement(el, 'bookmarkStart') ||
  isWordElement(el, 'bookmarkEnd') ||
  isWordElement(el, 'proofErr');
const isCommentRefRun = (el: XmlElement) => {
  if (!isWordElement(el, 'r')) return false;
  const kids = xmlChildElements(el).filter((c) => !isWordElement(c, 'rPr'));
  return (
    kids.length > 0 && kids.every((c) => isWordElement(c, 'commentReference'))
  );
};
const unwrapRevisedMath = (el: XmlElement) => {
  if (!readRevisionWrapperKind(el)) return undefined;
  const inner = xmlChildElements(el).filter((c) => !isIgnorableMeta(c));
  return inner.length === 1 && isMathEl(inner[0], 'oMathPara')
    ? inner[0]
    : undefined;
};

const collectCommentIds = (items: readonly WordInlineNode[]) => {
  const starts: string[] = [];
  const ends: string[] = [];
  for (const i of items) {
    if (i.kind === 'commentStart') starts.push(i.id);
    else if (i.kind === 'commentEnd') ends.push(i.id);
  }
  return { ends, starts };
};

const buildBlockProps = (
  resolved: ResolvedParagraphStyle,
  flow: FlowProps,
  extra?: Readonly<{ bookmark?: string; list?: DocxImportListInfo }>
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
    ...flow,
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

const findUserBookmark = (
  ctx: ReadWordStoryContext,
  el: XmlElement
): string | undefined => {
  for (const c of xmlChildElements(el)) {
    if (isWordElement(c, 'bookmarkStart')) {
      const name = wordAttr(c, 'name');
      if (
        name &&
        !ctx.bindingBookmarks?.has(name) &&
        isValidUserBookmarkSlug(name)
      ) {
        return name;
      }
    } else if (
      !isWordElement(c, 'pPr') &&
      !isWordElement(c, 'tbl') &&
      !isWordElement(c, 'txbxContent')
    ) {
      const nested = findUserBookmark(ctx, c);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
};

const readSingleParagraph = (
  ctx: ReadWordStoryContext,
  paragraph: XmlElement,
  pPr: XmlElement | undefined,
  listItem: DocxListItem | undefined,
  leadingBookmark?: string
): WordBlockNode[] => {
  const resolved = ctx.styles.resolveParagraph(pPr, listItem !== undefined);
  const flowProps = readParagraphFlowProps(pPr);
  const bookmark = findUserBookmark(ctx, paragraph) ?? leadingBookmark;
  const blockBindings = new Set<string>(ctx.activeBookmarks.values());
  const revisions = currentRevisions(ctx);

  ctx.blockBindingsStack.push(blockBindings);
  try {
    for (const f of resolved.dropped) dropProperty(ctx, f);

    const direct = xmlChildElements(paragraph).filter(
      (c) => !isWordElement(c, 'pPr') && !isIgnorableMeta(c)
    );
    let mathPara: XmlElement | undefined;
    let mathWrapper: XmlElement | undefined;
    const eqStarts: string[] = [];
    const eqEnds: string[] = [];
    if (direct.length === 1) {
      if (isMathEl(direct[0], 'oMathPara')) mathPara = direct[0];
      else {
        mathPara = unwrapRevisedMath(direct[0]);
        if (mathPara) mathWrapper = direct[0];
      }
    } else {
      const nonComment = direct.filter(
        (c) =>
          !isWordElement(c, 'commentRangeStart') &&
          !isWordElement(c, 'commentRangeEnd') &&
          !isCommentRefRun(c)
      );
      const sole = nonComment.length === 1 ? nonComment[0] : undefined;
      const revMath = sole ? unwrapRevisedMath(sole) : undefined;
      if (revMath && sole) {
        mathPara = revMath;
        mathWrapper = sole;
        for (const c of direct) {
          const id = wordAttr(c, 'id');
          if (!id) continue;
          if (isWordElement(c, 'commentRangeStart')) eqStarts.push(id);
          else if (isWordElement(c, 'commentRangeEnd')) eqEnds.push(id);
        }
      }
    }

    if (
      mathPara &&
      resolved.headingLevel === undefined &&
      !resolved.isBlockquote &&
      resolved.indentPx === undefined &&
      !resolved.dropped.includes('indent') &&
      revisions.length === 0 &&
      !xmlElements(mathPara).some(
        (e) =>
          isWordElement(e, 'commentRangeStart') ||
          isWordElement(e, 'commentRangeEnd')
      )
    ) {
      for (const c of xmlChildElements(paragraph)) {
        if (
          isWordElement(c, 'bookmarkStart') ||
          isWordElement(c, 'bookmarkEnd')
        ) {
          handleBookmarkElement(ctx, c);
        }
      }
      const eqRevs = [...revisions];
      if (mathWrapper) {
        const rev = registerRevisionWrapper(
          ctx,
          mathWrapper,
          readRevisionWrapperKind(mathWrapper) ?? 'ins'
        );
        if (rev) eqRevs.push(rev);
      }
      const { flattenedRevisions, tex } = ommlElementToTex(mathPara, () => {
        ctx.sawEquationSimplified = true;
      });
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
        const eqProps = buildBlockProps(resolved, flowProps, {
          bookmark,
          list: listItem,
        });
        return [
          {
            ...(bindings ? { bindingIds: bindings } : {}),
            ...(eqEnds.length ? { commentEnds: eqEnds } : {}),
            ...(eqStarts.length ? { commentStarts: eqStarts } : {}),
            kind: 'blockEquation',
            latex: tex,
            ...(eqProps ? { props: eqProps } : {}),
            revisions: eqRevs,
          },
        ];
      }
    }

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
          ...(ends.length ? { commentEnds: ends } : {}),
          ...(starts.length ? { commentStarts: starts } : {}),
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
      bookmark === undefined &&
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

    let blockRevisions = revisions;
    let rawBreak: ParaBreakRev | undefined;
    const pPrRPr = wordChild(pPr, 'rPr');
    if (pPrRPr && !revisions.length) {
      const vis = inlines.filter((i) => !isCommentInline(i));
      const matched: ActiveWordRevision[] = [];
      for (const mark of xmlChildElements(pPrRPr)) {
        const k = readRevisionWrapperKind(mark);
        if (!k) continue;
        const rev = registerRevisionWrapper(ctx, mark, k);
        if (!rev) continue;
        const allSame =
          vis.length > 0 &&
          vis.every((item) => {
            const rs =
              item.kind === 'link'
                ? [
                    ...item.revisions,
                    ...item.children.flatMap((c) => c.revisions),
                  ]
                : item.revisions;
            return rs.some((r) => r.id === rev.id && r.mode === rev.mode);
          });
        if (allSame) matched.push(rev);
        else if (!rawBreak) rawBreak = { mode: rev.mode, revision: rev };
        else if (!ctx.reportedLostBreakRevIds.has(`extra:${rev.id}`)) {
          ctx.reportedLostBreakRevIds.add(`extra:${rev.id}`);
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
      if (matched.length > 0) blockRevisions = matched;
    }

    const paragraphBreak = rawBreak;
    const nonListProps = buildBlockProps(resolved, flowProps);
    const props = buildBlockProps(resolved, flowProps, {
      bookmark,
      list: listItem,
    });

    const buildTextBlock = (
      segInlines: readonly WordInlineNode[],
      segProps: DocxImportBlockProps | undefined,
      segBindings: readonly string[] | undefined,
      segBreak: ParaBreakRev | undefined = paragraphBreak
    ): WordBlockNode => {
      const common = {
        ...(segBindings ? { bindingIds: segBindings } : {}),
        ...(segProps ? { props: segProps } : {}),
        revisions: blockRevisions,
      };
      if (resolved.headingLevel !== undefined) {
        return {
          ...common,
          children: segInlines,
          kind: 'heading',
          level: resolved.headingLevel,
          ...(segBreak ? { paragraphBreak: segBreak } : {}),
        };
      }
      if (
        resolved.isCodeBlock &&
        !resolved.isBlockquote &&
        segInlines.every((i) => i.kind === 'text' || isCommentInline(i))
      ) {
        return {
          ...common,
          children: segInlines.map((i) =>
            i.kind === 'text' ? { ...i, marks: {} } : i
          ),
          kind: 'codeBlock',
        };
      }
      const pBlock: WordBlockNode = {
        ...common,
        children: segInlines,
        kind: 'paragraph',
        ...(segBreak ? { paragraphBreak: segBreak } : {}),
      };
      return resolved.isBlockquote
        ? {
            ...(segBindings ? { bindingIds: segBindings } : {}),
            children: [pBlock],
            kind: 'blockquote',
            ...(segProps?.list ? { props: { list: segProps.list } } : {}),
            revisions: blockRevisions,
          }
        : pBlock;
    };

    if (
      !inlines.some(
        (i) => i.kind === 'inlineImageBlock' || i.kind === 'pageBreak'
      )
    ) {
      const single = buildTextBlock(inlines, props, bindings);
      if (
        paragraphBreak &&
        single.kind !== 'paragraph' &&
        single.kind !== 'heading' &&
        !ctx.reportedLostBreakRevIds.has(paragraphBreak.revision.id)
      ) {
        ctx.reportedLostBreakRevIds.add(paragraphBreak.revision.id);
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

    const emitted: WordBlockNode[] = [];
    let currentText: WordInlineNode[] = [];
    let pendingPbBefore = false;
    let hasEmitted = false;
    const withPb = (
      base: DocxImportBlockProps | undefined,
      before: boolean,
      after = false
    ) =>
      !before && !after
        ? base
        : {
            ...base,
            ...(before ? { pageBreakBefore: true } : {}),
            ...(after ? { pageBreakAfter: true } : {}),
          };

    const flushText = (isTrailing = false) => {
      if (!currentText.some((i) => !isCommentInline(i))) return;
      const segProps = withPb(
        !hasEmitted ? props : nonListProps,
        pendingPbBefore
      );
      pendingPbBefore = false;
      emitted.push(
        buildTextBlock(
          currentText,
          segProps,
          bindings,
          isTrailing ? paragraphBreak : undefined
        )
      );
      hasEmitted = true;
      currentText = [];
    };

    const emitVoidPb = ctx.preservePageBreaks && ctx.inTableCellDepth === 0;
    for (const item of inlines) {
      if (item.kind === 'pageBreak') {
        if (emitVoidPb) {
          flushText();
          const { ends, starts } = collectCommentIds(currentText);
          currentText = [];
          emitted.push({
            ...(bindings ? { bindingIds: bindings } : {}),
            ...(ends.length ? { commentEnds: ends } : {}),
            ...(starts.length ? { commentStarts: starts } : {}),
            kind: 'pageBreak',
            revisions:
              item.revisions.length > 0 ? item.revisions : blockRevisions,
          });
        } else {
          if (pendingPbBefore && currentText.length === 0) {
            emitted.push(
              buildTextBlock([], withPb(nonListProps, true), undefined)
            );
          } else flushText();
          pendingPbBefore = true;
        }
      } else if (item.kind === 'inlineImageBlock') {
        flushText();
        const { ends, starts } = collectCommentIds(currentText);
        currentText = [];
        const firstOrAfterDel =
          !hasEmitted ||
          emitted.every((b) => b.revisions.some((r) => r.mode === 'delete'));
        const imgProps = withPb(
          firstOrAfterDel ? props : nonListProps,
          pendingPbBefore
        );
        pendingPbBefore = false;
        emitted.push({
          ...(item.alt ? { alt: item.alt } : {}),
          ...(bindings ? { bindingIds: bindings } : {}),
          ...(ends.length ? { commentEnds: ends } : {}),
          ...(starts.length ? { commentStarts: starts } : {}),
          ...(item.heightPx === undefined ? {} : { heightPx: item.heightPx }),
          kind: 'blockImage',
          ...(imgProps ? { props: imgProps } : {}),
          revisions: item.revisions,
          url: item.url,
          ...(item.widthPx === undefined ? {} : { widthPx: item.widthPx }),
        });
        hasEmitted = true;
      } else currentText.push(item);
    }
    flushText(true);

    if (pendingPbBefore) {
      const prev = emitted.at(-1);
      if (prev && !hasEmitted) {
        emitted[emitted.length - 1] = buildTextBlock(
          currentText,
          withPb(props, true, true),
          bindings
        );
        currentText = [];
      } else if (prev) {
        if (prev.kind === 'blockquote' && prev.children.length > 0) {
          const li = prev.children.length - 1;
          const lc = prev.children[li];
          if (lc.kind === 'paragraph') {
            const nextC = prev.children.slice();
            nextC[li] = { ...lc, props: withPb(lc.props, false, true) };
            emitted[emitted.length - 1] = { ...prev, children: nextC };
          }
        } else if (
          prev.kind === 'paragraph' ||
          prev.kind === 'heading' ||
          prev.kind === 'codeBlock' ||
          prev.kind === 'blockImage'
        ) {
          emitted[emitted.length - 1] = {
            ...prev,
            props: withPb(prev.props, false, true),
          };
        }
      } else {
        emitted.push(
          buildTextBlock(currentText, withPb(props, false, true), bindings)
        );
        currentText = [];
      }
    }

    const last = emitted.at(-1);
    if (
      paragraphBreak &&
      (!last || (last.kind !== 'paragraph' && last.kind !== 'heading')) &&
      !ctx.reportedLostBreakRevIds.has(paragraphBreak.revision.id)
    ) {
      ctx.reportedLostBreakRevIds.add(paragraphBreak.revision.id);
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
      if (last?.kind === 'blockImage') {
        const { ends, starts } = collectCommentIds(currentText);
        emitted[emitted.length - 1] = {
          ...last,
          ...(ends.length || last.commentEnds
            ? { commentEnds: [...(last.commentEnds ?? []), ...ends] }
            : {}),
          ...(starts.length || last.commentStarts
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

const paraSemanticSlice = (
  r: ResolvedParagraphStyle,
  isHr: boolean,
  listItem: DocxListItem | undefined
) => [
  isHr,
  listItem,
  r.headingLevel,
  r.isBlockquote,
  r.isCodeBlock,
  normalizeSemanticAlign(r.align),
  r.indentPx,
  r.indentEndPx,
  r.firstLineIndentPx,
  r.lineHeight,
  r.spaceBeforePx,
  r.spaceAfterPx,
];

const readParagraphFormatChange = (
  ctx: ReadWordStoryContext,
  child: XmlElement,
  pPr: XmlElement | undefined,
  pPrChange: XmlElement,
  listItem: DocxListItem | undefined
): WordBlockNode[] | null => {
  const oldPPr = wordChild(pPrChange, 'pPr');
  const hasDrawing = xmlElements(child).some((e) => e.local === 'drawing');
  const isEmpty = !hasDrawing && xmlTextContent(child).length === 0;
  const oldList = ctx.resolveListItem ? ctx.resolveListItem(oldPPr) : listItem;
  const oldIsHr = hasParagraphBottomRule(oldPPr);
  const newIsHr = hasParagraphBottomRule(pPr);
  const oldRes = ctx.styles.resolveParagraph(oldPPr, oldList !== undefined);
  const newRes = ctx.styles.resolveParagraph(pPr, listItem !== undefined);
  if (
    dequal(
      paraSemanticSlice(oldRes, oldIsHr, oldList),
      paraSemanticSlice(newRes, newIsHr, listItem)
    )
  ) {
    return null;
  }

  const revId = registerRevision(ctx, pPrChange, 'pPrChange');
  if (!revId) return null;

  if (isEmpty && oldIsHr !== newIsHr) {
    if (oldIsHr) {
      let insCount = 0;
      for (const m of xmlChildElements(wordChild(pPr, 'rPr'))) {
        if (isWordElement(m, 'ins') || isWordElement(m, 'moveTo')) {
          const id = registerRevision(
            ctx,
            m,
            m.local === 'ins' ? 'ins' : 'moveTo'
          );
          if (id) {
            insCount += 1;
            ctx.activeRevisions.push({ id, mode: 'insert' });
          }
        }
      }
      ctx.activeRevisions.push({ id: revId, mode: 'delete' });
      const blocks = readSingleParagraph(ctx, child, oldPPr, oldList);
      ctx.activeRevisions.length -= insCount + 1;
      return blocks;
    }
    ctx.activeRevisions.push({ id: revId, mode: 'insert' });
    const blocks = readSingleParagraph(ctx, child, pPr, listItem);
    ctx.activeRevisions.pop();
    return blocks;
  }

  if (
    !oldIsHr &&
    !newIsHr &&
    !oldRes.isBlockquote &&
    !newRes.isBlockquote &&
    !oldRes.isCodeBlock &&
    !newRes.isCodeBlock &&
    !hasDrawing
  ) {
    const emitted = readSingleParagraph(ctx, child, pPr, listItem);
    if (
      emitted.length === 1 &&
      (emitted[0].kind === 'paragraph' || emitted[0].kind === 'heading')
    ) {
      const prevProps: DocxImportBlockProps | undefined =
        oldRes.align !== undefined ||
        oldRes.indentPx !== undefined ||
        oldRes.lineHeight !== undefined ||
        oldList !== undefined
          ? {
              ...(oldRes.align ? { align: oldRes.align } : {}),
              ...(oldRes.indentPx !== undefined
                ? { indentPx: oldRes.indentPx }
                : {}),
              ...(oldRes.lineHeight !== undefined
                ? { lineHeight: oldRes.lineHeight }
                : {}),
              ...(oldList ? { list: oldList } : {}),
            }
          : undefined;
      return [
        {
          ...emitted[0],
          formatRevision: {
            id: revId,
            previousKind:
              oldRes.headingLevel !== undefined ? 'heading' : 'paragraph',
            ...(oldRes.headingLevel !== undefined
              ? { previousLevel: oldRes.headingLevel }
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
  blocks.push(...readSingleParagraph(ctx, child, oldPPr, oldList));
  ctx.inFormatChangeDeletePass -= 1;
  ctx.activeRevisions.pop();
  ctx.activeRevisions.push({ id: revId, mode: 'insert' });
  blocks.push(...readSingleParagraph(ctx, child, pPr, listItem));
  ctx.activeRevisions.pop();
  return blocks;
};

const attachBlockComments = (
  ctx: ReadWordStoryContext,
  block: WordBlockNode,
  side: 'end' | 'start',
  ids: readonly string[]
): WordBlockNode => {
  if (ids.length === 0) return block;
  const markerKind: 'commentEnd' | 'commentStart' =
    side === 'start' ? 'commentStart' : 'commentEnd';
  const markers: WordInlineNode[] = ids.map((id) => ({
    id,
    kind: markerKind,
    revisions: currentRevisions(ctx),
  }));
  if (
    block.kind === 'paragraph' ||
    block.kind === 'heading' ||
    block.kind === 'codeBlock'
  ) {
    return {
      ...block,
      children:
        side === 'start'
          ? [...markers, ...block.children]
          : [...block.children, ...markers],
    };
  }
  if (
    (block.kind === 'blockquote' || block.kind === 'toc') &&
    block.children.length > 0
  ) {
    const idx = side === 'start' ? 0 : block.children.length - 1;
    const next = [...block.children];
    next[idx] = attachBlockComments(ctx, next[idx], side, ids);
    return { ...block, children: next };
  }
  if (block.kind === 'table' && block.rows.length > 0) {
    const ri = side === 'start' ? 0 : block.rows.length - 1;
    const row = block.rows[ri];
    if (row.cells.length > 0) {
      const ci = side === 'start' ? 0 : row.cells.length - 1;
      const cell = row.cells[ci];
      if (cell.children.length > 0) {
        const bi = side === 'start' ? 0 : cell.children.length - 1;
        const nextBlocks = [...cell.children];
        nextBlocks[bi] = attachBlockComments(ctx, nextBlocks[bi], side, ids);
        const nextCells = [...row.cells];
        nextCells[ci] = { ...cell, children: nextBlocks };
        const nextRows = [...block.rows];
        nextRows[ri] = { ...row, cells: nextCells };
        return { ...block, rows: nextRows };
      }
    }
    return block;
  }
  if (
    block.kind === 'blockEquation' ||
    block.kind === 'blockImage' ||
    block.kind === 'horizontalRule' ||
    block.kind === 'pageBreak'
  ) {
    return side === 'start'
      ? { ...block, commentStarts: [...ids, ...(block.commentStarts ?? [])] }
      : { ...block, commentEnds: [...(block.commentEnds ?? []), ...ids] };
  }
  return block;
};

const sameBindings = (
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
) =>
  (!a?.length && !b?.length) ||
  Boolean(a && b && a.length === b.length && a.every((v, i) => v === b[i]));

export const readBlockContainer = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  suppressTocFields = false
): WordBlockNode[] => {
  const isRoot = parent === ctx.container;
  const rawBlocks: WordBlockNode[] = [];
  const rawSpans: DocxRawBodySpan[] = [];
  const siblings = xmlChildElements(parent);
  const hasTrailingSectPr = Boolean(
    isRoot && siblings.length > 0 && isWordElement(siblings.at(-1), 'sectPr')
  );
  let pendingXmlStart = -1;
  let pendingBlockStart = 0;

  const flushSpan = (nextXmlStart: number) => {
    if (!isRoot || pendingXmlStart < 0) return;
    if (hasTrailingSectPr && pendingXmlStart === siblings.length - 1) {
      pendingXmlStart = -1;
      return;
    }
    rawSpans.push({
      blockEnd: rawBlocks.length,
      blockStart: pendingBlockStart,
      xmlEnd: nextXmlStart,
      xmlStart: pendingXmlStart,
    });
    pendingXmlStart = -1;
  };

  let unclosedAfter = false;
  let pendingBm: Readonly<{ id: string; name: string }> | undefined;
  const pendingCommentStarts: string[] = [];

  const pushBlocks = (blocks: readonly WordBlockNode[]) => {
    if (blocks.length === 0) return;
    if (pendingCommentStarts.length > 0) {
      const starts = pendingCommentStarts.splice(0);
      rawBlocks.push(
        attachBlockComments(ctx, blocks[0], 'start', starts),
        ...blocks.slice(1)
      );
    } else rawBlocks.push(...blocks);
  };

  for (let i = 0; i < siblings.length; i += 1) {
    flushSpan(i);
    pendingXmlStart = i;
    pendingBlockStart = rawBlocks.length;
    const child = siblings[i];

    if (isWordElement(child, 'commentRangeStart')) {
      const id = wordAttr(child, 'id');
      if (id) pendingCommentStarts.push(id);
      continue;
    }
    if (isWordElement(child, 'commentRangeEnd')) {
      const id = wordAttr(child, 'id');
      if (id) {
        const pendingIdx = pendingCommentStarts.indexOf(id);
        if (pendingIdx !== -1) {
          pendingCommentStarts.splice(pendingIdx, 1);
          continue;
        }
        const lastBlock = rawBlocks.at(-1);
        if (lastBlock) {
          rawBlocks[rawBlocks.length - 1] = attachBlockComments(
            ctx,
            lastBlock,
            'end',
            [id]
          );
        }
      }
      continue;
    }
    if (
      isWordElement(child, 'bookmarkStart') ||
      isWordElement(child, 'bookmarkEnd')
    ) {
      handleBookmarkElement(ctx, child);
      const id = wordAttr(child, 'id');
      if (isWordElement(child, 'bookmarkStart') && !pendingBm) {
        const name = wordAttr(child, 'name');
        if (
          id &&
          name &&
          !ctx.bindingBookmarks?.has(name) &&
          isValidUserBookmarkSlug(name)
        ) {
          pendingBm = { id, name };
        }
      } else if (pendingBm && id === pendingBm.id) pendingBm = undefined;
      continue;
    }
    if (handleMoveRangeElement(ctx, child)) continue;

    if (isWordElement(child, 'p')) {
      const leadingBm = pendingBm?.name;
      pendingBm = undefined;
      const pPr = wordChild(child, 'pPr');
      const pPrChange = wordChild(pPr, 'pPrChange');
      const listItem = ctx.numbering.get(child);

      if (!suppressTocFields && !pPrChange) {
        const toc = tryReadParagraphToc(
          ctx,
          readSingleParagraph,
          siblings,
          i,
          child,
          pPr,
          listItem,
          leadingBm,
          unclosedAfter
        );
        if (toc.matched) {
          pushBlocks(toc.blocks);
          i = toc.endIdx;
          continue;
        }
        if (toc.eofUnclosed) unclosedAfter = true;
      }
      if (pPrChange) {
        const changed = readParagraphFormatChange(
          ctx,
          child,
          pPr,
          pPrChange,
          listItem
        );
        if (changed !== null) {
          pushBlocks(changed);
          continue;
        }
      }
      pushBlocks(readSingleParagraph(ctx, child, pPr, listItem, leadingBm));
      continue;
    }

    if (isWordElement(child, 'tbl')) {
      pendingBm = undefined;
      pushBlocks([readTable(ctx, child, readBlockContainer)]);
      continue;
    }

    if (isWordElement(child, 'sdt')) {
      pendingBm = undefined;
      const sdtContent = wordChild(child, 'sdtContent');
      const plateTag = parsePlateTocTag(child);
      if (
        !suppressTocFields &&
        plateTag !== null &&
        sdtContent &&
        isCleanPlateToc(sdtContent)
      ) {
        pushBlocks([
          emitTocBlock(ctx, {
            ...(plateTag.captionCategory !== undefined
              ? { captionCategory: plateTag.captionCategory }
              : {}),
            collectFallback: () => readBlockContainer(ctx, sdtContent, true),
            consumedElement: child,
            revisions: () => {
              const cur = currentRevisions(ctx);
              if (cur.length > 0) return cur;
              const paras = xmlChildElements(sdtContent).filter((e) =>
                isWordElement(e, 'p')
              );
              if (
                !paras.length ||
                !paras.every((p) => {
                  const r = wordChild(wordChild(p, 'pPr'), 'rPr');
                  return Boolean(
                    r &&
                    xmlChildElements(r).some((e) => readRevisionWrapperKind(e))
                  );
                })
              ) {
                return cur;
              }
              const inferred: ActiveWordRevision[] = [];
              const seen = new Set<string>();
              for (const m of xmlChildElements(
                wordChild(wordChild(paras[0], 'pPr'), 'rPr')
              )) {
                const rk = readRevisionWrapperKind(m);
                const rev = rk ? registerRevisionWrapper(ctx, m, rk) : null;
                if (rev && !seen.has(`${rev.mode}:${rev.id}`)) {
                  seen.add(`${rev.mode}:${rev.id}`);
                  inferred.push(rev);
                }
              }
              return inferred.length > 0 ? inferred : cur;
            },
          }),
        ]);
        continue;
      }
      if (sdtContent) {
        const inner = readBlockContainer(ctx, sdtContent, suppressTocFields);
        const gallery = wordValue(
          wordChild(wordChild(child, 'sdtPr'), 'docPartObj'),
          'docPartGallery'
        )
          ?.trim()
          .toLowerCase();
        if (
          !suppressTocFields &&
          (gallery === 'table of contents' ||
            gallery === 'table of figures' ||
            plateTag !== null) &&
          inner.some((b) => b.kind === 'toc')
        ) {
          recordConsumedElement(ctx, child);
        }
        pushBlocks(inner);
      }
      continue;
    }

    if (isWordElement(child, 'customXml') || isWordElement(child, 'smartTag')) {
      pushBlocks(readBlockContainer(ctx, child, suppressTocFields));
      continue;
    }

    const revKind = readRevisionWrapperKind(child);
    if (revKind) {
      const rev = registerRevisionWrapper(ctx, child, revKind);
      if (rev) ctx.activeRevisions.push(rev);
      pushBlocks(readBlockContainer(ctx, child, suppressTocFields));
      if (rev) ctx.activeRevisions.pop();
      continue;
    }

    const unsupChange =
      isWordElement(child, 'sectPr') && wordChild(child, 'sectPrChange')
        ? 'sectPrChange'
        : isWordElement(child) && child.local.endsWith('Change')
          ? child.local
          : undefined;
    if (unsupChange) {
      ctx.diagnostics.push(
        docxUnsupportedContent({
          action: 'dropped',
          feature: 'tracked-revision',
          impact: 'lossy',
          message: `Unsupported Word tracked revision "${unsupChange}" was omitted.`,
          part: ctx.part,
        })
      );
    }
  }
  flushSpan(siblings.length);

  const merged: WordBlockNode[] = [];
  const rawToMerged: number[] = [];
  for (const b of rawBlocks) {
    const prev = merged.at(-1);
    if (
      prev?.kind === 'blockquote' &&
      b.kind === 'blockquote' &&
      !prev.props?.list &&
      !b.props?.list &&
      sameRevisions(prev.revisions, b.revisions) &&
      sameBindings(prev.bindingIds, b.bindingIds)
    ) {
      merged[merged.length - 1] = {
        ...prev,
        children: [...prev.children, ...b.children],
      };
    } else merged.push(b);
    rawToMerged.push(merged.length - 1);
  }

  if (isRoot) {
    const mapped = coalesceMappedBodySpans(rawSpans, (idx) => {
      const mi = rawToMerged[idx];
      return mi === undefined ? undefined : { end: mi + 1, start: mi };
    });
    ctx.rootBodySpans = coalescePairedBodySpans(
      hasTrailingSectPr ? siblings.slice(0, -1) : siblings,
      mapped
    );
  }
  return merged;
};
