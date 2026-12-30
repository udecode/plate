import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  type Point,
  type Span,
  type TextNode,
} from '../../../core';
import {
  docxLossyContent,
  docxPropertyDropped,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import {
  coalesceTextRuns,
  type DocxRunMarks,
  type DocxTarget,
  hasMarkOrPlugin,
  hasPropOrPlugin,
  hasTypeOrPlugin,
  nodeWidth,
} from '../../internal/docxCodec';
import type { DocxListItem, readDocxNumbering } from '../../internal/numbering';
import type {
  DocxContentTypeIndex,
  PartImageRelationship,
} from '../../internal/packageParts';
import { detectRasterType } from '../../internal/source';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic, DocxImportLimits } from '../../internal/types';
import { bytesToBase64, defined, emuToPx } from '../../internal/units';
import { isValidCaptionCategory } from '../../internal/wordFields';
import { readParagraphFlowProps } from '../../internal/wordProperties';
import type {
  ResolvedParagraphStyle,
  WordStyleIndex,
} from '../../internal/wordStyles';
import {
  isWordElement,
  readRevisionWrapperKind,
  revisionMode,
  wordAttr,
  wordChild,
  wordValue,
  xmlChildElements,
  type XmlElement,
  xmlElements,
  xmlGetAttribute,
} from '../../internal/xmlTree';
import type { StoryCommentEndpoint } from './decodeTable';
import { readWordRevisionDate, type RawReviewEvent } from './reviewImport';

export type DocxImportBlobOffload = {
  inlineThresholdBytes: number;
  inlineTotalBytes: number;
  maxInlineTotalBytes: number;
  nonce: string;
  offloadedParts: Map<
    string,
    Readonly<{ bytes: Uint8Array; mimeType: string; placeholder: string }>
  >;
};

export type DocxImportImageBudget = {
  blobOffload?: DocxImportBlobOffload;
  chargedParts: Set<string>;
  dataUrls: Map<string, string>;
  totalBytes: number;
};

export const createDocxImportImageBudget = (
  blobOffload?: DocxImportBlobOffload
): DocxImportImageBudget => ({
  ...(blobOffload ? { blobOffload } : {}),
  chargedParts: new Set(),
  dataUrls: new Map(),
  totalBytes: 0,
});

export type DecodeStoryContext = Readonly<{
  contentTypes: DocxContentTypeIndex | null;
  diagnostics: DocxDiagnostic[];
  entries: ReadonlyMap<string, Uint8Array>;
  footnoteRefs: Set<string>;
  getAuthor?: (
    userId: string
  ) => Readonly<{ initials?: string; name: string }> | null | undefined;
  imageBudget: DocxImportImageBudget;
  imagesByRelId: ReadonlyMap<string, PartImageRelationship>;
  limits: DocxImportLimits;
  linksByRelId: ReadonlyMap<string, string>;
  numbering: ReturnType<typeof readDocxNumbering>;
  partName: string;
  reportedLostBreakRevIds: Set<string>;
  reviewEvents: RawReviewEvent[];
  revisionCount: { count: number };
  rootName: string;
  styles: WordStyleIndex;
  target: DocxTarget;
}>;

export type DecodedStory = Readonly<{
  bodySpans: readonly DocxRawBodySpan[];
  commentEndpoints: ReadonlyMap<string, StoryCommentEndpoint>;
  commentRanges: ReadonlyMap<string, Span>;
  nodes: readonly NodeJSON[];
}>;

export type ActiveRevision = Readonly<{
  author: string;
  createdAt: number;
  id: string;
  mode: 'delete' | 'insert';
  move?: string;
}>;

export type CommentOp = Readonly<{
  id: string;
  kind: 'end' | 'ref' | 'start';
  relPos: number;
}>;

export type RelReviewOp = Readonly<{
  author: string;
  createdAt: number;
  endRel: number;
  id: string;
  kind: 'delete' | 'format' | 'insert';
  move?: string;
  nodes?: readonly NodeJSON[];
  previous?: Readonly<Record<string, Json>>;
  startRel: number;
}>;

export type ParagraphBreakRev = Readonly<{
  author: string;
  createdAt: number;
  id: string;
  mode: 'join' | 'split';
}>;

