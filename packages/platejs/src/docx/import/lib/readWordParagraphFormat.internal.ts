import { docxLossyContent } from '../../internal/diagnostics';
import type { DocxImportBlockProps } from '../../internal/docxMappingTypes.internal';
import { dequal } from '../../internal/plateAdapter.internal';
import type { DocxListItem } from '../../internal/readDocxNumbering';
import {
  isWordElement,
  wordChild,
  xmlChildElements,
  xmlElements,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  registerRevision,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  hasParagraphBottomRule,
  normalizeSemanticAlign,
} from './readWordHelpers';
import type {
  ActiveWordRevision,
  WordBlockNode,
  WordInlineNode,
} from './readWordTypes';
import type { ResolvedParagraphStyle } from './wordStyles';

export type ParagraphBreakRevision = Readonly<{
  mode: 'delete' | 'insert';
  revision: ActiveWordRevision;
}>;

const BREAK_REV_LOCALS = new Set(['del', 'ins', 'moveFrom', 'moveTo']);

export const resolveParagraphBreakRevisions = (
  ctx: ReadWordStoryContext,
  pPr: XmlElement | undefined,
  inlines: readonly WordInlineNode[],
  revisions: readonly ActiveWordRevision[]
): Readonly<{
  blockRevisions: readonly ActiveWordRevision[];
  paragraphBreak?: ParagraphBreakRevision;
}> => {
  const pPrRPr = wordChild(pPr, 'rPr');
  const pBreakEls = pPrRPr
    ? xmlChildElements(pPrRPr).filter(
        (child) => isWordElement(child) && BREAK_REV_LOCALS.has(child.local)
      )
    : [];

  if (pBreakEls.length === 0 || revisions.length > 0) {
    return { blockRevisions: revisions };
  }

  const visibleInlines = inlines.filter(
    (item) =>
      item.kind !== 'commentStart' &&
      item.kind !== 'commentEnd' &&
      item.kind !== 'commentRef'
  );
  const matchedBlockRevisions: ActiveWordRevision[] = [];
  let paragraphBreak: ParagraphBreakRevision | undefined;

  for (const pBreakEl of pBreakEls) {
    const breakKind = pBreakEl.local as 'del' | 'ins' | 'moveFrom' | 'moveTo';
    const revId = registerRevision(ctx, pBreakEl, breakKind);

    if (!revId) continue;
    const mode: 'delete' | 'insert' =
      breakKind === 'ins' || breakKind === 'moveTo' ? 'insert' : 'delete';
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
