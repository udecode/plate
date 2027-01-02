import {
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type Span,
} from '../../../core';
import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import { hasTypeOrPlugin, nodeWidth } from '../../internal/docxCodec';
import {
  coalescePairedBodySpans,
  type DocxRawBodySpan,
} from '../../internal/sourceEnvelope';
import { defined } from '../../internal/units';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  type ActiveRevision,
  createDocxImportImageBudget,
  type DecodedStory,
  type DecodeStoryContext,
  type DocxImportBlobOffload,
  expandWordAtPos,
  isCleanTocSdt,
  makeSpan,
  parseTocSdtTag,
  reportLostParagraphBreak,
  tryCustomDocxDecode,
} from './decodeInline.internal';
import {
  type DecodedBlockItem,
  decodeWordParagraph,
} from './decodeParagraph.internal';
import { decodeWordTable, shiftReviewEvent } from './decodeTable';
import type { RawReviewEvent } from './reviewImport';

export {
  createDocxImportImageBudget,
  type DecodedStory,
  type DecodeStoryContext,
  type DocxImportBlobOffload,
};

const mapAndCoalesceBodySpans = (
  rawSpans: readonly DocxRawBodySpan[],
  rawToFinal: readonly number[],
  finalCount: number
): DocxRawBodySpan[] => {
  const out: DocxRawBodySpan[] = [];
  for (const span of rawSpans) {
    let blockStart: number;
    let blockEnd: number;
    if (span.blockStart < span.blockEnd) {
      let minIdx = Number.POSITIVE_INFINITY;
      let maxEnd = -1;
      for (let i = span.blockStart; i < span.blockEnd; i += 1) {
        const fi = rawToFinal[i];
        if (fi !== undefined) {
          if (fi < minIdx) minIdx = fi;
          if (fi + 1 > maxEnd) maxEnd = fi + 1;
        }
      }
      if (maxEnd === -1) {
        const boundary =
          span.blockStart < rawToFinal.length
            ? rawToFinal[span.blockStart]
            : finalCount;
        blockStart = boundary;
        blockEnd = boundary;
      } else {
        blockStart = minIdx;
        blockEnd = maxEnd;
      }
    } else {
      const boundary =
        span.blockStart < rawToFinal.length
          ? rawToFinal[span.blockStart]
          : finalCount;
      blockStart = boundary;
      blockEnd = boundary;
    }
    const prev = out.at(-1);
    if (
      prev &&
      prev.blockStart < prev.blockEnd &&
      blockStart < blockEnd &&
      blockStart < prev.blockEnd
    ) {
      out[out.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, blockEnd),
        blockStart: Math.min(prev.blockStart, blockStart),
        xmlEnd: Math.max(prev.xmlEnd, span.xmlEnd),
        xmlStart: Math.min(prev.xmlStart, span.xmlStart),
      });
    } else {
      out.push(
        Object.freeze({
          blockEnd,
          blockStart,
          xmlEnd: span.xmlEnd,
          xmlStart: span.xmlStart,
        })
      );
    }
  }
  return out;
};

