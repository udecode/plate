import type { DocxRunMarks } from '../../internal/docxMappingTypes.internal';
import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import {
  wordAttr,
  wordChild,
  xmlTextContent,
  type XmlElement,
  isWordElement,
  xmlChildElements,
  xmlElements,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  pushHyperlinkInlines,
  type ReadWordStoryContext,
  dropProperty,
} from './readWordContext.internal';
import {
  collectWordInlinePlainText,
  parseHyperlinkFieldInstruction,
  type ActiveFieldFrame,
  type FieldState,
  isFilledDrawingShape,
  isFilledVmlShape,
  MC_NS,
  VML_NS,
} from './readWordHelpers';
import { readDrawingImage, readVmlImage } from './readWordImages.internal';
import type { WordInlineNode } from './readWordTypes';
import type { ResolvedParagraphStyle } from './wordStyles';

export const activeFieldTarget = (
  out: WordInlineNode[],
  fieldState: FieldState
): WordInlineNode[] => {
  for (let i = fieldState.stack.length - 1; i >= 0; i -= 1) {
    const frame = fieldState.stack[i];

    if (frame.inResult && frame.linkChildren) return frame.linkChildren;
    if (frame.inResult && frame.wordFieldChildren) {
      return frame.wordFieldChildren;
    }
  }

  return out;
};

const inActiveFieldInstruction = (fieldState: FieldState): boolean =>
  fieldState.stack.some((frame) => !frame.inResult);

export const inActiveHyperlinkField = (fieldState: FieldState): boolean =>
  fieldState.stack.some((frame) => frame.inResult && frame.linkUrl);

const handleFldCharInRun = (
  ctx: ReadWordStoryContext,
  child: XmlElement,
  out: WordInlineNode[],
  fieldState: FieldState
) => {
  const fldType = wordAttr(child, 'fldCharType');

  if (fldType === 'begin') {
    const frame: ActiveFieldFrame = {
      inResult: false,
      instrText: '',
      inventoryStarts:
        child.startCodeUnit !== undefined ? [child.startCodeUnit] : [],
    };
    const checkBox = wordChild(wordChild(child, 'ffData'), 'checkBox');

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

    return;
  }

  if (fldType === 'separate') {
    const top = fieldState.stack.at(-1);

    if (top && !top.inResult) {
      if (child.startCodeUnit !== undefined) {
        top.inventoryStarts.push(child.startCodeUnit);
      }
      top.inResult = true;
      const linkUrl = parseHyperlinkFieldInstruction(top.instrText);

      if (linkUrl) {
        top.linkUrl = linkUrl;
        top.linkChildren = [];
      } else if (
        top.checkboxChecked === undefined &&
        fieldState.stack.length === 1 &&
        isAllowedDynamicWordFieldInstruction(top.instrText)
      ) {
        top.wordFieldInstruction = top.instrText.trim();
        top.wordFieldChildren = [];
      }
    }

    return;
  }

  if (fldType !== 'end') return;

  const popped = fieldState.stack.pop();

  if (!popped) return;
  if (child.startCodeUnit !== undefined) {
    popped.inventoryStarts.push(child.startCodeUnit);
  }

  const pushWordField = (instruction: string, text: string) => {
    if (ctx.preserveWordFields) {
      for (const s of popped.inventoryStarts) {
        ctx.consumedInventoryStarts.add(s);
      }
    }
    activeFieldTarget(out, fieldState).push({
      instruction,
      ...(popped.inventoryStarts.length > 0
        ? { inventoryStarts: [...popped.inventoryStarts] }
        : {}),
      kind: 'wordField',
      revisions: currentRevisions(ctx),
      text,
    });
  };

  if (popped.checkboxChecked !== undefined) {
    activeFieldTarget(out, fieldState).push({
      checked: popped.checkboxChecked,
      kind: 'checkbox',
      revisions: currentRevisions(ctx),
    });
  } else if (popped.linkUrl && popped.linkChildren) {
    pushHyperlinkInlines(
      ctx,
      activeFieldTarget(out, fieldState),
      popped.linkChildren,
      popped.linkUrl
    );
  } else if (popped.wordFieldInstruction && popped.wordFieldChildren) {
    pushWordField(
      popped.wordFieldInstruction,
      collectWordInlinePlainText(popped.wordFieldChildren)
    );
  } else if (
    !popped.inResult &&
    fieldState.stack.length === 0 &&
    isAllowedDynamicWordFieldInstruction(popped.instrText)
  ) {
    pushWordField(popped.instrText.trim(), '');
  }
};

