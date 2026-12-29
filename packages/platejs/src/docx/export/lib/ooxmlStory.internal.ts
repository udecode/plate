import { parseCssColorToHex } from '../../internal/colors';
import type { DocxRunMarks } from '../../internal/docxMappingTypes.internal';
import { buildNumPrXml, listTextIndent } from '../../internal/numbering';
import { dequal } from '../../internal/plateAdapter.internal';
import * as U from '../../internal/units';
import * as F from '../../internal/wordFields';
import * as WP from '../../internal/wordProperties';
import * as X from '../../internal/xmlTree';
import {
  attachReviewRunToInlines,
  type CompiledBlock,
  type CompiledInline,
  type CompiledParagraph,
  isQuoteParagraphBlock,
} from './compileAst';
import {
  type ListPlacement,
  mergeRunStyles,
  narrowedWidth,
  type OoxmlBuildContext,
  type ScopeContext,
  type StoryRelTarget,
} from './ooxmlBuilder';
import { buildTableXml } from './ooxmlTables.internal';
import type { ResolvedDocxImage } from './outputSafety';
import type { DocxRevision, ReviewRun } from './reviewProjection';
import {
  type DocxExportStyles,
  type DocxParagraphStyle,
  type DocxRunStyle,
  runStyleToStyleRun,
} from './wordStyles';

type XmlChild = X.XmlChild;
type XmlRaw = X.XmlRaw;
const { el, escapeXml, escapeXmlAttr, NS, raw, revisionTags, wordVal } = X;
const { pixelToEmu, pixelToTwip, pointToHalfPt, pointToTwip, twipToEmu } = U;
const {
  bookmarkEnd,
  bookmarkStart,
  commentEnd,
  commentStart,
  hyperlink: wordHyperlink,
  isAllowedDynamicWordFieldInstruction,
  isValidCaptionCategory,
  referenceRun,
} = F;
const { writeParagraphFlow, writeParagraphLayout, writeRunPr, writeTabStops } =
  WP;

export const buildReviewBookmarkStarts = (
  ctx: OoxmlBuildContext,
  names?: readonly string[]
): XmlRaw[] =>
  (names ?? []).map((n) => bookmarkStart(ctx.getReviewBookmarkId(n), n));
export const buildReviewBookmarkEnds = (
  ctx: OoxmlBuildContext,
  names?: readonly string[]
): XmlRaw[] =>
  (names ?? []).map((n) => bookmarkEnd(ctx.getReviewBookmarkId(n)));
export const mergeBlockReviewBookmarks = (
  child: CompiledBlock,
  starts?: readonly string[],
  ends?: readonly string[]
): CompiledBlock =>
  !starts?.length && !ends?.length
    ? child
    : {
        ...child,
        ...(starts?.length
          ? { reviewBlockStart: [...starts, ...(child.reviewBlockStart ?? [])] }
          : {}),
        ...(ends?.length
          ? { reviewBlockEnd: [...(child.reviewBlockEnd ?? []), ...ends] }
          : {}),
      };
const joinXml = (items: ReadonlyArray<XmlRaw | null | undefined>) =>
  items.map((x) => x?.xml ?? '').join('');
const wrapTag = (tag: string, inner: string) =>
  raw(inner ? `<${tag}>${inner}</${tag}>` : `<${tag}/>`);