const makePoint = (pos: number, rootName: string, assoc: -1 | 1 = 1): Point =>
  rootName === 'main' ? { assoc, pos } : { assoc, pos, root: rootName };

export const makeSpan = (
  start: number,
  end: number,
  rootName: string
): Span => ({
  anchor: makePoint(start, rootName, 1),
  focus: makePoint(end, rootName, start === end ? 1 : -1),
});

export const readDrawingInfo = (drawing: XmlElement) => {
  let alt: string | undefined;
  let heightPx: number | undefined;
  let relId: string | undefined;
  let widthPx: number | undefined;
  for (const el of xmlElements(drawing)) {
    if (el.local === 'extent') {
      heightPx = emuToPx(xmlGetAttribute(el, 'cy'));
      widthPx = emuToPx(xmlGetAttribute(el, 'cx'));
    } else if (el.local === 'docPr') {
      alt = xmlGetAttribute(el, 'descr') || alt;
    } else if (el.local === 'blip') {
      relId = xmlGetAttribute(el, 'embed') ?? xmlGetAttribute(el, 'link');
    }
  }
  return { alt, heightPx, relId, widthPx };
};

export const resolveImageDataUrl = (
  relId: string,
  ctx: DecodeStoryContext
): string | null => {
  const omit = (message: string, part = ctx.partName) => {
    ctx.diagnostics.push(
      docxResourceOmitted({ feature: 'image', impact: 'lossy', message, part })
    );
    return null;
  };
  const rel = ctx.imagesByRelId.get(relId);
  if (!rel || rel.external || !rel.targetPart) {
    return omit('External or unresolved DOCX image was omitted.');
  }
  const existing = ctx.imageBudget.dataUrls.get(rel.targetPart);
  if (existing) return existing;
  const bytes = ctx.entries.get(rel.targetPart);
  if (!bytes?.byteLength) return null;
  if (bytes.byteLength > ctx.limits.maxImageBytes) {
    return omit(
      'DOCX image exceeded maxImageBytes and was omitted.',
      rel.targetPart
    );
  }
  if (!ctx.imageBudget.chargedParts.has(rel.targetPart)) {
    if (
      ctx.imageBudget.totalBytes + bytes.byteLength >
      ctx.limits.maxTotalImageBytes
    ) {
      return omit(
        'DOCX images exceeded maxTotalImageBytes and was omitted.',
        rel.targetPart
      );
    }
    ctx.imageBudget.chargedParts.add(rel.targetPart);
    ctx.imageBudget.totalBytes += bytes.byteLength;
  }
  const mimeType = detectRasterType(bytes) ?? 'image/png';
  const offload = ctx.imageBudget.blobOffload;
  if (
    offload &&
    (bytes.byteLength > offload.inlineThresholdBytes ||
      offload.inlineTotalBytes + bytes.byteLength > offload.maxInlineTotalBytes)
  ) {
    const placeholder = `blob-offload://${offload.nonce}/${offload.offloadedParts.size}`;
    offload.offloadedParts.set(rel.targetPart, {
      bytes,
      mimeType,
      placeholder,
    });
    ctx.imageBudget.dataUrls.set(rel.targetPart, placeholder);
    return placeholder;
  }
  if (offload) offload.inlineTotalBytes += bytes.byteLength;
  const dataUrl = `data:${mimeType};base64,${bytesToBase64(bytes)}`;
  ctx.imageBudget.dataUrls.set(rel.targetPart, dataUrl);
  return dataUrl;
};

const BOOL_MARKS = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
  'kbd',
  'highlight',
] as const;

