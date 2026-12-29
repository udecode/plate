import { docxUnsupportedContent } from '../../internal/diagnostics';
import type { DocxRunMarks } from '../../internal/docxMappingTypes.internal';
import { contentTypeFor } from '../../internal/packageParts';
import { dequal } from '../../internal/plateAdapter.internal';
import { detectRasterType } from '../../internal/sourceEligibility';
import { bytesToBase64, emuToPx } from '../../internal/units';
import {
  commentBoundary,
  hyperlinkDestination,
  isAllowedDynamicWordFieldInstruction,
} from '../../internal/wordFields';
import { ommlElementToTex } from '../../internal/wordMath';
import {
  isWordElement,
  readRevisionWrapperKind,
  RELATIONSHIPS_NAMESPACE,
  relIdAttr,
  STRICT_RELATIONSHIPS_NAMESPACE,
  wordAttr,
  wordChild,
  wordValue,
  xmlChildElements,
  type XmlElement,
  xmlElements,
  xmlGetAttribute,
  xmlTextContent,
} from '../../internal/xmlTree';
import {
  collectWordInlinePlainText,
  currentRevisions,
  DRAWING_NS_SET,
  dropProperty,
  findCheckboxInSdtPr,
  handleBookmarkElement,
  handleMoveRangeElement,
  isFilledDrawingShape,
  isFilledVmlShape,
  isMathEl,
  MC_NS,
  OFFICE_VML_NS,
  parseHyperlinkFieldInstruction,
  PIC_NS_SET,
  pushHyperlinkInlines,
  type ReadWordStoryContext,
  recordConsumedElement,
  registerRevision,
  registerRevisionWrapper,
  VML_NS,
  type WordInlineNode,
  WP_NS_SET,
} from './readWordDocument';
import type { ResolvedParagraphStyle } from './wordStyles';

type ActiveFieldFrame = {
  checkboxChecked?: boolean;
  inResult: boolean;
  instrText: string;
  inventoryStarts: number[];
  linkChildren?: WordInlineNode[];
  linkUrl?: string;
  wordFieldChildren?: WordInlineNode[];
  wordFieldInstruction?: string;
};
type FieldState = {
  stack: ActiveFieldFrame[];
  stripSpaceAfterFootnoteRef?: boolean;
};

const activeTarget = (
  out: WordInlineNode[],
  fs: FieldState
): WordInlineNode[] => {
  for (let i = fs.stack.length - 1; i >= 0; i -= 1) {
    const f = fs.stack[i];
    if (f.inResult && f.linkChildren) return f.linkChildren;
    if (f.inResult && f.wordFieldChildren) return f.wordFieldChildren;
  }
  return out;
};
const inFieldInstr = (fs: FieldState) => fs.stack.some((f) => !f.inResult);
const inLinkField = (fs: FieldState) =>
  fs.stack.some((f) => f.inResult && f.linkUrl);