const handleInstrTextInRun = (child: XmlElement, fieldState: FieldState) => {
  const top = fieldState.stack.at(-1);

  if (top && !top.inResult) {
    if (child.startCodeUnit !== undefined) {
      top.inventoryStarts.push(child.startCodeUnit);
    }
    top.instrText += xmlTextContent(child);
  }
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

type InlineContainerReader = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  out: WordInlineNode[],
  paragraphStyle: ResolvedParagraphStyle,
  inHyperlink: boolean,
  incomingFieldState?: FieldState
) => void;

const RUN_CHAR_TOKENS = new Map<string, string>([
  ['noBreakHyphen', '\u2011'],
  ['softHyphen', '\u00AD'],
  ['tab', '\t'],
]);

const findWordDescendant = (
  root: XmlElement | undefined,
  local: string
): XmlElement | undefined =>
  root ? xmlElements(root).find((el) => isWordElement(el, local)) : undefined;

const collectTextBoxParagraphs = (
  ctx: ReadWordStoryContext,
  txbxContent: XmlElement,
  outInlines: WordInlineNode[],
  inHyperlink: boolean,
  readInlineContainer: InlineContainerReader
) => {
  let first = true;

  for (const child of xmlChildElements(txbxContent)) {
    if (!isWordElement(child, 'p')) continue;
    if (!first) {
      outInlines.push({
        kind: 'text',
        marks: {},
        revisions: currentRevisions(ctx),
        text: '\n',
      });
    }
    first = false;
    readInlineContainer(
      ctx,
      child,
      outInlines,
      ctx.styles.resolveParagraph(wordChild(child, 'pPr'), false),
      inHyperlink
    );
  }
};

const emitTextBoxInlines = (
  ctx: ReadWordStoryContext,
  container: XmlElement,
  isFilledShape: (el: XmlElement) => boolean,
  out: WordInlineNode[],
  inHyperlink: boolean,
  readInlineContainer: InlineContainerReader
): boolean => {
  const descendants = xmlElements(container);
  const txbx = descendants.find((el) => isWordElement(el, 'txbxContent'));

  if (!txbx) return false;
  if (descendants.some(isFilledShape)) dropProperty(ctx, 'background-color');
  collectTextBoxParagraphs(ctx, txbx, out, inHyperlink, readInlineContainer);

  return true;
};

export const handleAlternateContentInRun = (
  ctx: ReadWordStoryContext,
  alternate: XmlElement,
  out: WordInlineNode[],
  paragraphStyle: ResolvedParagraphStyle,
  inHyperlink: boolean,
  readInlineContainer: InlineContainerReader
) => {
  const children = xmlChildElements(alternate);
  const choice = children.find(
    (child) => child.uri === MC_NS && child.local === 'Choice'
  );
  const fallback = children.find(
    (child) => child.uri === MC_NS && child.local === 'Fallback'
  );
  const box =
    findWordDescendant(fallback, 'txbxContent') ??
    findWordDescendant(choice, 'txbxContent');

  if (box) {
    if (
      (choice && xmlElements(choice).some(isFilledDrawingShape)) ||
      (fallback && xmlElements(fallback).some(isFilledVmlShape))
    ) {
      dropProperty(ctx, 'background-color');
    }
    collectTextBoxParagraphs(ctx, box, out, inHyperlink, readInlineContainer);

    return;
  }

  const choiceDrawing = findWordDescendant(choice, 'drawing');
  const fallbackPict = findWordDescendant(fallback, 'pict');
  const fallbackDrawing = findWordDescendant(fallback, 'drawing');

  if (choiceDrawing || fallbackPict || fallbackDrawing) {
    const beforeSawImage = ctx.sawImage;
    const img =
      (choiceDrawing
        ? readDrawingImage(ctx, choiceDrawing, inHyperlink, false)
        : null) ??
      (fallbackPict
        ? readVmlImage(ctx, fallbackPict, inHyperlink, false)
        : null) ??
      (fallbackDrawing
        ? readDrawingImage(ctx, fallbackDrawing, inHyperlink, false)
        : null);

    if (img) out.push(img);
    else if (!beforeSawImage && !ctx.sawImage) ctx.sawUnsupportedDrawing = true;

    return;
  }

  const chosen = fallback ?? choice;

  if (chosen) {
    readInlineContainer(ctx, chosen, out, paragraphStyle, inHyperlink);
  }
};

