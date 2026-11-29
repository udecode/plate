import type {
  DocxImportBlock,
  DocxImportBlockProps,
  DocxImportInline,
  DocxImportListInfo,
  DocxImportTableCell,
  DocxImportTableRow,
  DocxRunMarks,
} from '../../../lib/plugin';
import {
  docxLossyContent,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { DocxListItem } from '../../internal/readDocxNumbering';
import type { DocxDiagnostic, DocxImportLimits } from '../../internal/types';
import { ommlElementToTex } from '../../internal/wordMath';
import {
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  isWordElement,
  readWordColor,
  readWordShading,
  wordAttr,
  wordChild,
  type ResolvedParagraphStyle,
  type WordDroppedFeature,
  type WordStyleIndex,
} from './wordStyles';

const MATH_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const STRICT_MATH_NS = 'http://purl.oclc.org/ooxml/officeDocument/math';
const REL_NS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT_REL_NS = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const VML_NS = 'urn:schemas-microsoft-com:vml';
const WORD2010_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
const DRAWING_NS_SET = new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/main',
  'http://purl.oclc.org/ooxml/drawingml/main',
]);
const SHAPE_NS =
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const FILLS = new Set(['blipFill', 'gradFill', 'pattFill', 'solidFill']);

const isMathEl = (el: XmlElement, local?: string) =>
  (el.uri === MATH_NS || el.uri === STRICT_MATH_NS) &&
  (local === undefined || el.local === local);

const relIdAttr = (el: XmlElement): string | undefined =>
  xmlGetAttribute(el, 'id', REL_NS) ??
  xmlGetAttribute(el, 'id', STRICT_REL_NS) ??
  xmlGetAttribute(el, 'id');

export type DocxRevisionMode = 'delete' | 'insert';

export type ActiveWordRevision = Readonly<{
  id: string;
  mode: DocxRevisionMode;
}>;

export type CollectedWordRevision = Readonly<{
  authorId: string;
  createdAt: number;
  id: string;
  kind: 'del' | 'ins' | 'moveFrom' | 'moveTo' | 'pPrChange' | 'rPrChange';
}>;

/** Inline node in the internal Word story tree, carrying revision & comment markers. */
export type WordInlineNode =
  | Readonly<{
      kind: 'text';
      marks: DocxRunMarks;
      revisions: readonly ActiveWordRevision[];
      text: string;
    }>
  | Readonly<{
      children: readonly WordInlineNode[];
      kind: 'link';
      revisions: readonly ActiveWordRevision[];
      url: string;
    }>
  | Readonly<{
      kind: 'inlineEquation';
      latex: string;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      kind: 'footnoteReference';
      ref: string;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      checked: boolean;
      kind: 'checkbox';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      id: string;
      kind: 'commentStart';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      id: string;
      kind: 'commentEnd';
      revisions: readonly ActiveWordRevision[];
    }>;

export type WordTableCell = Readonly<{
  children: readonly WordBlockNode[];
  colSpan?: number;
  header?: boolean;
  rowSpan?: number;
}>;

export type WordTableRow = Readonly<{
  cells: readonly WordTableCell[];
  header?: boolean;
}>;

/** Block node in the internal Word story tree, carrying revision & binding metadata. */
export type WordBlockNode =
  | Readonly<{
      bindingIds?: readonly string[];
      children: readonly WordInlineNode[];
      kind: 'paragraph';
      props?: DocxImportBlockProps;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      children: readonly WordInlineNode[];
      kind: 'heading';
      level: 1 | 2 | 3 | 4 | 5 | 6;
      props?: DocxImportBlockProps;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      children: readonly WordBlockNode[];
      kind: 'blockquote';
      props?: DocxImportBlockProps;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      kind: 'horizontalRule';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      kind: 'table';
      revisions: readonly ActiveWordRevision[];
      rows: readonly WordTableRow[];
    }>
  | Readonly<{
      bindingIds?: readonly string[];
      kind: 'blockEquation';
      latex: string;
      revisions: readonly ActiveWordRevision[];
    }>;

export type ReadWordStoryOptions = Readonly<{
  /** Verified review-part bookmark names (`_ReviewBlock*`) to bind to blocks. */
  bindingBookmarks?: ReadonlyMap<string, string>;
  /** Footnote IDs present in the footnotes part that may be emitted as references. */
  footnoteIds?: ReadonlySet<string>;
  /** Hyperlink `r:id -> target` map for this story part. */
  hyperlinks: ReadonlyMap<string, string>;
  limits: DocxImportLimits;
  /** List items precomputed by `readDocxNumbering` for this story's XML document. */
  numbering: ReadonlyMap<XmlElement, DocxListItem>;
  /** Package part name for diagnostics (e.g. `word/document.xml`). */
  part: string;
  /** Whether to inspect `w:document/w:background` on this story's document root. */
  rootDocument?: XmlElement;
  styles: WordStyleIndex;
}>;

export type ReadWordStoryResult = Readonly<{
  blocks: readonly WordBlockNode[];
  diagnostics: readonly DocxDiagnostic[];
  droppedProperties: ReadonlyMap<WordDroppedFeature, number>;
  referencedComments: ReadonlySet<string>;
  referencedFootnotes: ReadonlySet<string>;
  revisions: readonly CollectedWordRevision[];
}>;

const REVISION_LIMIT_ERROR = (limits: DocxImportLimits, actual: number) =>
  Object.freeze({
    actual,
    code: 'limit-exceeded' as const,
    limit: 'maxRevisions' as const,
    maximum: limits.maxRevisions,
    message: 'DOCX exceeds maxRevisions.',
    severity: 'error' as const,
  });

const parseRevisionDate = (raw: string | undefined): number | null => {
  if (!raw) return null;
  const parsed = Date.parse(raw);

  return Number.isNaN(parsed) ? null : parsed;
};

const hasParagraphBottomRule = (pPr: XmlElement | undefined): boolean => {
  const pBdr = wordChild(pPr, 'pBdr');
  const bottom = wordChild(pBdr, 'bottom');

  if (!bottom) return false;
  const val = wordAttr(bottom, 'val')?.toLowerCase();

  return val !== undefined && val !== 'none' && val !== 'nil';
};

const isFilledVmlShape = (el: XmlElement): boolean => {
  if (el.uri !== VML_NS) return false;
  const filled = xmlGetAttribute(el, 'filled')?.toLowerCase();

  if (filled === 'f' || filled === 'false') return false;
  const fillcolor = xmlGetAttribute(el, 'fillcolor')?.trim().toLowerCase();

  if (fillcolor && fillcolor !== 'none' && fillcolor !== 'transparent') {
    return true;
  }

  return xmlChildElements(el).some(
    (child) =>
      child.uri === VML_NS &&
      child.local === 'fill' &&
      xmlGetAttribute(child, 'on')?.toLowerCase() !== 'f' &&
      xmlGetAttribute(child, 'on')?.toLowerCase() !== 'false'
  );
};