const resolveEmbeddedImage = (
  ctx: ReadWordStoryContext,
  relId: string | undefined,
  alt: string | undefined,
  widthPx: number | undefined,
  heightPx: number | undefined,
  inHyperlink: boolean
): Extract<WordInlineNode, { kind: 'inlineImageBlock' }> | null => {
  if (ctx.inFormatChangeDeletePass > 0) return null;
  const fail = () => {
    ctx.sawImage = true;
    return null;
  };
  if (!ctx.allowImages || !ctx.images || !ctx.entries || !relId) return fail();
  const rel = ctx.images.get(relId);
  if (!rel || rel.external || !rel.targetPart) return fail();
  const bytes = ctx.entries.get(rel.targetPart);
  if (
    !bytes ||
    bytes.byteLength === 0 ||
    bytes.byteLength > ctx.limits.maxImageBytes
  ) {
    return fail();
  }

  const detectedMime = detectRasterType(bytes);
  const declaredMime = ctx.contentTypes
    ? contentTypeFor(ctx.contentTypes, rel.targetPart)
    : undefined;
  if (
    !detectedMime ||
    (declaredMime &&
      declaredMime !== detectedMime &&
      !(declaredMime === 'image/jpg' && detectedMime === 'image/jpeg'))
  ) {
    return fail();
  }

  let dataUrl = ctx.imageBudget.dataUrls.get(rel.targetPart);
  if (!dataUrl) {
    if (!ctx.imageBudget.chargedParts.has(rel.targetPart)) {
      if (
        ctx.imageBudget.totalBytes + bytes.byteLength >
        ctx.limits.maxTotalImageBytes
      ) {
        return fail();
      }
      ctx.imageBudget.chargedParts.add(rel.targetPart);
      ctx.imageBudget.totalBytes += bytes.byteLength;
    }
    const offload = ctx.imageBudget.blobOffload;
    if (
      offload &&
      (bytes.byteLength > offload.inlineThresholdBytes ||
        offload.inlineTotalBytes + bytes.byteLength >
          offload.maxInlineTotalBytes)
    ) {
      const placeholder = `https://docx-blob.invalid/${offload.nonce}/${offload.offloadedParts.size}/${encodeURIComponent(rel.targetPart)}`;
      offload.offloadedParts.set(
        rel.targetPart,
        Object.freeze({
          bytes: bytes.slice(),
          mimeType: detectedMime,
          placeholder,
        })
      );
      dataUrl = placeholder;
    } else {
      if (offload) offload.inlineTotalBytes += bytes.byteLength;
      dataUrl = `data:${detectedMime};base64,${bytesToBase64(bytes)}`;
    }
    ctx.imageBudget.dataUrls.set(rel.targetPart, dataUrl);
  }
  if (inHyperlink) ctx.sawLinkedImage = true;
  const trimmedAlt = alt?.trim() || undefined;
  return {
    ...(trimmedAlt ? { alt: trimmedAlt } : {}),
    ...(heightPx === undefined ? {} : { heightPx }),
    kind: 'inlineImageBlock',
    revisions: ctx.activeRevisions.filter((r) => {
      const k = ctx.revisionsById.get(r.id)?.kind;
      return k !== 'rPrChange' && k !== 'pPrChange';
    }),
    url: dataUrl,
    ...(widthPx === undefined ? {} : { widthPx }),
  };
};

const readDrawingImage = (
  ctx: ReadWordStoryContext,
  drawingEl: XmlElement,
  inHyperlink: boolean,
  reportUnsupported = true
) => {
  const desc = xmlElements(drawingEl);
  const picEl = desc.find((el) => PIC_NS_SET.has(el.uri) && el.local === 'pic');
  if (!picEl) {
    if (desc.some((el) => DRAWING_NS_SET.has(el.uri) && el.local === 'blip')) {
      ctx.sawImage = true;
    } else if (reportUnsupported) ctx.sawUnsupportedDrawing = true;
    return null;
  }
  const picDesc = xmlElements(picEl);
  const blip = picDesc.find(
    (el) => DRAWING_NS_SET.has(el.uri) && el.local === 'blip'
  );
  if (!blip) {
    if (reportUnsupported) ctx.sawUnsupportedDrawing = true;
    return null;
  }
  const embedId =
    xmlGetAttribute(blip, 'embed', RELATIONSHIPS_NAMESPACE) ??
    xmlGetAttribute(blip, 'embed', STRICT_RELATIONSHIPS_NAMESPACE);
  if (!embedId) {
    ctx.sawImage = true;
    return null;
  }
  const extent = desc.find(
    (el) => WP_NS_SET.has(el.uri) && el.local === 'extent'
  );
  const docPr = desc.find(
    (el) => WP_NS_SET.has(el.uri) && el.local === 'docPr'
  );
  const cNvPr = picDesc.find(
    (el) => PIC_NS_SET.has(el.uri) && el.local === 'cNvPr'
  );
  const alt =
    xmlGetAttribute(docPr, 'descr')?.trim() ||
    xmlGetAttribute(docPr, 'title')?.trim() ||
    xmlGetAttribute(cNvPr, 'descr')?.trim() ||
    xmlGetAttribute(cNvPr, 'title')?.trim() ||
    undefined;
  return resolveEmbeddedImage(
    ctx,
    embedId,
    alt,
    emuToPx(xmlGetAttribute(extent, 'cx')),
    emuToPx(xmlGetAttribute(extent, 'cy')),
    inHyperlink
  );
};

