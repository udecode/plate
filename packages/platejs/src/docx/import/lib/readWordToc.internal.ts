import type { DocxListItem } from '../../internal/numbering';
import { isValidCaptionCategory } from '../../internal/wordFields';
import {
  isWordElement,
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
  handleBookmarkElement,
  type ReadWordStoryContext,
  recordConsumedElement,
  type WordBlockNode,
} from './readWordDocument';

type TocFieldFrame = { inResult: boolean; instr: string };

const UNCAPTURABLE_TOC = new Set(
  'commentRangeEnd commentRangeStart commentReference del drawing endnoteReference footnoteReference ins moveFrom moveTo object pPrChange pict rPrChange sdt sectPrChange tbl tblGridChange tblPrChange tcPrChange trPrChange'.split(
    ' '
  )
);

const parseTocInstr = (
  raw: string
): Readonly<{ captionCategory?: string }> | null => {
  const t = raw.trim();
  if (!/^TOC(?:\s|$)/i.test(t) || /(?:^|\s)\\[af](?:\s|"|$)/i.test(t)) {
    return null;
  }
  const cs = t.match(/(?:^|\s)\\c(?:\s|"|$)/gi);
  if (!cs) return {};
  if (cs.length > 1) return null;
  const m =
    /(?:^|\s)\\c(?:\s+"([^"]+)"|\s+([^\s\\"]+)|"([^"]+)")(?=\s|$)/i.exec(t);
  const cat = (m?.[1] ?? m?.[2] ?? m?.[3])?.trim();
  return cat && isValidCaptionCategory(cat) ? { captionCategory: cat } : null;
};

const isTocNested = (raw: string) =>
  /^(?:PAGEREF|HYPERLINK)(?:\s|$)/i.test(raw.trim());

export const parsePlateTocTag = (
  sdt: XmlElement
): Readonly<{ captionCategory?: string }> | null => {
  const tag = wordValue(wordChild(sdt, 'sdtPr'), 'tag');
  if (tag === 'editor:toc') return {};
  if (tag?.startsWith('editor:toc:')) {
    const cat = tag.slice(11).trim();
    if (isValidCaptionCategory(cat)) return { captionCategory: cat };
  }
  return null;
};

const hasUncapturableToc = (el: XmlElement, allowWholeRev = false): boolean =>
  (isWordElement(el) &&
    UNCAPTURABLE_TOC.has(el.local) &&
    !(allowWholeRev && (el.local === 'ins' || el.local === 'del'))) ||
  xmlChildElements(el).some((c) => hasUncapturableToc(c, allowWholeRev));

export const isCleanPlateToc = (sdtContent: XmlElement): boolean => {
  const paras: XmlElement[] = [];
  for (const c of xmlChildElements(sdtContent)) {
    if (isWordElement(c, 'bookmarkStart') || isWordElement(c, 'bookmarkEnd')) {
      continue;
    }
    if (!isWordElement(c, 'p')) return false;
    paras.push(c);
  }
  const revSig = (p: XmlElement) => {
    const rPr = wordChild(wordChild(p, 'pPr'), 'rPr');
    return rPr
      ? xmlChildElements(rPr)
          .filter((e) => isWordElement(e, 'ins') || isWordElement(e, 'del'))
          .map(
            (e) =>
              `${e.local}:${wordAttr(e, 'id') ?? ''}:${wordAttr(e, 'author') ?? ''}`
          )
          .join(',')
      : '';
  };
  const firstSig = paras.length > 0 ? revSig(paras[0]) : '';
  const uniformRev =
    Boolean(firstSig) &&
    paras.every(
      (p) =>
        revSig(p) === firstSig &&
        xmlChildElements(p).every(
          (c) =>
            isWordElement(c, 'pPr') ||
            isWordElement(c, 'bookmarkStart') ||
            isWordElement(c, 'bookmarkEnd') ||
            isWordElement(c, 'ins') ||
            isWordElement(c, 'del')
        )
    );
  for (const p of paras) {
    if (
      hasUncapturableToc(p, uniformRev) ||
      xmlElements(p).some(
        (e) =>
          isWordElement(e, 'fldSimple') ||
          isWordElement(e, 'instrText') ||
          isWordElement(e, 'fldChar')
      )
    ) {
      return false;
    }
  }
  if (
    paras.length === 1 &&
    xmlTextContent(paras[0]).trim() ===
      'Create a heading to display the table of contents.'
  ) {
    return true;
  }
  return paras.every((p) =>
    xmlChildElements(p).every(
      (c) =>
        isWordElement(c, 'pPr') ||
        isWordElement(c, 'bookmarkStart') ||
        isWordElement(c, 'bookmarkEnd') ||
        (isWordElement(c, 'hyperlink') && Boolean(wordAttr(c, 'anchor')))
    )
  );
};