const isFilledDrawingShape = (el: XmlElement): boolean => {
  if (el.uri !== SHAPE_NS || el.local !== 'wsp') return false;
  const spPr = xmlChildElements(el).find((child) => child.local === 'spPr');

  if (!spPr) return false;

  return xmlChildElements(spPr).some(
    (child) => DRAWING_NS_SET.has(child.uri) && FILLS.has(child.local)
  );
};

const findCheckboxInSdtPr = (
  sdtPr: XmlElement | undefined
): boolean | undefined => {
  if (!sdtPr) return undefined;
  const checkbox = xmlChildElements(sdtPr).find(
    (child) => child.uri === WORD2010_NS && child.local === 'checkbox'
  );

  if (!checkbox) return undefined;
  const checkedEl = xmlChildElements(checkbox).find(
    (child) => child.uri === WORD2010_NS && child.local === 'checked'
  );
  const val =
    xmlGetAttribute(checkedEl, 'val', WORD2010_NS) ??
    xmlGetAttribute(checkedEl, 'val');

  return val === '1' || val?.toLowerCase() === 'true';
};

/** Adobe Symbol font encoding (low byte 0x20..0xFE) mapped to Unicode. */
const SYMBOL_FONT_GLYPHS: Readonly<Record<number, string>> = {
  0x22: '\u2200',
  0x24: '\u2203',
  0x27: '\u220B',
  0x2a: '\u2217',
  0x2d: '\u2212',
  0x40: '\u2245',
  0x41: '\u0391',
  0x42: '\u0392',
  0x43: '\u03A7',
  0x44: '\u0394',
  0x45: '\u0395',
  0x46: '\u03A6',
  0x47: '\u0393',
  0x48: '\u0397',
  0x49: '\u0399',
  0x4a: '\u03D1',
  0x4b: '\u039A',
  0x4c: '\u039B',
  0x4d: '\u039C',
  0x4e: '\u039D',
  0x4f: '\u039F',
  0x50: '\u03A0',
  0x51: '\u0398',
  0x52: '\u03A1',
  0x53: '\u03A3',
  0x54: '\u03A4',
  0x55: '\u03A5',
  0x56: '\u03C2',
  0x57: '\u03A9',
  0x58: '\u039E',
  0x59: '\u03A8',
  0x5a: '\u0396',
  0x5c: '\u2234',
  0x5e: '\u22A5',
  0x60: '\uF8E5',
  0x61: '\u03B1',
  0x62: '\u03B2',
  0x63: '\u03C7',
  0x64: '\u03B4',
  0x65: '\u03B5',
  0x66: '\u03C6',
  0x67: '\u03B3',
  0x68: '\u03B7',
  0x69: '\u03B9',
  0x6a: '\u03D5',
  0x6b: '\u03BA',
  0x6c: '\u03BB',
  0x6d: '\u03BC',
  0x6e: '\u03BD',
  0x6f: '\u03BF',
  0x70: '\u03C0',
  0x71: '\u03B8',
  0x72: '\u03C1',
  0x73: '\u03C3',
  0x74: '\u03C4',
  0x75: '\u03C5',
  0x76: '\u03D6',
  0x77: '\u03C9',
  0x78: '\u03BE',
  0x79: '\u03C8',
  0x7a: '\u03B6',
  0x7e: '\u223C',
  0xa0: '\u20AC',
  0xa1: '\u03D2',
  0xa2: '\u2032',
  0xa3: '\u2264',
  0xa4: '\u2044',
  0xa5: '\u221E',
  0xa6: '\u0192',
  0xa7: '\u2663',
  0xa8: '\u2666',
  0xa9: '\u2665',
  0xaa: '\u2660',
  0xab: '\u2194',
  0xac: '\u2190',
  0xad: '\u2191',
  0xae: '\u2192',
  0xaf: '\u2193',
  0xb0: '\u00B0',
  0xb1: '\u00B1',
  0xb2: '\u2033',
  0xb3: '\u2265',
  0xb4: '\u00D7',
  0xb5: '\u221D',
  0xb6: '\u2202',
  0xb7: '\u2022',
  0xb8: '\u00F7',
  0xb9: '\u2260',
  0xba: '\u2261',
  0xbb: '\u2248',
  0xbc: '\u2026',
  0xc0: '\u2135',
  0xc1: '\u2111',
  0xc2: '\u211C',
  0xc3: '\u2118',
  0xc4: '\u2297',
  0xc5: '\u2295',
  0xc6: '\u2205',
  0xc7: '\u2229',
  0xc8: '\u222A',
  0xc9: '\u2283',
  0xca: '\u2287',
  0xcb: '\u2284',
  0xcc: '\u2282',
  0xcd: '\u2286',
  0xce: '\u2208',
  0xcf: '\u2209',
  0xd0: '\u2220',
  0xd1: '\u2207',
  0xd2: '\u00AE',
  0xd3: '\u00A9',
  0xd4: '\u2122',
  0xd5: '\u220F',
  0xd6: '\u221A',
  0xd7: '\u22C5',
  0xd8: '\u00AC',
  0xd9: '\u2227',
  0xda: '\u2228',
  0xdb: '\u21D4',
  0xdc: '\u21D0',
  0xdd: '\u21D1',
  0xde: '\u21D2',
  0xdf: '\u21D3',
  0xe0: '\u25CA',
  0xe1: '\u2329',
  0xe5: '\u2211',
  0xf0: '\uF8FF',
  0xf1: '\u232A',
  0xf2: '\u222B',
};

const decodeSymbolElement = (sym: XmlElement): string => {
  const charHex = wordAttr(sym, 'char');
  const font = wordAttr(sym, 'font')?.trim().toLowerCase();

  if (!charHex) return '';
  const code = Number.parseInt(charHex, 16);

  if (!Number.isFinite(code) || code <= 0 || code > 0x10_ff_ff) return '';

  if (font === 'symbol') {
    const lowByte = code >= 0xf0_00 && code <= 0xf0_ff ? code - 0xf0_00 : code;

    if (lowByte in SYMBOL_FONT_GLYPHS) {
      return SYMBOL_FONT_GLYPHS[lowByte];
    }
    if (lowByte >= 0x20 && lowByte <= 0x7e) {
      return String.fromCodePoint(lowByte);
    }

    return '';
  }

  // Non-symbol fonts cannot render Word's F000..FFFF private-use symbol range.
  if (code >= 0xe0_00 && code <= 0xff_ff) return '';

  return String.fromCodePoint(code);
};