const readVmlImage = (
  ctx: ReadWordStoryContext,
  pictEl: XmlElement,
  inHyperlink: boolean,
  reportUnsupported = true
) => {
  const desc = xmlElements(pictEl);
  const imageData = desc.find(
    (el) => el.uri === VML_NS && el.local === 'imagedata'
  );
  if (!imageData) {
    const shapes =
      ctx.container.local === 'hdr'
        ? desc.filter((el) => el.uri === VML_NS && el.local === 'shape')
        : [];
    const wmOnly =
      shapes.length > 0 &&
      shapes.every(
        (s) =>
          (xmlGetAttribute(s, 'id') ?? '').startsWith(
            'PowerPlusWaterMarkObject'
          ) &&
          xmlChildElements(s).some(
            (c) =>
              c.uri === VML_NS &&
              c.local === 'textpath' &&
              Boolean(xmlGetAttribute(c, 'string')?.trim())
          )
      );
    if (reportUnsupported && !wmOnly) ctx.sawUnsupportedDrawing = true;
    return null;
  }
  const relId =
    relIdAttr(imageData) ??
    xmlGetAttribute(imageData, 'relid', OFFICE_VML_NS) ??
    xmlGetAttribute(imageData, 'relid');
  const shape = desc.find((el) => el.uri === VML_NS && el.local === 'shape');
  const alt =
    xmlGetAttribute(shape, 'alt')?.trim() ||
    xmlGetAttribute(imageData, 'title', OFFICE_VML_NS)?.trim() ||
    xmlGetAttribute(imageData, 'title')?.trim() ||
    undefined;
  return resolveEmbeddedImage(
    ctx,
    relId,
    alt,
    undefined,
    undefined,
    inHyperlink
  );
};

const SYMBOL_GLYPHS_RAW =
  '22∀ 24∃ 27∋ 2a∗ 2d− 40≅ 41Α 42Β 43Χ 44Δ 45Ε 46Φ 47Γ 48Η 49Ι 4aϑ 4bΚ 4cΛ 4dΜ 4eΝ 4fΟ 50Π 51Θ 52Ρ 53Σ 54Τ 55Υ 56ς 57Ω 58Ξ 59Ψ 5aΖ 5c∴ 5e⊥ 60\uF8E5 61α 62β 63χ 64δ 65ε 66φ 67γ 68η 69ι 6aϕ 6bκ 6cλ 6dμ 6eν 6fο 70π 71θ 72ρ 73σ 74τ 75υ 76ϖ 77ω 78ξ 79ψ 7aζ 7e∼ a0€ a1ϒ a2′ a3≤ a4⁄ a5∞ a6ƒ a7♣ a8♦ a9♥ aa♠ ab↔ ac← ad↑ ae→ af↓ b0° b1± b2″ b3≥ b4× b5∝ b6∂ b7• b8÷ b9≠ ba≡ bb≈ bc… c0ℵ c1ℑ c2ℜ c3℘ c4⊗ c5⊕ c6∅ c7∩ c8∪ c9⊃ ca⊇ cb⊄ cc⊂ cd⊆ ce∈ cf∉ d0∠ d1∇ d2® d3© d4™ d5∏ d6√ d7⋅ d8¬ d9∧ da∨ db⇔ dc⇐ dd⇑ de⇒ df⇓ e0◊ e1〈 e5∑ f0\uF8FF f1〉 f2∫';
let symbolGlyphsCache: Map<number, string> | undefined;