const stepTocNode = (
  node: XmlElement,
  stack: TocFieldFrame[],
  starts: number[],
  outer?: { onEnd: () => void; onParsed: (cat: string | undefined) => void }
): boolean => {
  if (isWordElement(node, 'fldSimple')) {
    if (!isTocNested(wordAttr(node, 'instr') ?? '')) return false;
    if (node.startCodeUnit !== undefined) starts.push(node.startCodeUnit);
    return xmlChildElements(node).every((c) =>
      stepTocNode(c, stack, starts, outer)
    );
  }
  if (isWordElement(node, 'fldChar')) {
    const t = wordAttr(node, 'fldCharType');
    if (t === 'begin') stack.push({ inResult: false, instr: '' });
    else if (t === 'separate') {
      const top = stack.at(-1);
      if (!top) return false;
      if (outer && stack.length === 1) {
        const parsed = parseTocInstr(top.instr);
        if (!parsed) return false;
        outer.onParsed(parsed.captionCategory);
      } else if (!isTocNested(top.instr)) return false;
      top.inResult = true;
    } else if (t === 'end') {
      outer?.onEnd();
      const top = stack.pop();
      if (!top) return false;
      if (outer && stack.length === 0) {
        const parsed = parseTocInstr(top.instr);
        if (!parsed) return false;
        outer.onParsed(parsed.captionCategory);
        return true;
      }
      if (!isTocNested(top.instr)) return false;
    }
    return true;
  }
  if (isWordElement(node, 'instrText')) {
    const top = stack.at(-1);
    if (!top || top.inResult) return false;
    top.instr += xmlTextContent(node);
    if (node.startCodeUnit !== undefined) starts.push(node.startCodeUnit);
    if (outer && stack.length === 1) {
      const tr = top.instr.trimStart();
      if (
        tr &&
        !'TOC'.startsWith(tr.toUpperCase()) &&
        !/^TOC(?:\s|$)/i.test(tr)
      ) {
        return false;
      }
    }
    return true;
  }
  return xmlChildElements(node).every((c) =>
    stepTocNode(c, stack, starts, outer)
  );
};

const slicePara = (p: XmlElement, kids: readonly XmlElement[]): XmlElement => {
  const pPr = wordChild(p, 'pPr');
  return { ...p, children: pPr ? [pPr, ...kids] : [...kids] };
};
const isNonEmpty = (b: WordBlockNode) =>
  b.kind !== 'paragraph' && b.kind !== 'heading' ? true : b.children.length > 0;
const pushNonEmpty = (
  out: WordBlockNode[],
  blocks: readonly WordBlockNode[]
) => {
  for (const b of blocks) if (isNonEmpty(b)) out.push(b);
};

export const emitTocBlock = (
  ctx: ReadWordStoryContext,
  opts: Readonly<{
    captionCategory?: string;
    collectFallback: () => WordBlockNode[];
    consumedElement?: XmlElement;
    consumedStarts?: readonly number[];
    revisions?: () => readonly ActiveWordRevision[];
    skippedBookmarks?: readonly XmlElement[];
  }>
): WordBlockNode => {
  const bindings = new Set<string>(ctx.activeBookmarks.values());
  ctx.blockBindingsStack.push(bindings);
  if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops += 1;
  let fallback: WordBlockNode[] = [];
  try {
    fallback = opts.collectFallback();
  } finally {
    if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops -= 1;
    ctx.blockBindingsStack.pop();
  }
  for (const bm of opts.skippedBookmarks ?? []) handleBookmarkElement(ctx, bm);
  for (const s of opts.consumedStarts ?? []) ctx.consumedInventoryStarts.add(s);
  if (opts.consumedElement) recordConsumedElement(ctx, opts.consumedElement);
  return {
    ...(bindings.size > 0 ? { bindingIds: [...bindings] } : {}),
    ...(opts.captionCategory !== undefined
      ? { captionCategory: opts.captionCategory }
      : {}),
    children: fallback,
    kind: 'toc',
    revisions: opts.revisions ? opts.revisions() : currentRevisions(ctx),
  };
};

type ReadParagraphFn = (
  ctx: ReadWordStoryContext,
  paragraph: XmlElement,
  pPr: XmlElement | undefined,
  listItem: DocxListItem | undefined,
  leadingBookmark?: string
) => WordBlockNode[];