const parseHyperlinkFieldInstruction = (instr: string): string | undefined => {
  const trimmed = instr.trim();

  if (!/^HYPERLINK\b/i.test(trimmed)) return undefined;
  const rest = trimmed.slice('HYPERLINK'.length).trim();
  const targetMatch = /^(?:"([^"]+)"|(\S+))/.exec(rest);
  let target = targetMatch?.[1] ?? targetMatch?.[2] ?? '';

  if (target.startsWith('\\')) target = '';
  const anchorMatch = /\\l\s+(?:"([^"]+)"|(\S+))/i.exec(rest);
  const anchor = anchorMatch?.[1] ?? anchorMatch?.[2];

  if (target && anchor) return `${target}#${anchor}`;
  if (target) return target;
  if (anchor) return `#${anchor}`;

  return undefined;
};

type ActiveFieldFrame = {
  checkboxChecked?: boolean;
  inResult: boolean;
  instrText: string;
  linkChildren?: WordInlineNode[];
  linkUrl?: string;
};

type FieldState = {
  stack: ActiveFieldFrame[];
  stripSpaceAfterFootnoteRef?: boolean;
};

const sameRevisions = (
  left: readonly ActiveWordRevision[],
  right: readonly ActiveWordRevision[]
): boolean =>
  left.length === right.length &&
  left.every(
    (item, index) =>
      item.id === right[index]?.id && item.mode === right[index]?.mode
  );

/**
 * Walk a WordprocessingML story container (`w:body`, `w:comment`, `w:footnote`)
 * directly via `xmlTree.ts`, producing structured blocks with in-band comments,
 * revisions, review bindings, equations, and honest diagnostics.
 */
