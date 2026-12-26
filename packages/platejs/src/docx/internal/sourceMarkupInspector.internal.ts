import { isCustomXmlItem, REVIEW_PART_NAMESPACE } from './reviewPart';
import {
  isDocxHyperlinkTarget,
  violation,
  type DocxSourceViolation,
  type SourceViolationInit,
} from './sourceEligibilityVocabulary.internal';
import type { SaxesTagNS } from './xmlParser.internal';
import {
  isRelationshipNamespace,
  isWordNamespace,
  STRICT_WORD_MAIN_NAMESPACE,
  WORD_MAIN_NAMESPACE,
  XMLNS_NAMESPACE,
} from './xmlTree';

const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const STRICT_DRAWINGML = 'http://purl.oclc.org/ooxml/drawingml/main';
const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const STRICT_CHART = 'http://purl.oclc.org/ooxml/drawingml/chart';
const OFFICE = 'urn:schemas-microsoft-com:office:office';
const VML = 'urn:schemas-microsoft-com:vml';
const VML_WORD = 'urn:schemas-microsoft-com:office:word';
const CUSTOM_XML =
  'http://schemas.openxmlformats.org/officeDocument/2006/customXml';
const STRICT_CUSTOM_XML = 'http://purl.oclc.org/ooxml/officeDocument/customXml';

const isDrawingMlNamespace = (uri: string) =>
  uri === DRAWINGML || uri === STRICT_DRAWINGML;

const canonicalNamespace = (uri: string): string => {
  if (uri === STRICT_WORD_MAIN_NAMESPACE) return WORD_MAIN_NAMESPACE;
  if (uri === STRICT_DRAWINGML) return DRAWINGML;
  if (uri === STRICT_CHART) return CHART;

  return uri;
};

// Passive Transitional, Strict OOXML, modern Word 365, and DrawingML/Chart/Diagram
// namespaces. Active/executable elements inside them remain blocked by ACTIVE_ELEMENTS.
const PASSIVE_NAMESPACES: ReadonlySet<string> = new Set([
  'http://purl.oclc.org/ooxml/drawingml/chart',
  'http://purl.oclc.org/ooxml/drawingml/chartDrawing',
  'http://purl.oclc.org/ooxml/drawingml/diagram',
  'http://purl.oclc.org/ooxml/drawingml/lockedCanvas',
  'http://purl.oclc.org/ooxml/drawingml/main',
  'http://purl.oclc.org/ooxml/drawingml/picture',
  'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing',
  'http://purl.oclc.org/ooxml/officeDocument/customProperties',
  STRICT_CUSTOM_XML,
  'http://purl.oclc.org/ooxml/officeDocument/docPropsVTypes',
  'http://purl.oclc.org/ooxml/officeDocument/extendedProperties',
  'http://purl.oclc.org/ooxml/officeDocument/math',
  STRICT_WORD_MAIN_NAMESPACE,
  'http://purl.org/dc/dcmitype/',
  'http://purl.org/dc/elements/1.1/',
  'http://purl.org/dc/terms/',
  'http://schemas.microsoft.com/office/drawing/2010/main',
  'http://schemas.microsoft.com/office/drawing/2010/picture',
  'http://schemas.microsoft.com/office/drawing/2012/chart',
  'http://schemas.microsoft.com/office/drawing/2012/chartStyle',
  'http://schemas.microsoft.com/office/drawing/2014/chartex',
  'http://schemas.microsoft.com/office/thememl/2012/main',
  'http://schemas.microsoft.com/office/word/2010/wordml',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingInk',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
  'http://schemas.microsoft.com/office/word/2012/wordml',
  'http://schemas.microsoft.com/office/word/2015/wordml/symex',
  'http://schemas.microsoft.com/office/word/2016/wordml/cid',
  'http://schemas.microsoft.com/office/word/2018/wordml',
  'http://schemas.microsoft.com/office/word/2018/wordml/cex',
  'http://schemas.microsoft.com/office/word/2020/wordml/sdtdatahash',
  'http://schemas.microsoft.com/office/word/2023/wordml/word16du',
  CHART,
  'http://schemas.openxmlformats.org/drawingml/2006/chartDrawing',
  'http://schemas.openxmlformats.org/drawingml/2006/diagram',
  'http://schemas.openxmlformats.org/drawingml/2006/lockedCanvas',
  DRAWINGML,
  'http://schemas.openxmlformats.org/drawingml/2006/picture',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  'http://schemas.openxmlformats.org/markup-compatibility/2006',
  'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties',
  CUSTOM_XML,
  'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes',
  'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties',
  'http://schemas.openxmlformats.org/officeDocument/2006/math',
  'http://schemas.openxmlformats.org/package/2006/content-types',
  'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
  'http://schemas.openxmlformats.org/package/2006/relationships',
  OFFICE,
  VML,
  VML_WORD,
  WORD_MAIN_NAMESPACE,
]);

