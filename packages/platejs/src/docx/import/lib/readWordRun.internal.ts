import type { DocxRunMarks } from '../../internal/docxMappingTypes.internal';
import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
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
  pushHyperlinkInlines,
  readDrawingImage,
  readVmlImage,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  collectWordInlinePlainText,
  decodeSymbolElement,
  isFilledDrawingShape,
  isFilledVmlShape,
  MC_NS,
  parseHyperlinkFieldInstruction,
  VML_NS,
  type ActiveFieldFrame,
  type FieldState,
} from './readWordHelpers';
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

const collectTextBoxParagraphs = (
  ctx: ReadWordStoryContext,
  txbxContent: XmlElement,
  outInlines: WordInlineNode[],
  paragraphStyle: ResolvedParagraphStyle,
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
    const boxPPr = wordChild(child, 'pPr');
    const boxStyle = ctx.styles.resolveParagraph(boxPPr, false);

    readInlineContainer(ctx, child, outInlines, boxStyle, inHyperlink);
  }
  void paragraphStyle;
};

export const handleAlternateContentInRun = (
  ctx: ReadWordStoryContext,
  alternate: XmlElement,
  out: WordInlineNode[],
  paragraphStyle: ResolvedParagraphStyle,
  inHyperlink: boolean,
  readInlineContainer: InlineContainerReader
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

    if (hasFilledBox) dropProperty(ctx, 'background-color');
    const box = fallbackBox ?? choiceBox;

    if (box) {
      collectTextBoxParagraphs(
        ctx,
        box,
        out,
        paragraphStyle,
        inHyperlink,
        readInlineContainer
      );
    }

    return;
  }

  const choiceDrawing = choice
    ? xmlElements(choice).find((el) => isWordElement(el, 'drawing'))
    : undefined;
  const fallbackPict = fallback
    ? xmlElements(fallback).find((el) => isWordElement(el, 'pict'))
    : undefined;
  const fallbackDrawing = fallback
    ? xmlElements(fallback).find((el) => isWordElement(el, 'drawing'))
    : undefined;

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

    if (img) {
      out.push(img);
    } else if (!beforeSawImage && !ctx.sawImage) {
      ctx.sawUnsupportedDrawing = true;
    }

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
      const fldType = wordAttr(child, 'fldCharType');

      if (fldType === 'begin') {
        const frame: ActiveFieldFrame = {
          inResult: false,
          instrText: '',
          inventoryStarts:
            child.startCodeUnit !== undefined ? [child.startCodeUnit] : [],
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
      } else if (fldType === 'end') {
        const popped = fieldState.stack.pop();

        if (popped && child.startCodeUnit !== undefined) {
          popped.inventoryStarts.push(child.startCodeUnit);
        }

        if (popped?.checkboxChecked !== undefined) {
          activeFieldTarget(out, fieldState).push({
            checked: popped.checkboxChecked,
            kind: 'checkbox',
            revisions: currentRevisions(ctx),
          });
        } else if (popped?.linkUrl && popped.linkChildren) {
          pushHyperlinkInlines(
            ctx,
            activeFieldTarget(out, fieldState),
            popped.linkChildren,
            popped.linkUrl
          );
        } else if (popped?.wordFieldInstruction && popped.wordFieldChildren) {
          if (ctx.preserveWordFields) {
            for (const s of popped.inventoryStarts) {
              ctx.consumedInventoryStarts.add(s);
            }
          }
          activeFieldTarget(out, fieldState).push({
            instruction: popped.wordFieldInstruction,
            ...(popped.inventoryStarts.length > 0
              ? { inventoryStarts: [...popped.inventoryStarts] }
              : {}),
            kind: 'wordField',
            revisions: currentRevisions(ctx),
            text: collectWordInlinePlainText(popped.wordFieldChildren),
          });
        } else if (
          popped &&
          !popped.inResult &&
          fieldState.stack.length === 0 &&
          isAllowedDynamicWordFieldInstruction(popped.instrText)
        ) {
          if (ctx.preserveWordFields) {
            for (const s of popped.inventoryStarts) {
              ctx.consumedInventoryStarts.add(s);
            }
          }
          activeFieldTarget(out, fieldState).push({
            instruction: popped.instrText.trim(),
            ...(popped.inventoryStarts.length > 0
              ? { inventoryStarts: [...popped.inventoryStarts] }
              : {}),
            kind: 'wordField',
            revisions: currentRevisions(ctx),
            text: '',
          });
        }
      }
      continue;
    }

    if (
      isWordElement(child, 'instrText') ||
      isWordElement(child, 'delInstrText')
    ) {
      const top = fieldState.stack.at(-1);

      if (top && !top.inResult) {
        if (child.startCodeUnit !== undefined) {
          top.inventoryStarts.push(child.startCodeUnit);
        }
        top.instrText += xmlTextContent(child);
      }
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
    if (isWordElement(child, 'annotationRef')) {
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
    if (isWordElement(child, 'drawing')) {
      flushRunText();
      const txbx = xmlElements(child).find((el) =>
        isWordElement(el, 'txbxContent')
      );

      if (txbx) {
        if (xmlElements(child).some(isFilledDrawingShape)) {
          dropProperty(ctx, 'background-color');
        }
        collectTextBoxParagraphs(
          ctx,
          txbx,
          out,
          paragraphStyle,
          inHyperlink,
          readInlineContainer
        );
      } else {
        const img = readDrawingImage(
          ctx,
          child,
          inHyperlink || inActiveHyperlinkField(fieldState)
        );

        if (img) activeFieldTarget(out, fieldState).push(img);
      }
      continue;
    }
    if (isWordElement(child, 'pict')) {
      flushRunText();
      const txbx = xmlElements(child).find((el) =>
        isWordElement(el, 'txbxContent')
      );

      if (txbx) {
        if (xmlElements(child).some(isFilledVmlShape)) {
          dropProperty(ctx, 'background-color');
        }
        collectTextBoxParagraphs(
          ctx,
          txbx,
          out,
          paragraphStyle,
          inHyperlink,
          readInlineContainer
        );
      } else {
        const img = readVmlImage(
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
      const txbx = xmlElements(child).find((el) =>
        isWordElement(el, 'txbxContent')
      );

      if (txbx) {
        if (xmlElements(child).some(isFilledVmlShape)) {
          dropProperty(ctx, 'background-color');
        }
        collectTextBoxParagraphs(
          ctx,
          txbx,
          out,
          paragraphStyle,
          inHyperlink,
          readInlineContainer
        );
      } else if (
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

  if (emittedVisibleInRun && !resolved.hidden) {
    for (const feature of resolved.dropped) {
      dropProperty(ctx, feature);
    }
  } else if (droppedSymbolInRun && !resolved.hidden) {
    for (const feature of resolved.dropped) {
      dropProperty(ctx, feature);
    }
    if (resolved.marks.color !== undefined) dropProperty(ctx, 'text-color');
    if (
      resolved.marks.backgroundColor !== undefined ||
      resolved.marks.highlight
    ) {
      dropProperty(ctx, 'background-color');
    }
  }
};