export const readWordStory = (
  container: XmlElement,
  options: ReadWordStoryOptions
): ReadWordStoryResult => {
  const {
    bindingBookmarks,
    footnoteIds,
    hyperlinks,
    limits,
    numbering,
    part,
    rootDocument,
    styles,
  } = options;

  const diagnostics: DocxDiagnostic[] = [];
  const droppedProperties = new Map<WordDroppedFeature, number>();
  const referencedComments = new Set<string>();
  const referencedFootnotes = new Set<string>();
  const revisionsById = new Map<string, CollectedWordRevision>();
  const activeRevisions: ActiveWordRevision[] = [];
  // Maps open Word bookmark IDs to verified review binding IDs.
  const activeBookmarks = new Map<string, string>();
  let sawHiddenText = false;
  let sawDroppedSymbol = false;
  let sawImage = false;
  let sawEquationSimplified = false;
  let sawNameValPrefix = false;
  let revisionLimitHit = false;

  const dropProperty = (feature: WordDroppedFeature, count = 1) => {
    droppedProperties.set(
      feature,
      (droppedProperties.get(feature) ?? 0) + count
    );
  };

  // Page-level background fill (`w:document/w:background`) counts as dropped background-color.
  if (rootDocument && isWordElement(rootDocument, 'document')) {
    for (const child of xmlChildElements(rootDocument)) {
      if (
        isWordElement(child, 'background') &&
        (readWordColor(child, 'color').kind !== 'unset' ||
          xmlChildElements(child).length > 0)
      ) {
        dropProperty('background-color');
      }
    }
  }

  const registerRevision = (
    el: XmlElement,
    kind: CollectedWordRevision['kind']
  ): string | null => {
    const rawId = wordAttr(el, 'id');
    const id =
      rawId && rawId.trim() ? rawId.trim() : `auto-${revisionsById.size + 1}`;

    if (revisionsById.has(id)) return id;
    if (revisionsById.size >= limits.maxRevisions) {
      if (!revisionLimitHit) {
        revisionLimitHit = true;
        diagnostics.push(REVISION_LIMIT_ERROR(limits, revisionsById.size + 1));
      }

      return null;
    }

    const rawAuthor = wordAttr(el, 'author')?.trim();

    if (!rawAuthor) {
      diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message: `Word revision ${id} is missing an author.`,
          part,
        })
      );
    }
    const rawDate = wordAttr(el, 'date');
    const parsedDate = parseRevisionDate(rawDate);

    if (rawDate !== undefined && parsedDate === null) {
      diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message: `Word revision ${id} has an invalid date.`,
          part,
        })
      );
    }

    revisionsById.set(id, {
      authorId: rawAuthor || 'Unknown',
      createdAt: parsedDate ?? 0,
      id,
      kind,
    });

    return id;
  };

  const blockBindingsStack: Array<Set<string>> = [];

  const currentRevisions = (): readonly ActiveWordRevision[] =>
    activeRevisions.length > 0 ? [...activeRevisions] : [];

  const handleBookmarkElement = (el: XmlElement) => {
    if (!bindingBookmarks || bindingBookmarks.size === 0) return;
    if (isWordElement(el, 'bookmarkStart')) {
      const id = wordAttr(el, 'id');
      const name = wordAttr(el, 'name');
      const bindingId = name ? bindingBookmarks.get(name) : undefined;

      if (id && bindingId) {
        activeBookmarks.set(id, bindingId);
        for (const target of blockBindingsStack) target.add(bindingId);
      }
    } else if (isWordElement(el, 'bookmarkEnd')) {
      const id = wordAttr(el, 'id');

      if (id) activeBookmarks.delete(id);
    }
  };

  const collectTextBoxParagraphs = (
    txbxContent: XmlElement,
    outInlines: WordInlineNode[],
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean
  ) => {
    let first = true;

    for (const child of xmlChildElements(txbxContent)) {
      if (!isWordElement(child, 'p')) continue;
      if (!first) {
        outInlines.push({
          kind: 'text',
          marks: {},
          revisions: currentRevisions(),
          text: '\n',
        });
      }
      first = false;
      const boxPPr = wordChild(child, 'pPr');
      const boxStyle = styles.resolveParagraph(boxPPr, false);

      readInlineContainer(child, outInlines, boxStyle, inHyperlink);
    }
    void paragraphStyle;
  };

  const activeFieldTarget = (
    out: WordInlineNode[],
    fieldState: FieldState
  ): WordInlineNode[] => {
    for (let i = fieldState.stack.length - 1; i >= 0; i -= 1) {
      const frame = fieldState.stack[i];

      if (frame.inResult && frame.linkChildren) return frame.linkChildren;
    }

    return out;
  };

  const inActiveFieldInstruction = (fieldState: FieldState): boolean =>
    fieldState.stack.some((frame) => !frame.inResult);

  const inActiveHyperlinkField = (fieldState: FieldState): boolean =>
    fieldState.stack.some((frame) => frame.inResult && frame.linkUrl);

  const extractRunContent = (
    run: XmlElement,
    rPr: XmlElement | undefined,
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean,
    out: WordInlineNode[],
    fieldState: FieldState
  ) => {
    const resolved = styles.resolveRun(
      rPr,
      paragraphStyle,
      inHyperlink || inActiveHyperlinkField(fieldState)
    );

    if (resolved.nameValPrefixWarning) sawNameValPrefix = true;

    let runText = '';
    const flushRunText = () => {
      if (!runText) return;
      if (fieldState.stripSpaceAfterFootnoteRef) {
        fieldState.stripSpaceAfterFootnoteRef = false;
        if (runText.startsWith(' ') || runText.startsWith('\t')) {
          runText = runText.slice(1);
          if (!runText) return;
        }
      }
      if (resolved.hidden) {
        sawHiddenText = true;
      } else {
        activeFieldTarget(out, fieldState).push({
          kind: 'text',
          marks: resolved.marks,
          revisions: currentRevisions(),
          text: runText,
        });
      }
      runText = '';
    };

    let emittedVisibleInRun = false;
    let droppedSymbolInRun = false;

    for (const child of xmlChildElements(run)) {
      if (isWordElement(child, 'rPr')) continue;

      if (isWordElement(child, 'fldChar')) {
        flushRunText();
        const fldType = wordAttr(child, 'fldCharType');

        if (fldType === 'begin') {
          const frame: ActiveFieldFrame = {
            inResult: false,
            instrText: '',
          };
          const ffData = wordChild(child, 'ffData');
          const checkBox = wordChild(ffData, 'checkBox');

          if (checkBox) {
            const checkedEl =
              wordChild(checkBox, 'checked') ?? wordChild(checkBox, 'default');
            const val = wordAttr(checkedEl, 'val');

            frame.checkboxChecked =
              checkedEl !== undefined &&
              val !== '0' &&
              val?.toLowerCase() !== 'false';
          }
          fieldState.stack.push(frame);
        } else if (fldType === 'separate') {
          const top = fieldState.stack.at(-1);

          if (top && !top.inResult) {
            top.inResult = true;
            const linkUrl = parseHyperlinkFieldInstruction(top.instrText);

            if (linkUrl) {
              top.linkUrl = linkUrl;
              top.linkChildren = [];
            }
          }
        } else if (fldType === 'end') {
          const popped = fieldState.stack.pop();

          if (popped?.checkboxChecked !== undefined) {
            activeFieldTarget(out, fieldState).push({
              checked: popped.checkboxChecked,
              kind: 'checkbox',
              revisions: currentRevisions(),
            });
          } else if (popped?.linkUrl && popped.linkChildren) {
            activeFieldTarget(out, fieldState).push({
              children: popped.linkChildren,
              kind: 'link',
              revisions: currentRevisions(),
              url: popped.linkUrl,
            });
          }
        }
        continue;
      }

      if (isWordElement(child, 'instrText')) {
        const top = fieldState.stack.at(-1);

        if (top && !top.inResult) {
          top.instrText += xmlTextContent(child);
        }
        continue;
      }

      if (isWordElement(child, 'delInstrText')) {
        continue;
      }

      if (inActiveFieldInstruction(fieldState)) {
        continue;
      }

      if (isWordElement(child, 't') || isWordElement(child, 'delText')) {
        const text = xmlTextContent(child);

        if (text.length > 0) {
          runText += text;
          emittedVisibleInRun = true;
        }
        continue;
      }
      if (isWordElement(child, 'tab')) {
        runText += '\t';
        emittedVisibleInRun = true;
        continue;
      }
      if (isWordElement(child, 'br') || isWordElement(child, 'cr')) {
        runText += '\n';
        emittedVisibleInRun = true;
        continue;
      }
      if (isWordElement(child, 'noBreakHyphen')) {
        runText += '\u2011';
        emittedVisibleInRun = true;
        continue;
      }
      if (isWordElement(child, 'softHyphen')) {
        runText += '\u00AD';
        emittedVisibleInRun = true;
        continue;
      }
      if (isWordElement(child, 'sym')) {
        const glyph = decodeSymbolElement(child);

        if (glyph) {
          runText += glyph;
          emittedVisibleInRun = true;
        } else {
          droppedSymbolInRun = true;
          sawDroppedSymbol = true;
        }
        continue;
      }
      if (isWordElement(child, 'commentReference')) {
        const id = wordAttr(child, 'id');

        if (id) referencedComments.add(id);
        continue;
      }
      if (isWordElement(child, 'footnoteRef')) {
        flushRunText();
        fieldState.stripSpaceAfterFootnoteRef = true;
        continue;
      }
      if (isWordElement(child, 'footnoteReference')) {
        flushRunText();
        const id = wordAttr(child, 'id');

        if (id && footnoteIds?.has(id)) {
          referencedFootnotes.add(id);
          out.push({
            kind: 'footnoteReference',
            ref: id,
            revisions: currentRevisions(),
          });
        }
        continue;
      }
      if (isWordElement(child, 'endnoteReference')) {
        continue;
      }
      if (isWordElement(child, 'drawing')) {
        flushRunText();
        const txbx = xmlElements(child).find((el) =>
          isWordElement(el, 'txbxContent')
        );

        if (txbx) {
          if (xmlElements(child).some(isFilledDrawingShape)) {
            dropProperty('background-color');
          }
          collectTextBoxParagraphs(txbx, out, paragraphStyle, inHyperlink);
        } else if (
          xmlElements(child).some(
            (el) => DRAWING_NS_SET.has(el.uri) && el.local === 'blip'
          )
        ) {
          sawImage = true;
        }
        continue;
      }
      if (isWordElement(child, 'pict') || isWordElement(child, 'object')) {
        flushRunText();
        const txbx = xmlElements(child).find((el) =>
          isWordElement(el, 'txbxContent')
        );

        if (txbx) {
          if (xmlElements(child).some(isFilledVmlShape)) {
            dropProperty('background-color');
          }
          collectTextBoxParagraphs(txbx, out, paragraphStyle, inHyperlink);
        } else if (
          xmlElements(child).some(
            (el) => el.uri === VML_NS && el.local === 'imagedata'
          )
        ) {
          sawImage = true;
        }
        continue;
      }
      if (child.uri === MC_NS && child.local === 'AlternateContent') {
        flushRunText();
        handleAlternateContentInRun(child, out, paragraphStyle, inHyperlink);
      }
    }

    flushRunText();

    if (emittedVisibleInRun && !resolved.hidden) {
      for (const feature of resolved.dropped) {
        dropProperty(feature);
      }
    } else if (droppedSymbolInRun && !resolved.hidden) {
      for (const feature of resolved.dropped) {
        dropProperty(feature);
      }
      if (resolved.marks.color !== undefined) dropProperty('text-color');
      if (
        resolved.marks.backgroundColor !== undefined ||
        resolved.marks.highlight
      ) {
        dropProperty('background-color');
      }
    }
  };

  const handleAlternateContentInRun = (
    alternate: XmlElement,
    out: WordInlineNode[],
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean
  ) => {
    const choice = xmlChildElements(alternate).find(
      (child) => child.uri === MC_NS && child.local === 'Choice'
    );
    const fallback = xmlChildElements(alternate).find(
      (child) => child.uri === MC_NS && child.local === 'Fallback'
    );
    const choiceBox = choice
      ? xmlElements(choice).find((el) => isWordElement(el, 'txbxContent'))
      : undefined;
    const fallbackBox = fallback
      ? xmlElements(fallback).find((el) => isWordElement(el, 'txbxContent'))
      : undefined;

    if (fallbackBox || choiceBox) {
      const hasFilledBox =
        (choice && xmlElements(choice).some(isFilledDrawingShape)) ||
        (fallback && xmlElements(fallback).some(isFilledVmlShape));

      if (hasFilledBox) dropProperty('background-color');
      collectTextBoxParagraphs(
        fallbackBox ?? (choiceBox as XmlElement),
        out,
        paragraphStyle,
        inHyperlink
      );

      return;
    }

    const chosen = fallback ?? choice;

    if (chosen) {
      readInlineContainer(chosen, out, paragraphStyle, inHyperlink);
    }
  };

  const readMathElement = (mathEl: XmlElement, out: WordInlineNode[]) => {
    const trailingComments: WordInlineNode[] = [];

    for (const node of xmlElements(mathEl)) {
      if (!isWordElement(node)) continue;
      if (node.local === 'commentRangeStart') {
        const id = wordAttr(node, 'id');

        if (id) {
          out.push({
            id,
            kind: 'commentStart',
            revisions: currentRevisions(),
          });
        }
      } else if (node.local === 'commentRangeEnd') {
        const id = wordAttr(node, 'id');

        if (id) {
          trailingComments.push({
            id,
            kind: 'commentEnd',
            revisions: currentRevisions(),
          });
        }
      } else if (node.local === 'commentReference') {
        const id = wordAttr(node, 'id');

        if (id) referencedComments.add(id);
      }
    }

    const { flattenedRevisions, tex } = ommlElementToTex(mathEl, () => {
      sawEquationSimplified = true;
    });

    if (flattenedRevisions > 0) {
      diagnostics.push(
        docxUnsupportedContent({
          action: 'replaced',
          feature: 'tracked-revision',
          impact: 'lossy',
          message: 'A tracked revision inside an equation was flattened.',
          part,
        })
      );
    }

    if (tex.trim()) {
      out.push({
        kind: 'inlineEquation',
        latex: tex,
        revisions: currentRevisions(),
      });
    }
    out.push(...trailingComments);
  };

  const readInlineContainer = (
    parent: XmlElement,
    out: WordInlineNode[],
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean,
    fieldState: FieldState = { stack: [] }
  ) => {
    for (const child of xmlChildElements(parent)) {
      if (isWordElement(child, 'pPr')) continue;

      if (
        isWordElement(child, 'bookmarkStart') ||
        isWordElement(child, 'bookmarkEnd')
      ) {
        handleBookmarkElement(child);
        continue;
      }

      if (isWordElement(child, 'commentRangeStart')) {
        const id = wordAttr(child, 'id');

        if (id) {
          activeFieldTarget(out, fieldState).push({
            id,
            kind: 'commentStart',
            revisions: currentRevisions(),
          });
        }
        continue;
      }

      if (isWordElement(child, 'commentRangeEnd')) {
        const id = wordAttr(child, 'id');

        if (id) {
          activeFieldTarget(out, fieldState).push({
            id,
            kind: 'commentEnd',
            revisions: currentRevisions(),
          });
        }
        continue;
      }

      if (isWordElement(child, 'r')) {
        const rPr = wordChild(child, 'rPr');
        const rPrChange = wordChild(rPr, 'rPrChange');

        if (rPrChange) {
          const revId = registerRevision(rPrChange, 'rPrChange');

          if (revId) {
            const oldRPr = wordChild(rPrChange, 'rPr');

            activeRevisions.push({ id: revId, mode: 'delete' });
            extractRunContent(child, oldRPr, paragraphStyle, inHyperlink, out, {
              stack: fieldState.stack.map((frame) => ({ ...frame })),
            });
            activeRevisions.pop();

            activeRevisions.push({ id: revId, mode: 'insert' });
            extractRunContent(
              child,
              rPr,
              paragraphStyle,
              inHyperlink,
              out,
              fieldState
            );
            activeRevisions.pop();
            continue;
          }
        }
        extractRunContent(
          child,
          rPr,
          paragraphStyle,
          inHyperlink,
          out,
          fieldState
        );
        continue;
      }

      if (isWordElement(child, 'hyperlink')) {
        const rId = relIdAttr(child);
        const anchor = wordAttr(child, 'anchor');
        const baseUrl = rId ? hyperlinks.get(rId) : undefined;
        const url =
          baseUrl && anchor
            ? baseUrl.includes('#')
              ? baseUrl
              : `${baseUrl}#${anchor}`
            : (baseUrl ?? (anchor ? `#${anchor}` : ''));
        const linkChildren: WordInlineNode[] = [];

        readInlineContainer(
          child,
          linkChildren,
          paragraphStyle,
          true,
          fieldState
        );
        if (url) {
          out.push({
            children: linkChildren,
            kind: 'link',
            revisions: currentRevisions(),
            url,
          });
        } else {
          out.push(...linkChildren);
        }
        continue;
      }

      if (isWordElement(child, 'ins') || isWordElement(child, 'moveTo')) {
        const kind = child.local === 'ins' ? 'ins' : 'moveTo';
        const revId = registerRevision(child, kind);

        if (revId) activeRevisions.push({ id: revId, mode: 'insert' });
        readInlineContainer(
          child,
          out,
          paragraphStyle,
          inHyperlink,
          fieldState
        );
        if (revId) activeRevisions.pop();
        continue;
      }

      if (isWordElement(child, 'del') || isWordElement(child, 'moveFrom')) {
        const kind = child.local === 'del' ? 'del' : 'moveFrom';
        const revId = registerRevision(child, kind);

        if (revId) activeRevisions.push({ id: revId, mode: 'delete' });
        readInlineContainer(
          child,
          out,
          paragraphStyle,
          inHyperlink,
          fieldState
        );
        if (revId) activeRevisions.pop();
        continue;
      }

      if (isMathEl(child, 'oMathPara') || isMathEl(child, 'oMath')) {
        readMathElement(child, out);
        continue;
      }

      if (isWordElement(child, 'sdt')) {
        const checked = findCheckboxInSdtPr(wordChild(child, 'sdtPr'));

        if (checked !== undefined) {
          out.push({
            checked,
            kind: 'checkbox',
            revisions: currentRevisions(),
          });
          continue;
        }
        const sdtContent = wordChild(child, 'sdtContent');

        if (sdtContent) {
          readInlineContainer(
            sdtContent,
            out,
            paragraphStyle,
            inHyperlink,
            fieldState
          );
        }
        continue;
      }

      // Unwrap w:customXml and w:smartTag while keeping all visible content.
      if (
        isWordElement(child, 'customXml') ||
        isWordElement(child, 'smartTag') ||
        isWordElement(child, 'fldSimple')
      ) {
        readInlineContainer(
          child,
          out,
          paragraphStyle,
          inHyperlink,
          fieldState
        );
        continue;
      }

      if (child.uri === MC_NS && child.local === 'AlternateContent') {
        handleAlternateContentInRun(child, out, paragraphStyle, inHyperlink);
      }
    }
  };

  const readSingleParagraph = (
    paragraph: XmlElement,
    pPr: XmlElement | undefined,
    listItem: DocxListItem | undefined
  ): WordBlockNode | null => {
    const resolved = styles.resolveParagraph(pPr, listItem !== undefined);
    const blockBindings = new Set<string>(activeBookmarks.values());
    const revisions = currentRevisions();

    blockBindingsStack.push(blockBindings);
    try {
      for (const feature of resolved.dropped) {
        dropProperty(feature);
      }

      // Check for standalone display equation (`m:oMathPara`) with no other content.
      const directChildren = xmlChildElements(paragraph).filter(
        (child) =>
          !isWordElement(child, 'pPr') &&
          !isWordElement(child, 'bookmarkStart') &&
          !isWordElement(child, 'bookmarkEnd') &&
          !isWordElement(child, 'proofErr')
      );

      if (
        directChildren.length === 1 &&
        isMathEl(directChildren[0], 'oMathPara') &&
        !listItem &&
        resolved.headingLevel === undefined &&
        !resolved.isBlockquote &&
        !resolved.dropped.includes('indent') &&
        revisions.length === 0 &&
        !xmlElements(directChildren[0]).some(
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
            handleBookmarkElement(child);
          }
        }
        const { flattenedRevisions, tex } = ommlElementToTex(
          directChildren[0],
          () => {
            sawEquationSimplified = true;
          }
        );

        if (flattenedRevisions > 0) {
          diagnostics.push(
            docxUnsupportedContent({
              action: 'replaced',
              feature: 'tracked-revision',
              impact: 'lossy',
              message: 'A tracked revision inside an equation was flattened.',
              part,
            })
          );
        }
        if (tex.trim()) {
          const bindings =
            blockBindings.size > 0 ? [...blockBindings] : undefined;

          return {
            ...(bindings ? { bindingIds: bindings } : {}),
            kind: 'blockEquation',
            latex: tex,
            revisions,
          };
        }
      }

      const inlines: WordInlineNode[] = [];

      readInlineContainer(paragraph, inlines, resolved, false);

      const bindings = blockBindings.size > 0 ? [...blockBindings] : undefined;

      if (inlines.length === 0 && hasParagraphBottomRule(pPr)) {
        return {
          ...(bindings ? { bindingIds: bindings } : {}),
          kind: 'horizontalRule',
          revisions,
        };
      }

      if (
        inlines.length === 0 &&
        !listItem &&
        resolved.headingLevel === undefined &&
        !resolved.isBlockquote &&
        revisions.length === 0 &&
        (!bindings || bindings.length === 0)
      ) {
        if (resolved.align !== undefined) {
          dropProperty('alignment');
        }

        return null;
      }

      const listProps: DocxImportListInfo | undefined = listItem;
      const props: DocxImportBlockProps | undefined =
        resolved.align !== undefined || listProps !== undefined
          ? {
              ...(resolved.align ? { align: resolved.align } : {}),
              ...(listProps ? { list: listProps } : {}),
            }
          : undefined;

      if (resolved.headingLevel !== undefined) {
        return {
          ...(bindings ? { bindingIds: bindings } : {}),
          children: inlines,
          kind: 'heading',
          level: resolved.headingLevel,
          ...(props ? { props } : {}),
          revisions,
        };
      }

      const paragraphBlock: WordBlockNode = {
        ...(bindings ? { bindingIds: bindings } : {}),
        children: inlines,
        kind: 'paragraph',
        ...(props ? { props } : {}),
        revisions,
      };

      if (resolved.isBlockquote) {
        const quoteProps: DocxImportBlockProps | undefined = props?.list
          ? { list: props.list }
          : undefined;

        return {
          ...(bindings ? { bindingIds: bindings } : {}),
          children: [paragraphBlock],
          kind: 'blockquote',
          ...(quoteProps ? { props: quoteProps } : {}),
          revisions,
        };
      }

      return paragraphBlock;
    } finally {
      blockBindingsStack.pop();
    }
  };

  const readTable = (tbl: XmlElement): WordBlockNode => {
    const tableBindings = new Set<string>(activeBookmarks.values());

    blockBindingsStack.push(tableBindings);
    try {
      const tblPr = wordChild(tbl, 'tblPr');

      if (readWordShading(wordChild(tblPr, 'shd')).kind !== 'unset') {
        dropProperty('background-color');
      }
      const tblStyleId = wordAttr(wordChild(tblPr, 'tblStyle'), 'val');

      if (styles.hasTableStyleShading(tblStyleId)) {
        dropProperty('background-color');
      }

      type MutableCell = {
        children: readonly WordBlockNode[];
        colSpan: number;
        header: boolean;
        rowSpan: number;
      };

      const rowData: Array<{ cells: MutableCell[]; header: boolean }> = [];
      // Track active vertical merge anchor cells by grid column index.
      const activeVMerge = new Map<number, MutableCell>();

      let sawTableStructuralRevision = false;

      const recordTableStructuralRevision = () => {
        if (sawTableStructuralRevision) return;
        sawTableStructuralRevision = true;
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'DOCX table row or cell tracked revisions cannot be preserved losslessly.',
            part,
          })
        );
      };

      const walkTableChildren = (
        parent: XmlElement,
        targetLocal: 'tc' | 'tr',
        onItem: (item: XmlElement) => void
      ) => {
        for (const child of xmlChildElements(parent)) {
          if (
            isWordElement(child, 'bookmarkStart') ||
            isWordElement(child, 'bookmarkEnd')
          ) {
            handleBookmarkElement(child);
            continue;
          }
          if (isWordElement(child, targetLocal)) {
            onItem(child);
            continue;
          }
          if (isWordElement(child, 'sdt')) {
            const sdtContent = wordChild(child, 'sdtContent');

            if (sdtContent) {
              walkTableChildren(sdtContent, targetLocal, onItem);
            }
            continue;
          }
          if (
            isWordElement(child, 'customXml') ||
            isWordElement(child, 'smartTag')
          ) {
            walkTableChildren(child, targetLocal, onItem);
            continue;
          }
          if (isWordElement(child, 'ins') || isWordElement(child, 'moveTo')) {
            recordTableStructuralRevision();
            walkTableChildren(child, targetLocal, onItem);
            continue;
          }
          if (isWordElement(child, 'del') || isWordElement(child, 'moveFrom')) {
            recordTableStructuralRevision();
            continue;
          }
          if (child.uri === MC_NS && child.local === 'AlternateContent') {
            const branch =
              xmlChildElements(child).find(
                (n) => n.uri === MC_NS && n.local === 'Fallback'
              ) ??
              xmlChildElements(child).find(
                (n) => n.uri === MC_NS && n.local === 'Choice'
              );

            if (branch) {
              walkTableChildren(branch, targetLocal, onItem);
            }
          }
        }
      };

      walkTableChildren(tbl, 'tr', (child) => {
        const tblPrEx = wordChild(child, 'tblPrEx');

        if (readWordShading(wordChild(tblPrEx, 'shd')).kind !== 'unset') {
          dropProperty('background-color');
        }
        const trPr = wordChild(child, 'trPr');
        const rowHeader = wordChild(trPr, 'tblHeader') !== undefined;
        const cells: MutableCell[] = [];
        let colIndex = 0;

        walkTableChildren(child, 'tc', (cellEl) => {
          const tcPr = wordChild(cellEl, 'tcPr');

          if (readWordShading(wordChild(tcPr, 'shd')).kind !== 'unset') {
            dropProperty('background-color');
          }
          const spanRaw = Number(wordAttr(wordChild(tcPr, 'gridSpan'), 'val'));
          const colSpan =
            Number.isInteger(spanRaw) && spanRaw > 1 ? spanRaw : 1;
          const vMerge = wordChild(tcPr, 'vMerge');

          if (vMerge !== undefined) {
            const vVal = wordAttr(vMerge, 'val');

            if (vVal !== 'restart') {
              const anchor = activeVMerge.get(colIndex);

              if (anchor) {
                anchor.rowSpan += 1;
                colIndex += colSpan;
                return;
              }
            }
          }

          const cellBlocks = readBlockContainer(cellEl);
          const cell: MutableCell = {
            children:
              cellBlocks.length > 0
                ? cellBlocks
                : [{ children: [], kind: 'paragraph', revisions: [] }],
            colSpan,
            header: rowHeader,
            rowSpan: 1,
          };

          if (vMerge !== undefined && wordAttr(vMerge, 'val') === 'restart') {
            for (let c = 0; c < colSpan; c += 1) {
              activeVMerge.set(colIndex + c, cell);
            }
          } else {
            for (let c = 0; c < colSpan; c += 1) {
              activeVMerge.delete(colIndex + c);
            }
          }
          cells.push(cell);
          colIndex += colSpan;
        });

        rowData.push({ cells, header: rowHeader });
      });

      const rows: WordTableRow[] = rowData.map((row) => ({
        cells: row.cells.map((cell): WordTableCell => ({
          children: cell.children,
          ...(cell.colSpan > 1 ? { colSpan: cell.colSpan } : {}),
          ...(cell.header ? { header: true } : {}),
          ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
        })),
        ...(row.header ? { header: true } : {}),
      }));

      const bindings = tableBindings.size > 0 ? [...tableBindings] : undefined;

      return {
        ...(bindings ? { bindingIds: bindings } : {}),
        kind: 'table',
        revisions: currentRevisions(),
        rows,
      };
    } finally {
      blockBindingsStack.pop();
    }
  };

  const readBlockContainer = (parent: XmlElement): WordBlockNode[] => {
    const rawBlocks: WordBlockNode[] = [];

    for (const child of xmlChildElements(parent)) {
      if (
        isWordElement(child, 'bookmarkStart') ||
        isWordElement(child, 'bookmarkEnd')
      ) {
        handleBookmarkElement(child);
        continue;
      }

      if (isWordElement(child, 'p')) {
        const pPr = wordChild(child, 'pPr');
        const pPrChange = wordChild(pPr, 'pPrChange');
        const listItem = numbering.get(child);

        if (pPrChange) {
          const revId = registerRevision(pPrChange, 'pPrChange');

          if (revId) {
            const oldPPr = wordChild(pPrChange, 'pPr');

            activeRevisions.push({ id: revId, mode: 'delete' });
            const deletedBlock = readSingleParagraph(child, oldPPr, listItem);

            if (deletedBlock) rawBlocks.push(deletedBlock);
            activeRevisions.pop();

            activeRevisions.push({ id: revId, mode: 'insert' });
            const insertedBlock = readSingleParagraph(child, pPr, listItem);

            if (insertedBlock) rawBlocks.push(insertedBlock);
            activeRevisions.pop();
            continue;
          }
        }

        const block = readSingleParagraph(child, pPr, listItem);

        if (block) rawBlocks.push(block);
        continue;
      }

      if (isWordElement(child, 'tbl')) {
        rawBlocks.push(readTable(child));
        continue;
      }

      if (isWordElement(child, 'sdt')) {
        const sdtContent = wordChild(child, 'sdtContent');

        if (sdtContent) rawBlocks.push(...readBlockContainer(sdtContent));
        continue;
      }

      // Unwrap w:customXml and w:smartTag at block level while keeping visible content.
      if (
        isWordElement(child, 'customXml') ||
        isWordElement(child, 'smartTag')
      ) {
        rawBlocks.push(...readBlockContainer(child));
        continue;
      }

      if (isWordElement(child, 'ins') || isWordElement(child, 'moveTo')) {
        const revId = registerRevision(
          child,
          child.local === 'ins' ? 'ins' : 'moveTo'
        );

        if (revId) activeRevisions.push({ id: revId, mode: 'insert' });
        rawBlocks.push(...readBlockContainer(child));
        if (revId) activeRevisions.pop();
        continue;
      }

      if (isWordElement(child, 'del') || isWordElement(child, 'moveFrom')) {
        const revId = registerRevision(
          child,
          child.local === 'del' ? 'del' : 'moveFrom'
        );

        if (revId) activeRevisions.push({ id: revId, mode: 'delete' });
        rawBlocks.push(...readBlockContainer(child));
        if (revId) activeRevisions.pop();
        continue;
      }

      if (isWordElement(child, child.local) && child.local.endsWith('Change')) {
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'tracked-revision',
            impact: 'lossy',
            message: `Unsupported Word tracked revision "${child.local}" was omitted.`,
            part,
          })
        );
      }
    }

    // Merge adjacent blockquote blocks that share revision state and are not listed.
    const merged: WordBlockNode[] = [];

    const sameBindings = (
      left: readonly string[] | undefined,
      right: readonly string[] | undefined
    ): boolean => {
      if (!left?.length && !right?.length) return true;
      if (!left || !right || left.length !== right.length) return false;

      return left.every((id, index) => id === right[index]);
    };

    for (const block of rawBlocks) {
      const prev = merged.at(-1);

      if (
        prev?.kind === 'blockquote' &&
        block.kind === 'blockquote' &&
        !prev.props?.list &&
        !block.props?.list &&
        sameRevisions(prev.revisions, block.revisions) &&
        sameBindings(prev.bindingIds, block.bindingIds)
      ) {
        merged[merged.length - 1] = {
          ...prev,
          children: [...prev.children, ...block.children],
        };
      } else {
        merged.push(block);
      }
    }

    return merged;
  };

  const blocks = readBlockContainer(container);

  if (sawHiddenText) {
    diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'hidden-text',
        impact: 'lossy',
        message: 'DOCX hidden text was omitted.',
        part,
      })
    );
  }
  if (sawDroppedSymbol) {
    diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'symbol',
        impact: 'lossy',
        message: 'DOCX symbol glyph could not be mapped to Unicode text.',
        part,
      })
    );
  }
  if (sawImage) {
    diagnostics.push(
      docxResourceOmitted({
        feature: 'image',
        impact: 'lossy',
        message: 'DOCX embedded images are not imported into the document.',
        part,
      })
    );
  }
  if (sawEquationSimplified) {
    diagnostics.push(
      docxUnsupportedContent({
        action: 'replaced',
        feature: 'equation',
        impact: 'lossy',
        message: 'An equation used Word math that imports as its text only.',
        part,
      })
    );
  }
  if (sawNameValPrefix) {
    diagnostics.push(
      docxUnsupportedContent({
        action: 'unwrapped',
        feature: 'style-name',
        impact: 'lossy',
        message:
          'A Word style name used a conflicting namespace prefix and imported as plain text.',
        part,
      })
    );
  }

  return Object.freeze({
    blocks,
    diagnostics,
    droppedProperties,
    referencedComments,
    referencedFootnotes,
    revisions: Object.freeze([...revisionsById.values()]),
  });
};