const REVIEW_PART_NAMESPACES: ReadonlySet<string> = new Set([
  REVIEW_PART_NAMESPACE,
]);

// Elements that embed, fetch or run content even when their relationship is
// also refused: OLE and ActiveX objects, imported chunks, external templates and
// schemas, subdocuments, frames, mail-merge data, XSLT, and chart embedded workbooks.
const ACTIVE_ELEMENTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [CHART, new Set(['externalData'])],
  [
    DRAWINGML,
    new Set(['audioFile', 'quickTimeFile', 'videoFile', 'wavAudioFile']),
  ],
  [OFFICE, new Set(['OLEObject'])],
  [
    WORD_MAIN_NAMESPACE,
    new Set([
      'altChunk',
      'attachedSchema',
      'attachedTemplate',
      'control',
      'entryMacro',
      'exitMacro',
      'ffData',
      'fldData',
      'frameset',
      'mailMerge',
      'movie',
      'object',
      'saveThroughXslt',
      'subDoc',
    ]),
  ],
]);

// Legacy VML can name a destination directly instead of by relationship.
const VML_NAMESPACES: ReadonlySet<string> = new Set([OFFICE, VML, VML_WORD]);
const VML_URL_ATTRIBUTES: ReadonlySet<string> = new Set([
  'althref',
  'href',
  'src',
]);

// Allowlist of passive Word field instructions (matched case-insensitively on
// every frame of the complex-field stack). HYPERLINK also validates its target.
const RECOGNIZED_FIELDS: ReadonlySet<string> = new Set([
  'AUTHOR',
  'CREATEDATE',
  'DATE',
  'DOCPROPERTY',
  'EQ',
  'FILENAME',
  'HYPERLINK',
  'MERGEFIELD',
  'NUMPAGES',
  'PAGE',
  'PAGEREF',
  'PRINTDATE',
  'REF',
  'SAVEDATE',
  'SECTION',
  'SECTIONPAGES',
  'SEQ',
  'STYLEREF',
  'SUBJECT',
  'SYMBOL',
  'TIME',
  'TITLE',
  'TOC',
]);

const tokenizeFieldArgs = (input: string): readonly string[] | null => {
  const tokens: string[] = [];
  let index = 0;

  while (index < input.length) {
    while (index < input.length && /\s/u.test(input[index])) index += 1;
    if (index >= input.length) break;
    if (input[index] === '"') {
      index += 1;
      let token = '';
      let closed = false;

      while (index < input.length) {
        const ch = input[index];

        if (ch === '\\' && index + 1 < input.length) {
          token += input[index + 1];
          index += 2;
        } else if (ch === '"') {
          closed = true;
          index += 1;
          break;
        } else {
          token += ch;
          index += 1;
        }
      }
      if (!closed) return null;
      tokens.push(token);
    } else {
      const start = index;

      while (index < input.length && !/\s/u.test(input[index])) index += 1;
      tokens.push(input.slice(start, index));
    }
  }

  return tokens;
};

const isAllowedHyperlinkField = (rest: string): boolean => {
  const tokens = tokenizeFieldArgs(rest);

  if (!tokens || tokens.length === 0) return false;
  let target: string | null = null;
  let hasBookmarkAnchor = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];

    if (token.startsWith('\\')) {
      const flag = token.toLowerCase();

      if (flag === '\\l') {
        if (i + 1 >= tokens.length) return false;
        hasBookmarkAnchor = true;
        i += 1;
      } else if (flag === '\\o' || flag === '\\t' || flag === '\\*') {
        if (i + 1 >= tokens.length) return false;
        i += 1;
      } else if (flag === '\\m' || flag === '\\n' || flag === '\\h') {
        continue;
      } else {
        return false;
      }
      continue;
    }
    if (target !== null) return false;
    target = token;
  }

  if (target !== null) return isDocxHyperlinkTarget(target);

  return hasBookmarkAnchor;
};

const checkFieldInstruction = (
  instruction: string
): SourceViolationInit | null => {
  const normalized = instruction.trim();
  const match = /^([A-Za-z_][A-Za-z0-9_]*)(?:[\s\u00A0]+([\s\S]*))?$/u.exec(
    normalized
  );

  if (!match) {
    return {
      detail: normalized.split(/\s+/u, 1)[0] || 'empty',
      feature: 'field-instruction',
    };
  }
  const name = match[1].toUpperCase();
  const rest = match[2] ?? '';

  if (!RECOGNIZED_FIELDS.has(name)) {
    return { detail: name, feature: 'field-instruction' };
  }
  if (name === 'HYPERLINK' && !isAllowedHyperlinkField(rest)) {
    return { detail: 'HYPERLINK', feature: 'field-instruction' };
  }

  return null;
};