const decodeSymbol = (sym: XmlElement): string => {
  const hex = wordAttr(sym, 'char');
  if (!hex) return '';
  const code = Number.parseInt(hex, 16);
  if (!Number.isFinite(code) || code <= 0 || code > 0x10_ff_ff) return '';
  if (wordAttr(sym, 'font')?.trim().toLowerCase() === 'symbol') {
    const low = code >= 0xf0_00 && code <= 0xf0_ff ? code - 0xf0_00 : code;
    symbolGlyphsCache ??= new Map(
      SYMBOL_GLYPHS_RAW.split(' ').map((entry) => [
        Number.parseInt(entry.slice(0, 2), 16),
        entry.slice(2),
      ])
    );
    return (
      symbolGlyphsCache.get(low) ??
      (low >= 0x20 && low <= 0x7e ? String.fromCodePoint(low) : '')
    );
  }
  return code >= 0xe0_00 && code <= 0xff_ff ? '' : String.fromCodePoint(code);
};

const RUN_CHARS: Readonly<Record<string, string>> = {
  noBreakHyphen: '\u2011',
  softHyphen: '\u00AD',
  tab: '\t',
};

const findWordDesc = (root: XmlElement | undefined, local: string) =>
  root ? xmlElements(root).find((e) => isWordElement(e, local)) : undefined;

const collectTextBox = (
  ctx: ReadWordStoryContext,
  txbx: XmlElement,
  out: WordInlineNode[],
  inHyperlink: boolean
) => {
  let first = true;
  for (const c of xmlChildElements(txbx)) {
    if (!isWordElement(c, 'p')) continue;
    if (!first) {
      out.push({
        kind: 'text',
        marks: {},
        revisions: currentRevisions(ctx),
        text: '\n',
      });
    }
    first = false;
    readInlineContainer(
      ctx,
      c,
      out,
      ctx.styles.resolveParagraph(wordChild(c, 'pPr'), false),
      inHyperlink
    );
  }
};

const emitTextBox = (
  ctx: ReadWordStoryContext,
  el: XmlElement,
  isFilled: (e: XmlElement) => boolean,
  out: WordInlineNode[],
  inHyperlink: boolean
) => {
  const desc = xmlElements(el);
  const txbx = desc.find((e) => isWordElement(e, 'txbxContent'));
  if (!txbx) return false;
  if (desc.some(isFilled)) dropProperty(ctx, 'background-color');
  collectTextBox(ctx, txbx, out, inHyperlink);
  return true;
};

const handleAlternateContent = (
  ctx: ReadWordStoryContext,
  alt: XmlElement,
  out: WordInlineNode[],
  pStyle: ResolvedParagraphStyle,
  inHyperlink: boolean
) => {
  const kids = xmlChildElements(alt);
  const choice = kids.find((c) => c.uri === MC_NS && c.local === 'Choice');
  const fallback = kids.find((c) => c.uri === MC_NS && c.local === 'Fallback');
  const box =
    findWordDesc(fallback, 'txbxContent') ??
    findWordDesc(choice, 'txbxContent');
  if (box) {
    if (
      (choice && xmlElements(choice).some(isFilledDrawingShape)) ||
      (fallback && xmlElements(fallback).some(isFilledVmlShape))
    ) {
      dropProperty(ctx, 'background-color');
    }
    collectTextBox(ctx, box, out, inHyperlink);
    return;
  }
  const cDraw = findWordDesc(choice, 'drawing');
  const fPict = findWordDesc(fallback, 'pict');
  const fDraw = findWordDesc(fallback, 'drawing');
  if (cDraw || fPict || fDraw) {
    const before = ctx.sawImage;
    const img =
      (cDraw ? readDrawingImage(ctx, cDraw, inHyperlink, false) : null) ??
      (fPict ? readVmlImage(ctx, fPict, inHyperlink, false) : null) ??
      (fDraw ? readDrawingImage(ctx, fDraw, inHyperlink, false) : null);
    if (img) out.push(img);
    else if (!before && !ctx.sawImage) ctx.sawUnsupportedDrawing = true;
    return;
  }
  const chosen = fallback ?? choice;
  if (chosen) readInlineContainer(ctx, chosen, out, pStyle, inHyperlink);
};