export const applyMarksToText = (
  text: string,
  marks: DocxRunMarks,
  target: DocxTarget
): TextNode => {
  const out: Record<string, Json> = { text };
  for (const k of BOOL_MARKS) {
    if (marks[k] && hasMarkOrPlugin(target, k)) out[k] = true;
  }
  if (marks.color && hasMarkOrPlugin(target, 'color', 'fontColor')) {
    out.color = marks.color;
  }
  if (
    marks.backgroundColor &&
    hasMarkOrPlugin(target, 'backgroundColor', 'fontBackgroundColor')
  ) {
    out.backgroundColor = marks.backgroundColor;
  }
  if (marks.fontFamily && hasMarkOrPlugin(target, 'fontFamily')) {
    out.fontFamily = marks.fontFamily;
  }
  if (marks.fontSizePt !== undefined && hasMarkOrPlugin(target, 'fontSize')) {
    out.fontSize = `${marks.fontSizePt}pt`;
  }
  if (marks.script) {
    if (hasMarkOrPlugin(target, 'script')) out.script = marks.script;
    else if (
      marks.script === 'sub' &&
      hasMarkOrPlugin(target, 'sub', 'subscript')
    ) {
      out.sub = true;
    } else if (
      marks.script === 'sup' &&
      hasMarkOrPlugin(target, 'sup', 'superscript')
    ) {
      out.sup = true;
    }
  }
  return out as TextNode;
};

export const readParagraphBreakRev = (
  pPr: XmlElement | undefined
): ParagraphBreakRev | undefined => {
  const rPr = wordChild(pPr, 'rPr');
  if (!rPr) return undefined;
  for (const child of xmlChildElements(rPr)) {
    const kind = readRevisionWrapperKind(child);
    const mode = kind ? revisionMode(kind) : undefined;
    if (!mode) continue;
    return {
      author: wordAttr(child, 'author') ?? 'Unknown',
      createdAt: readWordRevisionDate(child),
      id: wordAttr(child, 'id') ?? '',
      mode: mode === 'delete' ? 'join' : 'split',
    };
  }
  return undefined;
};

export const readParagraphPropChange = (
  pPr: XmlElement | undefined,
  pStyle: ReturnType<WordStyleIndex['resolveParagraph']>,
  styles: WordStyleIndex,
  rootName: string
): RawReviewEvent | undefined => {
  const pPrChange = wordChild(pPr, 'pPrChange');
  if (!pPrChange) return undefined;
  const prevPPr = wordChild(pPrChange, 'pPr');
  const prevStyle = styles.resolveParagraph(prevPPr, false);
  const previous: Record<string, Json> = {};
  if (prevStyle.align !== pStyle.align) {
    previous.textAlign = prevStyle.align ?? null;
  }
  if (prevStyle.headingLevel !== pStyle.headingLevel) {
    previous.style =
      prevStyle.headingLevel !== undefined
        ? `Heading${prevStyle.headingLevel}`
        : 'Normal';
  }
  if (Object.keys(previous).length === 0) return undefined;
  return {
    author: wordAttr(pPrChange, 'author') ?? 'Unknown',
    createdAt: readWordRevisionDate(pPrChange),
    id: wordAttr(pPrChange, 'id') ?? '',
    op: {
      at: 0,
      kind: 'blockProps',
      previous,
      ...(rootName !== 'main' ? { root: rootName } : {}),
    },
  };
};

export const reportLostParagraphBreak = (
  rev: ParagraphBreakRev,
  ctx: DecodeStoryContext
) => {
  const key = rev.id || `${rev.mode}:${rev.author}:${rev.createdAt}`;
  if (ctx.reportedLostBreakRevIds.has(key)) return;
  ctx.reportedLostBreakRevIds.add(key);
  ctx.diagnostics.push(
    docxLossyContent({
      feature: 'tracked-revision',
      message: `DOCX paragraph-break tracked revision (${rev.mode}) could not be attached to a following sibling paragraph.`,
      part: ctx.partName,
      ...(rev.id ? { sourceId: rev.id } : {}),
    })
  );
};

export const expandWordAtPos = (
  nodes: readonly NodeJSON[],
  target: DocxTarget,
  refPos: number
): readonly [number, number] => {
  let cursor = 0;
  const search = (
    list: readonly NodeJSON[]
  ): readonly [number, number] | null => {
    for (const node of list) {
      const end = cursor + nodeWidth(target.schema, node);
      if (isTextNode(node)) {
        if (refPos >= cursor && refPos <= end && node.text.length > 0) {
          const rel = Math.max(0, Math.min(refPos - cursor, node.text.length));
          let s = rel;
          let e = rel;
          while (s > 0 && /\S/.test(node.text[s - 1])) s -= 1;
          while (e < node.text.length && /\S/.test(node.text[e])) e += 1;
          return e > s ? [cursor + s, cursor + e] : [cursor, end];
        }
      } else if (isElementNode(node) && refPos >= cursor && refPos <= end) {
        cursor += 1;
        const found = search(node.children);
        cursor = end;
        if (found) return found;
        continue;
      }
      cursor = end;
    }
    return null;
  };
  return search(nodes) ?? [refPos, refPos];
};

