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

const decodeSymbolElement = (sym: XmlElement): string => {
  const charHex = wordAttr(sym, 'char');

  if (!charHex) return '';
  const code = Number.parseInt(charHex, 16);

  if (!Number.isFinite(code) || code <= 0) return '';

  // Symbol/Wingdings Private-Use 0xF000..0xF0FF range maps back to low ASCII/glyphs.
  return String.fromCodePoint(code);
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

  const currentBindings = (): readonly string[] | undefined =>
    activeBookmarks.size > 0 ? [...activeBookmarks.values()] : undefined;

  const currentRevisions = (): readonly ActiveWordRevision[] =>
    activeRevisions.length > 0 ? [...activeRevisions] : [];

  const handleBookmarkElement = (el: XmlElement) => {
    if (!bindingBookmarks || bindingBookmarks.size === 0) return;
    if (isWordElement(el, 'bookmarkStart')) {
      const id = wordAttr(el, 'id');
      const name = wordAttr(el, 'name');
      const bindingId = name ? bindingBookmarks.get(name) : undefined;

      if (id && bindingId) activeBookmarks.set(id, bindingId);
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

  const extractRunContent = (
    run: XmlElement,
    rPr: XmlElement | undefined,
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean,
    out: WordInlineNode[],
    fieldState: {
      checkboxChecked?: boolean;
      inFieldInstruction: number;
    }
  ) => {
    const resolved = styles.resolveRun(rPr, paragraphStyle, inHyperlink);

    if (resolved.nameValPrefixWarning) sawNameValPrefix = true;

    let runText = '';
    const flushRunText = () => {
      if (!runText) return;
      if (resolved.hidden) {
        sawHiddenText = true;
      } else {
        out.push({
          kind: 'text',
          marks: resolved.marks,
          revisions: currentRevisions(),
          text: runText,
        });
      }
      runText = '';
    };

    let emittedVisibleInRun = false;

    for (const child of xmlChildElements(run)) {
      if (isWordElement(child, 'rPr')) continue;

      if (isWordElement(child, 'fldChar')) {
        flushRunText();
        const fldType = wordAttr(child, 'fldCharType');

        if (fldType === 'begin') {
          fieldState.inFieldInstruction += 1;
          const ffData = wordChild(child, 'ffData');
          const checkBox = wordChild(ffData, 'checkBox');

          if (checkBox) {
            const checkedEl =
              wordChild(checkBox, 'checked') ?? wordChild(checkBox, 'default');
            const val = wordAttr(checkedEl, 'val');

            fieldState.checkboxChecked =
              checkedEl !== undefined &&
              val !== '0' &&
              val?.toLowerCase() !== 'false';
          }
        } else if (fldType === 'separate') {
          if (fieldState.inFieldInstruction > 0) {
            fieldState.inFieldInstruction -= 1;
          }
        } else if (fldType === 'end') {
          if (fieldState.checkboxChecked !== undefined) {
            out.push({
              checked: fieldState.checkboxChecked,
              kind: 'checkbox',
              revisions: currentRevisions(),
            });
            fieldState.checkboxChecked = undefined;
          }
          if (fieldState.inFieldInstruction > 0) {
            fieldState.inFieldInstruction -= 1;
          }
        }
        continue;
      }

      if (
        isWordElement(child, 'instrText') ||
        isWordElement(child, 'delInstrText')
      ) {
        continue;
      }

      if (fieldState.inFieldInstruction > 0) {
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
        }
        continue;
      }
      if (isWordElement(child, 'commentReference')) {
        const id = wordAttr(child, 'id');

        if (id) referencedComments.add(id);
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
    fieldState = {
      checkboxChecked: undefined as boolean | undefined,
      inFieldInstruction: 0,
    }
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
          out.push({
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
          out.push({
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
              checkboxChecked: undefined,
              inFieldInstruction: fieldState.inFieldInstruction,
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
        const url =
          (rId ? hyperlinks.get(rId) : undefined) ??
          (anchor ? `#${anchor}` : '');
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
  ): WordBlockNode => {
    const resolved = styles.resolveParagraph(pPr, listItem !== undefined);
    const bindings = currentBindings();
    const revisions = currentRevisions();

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

    if (inlines.length === 0 && hasParagraphBottomRule(pPr)) {
      return {
        ...(bindings ? { bindingIds: bindings } : {}),
        kind: 'horizontalRule',
        revisions,
      };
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
      return {
        ...(bindings ? { bindingIds: bindings } : {}),
        children: [paragraphBlock],
        kind: 'blockquote',
        ...(props ? { props } : {}),
        revisions,
      };
    }

    return paragraphBlock;
  };

  const readTable = (tbl: XmlElement): WordBlockNode => {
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

    for (const child of xmlChildElements(tbl)) {
      if (!isWordElement(child, 'tr')) continue;
      const tblPrEx = wordChild(child, 'tblPrEx');

      if (readWordShading(wordChild(tblPrEx, 'shd')).kind !== 'unset') {
        dropProperty('background-color');
      }
      const trPr = wordChild(child, 'trPr');
      const rowHeader = wordChild(trPr, 'tblHeader') !== undefined;
      const cells: MutableCell[] = [];
      let colIndex = 0;

      for (const cellEl of xmlChildElements(child)) {
        if (!isWordElement(cellEl, 'tc')) continue;
        const tcPr = wordChild(cellEl, 'tcPr');

        if (readWordShading(wordChild(tcPr, 'shd')).kind !== 'unset') {
          dropProperty('background-color');
        }
        const spanRaw = Number(wordAttr(wordChild(tcPr, 'gridSpan'), 'val'));
        const colSpan = Number.isInteger(spanRaw) && spanRaw > 1 ? spanRaw : 1;
        const vMerge = wordChild(tcPr, 'vMerge');

        if (vMerge !== undefined) {
          const vVal = wordAttr(vMerge, 'val');

          if (vVal !== 'restart') {
            const anchor = activeVMerge.get(colIndex);

            if (anchor) {
              anchor.rowSpan += 1;
              colIndex += colSpan;
              continue;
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
      }

      rowData.push({ cells, header: rowHeader });
    }

    const rows: WordTableRow[] = rowData.map((row) => ({
      cells: row.cells.map((cell): WordTableCell => ({
        children: cell.children,
        ...(cell.colSpan > 1 ? { colSpan: cell.colSpan } : {}),
        ...(cell.header ? { header: true } : {}),
        ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
      })),
      ...(row.header ? { header: true } : {}),
    }));

    const bindings = currentBindings();

    return {
      ...(bindings ? { bindingIds: bindings } : {}),
      kind: 'table',
      revisions: currentRevisions(),
      rows,
    };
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
            rawBlocks.push(readSingleParagraph(child, oldPPr, listItem));
            activeRevisions.pop();

            activeRevisions.push({ id: revId, mode: 'insert' });
            rawBlocks.push(readSingleParagraph(child, pPr, listItem));
            activeRevisions.pop();
            continue;
          }
        }

        rawBlocks.push(readSingleParagraph(child, pPr, listItem));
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
      }
    }

    // Merge adjacent blockquote blocks that share revision state and are not listed.
    const merged: WordBlockNode[] = [];

    for (const block of rawBlocks) {
      const prev = merged.at(-1);

      if (
        prev?.kind === 'blockquote' &&
        block.kind === 'blockquote' &&
        !prev.props?.list &&
        !block.props?.list &&
        sameRevisions(prev.revisions, block.revisions)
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