const handleFldChar = (
  ctx: ReadWordStoryContext,
  child: XmlElement,
  out: WordInlineNode[],
  fs: FieldState
) => {
  const type = wordAttr(child, 'fldCharType');
  if (type === 'begin') {
    const frame: ActiveFieldFrame = {
      inResult: false,
      instrText: '',
      inventoryStarts:
        child.startCodeUnit !== undefined ? [child.startCodeUnit] : [],
    };
    const cb = wordChild(wordChild(child, 'ffData'), 'checkBox');
    if (cb) {
      const ce = wordChild(cb, 'checked') ?? wordChild(cb, 'default');
      const v = wordAttr(ce, 'val');
      frame.checkboxChecked =
        ce !== undefined && v !== '0' && v?.toLowerCase() !== 'false';
    }
    fs.stack.push(frame);
  } else if (type === 'separate') {
    const top = fs.stack.at(-1);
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
        fs.stack.length === 1 &&
        isAllowedDynamicWordFieldInstruction(top.instrText)
      ) {
        top.wordFieldInstruction = top.instrText.trim();
        top.wordFieldChildren = [];
      }
    }
  } else if (type === 'end') {
    const popped = fs.stack.pop();
    if (!popped) return;
    if (child.startCodeUnit !== undefined) {
      popped.inventoryStarts.push(child.startCodeUnit);
    }
    const pushField = (instruction: string, text: string) => {
      if (ctx.preserveWordFields) {
        for (const s of popped.inventoryStarts) {
          ctx.consumedInventoryStarts.add(s);
        }
      }
      activeTarget(out, fs).push({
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
      activeTarget(out, fs).push({
        checked: popped.checkboxChecked,
        kind: 'checkbox',
        revisions: currentRevisions(ctx),
      });
    } else if (popped.linkUrl && popped.linkChildren) {
      pushHyperlinkInlines(
        ctx,
        activeTarget(out, fs),
        popped.linkChildren,
        popped.linkUrl
      );
    } else if (popped.wordFieldInstruction && popped.wordFieldChildren) {
      pushField(
        popped.wordFieldInstruction,
        collectWordInlinePlainText(popped.wordFieldChildren)
      );
    } else if (
      !popped.inResult &&
      fs.stack.length === 0 &&
      isAllowedDynamicWordFieldInstruction(popped.instrText)
    ) {
      pushField(popped.instrText.trim(), '');
    }
  }
};

const extractRunContent = (
  ctx: ReadWordStoryContext,
  run: XmlElement,
  rPr: XmlElement | undefined,
  pStyle: ResolvedParagraphStyle,
  inHyperlink: boolean,
  out: WordInlineNode[],
  fs: FieldState,
  formatRevision?: Readonly<{ id: string; previousMarks: DocxRunMarks }>
) => {
  const resolved = ctx.styles.resolveRun(
    rPr,
    pStyle,
    inHyperlink || inLinkField(fs),
    ctx.currentCellBackgroundHex
  );
  if (resolved.nameValPrefixWarning) ctx.sawNameValPrefix = true;

  let runText = '';
  const flush = () => {
    if (!runText) return;
    if (fs.stripSpaceAfterFootnoteRef) {
      fs.stripSpaceAfterFootnoteRef = false;
      if (runText.startsWith(' ') || runText.startsWith('\t')) {
        runText = runText.slice(1);
        if (!runText) return;
      }
    }
    if (resolved.hidden) ctx.sawHiddenText = true;
    else {
      activeTarget(out, fs).push({
        ...(formatRevision ? { formatRevision } : {}),
        kind: 'text',
        marks: resolved.marks,
        revisions: currentRevisions(ctx),
        text: runText,
      });
    }
    runText = '';
  };

  let emitted = false;
  let droppedSym = false;

  for (const child of xmlChildElements(run)) {
    if (isWordElement(child, 'rPr') || isWordElement(child, 'annotationRef')) {
      continue;
    }
    if (isWordElement(child, 'fldChar')) {
      flush();
      handleFldChar(ctx, child, out, fs);
      continue;
    }
    if (
      isWordElement(child, 'instrText') ||
      isWordElement(child, 'delInstrText')
    ) {
      const top = fs.stack.at(-1);
      if (top && !top.inResult) {
        if (child.startCodeUnit !== undefined) {
          top.inventoryStarts.push(child.startCodeUnit);
        }
        top.instrText += xmlTextContent(child);
      }
      continue;
    }
    if (inFieldInstr(fs)) continue;

    if (isWordElement(child, 't') || isWordElement(child, 'delText')) {
      const t = xmlTextContent(child);
      if (t) {
        runText += t;
        emitted = true;
      }
    } else if (isWordElement(child) && Object.hasOwn(RUN_CHARS, child.local)) {
      runText += RUN_CHARS[child.local];
      emitted = true;
    } else if (isWordElement(child, 'br') || isWordElement(child, 'cr')) {
      if (
        child.local === 'br' &&
        wordAttr(child, 'type')?.trim().toLowerCase() === 'page'
      ) {
        flush();
        activeTarget(out, fs).push({
          kind: 'pageBreak',
          revisions: currentRevisions(ctx),
        });
      } else {
        runText += '\n';
        emitted = true;
      }
    } else if (isWordElement(child, 'sym')) {
      const g = decodeSymbol(child);
      if (g) {
        runText += g;
        emitted = true;
      } else {
        droppedSym = true;
        ctx.sawDroppedSymbol = true;
      }
    } else if (isWordElement(child, 'commentReference')) {
      const id = wordAttr(child, 'id');
      if (id) {
        ctx.referencedComments.add(id);
        flush();
        activeTarget(out, fs).push({
          id,
          kind: 'commentRef',
          revisions: currentRevisions(ctx),
        });
      }
    } else if (isWordElement(child, 'footnoteRef')) {
      flush();
      fs.stripSpaceAfterFootnoteRef = true;
    } else if (isWordElement(child, 'footnoteReference')) {
      flush();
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
    } else if (isWordElement(child, 'endnoteReference')) {
      if (!ctx.suppressMissingEndnoteRefDiagnostic) {
        ctx.sawUnresolvedEndnote = true;
      }
    } else if (
      isWordElement(child, 'drawing') ||
      isWordElement(child, 'pict')
    ) {
      flush();
      const isDraw = child.local === 'drawing';
      if (
        !emitTextBox(
          ctx,
          child,
          isDraw ? isFilledDrawingShape : isFilledVmlShape,
          out,
          inHyperlink
        )
      ) {
        const img = (isDraw ? readDrawingImage : readVmlImage)(
          ctx,
          child,
          inHyperlink || inLinkField(fs)
        );
        if (img) activeTarget(out, fs).push(img);
      }
    } else if (isWordElement(child, 'object')) {
      flush();
      if (
        !emitTextBox(ctx, child, isFilledVmlShape, out, inHyperlink) &&
        xmlElements(child).some(
          (e) => e.uri === VML_NS && e.local === 'imagedata'
        )
      ) {
        ctx.sawImage = true;
      }
    } else if (child.uri === MC_NS && child.local === 'AlternateContent') {
      flush();
      handleAlternateContent(
        ctx,
        child,
        activeTarget(out, fs),
        pStyle,
        inHyperlink || inLinkField(fs)
      );
    }
  }
  flush();

  if (!resolved.hidden && (emitted || droppedSym)) {
    for (const f of resolved.dropped) dropProperty(ctx, f);
    if (!emitted && droppedSym) {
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

const NON_TEXT_RUN_LOCALS = new Set([
  'drawing',
  'endnoteReference',
  'fldChar',
  'footnoteReference',
  'instrText',
  'object',
  'pict',
]);

export const readInlineContainer = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  out: WordInlineNode[],
  pStyle: ResolvedParagraphStyle,
  inHyperlink: boolean,
  incomingFs?: FieldState
) => {
  const fs: FieldState = incomingFs ?? { stack: [] };

  for (const child of xmlChildElements(parent)) {
    if (isWordElement(child, 'pPr')) continue;
    if (
      isWordElement(child, 'bookmarkStart') ||
      isWordElement(child, 'bookmarkEnd')
    ) {
      handleBookmarkElement(ctx, child);
      continue;
    }
    if (handleMoveRangeElement(ctx, child)) continue;

    const boundary = commentBoundary(child);
    if (boundary) {
      const id = wordAttr(child, 'id');
      if (id) {
        activeTarget(out, fs).push({
          id,
          kind: boundary,
          revisions: currentRevisions(ctx),
        });
      }
      continue;
    }

    if (isWordElement(child, 'r')) {
      const rPr = wordChild(child, 'rPr');
      const rPrChange = wordChild(rPr, 'rPrChange');
      const oldRPr = wordChild(rPrChange, 'rPr');
      if (rPrChange) {
        const inLink = inHyperlink || inLinkField(fs);
        const oldRes = ctx.styles.resolveRun(
          oldRPr,
          pStyle,
          inLink,
          ctx.currentCellBackgroundHex
        );
        const newRes = ctx.styles.resolveRun(
          rPr,
          pStyle,
          inLink,
          ctx.currentCellBackgroundHex
        );
        if (
          oldRes.hidden !== newRes.hidden ||
          !dequal(oldRes.marks, newRes.marks)
        ) {
          const revId = registerRevision(ctx, rPrChange, 'rPrChange');
          if (revId) {
            if (
              oldRes.hidden === newRes.hidden &&
              !xmlChildElements(child).some(
                (rc) => isWordElement(rc) && NON_TEXT_RUN_LOCALS.has(rc.local)
              )
            ) {
              extractRunContent(ctx, child, rPr, pStyle, inHyperlink, out, fs, {
                id: revId,
                previousMarks: oldRes.marks,
              });
              continue;
            }
            ctx.activeRevisions.push({ id: revId, mode: 'delete' });
            ctx.inFormatChangeDeletePass += 1;
            extractRunContent(ctx, child, oldRPr, pStyle, inHyperlink, out, {
              stack: fs.stack.map((f) => ({ ...f })),
            });
            ctx.inFormatChangeDeletePass -= 1;
            ctx.activeRevisions.pop();

            ctx.activeRevisions.push({ id: revId, mode: 'insert' });
            extractRunContent(ctx, child, rPr, pStyle, inHyperlink, out, fs);
            ctx.activeRevisions.pop();
            continue;
          }
        }
      }
      extractRunContent(ctx, child, rPr, pStyle, inHyperlink, out, fs);
      continue;
    }

    if (isWordElement(child, 'hyperlink')) {
      const url = hyperlinkDestination(child, ctx.hyperlinks);
      const linkChildren: WordInlineNode[] = [];
      readInlineContainer(ctx, child, linkChildren, pStyle, true, fs);
      if (url) pushHyperlinkInlines(ctx, out, linkChildren, url);
      else {
        ctx.diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'link',
            impact: 'lossy',
            message:
              'DOCX hyperlink had no resolvable destination, so only its label text was imported.',
            part: ctx.part,
          })
        );
        out.push(...linkChildren);
      }
      continue;
    }

    const revKind = readRevisionWrapperKind(child);
    if (revKind) {
      const rev = registerRevisionWrapper(ctx, child, revKind);
      if (rev) ctx.activeRevisions.push(rev);
      readInlineContainer(ctx, child, out, pStyle, inHyperlink, fs);
      if (rev) ctx.activeRevisions.pop();
      continue;
    }

    if (isMathEl(child, 'oMathPara') || isMathEl(child, 'oMath')) {
      const trailing: WordInlineNode[] = [];
      for (const n of xmlElements(child)) {
        if (!isWordElement(n)) continue;
        const id = wordAttr(n, 'id');
        if (!id) continue;
        const b = commentBoundary(n);
        if (b) {
          (b === 'commentStart' ? out : trailing).push({
            id,
            kind: b,
            revisions: currentRevisions(ctx),
          });
        } else if (n.local === 'commentReference') {
          ctx.referencedComments.add(id);
        }
      }
      const { flattenedRevisions, tex } = ommlElementToTex(child, () => {
        ctx.sawEquationSimplified = true;
      });
      if (flattenedRevisions > 0) {
        ctx.diagnostics.push(
          docxUnsupportedContent({
            action: 'replaced',
            feature: 'tracked-revision',
            impact: 'lossy',
            message: 'A tracked revision inside an equation was flattened.',
            part: ctx.part,
          })
        );
      }
      if (tex.trim()) {
        out.push({
          kind: 'inlineEquation',
          latex: tex,
          revisions: currentRevisions(ctx),
        });
      }
      out.push(...trailing);
      continue;
    }

    if (isWordElement(child, 'sdt')) {
      const sdtPr = wordChild(child, 'sdtPr');
      const checked = findCheckboxInSdtPr(sdtPr);
      if (checked !== undefined) {
        out.push({
          checked,
          kind: 'checkbox',
          revisions: currentRevisions(ctx),
        });
        continue;
      }
      const tag = wordValue(sdtPr, 'tag');
      const sdtContent = wordChild(child, 'sdtContent');
      if (tag?.startsWith('editor:mention:') && sdtContent) {
        let ref = tag.slice('editor:mention:'.length);
        try {
          ref = decodeURIComponent(ref);
        } catch {
          // Keep undecoded mention ref when tag is not percent-encoded.
        }
        if (ref.trim()) {
          if (ctx.preserveMentions) recordConsumedElement(ctx, child);
          const mInlines: WordInlineNode[] = [];
          readInlineContainer(ctx, sdtContent, mInlines, pStyle, inHyperlink, {
            stack: [],
          });
          const rawText = collectWordInlinePlainText(mInlines).trim();
          const label = rawText.startsWith('@')
            ? rawText.slice(1).trim()
            : rawText;
          const innerRevs =
            mInlines[0] && 'revisions' in mInlines[0]
              ? mInlines[0].revisions
              : currentRevisions(ctx);
          activeTarget(out, fs).push({
            kind: 'mention',
            ...(label && label !== ref ? { label } : {}),
            ref,
            revisions: innerRevs.length > 0 ? innerRevs : currentRevisions(ctx),
          });
          continue;
        }
      }
      if (sdtContent) {
        readInlineContainer(ctx, sdtContent, out, pStyle, inHyperlink, fs);
      }
      continue;
    }

    if (isWordElement(child, 'fldSimple')) {
      const instr = wordAttr(child, 'instr')?.trim();
      if (
        instr &&
        fs.stack.length === 0 &&
        isAllowedDynamicWordFieldInstruction(instr)
      ) {
        if (ctx.preserveWordFields) recordConsumedElement(ctx, child);
        const fInlines: WordInlineNode[] = [];
        readInlineContainer(ctx, child, fInlines, pStyle, inHyperlink, {
          stack: [],
        });
        activeTarget(out, fs).push({
          instruction: instr,
          ...(child.startCodeUnit !== undefined
            ? { inventoryStarts: [child.startCodeUnit] }
            : {}),
          kind: 'wordField',
          revisions: currentRevisions(ctx),
          text: collectWordInlinePlainText(fInlines),
        });
      } else {
        readInlineContainer(ctx, child, out, pStyle, inHyperlink, fs);
      }
      continue;
    }

    const dir = isWordElement(child, 'dir') || isWordElement(child, 'bdo');
    if (dir) dropProperty(ctx, 'text-direction');
    if (
      dir ||
      isWordElement(child, 'customXml') ||
      isWordElement(child, 'smartTag')
    ) {
      readInlineContainer(ctx, child, out, pStyle, inHyperlink, fs);
    } else if (child.uri === MC_NS && child.local === 'AlternateContent') {
      handleAlternateContent(ctx, child, out, pStyle, inHyperlink);
    }
  }

  if (incomingFs === undefined && fs.stack.length > 0) {
    for (const u of fs.stack) {
      if (u.wordFieldChildren?.length) out.push(...u.wordFieldChildren);
      else if (u.linkChildren?.length) out.push(...u.linkChildren);
    }
  }
};
