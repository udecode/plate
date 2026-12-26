import type { DocxRunMarks } from '../../internal/docxMappingTypes.internal';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  dropProperty,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  isFilledDrawingShape,
  isFilledVmlShape,
  MC_NS,
  VML_NS,
  type FieldState,
} from './readWordHelpers';
import { readDrawingImage, readVmlImage } from './readWordImages.internal';
import {
  activeFieldTarget,
  handleFldCharInRun,
  handleInstrTextInRun,
  inActiveFieldInstruction,
  inActiveHyperlinkField,
} from './readWordRunFields.internal';
import { decodeSymbolElement } from './readWordSymbolMap.internal';
import type { WordInlineNode } from './readWordTypes';
import type { ResolvedParagraphStyle } from './wordStyles';

export type InlineContainerReader = (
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