/**
 * Strip internal revision/comment markers to convert a `WordBlockNode` tree
 * into plain `DocxImportBlock[]` for decoders (keeping only runs visible under
 * `selectedRevisionIds`).
 */
export const projectWordBlocksToImportIr = (
  blocks: readonly WordBlockNode[],
  selectedRevisionIds: ReadonlySet<string>
): readonly DocxImportBlock[] => {
  const isVisible = (revisions: readonly ActiveWordRevision[]) =>
    revisions.every(({ id, mode }) =>
      mode === 'insert'
        ? selectedRevisionIds.has(id)
        : !selectedRevisionIds.has(id)
    );

  const projectInlines = (
    inlines: readonly WordInlineNode[]
  ): DocxImportInline[] => {
    const out: DocxImportInline[] = [];

    for (const inline of inlines) {
      if (!isVisible(inline.revisions)) continue;
      if (inline.kind === 'commentStart' || inline.kind === 'commentEnd') {
        continue;
      }
      if (inline.kind === 'link') {
        out.push({
          children: projectInlines(inline.children),
          kind: 'link',
          url: inline.url,
        });
      } else if (inline.kind === 'text') {
        out.push({ kind: 'text', marks: inline.marks, text: inline.text });
      } else if (inline.kind === 'inlineEquation') {
        out.push({ kind: 'inlineEquation', latex: inline.latex });
      } else if (inline.kind === 'footnoteReference') {
        out.push({ kind: 'footnoteReference', ref: inline.ref });
      } else if (inline.kind === 'checkbox') {
        out.push({ checked: inline.checked, kind: 'checkbox' });
      }
    }

    return out;
  };

  const projectBlocks = (
    items: readonly WordBlockNode[]
  ): DocxImportBlock[] => {
    const out: DocxImportBlock[] = [];

    for (const block of items) {
      if (!isVisible(block.revisions)) continue;
      switch (block.kind) {
        case 'paragraph': {
          out.push({
            children: projectInlines(block.children),
            kind: 'paragraph',
            ...(block.props ? { props: block.props } : {}),
          });
          break;
        }
        case 'heading': {
          out.push({
            children: projectInlines(block.children),
            kind: 'heading',
            level: block.level,
            ...(block.props ? { props: block.props } : {}),
          });
          break;
        }
        case 'blockquote': {
          out.push({
            children: projectBlocks(block.children),
            kind: 'blockquote',
            ...(block.props ? { props: block.props } : {}),
          });
          break;
        }
        case 'horizontalRule': {
          out.push({ kind: 'horizontalRule' });
          break;
        }
        case 'blockEquation': {
          out.push({ kind: 'blockEquation', latex: block.latex });
          break;
        }
        case 'table': {
          const rows: DocxImportTableRow[] = block.rows.map((row) => ({
            cells: row.cells.map((cell): DocxImportTableCell => ({
              children: projectBlocks(cell.children),
              ...(cell.colSpan ? { colSpan: cell.colSpan } : {}),
              ...(cell.header ? { header: true } : {}),
              ...(cell.rowSpan ? { rowSpan: cell.rowSpan } : {}),
            })),
            ...(row.header ? { header: true } : {}),
          }));

          out.push({ kind: 'table', rows });
          break;
        }
      }
    }

    return out;
  };

  return projectBlocks(blocks);
};
