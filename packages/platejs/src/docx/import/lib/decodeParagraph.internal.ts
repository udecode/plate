import { type ElementNode, isElementNode, type NodeJSON } from '../../../core';
import {
  docxPropertyDropped,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import {
  coalesceTextRuns,
  decideUrl,
  hasPropOrPlugin,
  hasTypeOrPlugin,
  nodeWidth,
} from '../../internal/docxCodec';
import { defined } from '../../internal/units';
import {
  hyperlinkDestination,
  isAllowedDynamicWordFieldInstruction,
  isValidUserBookmarkSlug,
} from '../../internal/wordFields';
import { ommlElementToTex } from '../../internal/wordMath';
import {
  isMathNamespace,
  isWordElement,
  readRevisionWrapperKind,
  RELATIONSHIPS_NAMESPACE,
  revisionMode,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
  xmlElements,
  xmlGetAttribute,
  xmlTextContent,
} from '../../internal/xmlTree';
import {
  type ActiveRevision,
  applyMarksToText,
  buildParagraphBlock,
  type CommentOp,
  type DecodeStoryContext,
  type ParagraphBreakRev,
  readDrawingInfo,
  readParagraphBreakRev,
  readParagraphPropChange,
  type RelReviewOp,
  reportLostParagraphBreak,
  resolveImageDataUrl,
  tryCustomDocxDecode,
} from './decodeInline.internal';
import type { StoryCommentEndpoint } from './decodeTable';
import { readWordRevisionDate, type RawReviewEvent } from './reviewImport';

const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const TOC_FIELD_RE = /^\s*TOC\b/i;
const HYPERLINK_FIELD_RE = /^\s*HYPERLINK\s+(?:"([^"]+)"|(\S+))/i;
const PAGE_BREAK_TYPE_RE = /^page$/i;

export type DecodedBlockItem = {
  block: ElementNode;
  blockCommentEndpoints?: ReadonlyMap<string, StoryCommentEndpoint>;
  blockReviewEvents?: readonly RawReviewEvent[];
  commentOps: CommentOp[];
  isQuote: boolean;
  paragraphBreak?: ParagraphBreakRev;
  paragraphBreakSharedInline?: boolean;
  reviewOps: RelReviewOp[];
};