export const buildParagraphBlock = (
  inlines: NodeJSON[],
  pStyle: ResolvedParagraphStyle,
  pPr: XmlElement | undefined,
  listItem: DocxListItem | undefined,
  bookmarkSlug: string | undefined,
  target: DocxTarget,
  diagCtx?: Pick<DecodeStoryContext, 'diagnostics' | 'partName'>
): ElementNode => {
  const cleaned = coalesceTextRuns(inlines);
  const children: NodeJSON[] = cleaned.length > 0 ? cleaned : [{ text: '' }];
  let type = target.defaultBlockType;
  const props: Record<string, unknown> = {};
  const setIf = (key: string, val: unknown, plugin?: string) => {
    if (val !== undefined && hasPropOrPlugin(target, key, plugin)) {
      props[key] = val;
    }
  };

  if (pStyle.isCodeBlock) {
    const codeType = hasTypeOrPlugin(target, 'codeBlock', 'code_block', 'code');
    if (codeType) {
      type = codeType;
    } else if (diagCtx) {
      diagCtx.diagnostics.push(
        docxUnsupportedContent({
          action: 'replaced',
          feature: 'code-block',
          impact: 'lossy',
          message:
            'DOCX code block was downgraded to a paragraph because CodeBlockPlugin is not installed.',
          part: diagCtx.partName,
        })
      );
    }
  } else if (pStyle.headingLevel !== undefined && !listItem) {
    const hType = hasTypeOrPlugin(target, `h${pStyle.headingLevel}`, 'heading');
    if (hType === 'heading') {
      type = 'heading';
      props.level = pStyle.headingLevel;
    } else if (hType) {
      type = hType;
    } else if (diagCtx) {
      diagCtx.diagnostics.push(
        docxUnsupportedContent({
          action: 'replaced',
          feature: 'heading',
          impact: 'lossy',
          message:
            'DOCX heading was downgraded to a paragraph because HeadingPlugin is not installed.',
          part: diagCtx.partName,
        })
      );
    }
  }

  setIf('textAlign', pStyle.align);
  if (pStyle.lineHeight !== undefined) {
    if (hasPropOrPlugin(target, 'lineHeight')) {
      props.lineHeight = pStyle.lineHeight;
    } else if (diagCtx) {
      diagCtx.diagnostics.push(
        docxPropertyDropped({
          count: 1,
          feature: 'line-height',
          message:
            'DOCX line height was omitted because LineHeightPlugin is not installed.',
          part: diagCtx.partName,
        })
      );
    }
  }
  setIf('spaceBefore', pStyle.spaceBeforePx, 'lineHeight');
  setIf('spaceAfter', pStyle.spaceAfterPx, 'lineHeight');
  setIf('bookmark', bookmarkSlug);

  const flow = readParagraphFlowProps(pPr);
  setIf('keepWithNext', flow.keepNext ? true : undefined, 'pageFlow');
  setIf('keepLinesTogether', flow.keepLines ? true : undefined, 'pageFlow');
  setIf('pageBreakBefore', flow.pageBreakBefore ? true : undefined, 'pageFlow');
  setIf(
    'widowControl',
    flow.widowControl === false ? false : undefined,
    'pageFlow'
  );
  if ('tabStops' in flow && flow.tabStops?.length) {
    if (hasPropOrPlugin(target, 'tabStops', 'indent')) {
      props.tabStops = flow.tabStops;
    } else if (diagCtx) {
      diagCtx.diagnostics.push(
        docxPropertyDropped({
          count: 1,
          feature: 'tab-stops',
          message:
            'DOCX tab stops were omitted because IndentPlugin is not installed.',
          part: diagCtx.partName,
        })
      );
    }
  }

  if (listItem && hasPropOrPlugin(target, 'listType', 'list')) {
    Object.assign(
      props,
      defined({
        checked: listItem.checked,
        indent: listItem.indent,
        listId: listItem.listId,
        listLevels: listItem.listLevels,
        listRestart: listItem.listRestart,
        listStyle: listItem.listStyle,
        listType: listItem.listType,
      })
    );
  } else {
    if (pStyle.indentPx !== undefined && pStyle.indentPx > 0) {
      if (hasPropOrPlugin(target, 'indent')) {
        const steps = Math.round(pStyle.indentPx / 24);
        if (steps >= 1 && Math.abs(pStyle.indentPx / 24 - steps) <= 0.02) {
          props.indent = steps;
        } else if (hasPropOrPlugin(target, 'indentStart', 'indent')) {
          props.indentStart = pStyle.indentPx;
        } else {
          props.indent = Math.max(1, steps);
        }
      } else if (diagCtx) {
        diagCtx.diagnostics.push(
          docxPropertyDropped({
            count: 1,
            feature: 'indent',
            message:
              'DOCX indentation was omitted because IndentPlugin is not installed.',
            part: diagCtx.partName,
          })
        );
      }
    }
    setIf(
      'indentEnd',
      pStyle.indentEndPx && pStyle.indentEndPx > 0
        ? pStyle.indentEndPx
        : undefined,
      'indent'
    );
    setIf(
      'firstLineIndent',
      pStyle.firstLineIndentPx ? pStyle.firstLineIndentPx : undefined,
      'indent'
    );
  }
  return defined({ ...props, children, type });
};