const wordAttribute = (tag: SaxesTagNS, local: string) =>
  Object.values(tag.attributes).find(
    (attribute) => isWordNamespace(attribute.uri) && attribute.local === local
  )?.value;

/** Collects the first non-passive markup of one XML part during its SAX pass. */
export const createDocxMarkupInspector = (part: string) => {
  const isReviewPart = isCustomXmlItem(part);
  const namespaces = isReviewPart ? REVIEW_PART_NAMESPACES : PASSIVE_NAMESPACES;
  let first: DocxSourceViolation | null = null;
  let reviewElements = 0;
  const nonHyperlinkRelIds = new Set<string>();
  // Complex fields nest; each frame collects its own instruction text.
  const fields: Array<{ instruction: string; open: boolean }> = [];
  let instructionDepth = 0;
  const fail = (init: SourceViolationInit) => {
    first ??= violation(part, init);
  };
  const checkInstruction = (instruction: string) => {
    const issue = checkFieldInstruction(instruction);

    if (issue) fail(issue);
  };
  const openField = (tag: SaxesTagNS) => {
    const type = wordAttribute(tag, 'fldCharType');
    const field = fields.at(-1);

    if (type === 'begin') {
      fields.push({ instruction: '', open: true });
    } else if (type === 'separate' && field?.open) {
      field.open = false;
      checkInstruction(field.instruction);
    } else if (type === 'end' && field) {
      fields.pop();
      if (field.open) checkInstruction(field.instruction);
    } else {
      fail({ feature: 'field-instruction' });
    }
  };

  return {
    close(tag: SaxesTagNS) {
      if (
        instructionDepth > 0 &&
        isWordNamespace(tag.uri) &&
        (tag.local === 'instrText' || tag.local === 'delInstrText')
      ) {
        instructionDepth -= 1;
      }
    },
    comment() {
      if (isReviewPart) {
        fail({ detail: 'comment', feature: 'markup' });
      }
    },
    finish() {
      if (fields.length > 0) fail({ feature: 'field-instruction' });

      return first;
    },
    nonHyperlinkRelIds(): ReadonlySet<string> {
      return nonHyperlinkRelIds;
    },
    open(tag: SaxesTagNS) {
      const isAllowedHyperlinkElement =
        (isWordNamespace(tag.uri) && tag.local === 'hyperlink') ||
        (isDrawingMlNamespace(tag.uri) &&
          (tag.local === 'hlinkClick' || tag.local === 'hlinkHover'));

      for (const attribute of Object.values(tag.attributes)) {
        if (isRelationshipNamespace(attribute.uri)) {
          if (attribute.local === 'link') {
            fail({ detail: tag.local, feature: 'resource-url' });
          }
          if (!isAllowedHyperlinkElement && attribute.value) {
            nonHyperlinkRelIds.add(attribute.value);
          }
        }
      }
      if (first) return;
      if (!namespaces.has(tag.uri)) {
        fail({ detail: tag.uri || tag.name, feature: 'markup' });

        return;
      }
      if (isReviewPart) {
        reviewElements += 1;
        const hasExtraAttr = Object.values(tag.attributes).some(
          (attribute) =>
            attribute.uri !== XMLNS_NAMESPACE &&
            attribute.name !== 'xmlns' &&
            attribute.prefix !== 'xmlns'
        );

        if (reviewElements > 1 || tag.local !== 'review' || hasExtraAttr) {
          fail({ detail: tag.local, feature: 'markup' });
        }

        return;
      }
      if (ACTIVE_ELEMENTS.get(canonicalNamespace(tag.uri))?.has(tag.local)) {
        fail({ detail: tag.local, feature: 'active-content' });

        return;
      }
      if (
        VML_NAMESPACES.has(tag.uri) &&
        Object.values(tag.attributes).some(
          (attribute) =>
            attribute.uri !== XMLNS_NAMESPACE &&
            VML_URL_ATTRIBUTES.has(attribute.local)
        )
      ) {
        fail({ detail: tag.local, feature: 'resource-url' });

        return;
      }
      if (!isWordNamespace(tag.uri)) return;
      if (tag.local === 'fldSimple') {
        checkInstruction(wordAttribute(tag, 'instr') ?? '');
      } else if (tag.local === 'fldChar') {
        openField(tag);
      } else if (tag.local === 'instrText' || tag.local === 'delInstrText') {
        if (fields.at(-1)?.open) instructionDepth += 1;
        else fail({ feature: 'field-instruction' });
      }
    },
    processingInstruction() {
      fail({ feature: 'processing-instruction' });
    },
    text(text: string) {
      const field = fields.at(-1);

      if (instructionDepth > 0 && field?.open) field.instruction += text;
    },
  };
};