/** Single-pass OOXML container (`w:body`, header, footer, footnote, comment) -> Plate NodeJSON[] + Span comments + Model B review events. */
export const decodeWordStory = async (
  container: XmlElement,
  ctx: DecodeStoryContext,
  containerBgHex?: string
): Promise<DecodedStory> => {
  const { diagnostics, partName, reviewEvents, rootName, styles, target } = ctx;

  const endpoints = new Map<
    string,
    { end?: number; ref?: number; start?: number }
  >();
  const getEp = (id: string) => {
    let ep = endpoints.get(id);
    if (!ep) {
      ep = {};
      endpoints.set(id, ep);
    }
    return ep;
  };

  const pendingBodyStarts: string[] = [];
  const openBodyComments = new Set<string>();
  let lastBlockContentEnd: number | null = null;
  let hasReportedUninstalledRevision = false;

  const noteRevision = (rev: ActiveRevision) => {
    ctx.revisionCount.count += 1;
    if (!target.hasReview && !hasReportedUninstalledRevision) {
      hasReportedUninstalledRevision = true;
      diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message:
            'DOCX tracked revisions were resolved because review tracking is not enabled.',
          part: partName,
          ...(rev.id ? { sourceId: rev.id } : {}),
        })
      );
    }
  };

  const emitted: Array<
    DecodedBlockItem & {
      endBodyComments: string[];
      startBodyComments: string[];
    }
  > = [];
  const bqType = hasTypeOrPlugin(target, 'blockquote');

  const processElement = async (el: XmlElement): Promise<void> => {
    if (!isWordElement(el)) return;
    if (el.local === 'commentRangeStart') {
      const id = wordAttr(el, 'id');
      if (id) {
        pendingBodyStarts.push(id);
        openBodyComments.add(id);
      }
      return;
    }
    if (el.local === 'commentRangeEnd') {
      const id = wordAttr(el, 'id');
      if (!id) return;
      const pendingIdx = pendingBodyStarts.indexOf(id);
      if (pendingIdx !== -1) {
        pendingBodyStarts.splice(pendingIdx, 1);
        openBodyComments.delete(id);
        return;
      }
      if (openBodyComments.delete(id) && emitted.length > 0) {
        emitted.at(-1)?.endBodyComments.push(id);
      }
      return;
    }
    if (el.local === 'sdt') {
      const sdtContent = wordChild(el, 'sdtContent');
      const tocTag = parseTocSdtTag(el);
      if (tocTag !== null && sdtContent && isCleanTocSdt(sdtContent)) {
        const customToc = tryCustomDocxDecode(target, 'toc', {
          ...(tocTag.captionCategory
            ? { captionCategory: tocTag.captionCategory }
            : {}),
          kind: 'toc',
        });
        if (customToc) {
          for (const customNode of customToc) {
            if (isElementNode(customNode)) {
              emitted.push({
                block: customNode,
                commentOps: [],
                endBodyComments: [],
                isQuote: false,
                reviewOps: [],
                startBodyComments: pendingBodyStarts.splice(0),
              });
            }
          }
          return;
        }
        const tocType = hasTypeOrPlugin(target, 'toc');
        if (tocType) {
          emitted.push({
            block: defined({
              captionCategory: tocTag.captionCategory,
              children: [{ text: '' }],
              type: tocType,
            }),
            commentOps: [],
            endBodyComments: [],
            isQuote: false,
            reviewOps: [],
            startBodyComments: pendingBodyStarts.splice(0),
          });
          return;
        }
        diagnostics.push(
          docxUnsupportedContent({
            action: 'replaced',
            feature: 'toc',
            impact: 'lossy',
            message:
              'DOCX table of contents was replaced because TocPlugin is not installed.',
            part: partName,
          })
        );
      }
      for (const c of xmlChildElements(sdtContent ?? el)) {
        await processElement(c);
      }
      return;
    }
    if (el.local === 'customXml' || el.local === 'smartTag') {
      for (const c of xmlChildElements(el)) {
        await processElement(c);
      }
      return;
    }
    if (el.local === 'p' || el.local === 'tbl') {
      if (el.local === 'p') {
        for (const part of await decodeWordParagraph(
          el,
          bqType !== null,
          ctx,
          noteRevision,
          containerBgHex
        )) {
          emitted.push({
            ...part,
            endBodyComments: [],
            startBodyComments: pendingBodyStarts.splice(0),
          });
        }
      } else {
        const tableRes = await decodeWordTable(el, {
          decodeCellChildren: async (tc, bgHex) => {
            const cellReviewEvents: RawReviewEvent[] = [];
            const cellStory = await decodeWordStory(
              tc,
              { ...ctx, reviewEvents: cellReviewEvents },
              bgHex
            );
            return {
              commentEndpoints: cellStory.commentEndpoints,
              nodes: cellStory.nodes,
              reviewEvents: cellReviewEvents,
            };
          },
          emitLossy: (feature, message) =>
            diagnostics.push(
              docxUnsupportedContent({
                action: 'unwrapped',
                feature,
                impact: 'lossy',
                message,
                part: partName,
              })
            ),
          rootName,
          styles,
          target,
        });
        let attachedMeta = false;
        for (const tn of tableRes.nodes) {
          if (isElementNode(tn)) {
            emitted.push({
              block: tn,
              ...(!attachedMeta
                ? {
                    blockCommentEndpoints: tableRes.commentEndpoints,
                    blockReviewEvents: tableRes.reviewEvents,
                  }
                : {}),
              commentOps: [],
              endBodyComments: [],
              isQuote: false,
              reviewOps: [],
              startBodyComments: pendingBodyStarts.splice(0),
            });
            attachedMeta = true;
          }
        }
      }
    }
  };

  const containerKids = xmlChildElements(container);
  const trackBodySpans = rootName === 'main';
  const hasTrailingSectPr =
    trackBodySpans &&
    containerKids.length > 0 &&
    isWordElement(containerKids.at(-1), 'sectPr');
  const contentSiblings = hasTrailingSectPr
    ? containerKids.slice(0, -1)
    : containerKids;
  const rawSpans: DocxRawBodySpan[] = [];

  for (let xmlIdx = 0; xmlIdx < contentSiblings.length; xmlIdx += 1) {
    const blockStart = emitted.length;
    await processElement(contentSiblings[xmlIdx]);
    if (trackBodySpans) {
      rawSpans.push({
        blockEnd: emitted.length,
        blockStart,
        xmlEnd: xmlIdx + 1,
        xmlStart: xmlIdx,
      });
    }
  }

  const finalBlocks: NodeJSON[] = [];
  const rawToFinal: number[] = [];
  let cursor = 0;

  const commitMeta = (
    item: (typeof emitted)[number],
    blockStartPos: number,
    hasNextSiblingParagraph: boolean
  ) => {
    const contentStart = blockStartPos + 1;
    const contentEnd = blockStartPos + nodeWidth(target.schema, item.block) - 1;
    for (const id of item.startBodyComments) getEp(id).start = contentStart;
    for (const op of item.commentOps) {
      const ep = getEp(op.id);
      const abs = contentStart + op.relPos;
      if (op.kind === 'start') ep.start = abs;
      else if (op.kind === 'end') ep.end = abs;
      else ep.ref = abs;
    }
    for (const id of item.endBodyComments) getEp(id).end = contentEnd;
    if (item.blockCommentEndpoints) {
      for (const [id, ep] of item.blockCommentEndpoints) {
        const dest = getEp(id);
        if (ep.start !== undefined) dest.start = ep.start + blockStartPos;
        if (ep.end !== undefined) dest.end = ep.end + blockStartPos;
        if (ep.ref !== undefined) dest.ref = ep.ref + blockStartPos;
      }
    }
    if (item.blockReviewEvents) {
      for (const ev of item.blockReviewEvents) {
        reviewEvents.push(shiftReviewEvent(ev, blockStartPos));
      }
    }
    lastBlockContentEnd = contentEnd;

    const rootProp = rootName !== 'main' ? { root: rootName } : {};
    for (const rop of item.reviewOps) {
      if (rop.kind === 'insert') {
        reviewEvents.push({
          author: rop.author,
          createdAt: rop.createdAt,
          id: rop.id,
          op: {
            from: contentStart + rop.startRel,
            kind: 'insert',
            ...(rop.move ? { move: rop.move } : {}),
            ...rootProp,
            to: contentStart + rop.endRel,
          },
        });
      } else if (rop.kind === 'delete' && rop.nodes) {
        reviewEvents.push({
          author: rop.author,
          createdAt: rop.createdAt,
          id: rop.id,
          op: {
            at: contentStart + rop.startRel,
            kind: 'delete',
            ...(rop.move ? { move: rop.move } : {}),
            nodes: rop.nodes,
            ...rootProp,
          },
        });
      } else if (rop.kind === 'format' && rop.previous) {
        reviewEvents.push({
          author: rop.author,
          createdAt: rop.createdAt,
          id: rop.id,
          op: {
            from: contentStart + rop.startRel,
            kind: 'format',
            previous: rop.previous,
            ...rootProp,
            to: contentStart + rop.endRel,
          },
        });
      }
    }

    if (item.paragraphBreak) {
      if (hasNextSiblingParagraph && target.hasReview) {
        reviewEvents.push({
          author: item.paragraphBreak.author,
          createdAt: item.paragraphBreak.createdAt,
          id: item.paragraphBreak.id || `pbreak-${blockStartPos}`,
          op: {
            at: blockStartPos,
            kind: 'paragraphBreak',
            mode: item.paragraphBreak.mode,
            ...rootProp,
          },
        });
      } else if (!item.paragraphBreakSharedInline) {
        reportLostParagraphBreak(item.paragraphBreak, ctx);
      }
    }
  };

  const isTextSibling = (block: ElementNode) =>
    !target.schema.nodes.get(block.type)?.void &&
    block.type !== 'table' &&
    block.type !== 'toc';

  for (let i = 0; i < emitted.length; i += 1) {
    const item = emitted[i];
    if (item.isQuote && bqType) {
      const groupStart = i;
      const group: typeof emitted = [item];
      while (i + 1 < emitted.length && emitted[i + 1].isQuote) {
        i += 1;
        group.push(emitted[i]);
      }
      const groupBlocks = group.map((g) => g.block);
      const customBq = tryCustomDocxDecode(
        target,
        'blockquote',
        { children: groupBlocks, kind: 'blockquote' },
        { decodeBlocks: () => groupBlocks }
      )?.find(isElementNode);
      const quoteNode: ElementNode = customBq ?? {
        children: groupBlocks,
        type: bqType,
      };
      let innerPos = cursor + 1;
      for (let gi = 0; gi < group.length; gi += 1) {
        commitMeta(group[gi], innerPos, gi + 1 < group.length);
        innerPos += nodeWidth(target.schema, group[gi].block);
      }
      const finalIdx = finalBlocks.length;
      for (let gi = groupStart; gi <= i; gi += 1) rawToFinal[gi] = finalIdx;
      finalBlocks.push(quoteNode);
      cursor += nodeWidth(target.schema, quoteNode);
    } else {
      const next = emitted[i + 1];
      commitMeta(
        item,
        cursor,
        Boolean(next && !next.isQuote && isTextSibling(next.block))
      );
      rawToFinal[i] = finalBlocks.length;
      finalBlocks.push(item.block);
      cursor += nodeWidth(target.schema, item.block);
    }
  }

  if (lastBlockContentEnd !== null) {
    for (const id of openBodyComments) {
      const ep = getEp(id);
      if (ep.start !== undefined && ep.end === undefined) {
        ep.end = lastBlockContentEnd;
      }
    }
  }

  const commentRanges = new Map<string, Span>();
  for (const [id, ep] of endpoints) {
    if (ep.start !== undefined && ep.end !== undefined && ep.end >= ep.start) {
      commentRanges.set(id, makeSpan(ep.start, ep.end, rootName));
    } else {
      const anchorPos = ep.ref ?? ep.start;
      if (anchorPos !== undefined) {
        const [s, e] = expandWordAtPos(finalBlocks, target, anchorPos);
        commentRanges.set(id, makeSpan(s, e, rootName));
      }
    }
  }

  const bodySpans =
    trackBodySpans && finalBlocks.length > 0
      ? coalescePairedBodySpans(
          contentSiblings,
          mapAndCoalesceBodySpans(rawSpans, rawToFinal, finalBlocks.length)
        )
      : Object.freeze([]);

  return {
    bodySpans,
    commentEndpoints: endpoints,
    commentRanges,
    nodes:
      finalBlocks.length > 0
        ? finalBlocks
        : [{ children: [{ text: '' }], type: target.defaultBlockType }],
  };
};