const buildDrawingXml = (
  ctx: OoxmlBuildContext,
  image: ResolvedDocxImage,
  relTarget: StoryRelTarget,
  maxWidthTwips: number,
  widthPx: number | undefined,
  heightPx: number | undefined,
  alt: string | undefined
): XmlRaw => {
  const { fileName, id, relId } = ctx.embedImage(image, relTarget);
  const maxEmu = twipToEmu(maxWidthTwips);
  const aspect = image.height > 0 ? image.width / image.height : 1;
  let origW = pixelToEmu(image.width);
  let origH = pixelToEmu(image.height);
  if (origW > maxEmu) {
    origW = maxEmu;
    origH = Math.max(1, Math.round(origW / aspect));
  }
  let cx =
    widthPx !== undefined
      ? pixelToEmu(widthPx)
      : heightPx !== undefined
        ? Math.max(1, Math.round(pixelToEmu(heightPx) * aspect))
        : origW;
  let cy =
    heightPx !== undefined
      ? pixelToEmu(heightPx)
      : widthPx !== undefined
        ? Math.max(1, Math.round(cx / aspect))
        : origH;
  if (cx > maxEmu) {
    cy = Math.max(1, Math.round((cy * maxEmu) / cx));
    cx = maxEmu;
  }
  const eName = escapeXmlAttr(fileName);
  const eAlt = alt ? escapeXmlAttr(alt) : '';
  return raw(
    `<w:drawing><wp:inline distB="0" distL="0" distR="0" distT="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent b="0" l="0" r="0" t="0"/>` +
      `<wp:docPr${alt ? ` descr="${eAlt}"` : ''} id="${id}" name="${eName}"/><a:graphic><a:graphicData uri="${NS.pic}"><pic:pic>` +
      `<pic:nvPicPr><pic:cNvPr descr="${eAlt}" id="${id}" name="${eName}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip cstate="print" r:embed="${relId}"/><a:srcRect b="0" l="0" r="0" t="0"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>'
  );
};

const runProperties = (
  ctx: OoxmlBuildContext,
  m: DocxRunMarks | undefined,
  look: ReturnType<typeof runStyleToStyleRun>,
  hyperlink: boolean,
  paragraphStyle: string | undefined
): XmlRaw[] => {
  const semantic = m?.code
    ? m.kbd
      ? 'codeKeyboard'
      : 'code'
    : m?.kbd
      ? 'keyboard'
      : undefined;
  const styleId = ctx.wordStyles.runStyle({
    hyperlink,
    look,
    paragraphStyle,
    semantic,
  });
  const bg =
    parseCssColorToHex(m?.backgroundColor) ??
    (m?.highlight
      ? parseCssColorToHex(ctx.styles?.highlight?.backgroundColor)
      : undefined);
  const fs = m?.fontSizePt;
  return writeRunPr({
    ...m,
    backgroundColor: bg,
    color: parseCssColorToHex(m?.color),
    font: m?.fontFamily ? ctx.registerFont(m.fontFamily) : undefined,
    fontSize:
      typeof fs === 'number' && Number.isFinite(fs) && fs > 0
        ? pointToHalfPt(fs)
        : m?.script && ctx.styles?.script?.fontSizePt
          ? pointToHalfPt(ctx.styles.script.fontSizePt)
          : undefined,
    highlight: m?.highlight && !bg ? 'yellow' : undefined,
    style: styleId || undefined,
  });
};

const wrapSingleRev = (
  ctx: OoxmlBuildContext,
  inner: XmlRaw,
  rev: DocxRevision,
  mode: keyof typeof revisionTags
): XmlRaw => {
  const [plain, move] = revisionTags[mode];
  if (rev.move === undefined) {
    return el(`w:${plain}`, ctx.revisionAttrs(rev), [inner]);
  }
  const tag = `w:${move}`;
  const id = ctx.allocateBookmarkId();
  return raw(
    el(`${tag}RangeStart`, {
      ...ctx.revisionAttrs(rev),
      'w:id': id,
      'w:name': rev.move,
    }).xml +
      el(tag, ctx.revisionAttrs(rev), [inner]).xml +
      el(`${tag}RangeEnd`, { 'w:id': id }).xml
  );
};

const wrapReviewRun = (
  ctx: OoxmlBuildContext,
  runXml: XmlRaw,
  rev: ReviewRun | undefined
): XmlRaw => {
  if (!rev) return runXml;
  let outer = rev.deletion
    ? wrapSingleRev(ctx, runXml, rev.deletion, 'delete')
    : runXml;
  for (const ins of rev.insertionsOuterFirst.toReversed()) {
    outer = wrapSingleRev(ctx, outer, ins, 'insert');
  }
  return outer;
};

const buildRunXml = (
  ctx: OoxmlBuildContext,
  content: XmlRaw,
  marks: DocxRunMarks | undefined,
  lookStyle: DocxRunStyle | undefined,
  hyperlink: boolean,
  pStyle: string | undefined,
  rev: ReviewRun | undefined,
  prevMarks?: DocxRunMarks
): XmlRaw => {
  const look = runStyleToStyleRun(lookStyle, ctx.registerFont);
  let rPr = joinXml(runProperties(ctx, marks, look, hyperlink, pStyle));
  if (rev?.format) {
    const prevRPr = joinXml(
      runProperties(ctx, prevMarks, look, hyperlink, pStyle)
    );
    rPr += el('w:rPrChange', ctx.revisionAttrs(rev.format), [
      wrapTag('w:rPr', prevRPr),
    ]).xml;
  }
  return wrapReviewRun(
    ctx,
    raw(
      `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : '<w:rPr/>'}${content.xml}</w:r>`
    ),
    rev
  );
};

const placeholderLook = (
  styles: DocxExportStyles | undefined,
  ph: 'equation' | 'toc' | true | undefined
) => {
  if (!ph || !styles?.placeholder) return undefined;
  const { equation, toc, ...base } = styles.placeholder;
  return ph === 'equation' && equation
    ? { ...base, ...equation }
    : ph === 'toc' && toc
      ? { ...base, ...toc }
      : base;
};

const plainTextRun = (text: string, deleted: boolean): XmlRaw => {
  const tag = deleted ? 'w:delText' : 'w:t';
  const sp =
    text.startsWith(' ') || text.endsWith(' ') ? ' xml:space="preserve"' : '';
  return raw(`<w:r><${tag}${sp}>${escapeXml(text)}</${tag}></w:r>`);
};

const buildInlinesXml = (
  ctx: OoxmlBuildContext,
  inlines: readonly CompiledInline[],
  scope: ScopeContext,
  pStyle: string | undefined,
  hyperlink: boolean,
  inDel = false
): XmlRaw[] => {
  const out: XmlRaw[] = [];
  for (const inline of inlines) {
    switch (inline.kind) {
      case 'text': {
        const del =
          Boolean(inline.reviewRun?.deletion) ||
          (inDel && (inline.reviewRun?.insertionsOuterFirst.length ?? 0) === 0);
        const look = mergeRunStyles(
          mergeRunStyles(
            scope.runLook,
            placeholderLook(ctx.styles, inline.placeholder)
          ),
          inline.lookMarks
        );
        const tag = del ? 'w:delText' : 'w:t';
        out.push(
          buildRunXml(
            ctx,
            raw(
              inline.text
                ? `<${tag} xml:space="preserve">${escapeXml(inline.text)}</${tag}>`
                : `<${tag} xml:space="preserve"/>`
            ),
            inline.marks,
            look,
            hyperlink,
            pStyle,
            inline.reviewRun,
            inline.previousMarks
          )
        );
        break;
      }
      case 'lineBreak': {
        out.push(
          buildRunXml(
            ctx,
            raw('<w:br/>'),
            undefined,
            scope.runLook,
            hyperlink,
            pStyle,
            inline.reviewRun
          )
        );
        break;
      }
      case 'inlineEquation': {
        if (
          inline.previousOmml &&
          inline.reviewRun?.format &&
          !inline.reviewRun.deletion &&
          inline.reviewRun.insertionsOuterFirst.length === 0
        ) {
          const a = ctx.revisionAttrs(inline.reviewRun.format);
          out.push(
            el('w:del', a, [raw(inline.previousOmml)]),
            el('w:ins', a, [raw(inline.omml)])
          );
        } else out.push(wrapReviewRun(ctx, raw(inline.omml), inline.reviewRun));
        break;
      }
      case 'inlineImage': {
        out.push(
          buildRunXml(
            ctx,
            buildDrawingXml(
              ctx,
              inline.image,
              scope.relTarget,
              scope.maximumWidth,
              inline.widthPx,
              inline.heightPx,
              inline.alt
            ),
            undefined,
            undefined,
            hyperlink,
            pStyle,
            inline.reviewRun
          )
        );
        break;
      }
      case 'link': {
        const mkLink = (
          tk: 'bookmark' | 'external',
          t: string,
          ch: readonly XmlChild[]
        ) =>
          wordHyperlink(
            tk,
            tk === 'bookmark'
              ? (ctx.resolveBookmarkTarget(t)?.name ?? t)
              : ctx.addRel(scope.relTarget, NS.hyperlinks, t, 'External'),
            ch
          );
        if (inline.linkRevision) {
          const lr = inline.linkRevision;
          const nonCmt = inline.children.filter(
            (c) =>
              c.kind !== 'commentRangeStart' && c.kind !== 'commentRangeEnd'
          );
          const a = ctx.revisionAttrs(lr.revision);
          const dLink = lr.kind !== 'wrap';
          const iLink = lr.kind !== 'unwrap';
          const dItems = buildInlinesXml(
            ctx,
            nonCmt,
            scope,
            pStyle,
            dLink,
            true
          );
          const iItems = buildInlinesXml(
            ctx,
            inline.children,
            scope,
            pStyle,
            iLink,
            inDel
          );
          const dKind =
            lr.kind === 'urlChange' ? lr.previousTargetKind : inline.targetKind;
          const dTarget =
            lr.kind === 'urlChange' ? lr.previousTarget : inline.target;
          out.push(
            el('w:del', a, dLink ? [mkLink(dKind, dTarget, dItems)] : dItems),
            el(
              'w:ins',
              a,
              iLink
                ? [mkLink(inline.targetKind, inline.target, iItems)]
                : iItems
            )
          );
        } else {
          out.push(
            mkLink(
              inline.targetKind,
              inline.target,
              buildInlinesXml(ctx, inline.children, scope, pStyle, true, inDel)
            )
          );
        }
        break;
      }
      case 'footnoteReference': {
        out.push(
          wrapReviewRun(
            ctx,
            referenceRun('footnoteReference', inline.id + ctx.footnoteIdOffset),
            inline.reviewRun
          )
        );
        break;
      }
      case 'wordField': {
        const del = Boolean(inDel || inline.reviewRun?.deletion);
        const txt =
          inline.text.length > 0 ? plainTextRun(inline.text, del) : null;
        const instr = ctx.resolveWordFieldInstruction(inline.instruction);
        if (isAllowedDynamicWordFieldInstruction(instr)) {
          const xml = del
            ? raw(
                `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:delInstrText xml:space="preserve"> ${escapeXml(instr)} </w:delInstrText></w:r>` +
                  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${txt?.xml ?? ''}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
              )
            : raw(
                `<w:fldSimple w:instr=" ${escapeXmlAttr(instr)} ">${txt?.xml ?? ''}</w:fldSimple>`
              );
          out.push(wrapReviewRun(ctx, xml, inline.reviewRun));
        } else {
          out.push(wrapReviewRun(ctx, txt ?? raw('<w:r/>'), inline.reviewRun));
        }
        break;
      }
      case 'mention': {
        const wrapped = wrapReviewRun(
          ctx,
          plainTextRun(
            `@${inline.label ?? inline.ref}`,
            Boolean(inDel || inline.reviewRun?.deletion)
          ),
          inline.reviewRun
        );
        if (scope.relTarget === 'comments') {
          const at = inline.ref.indexOf('@');
          const enc =
            at > 0 &&
            at < inline.ref.length - 1 &&
            !inline.ref.includes('@', at + 1)
              ? `${encodeURIComponent(inline.ref.slice(0, at))}@${encodeURIComponent(inline.ref.slice(at + 1))}`
              : encodeURIComponent(inline.ref);
          out.push(
            wordHyperlink(
              'external',
              ctx.addRel(
                'comments',
                NS.hyperlinks,
                `mailto:${enc}`,
                'External'
              ),
              [wrapped]
            )
          );
        } else {
          out.push(
            raw(
              `<w:sdt><w:sdtPr><w:tag w:val="editor:mention:${escapeXmlAttr(encodeURIComponent(inline.ref))}"/></w:sdtPr><w:sdtContent>${wrapped.xml}</w:sdtContent></w:sdt>`
            )
          );
        }
        break;
      }
      case 'commentRangeStart': {
        out.push(commentStart(inline.id));
        break;
      }
      case 'commentRangeEnd': {
        out.push(...commentEnd(inline.id));
        break;
      }
      case 'bookmarkStart': {
        out.push(
          bookmarkStart(ctx.getReviewBookmarkId(inline.name), inline.name)
        );
        break;
      }
      case 'bookmarkEnd': {
        out.push(bookmarkEnd(ctx.getReviewBookmarkId(inline.name)));
        break;
      }
    }
  }
  return out;
};

const validNum = (
  v: number | undefined,
  mode: 'gt0' | 'gte0' | 'nz'
): v is number =>
  typeof v === 'number' &&
  Number.isFinite(v) &&
  (mode === 'gt0' ? v > 0 : mode === 'gte0' ? v >= 0 : v !== 0);
const twipPx = (v: number | undefined, m: 'gt0' | 'gte0' | 'nz') =>
  validNum(v, m) ? pixelToTwip(v) : undefined;
const twipPt = (v: number | undefined, m: 'gt0' | 'gte0' | 'nz') =>
  validNum(v, m) ? pointToTwip(v) : undefined;
const lineTwips = (v: number | undefined) =>
  validNum(v, 'gt0') ? Math.round(v * 240) : undefined;

export const buildParagraphXml = (
  ctx: OoxmlBuildContext,
  block: CompiledParagraph,
  scope: ScopeContext,
  lp?: ListPlacement,
  extraStarts?: readonly string[],
  extraEnds?: readonly string[],
  leading?: readonly XmlRaw[],
  pMarkRev?: ReviewRun,
  trailing?: readonly XmlRaw[]
): XmlRaw => {
  const { styles } = ctx;
  const isChecked =
    block.isCheckedTaskContinuation === true ||
    (block.listItem?.marker.kind === 'task' &&
      block.listItem.marker.checked &&
      block.listItem.marker.strikethrough);
  const basePreset: DocxParagraphStyle | undefined = block.isCodeBlock
    ? styles?.codeBlock
    : block.style === 'Quote'
      ? styles?.blockquote
      : block.style?.startsWith('Heading')
        ? styles?.headings?.[
            Number(block.style.slice(7)) as 1 | 2 | 3 | 4 | 5 | 6
          ]
        : styles?.body;
  const preset =
    !block.isCodeBlock &&
    block.style !== 'Quote' &&
    isChecked &&
    styles?.taskChecked
      ? {
          ...basePreset,
          ...styles.taskChecked,
          run: { ...basePreset?.run, ...styles.taskChecked.run },
        }
      : basePreset;
  const effStyle =
    block.style ??
    (block.isCodeBlock ? 'HTMLPreformatted' : scope.paragraphStyle);

  let pPr =
    (effStyle && effStyle !== 'Normal' ? wordVal('pStyle', effStyle).xml : '') +
    joinXml(writeParagraphFlow(block)) +
    (lp ? buildNumPrXml(lp).xml : '');

  const codeBg = block.isCodeBlock
    ? parseCssColorToHex(styles?.codeBlock?.backgroundColor)
    : undefined;
  if (codeBg) {
    pPr +=
      '<w:pBdr><w:top w:color="FFFFFF" w:space="3" w:sz="0" w:val="single"/><w:left w:color="FFFFFF" w:space="3" w:sz="0" w:val="single"/>' +
      `<w:bottom w:color="FFFFFF" w:space="3" w:sz="0" w:val="single"/><w:right w:color="FFFFFF" w:space="3" w:sz="0" w:val="single"/></w:pBdr><w:shd w:fill="${codeBg}" w:val="clear"/>`;
  }
  if (block.tabStops?.length) pPr += writeTabStops(block.tabStops).xml;

  const presetOwnsMargins =
    preset !== styles?.body &&
    effStyle !== 'Quote' &&
    !effStyle?.startsWith('Heading');
  const inheritsBodyIndent =
    !block.isCodeBlock &&
    !block.style?.startsWith('Heading') &&
    scope.paragraphStyle !== 'CommentText' &&
    scope.paragraphStyle !== 'FootnoteText';
  const rawIndent =
    preset?.textIndentPt ??
    (inheritsBodyIndent ? styles?.body?.textIndentPt : undefined);

  pPr += joinXml(
    writeParagraphLayout({
      after:
        twipPx(block.spaceAfterPx, 'gte0') ??
        (presetOwnsMargins
          ? twipPt(preset?.marginBottomPt, 'gte0')
          : undefined),
      align: block.align ?? scope.align ?? preset?.align,
      before:
        twipPx(block.spaceBeforePx, 'gte0') ??
        (presetOwnsMargins ? twipPt(preset?.marginTopPt, 'gte0') : undefined),
      firstLine: lp
        ? undefined
        : (twipPx(block.firstLineIndentPx, 'nz') ?? twipPt(rawIndent, 'nz')),
      left: lp ? undefined : twipPx(block.indentPx, 'gt0'),
      line: lineTwips(
        block.lineHeight ??
          scope.lineHeight ??
          (preset === styles?.body ? undefined : preset?.lineHeight)
      ),
      right:
        twipPx(block.indentEndPx, 'gt0') ??
        twipPt(preset?.marginRightPt, 'gt0'),
    })
  );

  const markRun = pMarkRev ?? block.reviewRun;
  if (block.paragraphBreakRevision) {
    const tag = block.paragraphBreakRevision.kind === 'del' ? 'w:del' : 'w:ins';
    pPr += `<w:rPr>${el(tag, ctx.revisionAttrs(block.paragraphBreakRevision.revision)).xml}</w:rPr>`;
  } else if (
    markRun &&
    (markRun.insertionsOuterFirst.length > 0 || markRun.deletion)
  ) {
    const ins = markRun.insertionsOuterFirst.at(-1);
    pPr += `<w:rPr>${ins ? el('w:ins', ctx.revisionAttrs(ins)).xml : ''}${markRun.deletion ? el('w:del', ctx.revisionAttrs(markRun.deletion)).xml : ''}</w:rPr>`;
  }

  if (block.structureRevision) {
    const prevList = block.previousListItem
      ? block.listItem && dequal(block.previousListItem, block.listItem)
        ? lp
        : ctx.numbering.allocateStatic(block.previousListItem)
      : undefined;
    const prevPPr =
      (block.previousStyle && block.previousStyle !== 'Normal'
        ? wordVal('pStyle', block.previousStyle).xml
        : '') +
      (prevList ? buildNumPrXml(prevList).xml : '') +
      joinXml(
        writeParagraphLayout({
          after: twipPx(block.previousSpaceAfterPx, 'gte0'),
          align: block.previousAlign,
          before: twipPx(block.previousSpaceBeforePx, 'gte0'),
          firstLine: prevList
            ? undefined
            : twipPx(block.previousFirstLineIndentPx, 'nz'),
          left: prevList ? undefined : twipPx(block.previousIndentPx, 'gt0'),
          line: lineTwips(block.previousLineHeight),
          right: twipPx(block.previousIndentEndPx, 'gt0'),
        })
      );
    pPr += el('w:pPrChange', ctx.revisionAttrs(block.structureRevision), [
      wrapTag('w:pPr', prevPPr),
    ]).xml;
  }

  const presetRunLook: DocxRunStyle | undefined =
    effStyle === 'Quote'
      ? undefined
      : effStyle?.startsWith('Heading')
        ? isChecked
          ? styles?.taskChecked?.run
          : undefined
        : preset === styles?.body && preset?.run
          ? (() => {
              const { fontFamily: _f, fontSizePt: _s, ...rest } = preset.run;
              return Object.keys(rest).length > 0 ? rest : undefined;
            })()
          : preset?.run;

  const claimBm = (cand?: { id: number; name: string }) => {
    if (!cand || ctx.emittedBookmarkIds.has(cand.id)) return undefined;
    ctx.emittedBookmarkIds.add(cand.id);
    return cand;
  };
  const opaqueKey =
    (block.bookmark && block.bookmark !== block.namedBookmark
      ? block.bookmark
      : undefined) ??
    block.bookmarkAliases?.find((a) => a && a !== block.namedBookmark);
  const hBm = claimBm(
    opaqueKey ? ctx.opaqueBookmarks.get(opaqueKey) : undefined
  );
  const candU = block.namedBookmark
    ? ctx.namedBookmarksByLower.get(block.namedBookmark.toLowerCase())
    : undefined;
  const uBm = claimBm(candU?.name === block.namedBookmark ? candU : undefined);

  return wrapTag(
    'w:p',
    (pPr ? `<w:pPr>${pPr}</w:pPr>` : '') +
      joinXml(
        buildReviewBookmarkStarts(ctx, [
          ...(extraStarts ?? []),
          ...(block.reviewBlockStart ?? []),
        ])
      ) +
      (hBm ? bookmarkStart(hBm.id, hBm.name).xml : '') +
      (uBm ? bookmarkStart(uBm.id, uBm.name).xml : '') +
      (leading ? joinXml(leading) : '') +
      joinXml(
        buildInlinesXml(
          ctx,
          block.children,
          { ...scope, runLook: mergeRunStyles(scope.runLook, presetRunLook) },
          effStyle,
          false
        )
      ) +
      (trailing ? joinXml(trailing) : '') +
      (block.pageBreakAfter ? '<w:r><w:br w:type="page"/></w:r>' : '') +
      (uBm ? bookmarkEnd(uBm.id).xml : '') +
      (hBm ? bookmarkEnd(hBm.id).xml : '') +
      joinXml(
        buildReviewBookmarkEnds(ctx, [
          ...(extraEnds ?? []),
          ...(block.reviewBlockEnd ?? []),
        ])
      )
  );
};

const annotatedPara = (
  ctx: OoxmlBuildContext,
  pPrXml: string,
  contentXml: string,
  markers?: CompiledBlock['commentMarkers'],
  starts?: readonly string[],
  ends?: readonly string[]
): XmlRaw => {
  let cS = '';
  let cE = '';
  for (const m of markers ?? []) {
    if (m.kind === 'commentRangeStart') cS += commentStart(m.id).xml;
    else cE += joinXml(commentEnd(m.id));
  }
  return wrapTag(
    'w:p',
    pPrXml +
      joinXml(buildReviewBookmarkStarts(ctx, starts)) +
      cS +
      contentXml +
      cE +
      joinXml(buildReviewBookmarkEnds(ctx, ends))
  );
};

const buildHrXml = (
  ctx: OoxmlBuildContext,
  markers: CompiledBlock['commentMarkers'],
  lp: ListPlacement | undefined,
  starts: readonly string[] | undefined,
  ends: readonly string[] | undefined,
  rev: ReviewRun | undefined
): XmlRaw => {
  const color = parseCssColorToHex(ctx.styles?.hr?.borderColor) ?? 'auto';
  const before = twipPt(ctx.styles?.hr?.marginTopPt, 'gte0');
  const after = twipPt(ctx.styles?.hr?.marginBottomPt, 'gte0');
  const border = `<w:pBdr><w:bottom w:color="${color}" w:space="1" w:sz="6" w:val="single"/></w:pBdr>`;
  const isInsDel =
    Boolean(rev?.deletion) && (rev?.insertionsOuterFirst.length ?? 0) > 0;
  const isDel = Boolean(rev?.deletion) && !isInsDel;
  const hrRev = rev?.deletion ?? rev?.insertionsOuterFirst[0] ?? rev?.format;
  const lastIns = rev?.insertionsOuterFirst.at(-1);

  let pPr =
    (lp ? buildNumPrXml(lp).xml : '') + (isDel || isInsDel ? '' : border);
  if (before !== undefined || after !== undefined) {
    pPr += `<w:spacing${after !== undefined ? ` w:after="${after}"` : ''}${before !== undefined ? ` w:before="${before}"` : ''}/>`;
  }
  if (isInsDel && rev) {
    pPr += `<w:rPr>${lastIns ? el('w:ins', ctx.revisionAttrs(lastIns)).xml : ''}${rev.deletion ? el('w:del', ctx.revisionAttrs(rev.deletion)).xml : ''}</w:rPr>`;
  }
  if (hrRev) {
    pPr += el('w:pPrChange', ctx.revisionAttrs(hrRev), [
      wrapTag('w:pPr', isDel || isInsDel ? border : ''),
    ]).xml;
  }
  return annotatedPara(ctx, `<w:pPr>${pPr}</w:pPr>`, '', markers, starts, ends);
};

const listCarrier = (
  ctx: OoxmlBuildContext,
  lp: ListPlacement,
  starts?: readonly string[]
) =>
  raw(
    `<w:p><w:pPr>${buildNumPrXml(lp).xml}</w:pPr>${joinXml(buildReviewBookmarkStarts(ctx, starts))}</w:p>`
  );

export const buildBlocksXml = (
  ctx: OoxmlBuildContext,
  blocks: readonly CompiledBlock[],
  scope: ScopeContext,
  onEmitted?: (block: CompiledBlock, count: number) => void
): XmlRaw[] => {
  const out: XmlRaw[] = [];
  for (const block of blocks) {
    const before = out.length;
    const lp = block.listItem
      ? ctx.numbering.allocate(block.listItem)
      : undefined;
    const outside = scope.outsideListWidth ?? scope.maximumWidth;
    const effScope: ScopeContext = lp
      ? {
          ...scope,
          maximumWidth: narrowedWidth(outside, listTextIndent(lp.level)),
          outsideListWidth: outside,
        }
      : scope;

    switch (block.kind) {
      case 'paragraph': {
        out.push(buildParagraphXml(ctx, block, effScope, lp));
        break;
      }
      case 'horizontalRule': {
        out.push(
          buildHrXml(
            ctx,
            block.commentMarkers,
            lp,
            block.reviewBlockStart,
            block.reviewBlockEnd,
            block.reviewRun
          )
        );
        break;
      }
      case 'pageBreak': {
        out.push(
          annotatedPara(
            ctx,
            lp ? `<w:pPr>${buildNumPrXml(lp).xml}</w:pPr>` : '',
            wrapReviewRun(
              ctx,
              raw('<w:r><w:br w:type="page"/></w:r>'),
              block.reviewRun
            ).xml,
            block.commentMarkers,
            block.reviewBlockStart,
            block.reviewBlockEnd
          )
        );
        break;
      }
      case 'blockEquation': {
        const numPr = lp ? buildNumPrXml(lp).xml : '';
        if (block.previousOmml && block.structureRevision && !block.reviewRun) {
          const a = ctx.revisionAttrs(block.structureRevision);
          out.push(
            annotatedPara(
              ctx,
              `<w:pPr>${numPr}<w:rPr>${el('w:del', a).xml}</w:rPr></w:pPr>`,
              el('w:del', a, [raw(block.previousOmml)]).xml,
              undefined,
              block.reviewBlockStart
            ),
            annotatedPara(
              ctx,
              `<w:pPr>${numPr}<w:rPr>${el('w:ins', a).xml}</w:rPr></w:pPr>`,
              el('w:ins', a, [raw(block.omml)]).xml,
              block.commentMarkers,
              undefined,
              block.reviewBlockEnd
            )
          );
        } else {
          out.push(
            annotatedPara(
              ctx,
              numPr ? `<w:pPr>${numPr}</w:pPr>` : '',
              wrapReviewRun(ctx, raw(block.omml), block.reviewRun).xml,
              block.commentMarkers,
              block.reviewBlockStart,
              block.reviewBlockEnd
            )
          );
        }
        break;
      }
      case 'blockImage': {
        const drawing = buildDrawingXml(
          ctx,
          block.image,
          effScope.relTarget,
          effScope.maximumWidth,
          block.widthPx,
          block.heightPx,
          block.alt
        );
        const hasCap = Boolean(block.caption?.length);
        const hasSwap = Boolean(
          block.structureRevision &&
          !block.reviewRun &&
          (block.previousImage !== undefined ||
            block.previousWidthPx !== undefined ||
            block.previousHeightPx !== undefined)
        );
        const pPr =
          (lp ? buildNumPrXml(lp).xml : '') +
          (block.structureRevision && !hasSwap
            ? el('w:pPrChange', ctx.revisionAttrs(block.structureRevision), [
                raw('<w:pPr/>'),
              ]).xml
            : '');
        const content =
          hasSwap && block.structureRevision
            ? el('w:del', ctx.revisionAttrs(block.structureRevision), [
                raw(
                  `<w:r>${buildDrawingXml(ctx, block.previousImage ?? block.image, effScope.relTarget, effScope.maximumWidth, block.previousWidthPx ?? block.widthPx, block.previousHeightPx ?? block.heightPx, block.alt).xml}</w:r>`
                ),
              ]).xml +
              el('w:ins', ctx.revisionAttrs(block.structureRevision), [
                raw(`<w:r>${drawing.xml}</w:r>`),
              ]).xml
            : wrapReviewRun(
                ctx,
                raw(`<w:r>${drawing.xml}</w:r>`),
                block.reviewRun
              ).xml;
        out.push(
          annotatedPara(
            ctx,
            pPr ? `<w:pPr>${pPr}</w:pPr>` : '',
            content,
            block.commentMarkers,
            block.reviewBlockStart,
            hasCap ? undefined : block.reviewBlockEnd
          )
        );
        if (hasCap && block.caption) {
          const checked =
            block.isCheckedTaskContinuation === true ||
            (block.listItem?.marker.kind === 'task' &&
              block.listItem.marker.checked &&
              block.listItem.marker.strikethrough);
          out.push(
            buildParagraphXml(
              ctx,
              {
                children: attachReviewRunToInlines(
                  block.caption,
                  block.reviewRun
                ),
                ...(lp ? { indentPx: (lp.level + 1) * 24 } : {}),
                ...(checked ? { isCheckedTaskContinuation: true } : {}),
                kind: 'paragraph',
                ...(block.reviewBlockEnd
                  ? { reviewBlockEnd: block.reviewBlockEnd }
                  : {}),
              },
              effScope,
              undefined,
              undefined,
              undefined,
              undefined,
              block.reviewRun
            )
          );
        }
        break;
      }
      case 'blockquote': {
        const qScope: ScopeContext = {
          ...effScope,
          inQuote: true,
          paragraphStyle: 'Quote',
        };
        const flatten = (items: readonly CompiledBlock[]): CompiledBlock[] =>
          items.flatMap((i) =>
            i.kind === 'blockquote' ? flatten(i.children) : [i]
          );
        const qBlocks = flatten(block.children);
        if (qBlocks.length === 0) {
          out.push(
            buildParagraphXml(
              ctx,
              {
                children: [],
                kind: 'paragraph',
                reviewBlockEnd: block.reviewBlockEnd,
                reviewBlockStart: block.reviewBlockStart,
                style: 'Quote',
              },
              qScope,
              lp
            )
          );
          break;
        }
        const first = qBlocks[0];
        const firstPlain =
          first.kind === 'paragraph' &&
          !first.listItem &&
          !first.isCodeBlock &&
          !first.style;
        const firstTakes =
          firstPlain || (first.kind === 'horizontalRule' && !first.listItem);
        if (lp && !firstTakes) {
          out.push(listCarrier(ctx, lp, block.reviewBlockStart));
        }
        qBlocks.forEach((child, idx) => {
          const isF = idx === 0;
          const isL = idx === qBlocks.length - 1;
          if (isQuoteParagraphBlock(child)) {
            out.push(
              buildParagraphXml(
                ctx,
                {
                  ...child,
                  style: 'Quote',
                  ...(lp && !isF && child.indentPx === undefined
                    ? { indentPx: (lp.level + 1) * 24 }
                    : {}),
                },
                qScope,
                isF && firstPlain ? lp : undefined,
                isF && (!lp || firstPlain) ? block.reviewBlockStart : undefined,
                isL ? block.reviewBlockEnd : undefined
              )
            );
          } else if (
            isF &&
            lp &&
            child.kind === 'horizontalRule' &&
            !child.listItem
          ) {
            out.push(
              buildHrXml(
                ctx,
                child.commentMarkers,
                lp,
                block.reviewBlockStart,
                isL ? block.reviewBlockEnd : undefined,
                child.reviewRun
              )
            );
          } else {
            out.push(
              ...buildBlocksXml(
                ctx,
                [
                  mergeBlockReviewBookmarks(
                    child,
                    isF && (!lp || firstTakes)
                      ? block.reviewBlockStart
                      : undefined,
                    isL ? block.reviewBlockEnd : undefined
                  ),
                ],
                {
                  ...effScope,
                  continuationIndentTwips: lp
                    ? listTextIndent(lp.level)
                    : effScope.continuationIndentTwips,
                  inQuote: false,
                  paragraphStyle: undefined,
                }
              )
            );
          }
        });
        break;
      }
      case 'table': {
        const hasCells = block.rows.some((r) => r.cells.length > 0);
        if (lp) out.push(listCarrier(ctx, lp, block.reviewBlockStart));
        else if (!hasCells && block.reviewBlockStart?.length) {
          out.push(...buildReviewBookmarkStarts(ctx, block.reviewBlockStart));
        }
        out.push(
          buildTableXml(
            ctx,
            block,
            effScope,
            (cb, cs) => buildBlocksXml(ctx, cb, cs),
            !lp && hasCells ? block.reviewBlockStart : undefined,
            hasCells ? block.reviewBlockEnd : undefined
          )
        );
        if (!hasCells && block.reviewBlockEnd?.length) {
          out.push(...buildReviewBookmarkEnds(ctx, block.reviewBlockEnd));
        }
        const sep = lp
          ? listTextIndent(lp.level)
          : effScope.continuationIndentTwips;
        out.push(
          raw(
            sep !== undefined
              ? `<w:p><w:pPr><w:ind w:left="${sep}"/></w:pPr></w:p>`
              : '<w:p/>'
          )
        );
        break;
      }
      case 'toc': {
        const starts = block.commentMarkers?.filter(
          (m) => m.kind === 'commentRangeStart'
        );
        const ends = block.commentMarkers?.filter(
          (m) => m.kind === 'commentRangeEnd'
        );
        const tocKids: CompiledBlock[] =
          block.children.length > 0
            ? block.children.map((ch, idx) => {
                const isF = idx === 0;
                const isL = idx === block.children.length - 1;
                const withM =
                  ch.kind === 'paragraph' &&
                  ((isF && starts?.length) || (isL && ends?.length))
                    ? {
                        ...ch,
                        children: [
                          ...(isF && starts ? starts : []),
                          ...ch.children,
                          ...(isL && ends ? ends : []),
                        ],
                      }
                    : ch;
                return mergeBlockReviewBookmarks(
                  withM,
                  isF ? block.reviewBlockStart : undefined,
                  isL ? block.reviewBlockEnd : undefined
                );
              })
            : [
                {
                  children: [...(starts ?? []), ...(ends ?? [])],
                  kind: 'paragraph',
                  reviewBlockEnd: block.reviewBlockEnd,
                  reviewBlockStart: block.reviewBlockStart,
                },
              ];
        const cat = isValidCaptionCategory(block.captionCategory)
          ? block.captionCategory
          : undefined;
        const fRun = (inner: string) =>
          wrapReviewRun(ctx, raw(`<w:r>${inner}</w:r>`), block.reviewRun);
        const iTag = block.reviewRun?.deletion
          ? 'w:delInstrText'
          : 'w:instrText';
        const beginRuns = cat
          ? [
              fRun('<w:fldChar w:fldCharType="begin"/>'),
              fRun(
                `<${iTag} xml:space="preserve"> TOC \\h \\z \\c &quot;${escapeXml(cat)}&quot; </${iTag}>`
              ),
              fRun('<w:fldChar w:fldCharType="separate"/>'),
            ]
          : undefined;
        const endRuns = cat
          ? [fRun('<w:fldChar w:fldCharType="end"/>')]
          : undefined;
        const sdtContent: XmlRaw[] = [];
        if (beginRuns && tocKids[0]?.kind !== 'paragraph') {
          sdtContent.push(raw(`<w:p>${joinXml(beginRuns)}</w:p>`));
        }
        tocKids.forEach((ch, idx) => {
          sdtContent.push(
            ...(ch.kind === 'paragraph'
              ? [
                  buildParagraphXml(
                    ctx,
                    block.reviewRun
                      ? {
                          ...ch,
                          children: attachReviewRunToInlines(
                            ch.children,
                            block.reviewRun
                          ),
                        }
                      : ch,
                    effScope,
                    undefined,
                    undefined,
                    undefined,
                    idx === 0 ? beginRuns : undefined,
                    block.reviewRun,
                    idx === tocKids.length - 1 ? endRuns : undefined
                  ),
                ]
              : buildBlocksXml(ctx, [ch], effScope))
          );
        });
        if (endRuns && tocKids.at(-1)?.kind !== 'paragraph') {
          sdtContent.push(raw(`<w:p>${joinXml(endRuns)}</w:p>`));
        }
        out.push(
          raw(
            `<w:sdt><w:sdtPr><w:tag w:val="${cat ? `editor:toc:${escapeXmlAttr(cat)}` : 'editor:toc'}"/>` +
              `<w:docPartObj><w:docPartGallery w:val="${cat ? 'Table of Figures' : 'Table of Contents'}"/></w:docPartObj></w:sdtPr>` +
              `<w:sdtContent>${joinXml(sdtContent)}</w:sdtContent></w:sdt>`
          )
        );
        break;
      }
    }
    if (onEmitted) onEmitted(block, out.length - before);
  }
  return out;
};