export const extractRunContent = (
  ctx: ReadWordStoryContext,
  run: XmlElement,
  rPr: XmlElement | undefined,
  paragraphStyle: ResolvedParagraphStyle,
  inHyperlink: boolean,
  out: WordInlineNode[],
  fieldState: FieldState,
  readInlineContainer: InlineContainerReader,
  formatRevision?: Readonly<{ id: string; previousMarks: DocxRunMarks }>
) => {
  const resolved = ctx.styles.resolveRun(
    rPr,
    paragraphStyle,
    inHyperlink || inActiveHyperlinkField(fieldState),
    ctx.currentCellBackgroundHex
  );

  if (resolved.nameValPrefixWarning) ctx.sawNameValPrefix = true;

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
      ctx.sawHiddenText = true;
    } else {
      activeFieldTarget(out, fieldState).push({
        ...(formatRevision ? { formatRevision } : {}),
        kind: 'text',
        marks: resolved.marks,
        revisions: currentRevisions(ctx),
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
      handleFldCharInRun(ctx, child, out, fieldState);
      continue;
    }

    if (
      isWordElement(child, 'instrText') ||
      isWordElement(child, 'delInstrText')
    ) {
      handleInstrTextInRun(child, fieldState);
      continue;
    }

    if (inActiveFieldInstruction(fieldState)) continue;

    if (isWordElement(child, 't') || isWordElement(child, 'delText')) {
      const text = xmlTextContent(child);

      if (text.length > 0) {
        runText += text;
        emittedVisibleInRun = true;
      }
      continue;
    }
    if (isWordElement(child)) {
      const charToken = RUN_CHAR_TOKENS.get(child.local);

      if (charToken !== undefined) {
        runText += charToken;
        emittedVisibleInRun = true;
        continue;
      }
    }
    if (isWordElement(child, 'br') || isWordElement(child, 'cr')) {
      if (
        isWordElement(child, 'br') &&
        wordAttr(child, 'type')?.trim().toLowerCase() === 'page'
      ) {
        flushRunText();
        activeFieldTarget(out, fieldState).push({
          kind: 'pageBreak',
          revisions: currentRevisions(ctx),
        });
        continue;
      }
      runText += '\n';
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
        ctx.sawDroppedSymbol = true;
      }
      continue;
    }
    if (isWordElement(child, 'commentReference')) {
      const id = wordAttr(child, 'id');

      if (id) {
        ctx.referencedComments.add(id);
        flushRunText();
        activeFieldTarget(out, fieldState).push({
          id,
          kind: 'commentRef',
          revisions: currentRevisions(ctx),
        });
      }
      continue;
    }
    if (isWordElement(child, 'annotationRef')) continue;
    if (isWordElement(child, 'footnoteRef')) {
      flushRunText();
      fieldState.stripSpaceAfterFootnoteRef = true;
      continue;
    }
    if (isWordElement(child, 'footnoteReference')) {
      flushRunText();
      const id = wordAttr(child, 'id');

      if (id && ctx.footnoteIds?.has(id)) {
        ctx.referencedFootnotes.add(id);
        out.push({
          kind: 'footnoteReference',
          ref: id,
          revisions: currentRevisions(ctx),
        });
      } else if (!ctx.suppressMissingFootnoteRefDiagnostic) {
        ctx.sawUnresolvedFootnote = true;
      }
      continue;
    }
    if (isWordElement(child, 'endnoteReference')) {
      if (!ctx.suppressMissingEndnoteRefDiagnostic) {
        ctx.sawUnresolvedEndnote = true;
      }
      continue;
    }
    if (isWordElement(child, 'drawing') || isWordElement(child, 'pict')) {
      flushRunText();
      const isDrawing = child.local === 'drawing';

      if (
        !emitTextBoxInlines(
          ctx,
          child,
          isDrawing ? isFilledDrawingShape : isFilledVmlShape,
          out,
          inHyperlink,
          readInlineContainer
        )
      ) {
        const img = (isDrawing ? readDrawingImage : readVmlImage)(
          ctx,
          child,
          inHyperlink || inActiveHyperlinkField(fieldState)
        );

        if (img) activeFieldTarget(out, fieldState).push(img);
      }
      continue;
    }
    if (isWordElement(child, 'object')) {
      flushRunText();
      if (
        !emitTextBoxInlines(
          ctx,
          child,
          isFilledVmlShape,
          out,
          inHyperlink,
          readInlineContainer
        ) &&
        xmlElements(child).some(
          (el) => el.uri === VML_NS && el.local === 'imagedata'
        )
      ) {
        ctx.sawImage = true;
      }
      continue;
    }
    if (child.uri === MC_NS && child.local === 'AlternateContent') {
      flushRunText();
      handleAlternateContentInRun(
        ctx,
        child,
        activeFieldTarget(out, fieldState),
        paragraphStyle,
        inHyperlink || inActiveHyperlinkField(fieldState),
        readInlineContainer
      );
    }
  }

  flushRunText();

  if (!resolved.hidden && (emittedVisibleInRun || droppedSymbolInRun)) {
    for (const feature of resolved.dropped) dropProperty(ctx, feature);
    if (!emittedVisibleInRun && droppedSymbolInRun) {
      if (resolved.marks.color !== undefined) dropProperty(ctx, 'text-color');
      if (
        resolved.marks.backgroundColor !== undefined ||
        resolved.marks.highlight
      ) {
        dropProperty(ctx, 'background-color');
      }
    }
  }
};
