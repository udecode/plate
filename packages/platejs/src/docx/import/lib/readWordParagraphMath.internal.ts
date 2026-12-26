import { docxUnsupportedContent } from '../../internal/diagnostics';
import type {
  DocxImportBlockProps,
  DocxImportListInfo,
} from '../../internal/docxMappingTypes.internal';
import type { DocxListItem } from '../../internal/readDocxNumbering';
import { ommlElementToTex } from '../../internal/wordMath';
import {
  isWordElement,
  wordAttr,
  xmlChildElements,
  xmlElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  handleBookmarkElement,
  readRevisionWrapperKind,
  registerRevisionWrapper,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import { isMathEl, type readParagraphFlowProps } from './readWordHelpers';
import type { ActiveWordRevision, WordBlockNode } from './readWordTypes';
import type { ResolvedParagraphStyle } from './wordStyles';

export type ParagraphFlowProps = ReturnType<typeof readParagraphFlowProps> & {
  pageBreakAfter?: boolean;
};

export const buildDocxBlockProps = (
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

export const tryReadStandaloneMathBlock = (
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