export const decodeWordParagraph = async (
  p: XmlElement,
  quoteAllowed: boolean,
  ctx: DecodeStoryContext,
  noteRevision: (rev: ActiveRevision) => void,
  containerBgHex?: string
): Promise<DecodedBlockItem[]> => {
  const {
    diagnostics,
    footnoteRefs,
    linksByRelId,
    numbering,
    partName,
    rootName,
    styles,
    target,
  } = ctx;

  const pPr = wordChild(p, 'pPr');
  const listItem = numbering.get(p);
  const pStyle = styles.resolveParagraph(pPr, Boolean(listItem));
  for (const feature of pStyle.dropped) {
    diagnostics.push(
      docxPropertyDropped({
        count: 1,
        feature,
        message: `DOCX ${feature} formatting was omitted.`,
        part: partName,
      })
    );
  }
  const pBreakRev = readParagraphBreakRev(pPr);
  const pPropRev = target.hasReview
    ? readParagraphPropChange(pPr, pStyle, styles, rootName)
    : undefined;
  let attachedPropRev = false;
  const isQuote = quoteAllowed && pStyle.isBlockquote && !listItem;
  const emitUnsupported = (
    action: 'dropped' | 'replaced' | 'unwrapped',
    feature: string,
    message: string,
    impact: 'lossless' | 'lossy' = 'lossy'
  ) => {
    diagnostics.push(
      docxUnsupportedContent({
        action,
        feature,
        impact,
        message,
        part: partName,
      })
    );
  };
  if (!quoteAllowed && pStyle.isBlockquote && !listItem) {
    emitUnsupported(
      'unwrapped',
      'quote',
      'DOCX blockquote was unwrapped because BlockquotePlugin is not installed.'
    );
  }

  const bottomBdr = wordChild(wordChild(pPr, 'pBdr'), 'bottom');
  const hasTextChild = xmlElements(p).some(
    (el) =>
      isWordElement(el, 't') ||
      isWordElement(el, 'delText') ||
      isWordElement(el, 'drawing') ||
      isWordElement(el, 'pict') ||
      isMathNamespace(el.uri)
  );
  if (
    !hasTextChild &&
    bottomBdr &&
    wordAttr(bottomBdr, 'val') !== 'none' &&
    wordAttr(bottomBdr, 'val') !== 'nil'
  ) {
    const customHr = tryCustomDocxDecode(target, 'horizontalRule', {
      kind: 'horizontalRule',
    })?.find(isElementNode);
    const hrType = hasTypeOrPlugin(target, 'hr', 'divider', 'horizontalRule');
    const hrBlock =
      customHr ?? (hrType ? { children: [{ text: '' }], type: hrType } : null);
    if (hrBlock) {
      return [
        {
          block: hrBlock,
          commentOps: [],
          isQuote: false,
          reviewOps: [],
        },
      ];
    }
    emitUnsupported(
      'dropped',
      'horizontal-rule',
      'DOCX horizontal rule was dropped because HorizontalRulePlugin is not installed.'
    );
  }

  let bookmarkSlug: string | undefined;
  const makeSeg = () => ({
    commentOps: [] as CommentOp[],
    inlines: [] as NodeJSON[],
    relCursor: 0,
    reviewOps: [] as RelReviewOp[],
  });
  let cur = makeSeg();
  const results: DecodedBlockItem[] = [];
  let hadSplitForToc = false;
  let emittedTocAtEnd = false;
  let pendingPageBreakBefore = false;
  let pageBreakAfterCur = false;

  const flushCur = (
    attachBreak?: ParagraphBreakRev,
    breakSharedInline?: boolean
  ) => {
    if (
      cur.inlines.length === 0 &&
      cur.commentOps.length === 0 &&
      cur.reviewOps.length === 0 &&
      results.length > 0
    ) {
      return;
    }
    const cleaned = coalesceTextRuns(cur.inlines);
    const irKind =
      pStyle.headingLevel !== undefined && !listItem
        ? 'heading'
        : pStyle.isCodeBlock
          ? 'codeBlock'
          : 'paragraph';
    const irChildren = cleaned.map((n) => {
      if ('text' in n) return { kind: 'text', text: n.text };
      if (isElementNode(n) && n.type === 'field') {
        const rawInstr =
          typeof n.wordInstruction === 'string'
            ? n.wordInstruction
            : typeof n.instruction === 'string'
              ? n.instruction
              : null;
        if (rawInstr !== null) {
          return {
            instruction: rawInstr,
            kind: 'wordField',
            text: typeof n.value === 'string' ? n.value : '',
          };
        }
      }
      return n;
    });
    const customDecoded = tryCustomDocxDecode(
      target,
      irKind,
      {
        children: irChildren,
        kind: irKind,
        ...(pStyle.headingLevel !== undefined
          ? { level: pStyle.headingLevel }
          : {}),
        props: defined({
          align: pStyle.align,
          bookmark: bookmarkSlug,
          indentPx: pStyle.indentPx,
        }),
      },
      {
        decodeInlines: (inlines?: readonly unknown[]) => {
          if (!inlines) return cleaned.length > 0 ? cleaned : [{ text: '' }];
          const mapped = inlines.flatMap((item): NodeJSON[] => {
            if (!item || typeof item !== 'object') return [];
            const idx = irChildren.indexOf(item as (typeof irChildren)[number]);
            if (idx !== -1) return [cleaned[idx]];
            const rec = item as Readonly<Record<string, unknown>>;
            if (rec.kind === 'text' && typeof rec.text === 'string') {
              return [{ text: rec.text }];
            }
            return 'type' in rec || 'text' in rec ? [rec as NodeJSON] : [];
          });
          return mapped.length > 0 ? mapped : [{ text: '' }];
        },
      }
    );
    const customBlocks = customDecoded?.filter(isElementNode);
    const rawBlock =
      customBlocks && customBlocks.length > 0
        ? customBlocks[0]
        : buildParagraphBlock(
            cur.inlines,
            pStyle,
            pPr,
            listItem,
            bookmarkSlug,
            target,
            ctx
          );
    const block =
      pendingPageBreakBefore || pageBreakAfterCur
        ? {
            ...rawBlock,
            ...(pendingPageBreakBefore ? { pageBreakBefore: true } : {}),
            ...(pageBreakAfterCur ? { pageBreakAfter: true } : {}),
          }
        : rawBlock;
    pendingPageBreakBefore = false;
    pageBreakAfterCur = false;
    const propRevList = pPropRev && !attachedPropRev ? [pPropRev] : undefined;
    if (propRevList) attachedPropRev = true;
    results.push({
      block,
      ...(propRevList ? { blockReviewEvents: propRevList } : {}),
      commentOps: cur.commentOps,
      isQuote: customBlocks && customBlocks.length > 0 ? false : isQuote,
      ...(attachBreak ? { paragraphBreak: attachBreak } : {}),
      ...(breakSharedInline ? { paragraphBreakSharedInline: true } : {}),
      reviewOps: cur.reviewOps,
    });
    bookmarkSlug = undefined;
    cur = makeSeg();
  };

  const pushInline = (node: NodeJSON, revStack: readonly ActiveRevision[]) => {
    const delRev = revStack.find((r) => r.mode === 'delete');
    const insRev = revStack.find((r) => r.mode === 'insert');
    if (delRev) {
      noteRevision(delRev);
      if (target.hasReview) {
        cur.reviewOps.push({
          author: delRev.author,
          createdAt: delRev.createdAt,
          endRel: cur.relCursor,
          id: delRev.id,
          kind: 'delete',
          ...(delRev.move ? { move: delRev.move } : {}),
          nodes: [node],
          startRel: cur.relCursor,
        });
      }
      return;
    }
    const startRel = cur.relCursor;
    cur.inlines.push(node);
    cur.relCursor += nodeWidth(target.schema, node);
    if (insRev) {
      noteRevision(insRev);
      if (target.hasReview) {
        cur.reviewOps.push({
          author: insRev.author,
          createdAt: insRev.createdAt,
          endRel: cur.relCursor,
          id: insRev.id,
          kind: 'insert',
          ...(insRev.move ? { move: insRev.move } : {}),
          startRel,
        });
      }
    }
  };

  const emitTocBlock = (fallbackText: string) => {
    if (
      cur.inlines.length > 0 ||
      cur.commentOps.length > 0 ||
      cur.reviewOps.length > 0
    ) {
      flushCur();
    }
    const tocType = hasTypeOrPlugin(target, 'toc');
    if (tocType) {
      hadSplitForToc = true;
      results.push({
        block: { children: [{ text: '' }], type: tocType },
        commentOps: [],
        isQuote: false,
        reviewOps: [],
      });
      emittedTocAtEnd = true;
    } else {
      emitUnsupported(
        'replaced',
        'toc',
        'DOCX table of contents was replaced because TocPlugin is not installed.'
      );
      if (fallbackText) {
        results.push({
          block: {
            children: [{ text: fallbackText }],
            type: target.defaultBlockType,
          },
          commentOps: [],
          isQuote,
          reviewOps: [],
        });
      }
      emittedTocAtEnd = false;
    }
  };

  const wrapLink = async (
    el: XmlElement,
    url: string,
    revStack: readonly ActiveRevision[]
  ) => {
    if (!target.linkType) return;
    const subSeg = makeSeg();
    const prevCur = cur;
    cur = subSeg;
    await walkChildren(el, revStack, true);
    cur = prevCur;
    const kids = coalesceTextRuns(subSeg.inlines);
    const linkStart = cur.relCursor;
    pushInline(
      {
        children: kids.length > 0 ? kids : [{ text: '' }],
        type: target.linkType,
        url,
      },
      revStack
    );
    for (const op of subSeg.commentOps) {
      cur.commentOps.push({ ...op, relPos: linkStart + 1 + op.relPos });
    }
    for (const rop of subSeg.reviewOps) {
      cur.reviewOps.push({
        ...rop,
        endRel: linkStart + 1 + rop.endRel,
        startRel: linkStart + 1 + rop.startRel,
      });
    }
  };

  let stripSpaceAfterFootnoteRef = false;

  const decodeTextBox = async (
    txbx: XmlElement,
    revStack: readonly ActiveRevision[],
    inHyperlink: boolean
  ) => {
    let firstP = true;
    for (const node of xmlChildElements(txbx)) {
      if (isWordElement(node, 'p')) {
        if (!firstP) pushInline({ text: '\n' }, revStack);
        firstP = false;
        await walkChildren(node, revStack, inHyperlink);
      } else if (isWordElement(node)) {
        emitUnsupported(
          'dropped',
          'textbox',
          `DOCX text box element <w:${node.local}> could not be imported.`
        );
      }
    }
  };

  const activeMoveFrom = new Map<string, string>();
  const activeMoveTo = new Map<string, string>();

  const walkChildren = async (
    parent: XmlElement,
    revStack: readonly ActiveRevision[],
    inHyperlink: boolean
  ): Promise<void> => {
    let fieldState: 'instr' | 'none' | 'result' = 'none';
    let fieldInstr = '';
    let fieldResultText = '';

    for (const child of xmlChildElements(parent)) {
      if (child.uri === MC_NS && child.local === 'AlternateContent') {
        const picked =
          xmlChildElements(child).find(
            (c) => c.uri === MC_NS && c.local === 'Choice'
          ) ??
          xmlChildElements(child).find(
            (c) => c.uri === MC_NS && c.local === 'Fallback'
          );
        if (picked) await walkChildren(picked, revStack, inHyperlink);
        continue;
      }
      if (isMathNamespace(child.uri)) {
        const latex = ommlElementToTex(child, () => {}).tex;
        if (child.local === 'oMathPara') {
          const eqType = hasTypeOrPlugin(target, 'equation');
          if (eqType) {
            if (cur.inlines.length > 0) flushCur();
            results.push({
              block: { children: [{ text: '' }], latex, type: eqType },
              commentOps: [],
              isQuote: false,
              reviewOps: [],
            });
          } else pushInline({ text: latex }, revStack);
        } else {
          const inlEq = hasTypeOrPlugin(
            target,
            'inlineEquation',
            'inline_equation'
          );
          pushInline(
            inlEq
              ? { children: [{ text: '' }], latex, type: inlEq }
              : { text: latex },
            revStack
          );
        }
        continue;
      }
      if (!isWordElement(child) || child.local === 'pPr') continue;

      if (child.local === 'bookmarkStart') {
        const name = wordAttr(child, 'name');
        if (name && isValidUserBookmarkSlug(name) && !bookmarkSlug) {
          bookmarkSlug = name;
        }
        continue;
      }
      if (
        child.local === 'commentRangeStart' ||
        child.local === 'commentRangeEnd'
      ) {
        const id = wordAttr(child, 'id');
        if (id) {
          cur.commentOps.push({
            id,
            kind: child.local === 'commentRangeStart' ? 'start' : 'end',
            relPos: cur.relCursor,
          });
        }
        continue;
      }

      if (
        child.local === 'moveFromRangeStart' ||
        child.local === 'moveToRangeStart'
      ) {
        const rid = wordAttr(child, 'id');
        const rname = wordAttr(child, 'name');
        if (rid && rname) {
          (child.local === 'moveFromRangeStart'
            ? activeMoveFrom
            : activeMoveTo
          ).set(rid, rname);
        }
        continue;
      }
      if (
        child.local === 'moveFromRangeEnd' ||
        child.local === 'moveToRangeEnd'
      ) {
        const rid = wordAttr(child, 'id');
        if (rid) {
          (child.local === 'moveFromRangeEnd'
            ? activeMoveFrom
            : activeMoveTo
          ).delete(rid);
        }
        continue;
      }

      const revKind = readRevisionWrapperKind(child);
      const revM = revKind ? revisionMode(revKind) : undefined;
      if (revM) {
        const isMove = child.local === 'moveFrom' || child.local === 'moveTo';
        const moveName =
          child.local === 'moveFrom'
            ? [...activeMoveFrom.values()].at(-1)
            : child.local === 'moveTo'
              ? [...activeMoveTo.values()].at(-1)
              : undefined;
        await walkChildren(
          child,
          [
            ...revStack,
            {
              author: wordAttr(child, 'author') ?? 'Unknown',
              createdAt: readWordRevisionDate(child),
              id: moveName
                ? `docx-move-${moveName}`
                : (wordAttr(child, 'id') ?? ''),
              mode: revM,
              ...(isMove
                ? { move: moveName ?? wordAttr(child, 'id') ?? 'move' }
                : {}),
            },
          ],
          inHyperlink
        );
        continue;
      }
      if (
        child.local === 'sdt' ||
        child.local === 'smartTag' ||
        child.local === 'customXml'
      ) {
        await walkChildren(
          child.local === 'sdt'
            ? (wordChild(child, 'sdtContent') ?? child)
            : child,
          revStack,
          inHyperlink
        );
        continue;
      }
      if (child.local === 'fldSimple') {
        const instr = wordAttr(child, 'instr') ?? '';
        if (TOC_FIELD_RE.test(instr)) {
          emitTocBlock(xmlTextContent(child).trim());
          continue;
        }
        const hMatch = HYPERLINK_FIELD_RE.exec(instr);
        if (hMatch && target.linkType) {
          const safe = decideUrl('navigation', hMatch[1] ?? hMatch[2] ?? '');
          if (safe.ok) {
            await wrapLink(child, safe.url, revStack);
            continue;
          }
        }
        const customField = tryCustomDocxDecode(target, 'wordField', {
          instruction: instr.trim(),
          kind: 'wordField',
          text: xmlTextContent(child),
        });
        if (customField) {
          for (const n of customField) pushInline(n, revStack);
          continue;
        }
        const fieldType = hasTypeOrPlugin(target, 'field');
        if (fieldType && isAllowedDynamicWordFieldInstruction(instr)) {
          pushInline(
            {
              children: [{ text: '' }],
              instruction: instr.trim(),
              type: fieldType,
              value: xmlTextContent(child),
            },
            revStack
          );
        } else {
          if (instr.trim()) {
            emitUnsupported(
              'unwrapped',
              'field',
              `Unsupported DOCX field "${instr.trim()}" was unwrapped to plain text.`
            );
          }
          await walkChildren(child, revStack, inHyperlink);
        }
        continue;
      }
      if (child.local === 'hyperlink') {
        const dest = hyperlinkDestination(child, linksByRelId);
        const safe = dest
          ? decideUrl('navigation', dest)
          : { ok: false as const };
        if (safe.ok && target.linkType) {
          await wrapLink(child, safe.url, revStack);
        } else {
          if (safe.ok && !target.linkType) {
            emitUnsupported(
              'unwrapped',
              'link',
              'DOCX hyperlink was unwrapped because LinkPlugin is not installed.'
            );
          } else if (dest && !safe.ok) {
            emitUnsupported(
              'unwrapped',
              'link',
              'Unsafe hyperlink destination was removed.',
              'lossless'
            );
          } else if (!dest) {
            emitUnsupported(
              'unwrapped',
              'link',
              'Unresolved DOCX hyperlink destination was unwrapped.'
            );
          }
          await walkChildren(child, revStack, false);
        }
        continue;
      }
      if (child.local !== 'r') continue;

      emittedTocAtEnd = false;
      const rPr = wordChild(child, 'rPr');
      const resolved = styles.resolveRun(
        rPr,
        pStyle,
        inHyperlink,
        containerBgHex
      );
      if (resolved.hidden) continue;
      for (const feature of resolved.dropped) {
        diagnostics.push(
          docxPropertyDropped({
            count: 1,
            feature,
            message: `DOCX ${feature} formatting was omitted.`,
            part: partName,
          })
        );
      }
      const rPrChange = wordChild(rPr, 'rPrChange');
      const prevMarks = rPrChange
        ? styles.resolveRun(
            wordChild(rPrChange, 'rPr'),
            pStyle,
            inHyperlink,
            containerBgHex
          ).marks
        : undefined;

      const decodeRunChild = async (rc: XmlElement): Promise<void> => {
        if (rc.uri === MC_NS && rc.local === 'AlternateContent') {
          const kids = xmlChildElements(rc);
          const picked =
            kids.find((c) => c.uri === MC_NS && c.local === 'Choice') ??
            kids.find((c) => c.uri === MC_NS && c.local === 'Fallback');
          if (picked) {
            for (const sub of xmlChildElements(picked)) {
              await decodeRunChild(sub);
            }
          }
          return;
        }
        if (!isWordElement(rc) || rc.local === 'rPr') return;
        if (rc.local === 'fldChar') {
          const fType = wordAttr(rc, 'fldCharType');
          if (fType === 'begin') {
            fieldState = 'instr';
            fieldInstr = '';
            fieldResultText = '';
          } else if (fType === 'separate') {
            fieldState = 'result';
          } else if (fType === 'end') {
            if (TOC_FIELD_RE.test(fieldInstr)) {
              emitTocBlock(fieldResultText.trim());
            } else if (fieldResultText) {
              const customField = tryCustomDocxDecode(target, 'wordField', {
                instruction: fieldInstr.trim(),
                kind: 'wordField',
                text: fieldResultText,
              });
              if (customField) {
                for (const n of customField) pushInline(n, revStack);
              } else {
                const fieldType = hasTypeOrPlugin(target, 'field');
                pushInline(
                  fieldType && isAllowedDynamicWordFieldInstruction(fieldInstr)
                    ? {
                        children: [{ text: '' }],
                        instruction: fieldInstr.trim(),
                        type: fieldType,
                        value: fieldResultText,
                      }
                    : applyMarksToText(fieldResultText, resolved.marks, target),
                  revStack
                );
              }
            }
            fieldState = 'none';
            fieldInstr = '';
            fieldResultText = '';
          }
          return;
        }
        if (rc.local === 'instrText' || rc.local === 'delInstrText') {
          if (fieldState === 'instr') fieldInstr += xmlTextContent(rc);
          return;
        }
        if (fieldState === 'instr') return;
        if (rc.local === 'footnoteRef') {
          stripSpaceAfterFootnoteRef = true;
          return;
        }

        if (rc.local === 't' || rc.local === 'delText') {
          let txt = xmlTextContent(rc);
          if (stripSpaceAfterFootnoteRef && txt.length > 0) {
            stripSpaceAfterFootnoteRef = false;
            if (txt.startsWith(' ')) txt = txt.slice(1);
          }
          if (fieldState === 'result') {
            fieldResultText += txt;
          } else if (txt.length > 0) {
            const startRel = cur.relCursor;
            pushInline(applyMarksToText(txt, resolved.marks, target), revStack);
            if (
              rPrChange &&
              prevMarks &&
              target.hasReview &&
              !revStack.some((r) => r.mode === 'delete')
            ) {
              cur.reviewOps.push({
                author: wordAttr(rPrChange, 'author') ?? 'Unknown',
                createdAt: readWordRevisionDate(rPrChange),
                endRel: cur.relCursor,
                id: wordAttr(rPrChange, 'id') ?? '',
                kind: 'format',
                previous: prevMarks,
                startRel,
              });
            }
          }
        } else if (rc.local === 'tab') {
          stripSpaceAfterFootnoteRef = false;
          pushInline(applyMarksToText('\t', resolved.marks, target), revStack);
        } else if (rc.local === 'br' || rc.local === 'cr') {
          stripSpaceAfterFootnoteRef = false;
          const brType = wordAttr(rc, 'type');
          const isPageBreak = Boolean(
            brType && PAGE_BREAK_TYPE_RE.test(brType)
          );
          const pbType = isPageBreak
            ? hasTypeOrPlugin(target, 'pageBreak', 'page_break')
            : null;
          if (pbType) {
            if (cur.inlines.length > 0) flushCur();
            results.push({
              block: { children: [{ text: '' }], type: pbType },
              commentOps: [],
              isQuote: false,
              reviewOps: [],
            });
          } else if (isPageBreak) {
            if (hasPropOrPlugin(target, 'pageBreakAfter', 'pageFlow')) {
              if (cur.inlines.length > 0) {
                pageBreakAfterCur = true;
                flushCur();
              } else {
                pendingPageBreakBefore = true;
              }
            } else {
              emitUnsupported(
                'dropped',
                'page-break',
                'DOCX page break was dropped because PageBreakPlugin or PageFlowPlugin is not installed.'
              );
            }
          } else {
            pushInline(
              applyMarksToText('\n', resolved.marks, target),
              revStack
            );
          }
        } else if (rc.local === 'commentReference') {
          const id = wordAttr(rc, 'id');
          if (id) {
            cur.commentOps.push({ id, kind: 'ref', relPos: cur.relCursor });
          }
        } else if (rc.local === 'endnoteReference') {
          stripSpaceAfterFootnoteRef = false;
          emitUnsupported(
            'dropped',
            'endnote',
            'DOCX endnote reference is not supported.'
          );
        } else if (rc.local === 'footnoteReference') {
          stripSpaceAfterFootnoteRef = false;
          const fid = wordAttr(rc, 'id');
          if (fid) {
            footnoteRefs.add(fid);
            const fnType = hasTypeOrPlugin(
              target,
              'footnoteReference',
              'footnote_reference'
            );
            if (fnType) {
              pushInline(
                { children: [{ text: '' }], ref: fid, type: fnType },
                revStack
              );
            } else {
              emitUnsupported(
                'dropped',
                'footnote',
                'DOCX footnote reference was dropped because FootnotePlugin is not installed.'
              );
            }
          }
        } else if (rc.local === 'drawing') {
          stripSpaceAfterFootnoteRef = false;
          const txbx = xmlElements(rc).find((e) =>
            isWordElement(e, 'txbxContent')
          );
          if (txbx) {
            await decodeTextBox(txbx, revStack, inHyperlink);
            return;
          }
          const { alt, heightPx, relId, widthPx } = readDrawingInfo(rc);
          const url = relId ? resolveImageDataUrl(relId, ctx) : null;
          const imgType = hasTypeOrPlugin(target, 'img', 'image');
          if (url && imgType) {
            const imgSpec = target.schema.nodes.get(imgType);
            const heightProps = target.schema.properties.get('height') ?? [];
            const allowsHeight =
              Boolean(imgSpec?.properties?.height) ||
              heightProps.some(
                (prop) => !prop.targets || prop.targets.includes(imgType)
              );
            const imgNode = defined({
              alt,
              children: [{ text: '' }],
              ...(allowsHeight
                ? { height: heightPx }
                : { naturalHeight: heightPx, naturalWidth: widthPx }),
              type: imgType,
              url,
              width: widthPx,
            }) as ElementNode;
            if (target.schema.nodes.get(imgType)?.inline) {
              pushInline(imgNode, revStack);
            } else {
              if (cur.inlines.length > 0) flushCur();
              results.push({
                block: imgNode,
                commentOps: [],
                isQuote: false,
                reviewOps: [],
              });
            }
          } else {
            if (url && !imgType) {
              diagnostics.push(
                docxResourceOmitted({
                  feature: 'image',
                  impact: 'lossy',
                  message:
                    'DOCX image was omitted because ImagePlugin is not installed.',
                  part: partName,
                })
              );
            }
            if (alt) pushInline({ text: alt }, revStack);
          }
        } else if (rc.local === 'pict' || rc.local === 'object') {
          stripSpaceAfterFootnoteRef = false;
          const txbx = xmlElements(rc).find((e) =>
            isWordElement(e, 'txbxContent')
          );
          if (txbx) {
            await decodeTextBox(txbx, revStack, inHyperlink);
          } else {
            const imgData = xmlElements(rc).find(
              (e) => e.local === 'imagedata'
            );
            const relId =
              imgData &&
              (xmlGetAttribute(imgData, 'id', RELATIONSHIPS_NAMESPACE) ??
                xmlGetAttribute(imgData, 'relid') ??
                xmlGetAttribute(imgData, 'id'));
            const url = relId ? resolveImageDataUrl(relId, ctx) : null;
            const imgType = hasTypeOrPlugin(target, 'img', 'image');
            if (url && imgType) {
              const imgNode = defined({
                children: [{ text: '' }],
                type: imgType,
                url,
              }) as ElementNode;
              if (target.schema.nodes.get(imgType)?.inline) {
                pushInline(imgNode, revStack);
              } else {
                if (cur.inlines.length > 0) flushCur();
                results.push({
                  block: imgNode,
                  commentOps: [],
                  isQuote: false,
                  reviewOps: [],
                });
              }
            } else if (url && !imgType) {
              diagnostics.push(
                docxResourceOmitted({
                  feature: 'image',
                  impact: 'lossy',
                  message:
                    'DOCX image was omitted because ImagePlugin is not installed.',
                  part: partName,
                })
              );
            }
          }
        }
      };

      for (const rc of xmlChildElements(child)) {
        await decodeRunChild(rc);
      }
    }
  };

  await walkChildren(p, [], false);

  const breakIdSharedInline = Boolean(
    pBreakRev?.id &&
    (cur.reviewOps.some((r) => r.id === pBreakRev.id) ||
      results.some((r) => r.reviewOps.some((op) => op.id === pBreakRev.id)))
  );
  const hasTrailingContent =
    cur.inlines.length > 0 ||
    cur.commentOps.length > 0 ||
    cur.reviewOps.length > 0 ||
    results.length === 0;
  if (hasTrailingContent) {
    flushCur(hadSplitForToc ? undefined : pBreakRev, breakIdSharedInline);
    if (hadSplitForToc && pBreakRev && !breakIdSharedInline) {
      reportLostParagraphBreak(pBreakRev, ctx);
    }
  } else if (pBreakRev) {
    const last = results.at(-1);
    const isNonTextBlock =
      last &&
      (last.block.type === 'img' ||
        last.block.type === 'image' ||
        last.block.type === 'equation' ||
        last.block.type === 'pageBreak' ||
        last.block.type === 'page_break' ||
        last.block.type === 'horizontalRule' ||
        last.block.type === 'hr' ||
        last.block.type === 'toc');
    if (emittedTocAtEnd || isNonTextBlock) {
      if (!breakIdSharedInline) reportLostParagraphBreak(pBreakRev, ctx);
    } else if (last) {
      last.paragraphBreak = pBreakRev;
      if (breakIdSharedInline) last.paragraphBreakSharedInline = true;
    }
  }
  return results;
};