export const tryReadParagraphToc = (
  ctx: ReadWordStoryContext,
  readParagraph: ReadParagraphFn,
  siblings: readonly XmlElement[],
  childIdx: number,
  child: XmlElement,
  pPr: XmlElement | undefined,
  listItem: DocxListItem | undefined,
  leadingBm: string | undefined,
  unclosedAfter: boolean
):
  | Readonly<{ blocks: WordBlockNode[]; endIdx: number; matched: true }>
  | Readonly<{ eofUnclosed?: boolean; matched: false }> => {
  const pKids = xmlChildElements(child).filter((e) => !isWordElement(e, 'pPr'));
  const simples: Array<{ cat?: string; idx: number; starts: number[] }> = [];
  pKids.forEach((el, idx) => {
    if (!isWordElement(el, 'fldSimple')) return;
    const parsed = parseTocInstr(wordAttr(el, 'instr') ?? '');
    if (!parsed || hasUncapturableToc(el)) return;
    const starts: number[] =
      el.startCodeUnit !== undefined ? [el.startCodeUnit] : [];
    const stack: TocFieldFrame[] = [];
    if (
      xmlChildElements(el).every((c) => stepTocNode(c, stack, starts)) &&
      stack.length === 0
    ) {
      simples.push({
        ...(parsed.captionCategory !== undefined
          ? { cat: parsed.captionCategory }
          : {}),
        idx,
        starts,
      });
    }
  });

  if (simples.length > 0) {
    const blocks: WordBlockNode[] = [];
    let cur = 0;
    for (const { cat, idx, starts } of simples) {
      if (idx > cur) {
        pushNonEmpty(
          blocks,
          readParagraph(
            ctx,
            slicePara(child, pKids.slice(cur, idx)),
            pPr,
            cur === 0 ? listItem : undefined,
            cur === 0 ? leadingBm : undefined
          )
        );
      }
      blocks.push(
        emitTocBlock(ctx, {
          ...(cat !== undefined ? { captionCategory: cat } : {}),
          collectFallback: () =>
            readParagraph(
              ctx,
              slicePara(child, xmlChildElements(pKids[idx])),
              pPr,
              undefined
            ).filter(isNonEmpty),
          consumedStarts: starts,
        })
      );
      cur = idx + 1;
    }
    if (cur < pKids.length) {
      pushNonEmpty(
        blocks,
        readParagraph(ctx, slicePara(child, pKids.slice(cur)), pPr, undefined)
      );
    }
    return { blocks, endIdx: childIdx, matched: true };
  }

  if (unclosedAfter) return { matched: false };
  const beginIdx = pKids.findIndex(
    (e) =>
      isWordElement(e, 'r') &&
      xmlChildElements(e).some(
        (c) =>
          isWordElement(c, 'fldChar') && wordAttr(c, 'fldCharType') === 'begin'
      )
  );
  if (beginIdx === -1) return { matched: false };

  const stack: TocFieldFrame[] = [];
  const starts: number[] = [];
  const tocParas: XmlElement[] = [];
  const skippedBm: XmlElement[] = [];
  let sawEnd = false;
  let cat: string | undefined;
  const outer = {
    onEnd: () => {
      sawEnd = true;
    },
    onParsed: (c: string | undefined) => {
      cat = c;
    },
  };

  for (let pi = childIdx; pi < siblings.length; pi += 1) {
    const sib = siblings[pi];
    if (
      isWordElement(sib, 'bookmarkStart') ||
      isWordElement(sib, 'bookmarkEnd')
    ) {
      skippedBm.push(sib);
      continue;
    }
    if (
      !isWordElement(sib, 'p') ||
      wordChild(wordChild(sib, 'pPr'), 'pPrChange')
    ) {
      return { matched: false };
    }
    const kids = xmlChildElements(sib).filter((e) => !isWordElement(e, 'pPr'));
    const resRuns: XmlElement[] = [];
    for (let ri = pi === childIdx ? beginIdx : 0; ri < kids.length; ri += 1) {
      const el = kids[ri];
      if (hasUncapturableToc(el)) return { matched: false };
      const wasInRes = stack.length > 0 && stack[0].inResult;
      if (!stepTocNode(el, stack, starts, outer)) return { matched: false };
      if (stack.length === 0) {
        if (resRuns.length > 0) tocParas.push(slicePara(sib, resRuns));
        const blocks: WordBlockNode[] = [];
        if (beginIdx > 0) {
          pushNonEmpty(
            blocks,
            readParagraph(
              ctx,
              slicePara(child, pKids.slice(0, beginIdx)),
              pPr,
              listItem,
              leadingBm
            )
          );
        }
        blocks.push(
          emitTocBlock(ctx, {
            ...(cat !== undefined ? { captionCategory: cat } : {}),
            collectFallback: () => {
              const fb: WordBlockNode[] = [];
              for (const tp of tocParas) {
                pushNonEmpty(
                  fb,
                  readParagraph(ctx, tp, wordChild(tp, 'pPr'), undefined)
                );
              }
              return fb;
            },
            consumedStarts: starts,
            skippedBookmarks: skippedBm,
          })
        );
        if (ri + 1 < kids.length) {
          pushNonEmpty(
            blocks,
            readParagraph(
              ctx,
              slicePara(sib, kids.slice(ri + 1)),
              wordChild(sib, 'pPr'),
              undefined
            )
          );
        }
        return { blocks, endIdx: pi, matched: true };
      }
      if (wasInRes && stack[0].inResult) resRuns.push(el);
    }
    if (resRuns.length > 0) tocParas.push(slicePara(sib, resRuns));
  }
  return !sawEnd && stack.length > 0
    ? { eofUnclosed: true, matched: false }
    : { matched: false };
};