const UNCAPTURABLE_TOC_TAGS = new Set([
  'commentRangeEnd',
  'commentRangeStart',
  'commentReference',
  'del',
  'drawing',
  'endnoteReference',
  'footnoteReference',
  'ins',
  'moveFrom',
  'moveTo',
  'object',
  'pPrChange',
  'pict',
  'rPrChange',
  'sdt',
  'sectPrChange',
  'tbl',
  'tblGridChange',
  'tblPrChange',
  'tcPrChange',
  'trPrChange',
]);

export const parseTocSdtTag = (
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
    UNCAPTURABLE_TOC_TAGS.has(el.local) &&
    !(allowWholeRev && (el.local === 'ins' || el.local === 'del'))) ||
  xmlChildElements(el).some((c) => hasUncapturableToc(c, allowWholeRev));

export const isCleanTocSdt = (sdtContent: XmlElement): boolean => {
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
    if (hasUncapturableToc(p, uniformRev)) return false;
  }
  return true;
};

export const tryCustomDocxDecode = (
  target: DocxTarget,
  kind: string,
  irNode: Readonly<Record<string, unknown>>,
  helpers?: Readonly<{
    decodeBlocks?: () => readonly NodeJSON[];
    decodeInlines?: (inlines?: readonly unknown[]) => readonly NodeJSON[];
  }>
): readonly NodeJSON[] | null => {
  if (target.docxRules.size === 0) return null;
  for (const entries of target.docxRules.values()) {
    for (const entry of entries) {
      if (entry.isMark || typeof entry.rule.decode !== 'function') continue;
      const ruleNode = entry.rule.node;
      if (
        ruleNode !== kind &&
        !(
          ruleNode === undefined &&
          (entry.key === kind || kind === 'paragraph')
        )
      ) {
        continue;
      }
      const fn = entry.rule.decode as (ctx: {
        decodeBlocks: () => readonly NodeJSON[];
        decodeInlines: (inlines?: readonly unknown[]) => readonly NodeJSON[];
        node: Readonly<Record<string, unknown>>;
      }) => unknown;
      const res = fn({
        decodeBlocks: helpers?.decodeBlocks ?? (() => []),
        decodeInlines: helpers?.decodeInlines ?? (() => []),
        node: irNode,
      });
      if (res === undefined || res === null) continue;
      const arr = Array.isArray(res) ? res : [res];
      if (arr.length > 0) return arr as readonly NodeJSON[];
    }
  }
  return null;
};
