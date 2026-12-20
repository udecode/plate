import {
  docxLossyContent,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxBorder,
  DocxImportBlockProps,
  DocxImportListInfo,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import { contentTypeFor } from '../../internal/packageParts';
import { dequal } from '../../internal/plateAdapter.internal';
import type { DocxListItem } from '../../internal/readDocxNumbering';
import { detectRasterType } from '../../internal/sourceEligibility';
import {
  coalescePairedBodySpans,
  type DocxRawBodySpan,
} from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  bytesToBase64,
  emuToPx,
  parsePositiveTwipsPx,
} from '../../internal/units';
import {
  isAllowedDynamicWordFieldInstruction,
  isValidUserBookmarkSlug,
} from '../../internal/wordFields';
import { ommlElementToTex } from '../../internal/wordMath';
import {
  isToggleDisabled,
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  collectWordInlinePlainText,
  decodeSymbolElement,
  DRAWING_NS_SET,
  findCheckboxInSdtPr,
  hasParagraphBottomRule,
  hasUncapturableTocMarkup,
  isCleanPlateTocContent,
  isFilledDrawingShape,
  isFilledVmlShape,
  isMathEl,
  isTocNestedFieldInstruction,
  isUniformDefaultCellBorders,
  isUniformDefaultTableBorders,
  isWordTocGallerySdt,
  MC_NS,
  normalizeSemanticAlign,
  OFFICE_VML_NS,
  parseHyperlinkFieldInstruction,
  parsePlateTocSdtTag,
  parseRepresentableTocInstruction,
  parseRevisionDate,
  PIC_NS_SET,
  readParagraphFlowProps,
  REL_NS,
  relIdAttr,
  REVISION_LIMIT_ERROR,
  sameRevisions,
  STRICT_REL_NS,
  toDocxCellBorders,
  VML_NS,
  WP_NS_SET,
  type ActiveFieldFrame,
  type FieldState,
  type ParsedBorderEdge,
  type ParsedCellBorders,
  type ParsedTableBorders,
} from './readWordHelpers';
import {
  createDocxImportImageBudget,
  type ActiveWordRevision,
  type CollectedWordRevision,
  type ReadWordStoryOptions,
  type ReadWordStoryResult,
  type WordBlockNode,
  type WordCellPropertyRevision,
  type WordInlineNode,
  type WordRowPropertyRevision,
  type WordTableCell,
  type WordTablePropertyRevision,
  type WordTableRow,
} from './readWordTypes';
import {
  readWordColor,
  readWordShading,
  type ResolvedParagraphStyle,
  type WordDroppedFeature,
} from './wordStyles';

export {
  createDocxImportImageBudget,
  type ActiveWordRevision,
  type CollectedWordRevision,
  type ReadWordStoryOptions,
  type ReadWordStoryResult,
  type WordBlockNode,
  type WordInlineNode,
} from './readWordTypes';

export const readWordStory = (
  container: XmlElement,
  options: ReadWordStoryOptions
): ReadWordStoryResult => {
  const {
    allowImages = false,
    bindingBookmarks,
    contentTypes,
    entries,
    footnoteIds,
    hyperlinks,
    imageBudget: providedImageBudget,
    images,
    limits,
    numbering,
    part,
    preserveMentions = false,
    preserveTableStyles = false,
    preserveToc = false,
    preserveWordFields = false,
    resolveListItem,
    revisionBudget: providedRevisionBudget,
    rootDocument,
    styles,
    suppressMissingEndnoteRefDiagnostic = false,
    suppressMissingFootnoteRefDiagnostic = false,
  } = options;

  const imageBudget = providedImageBudget ?? createDocxImportImageBudget();
  const revisionBudget = providedRevisionBudget ?? {
    count: 0,
    limitHit: false,
  };
  let currentCellBackgroundHex: string | undefined;
  let suppressTocCachedPropertyDrops = 0;
  let inFormatChangeDeletePass = 0;

  const diagnostics: DocxDiagnostic[] = [];
  const consumedInventoryStarts = new Set<number>();
  const recordConsumedElement = (element: XmlElement) => {
    if (element.startCodeUnit !== undefined) {
      consumedInventoryStarts.add(element.startCodeUnit);
    }
  };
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
  let sawUnsupportedDrawing = false;
  let sawLinkedImage = false;
  let sawEquationSimplified = false;
  let sawNameValPrefix = false;
  let sawUnresolvedEndnote = false;
  let sawUnresolvedFootnote = false;

  const pushHyperlinkInlines = (
    target: WordInlineNode[],
    linkChildren: WordInlineNode[],
    url: string
  ) => {
    const linkRevisions = currentRevisions();

    if (!linkChildren.some((item) => item.kind === 'inlineImageBlock')) {
      target.push({
        children: linkChildren,
        kind: 'link',
        revisions: linkRevisions,
        url,
      });

      return;
    }
    let pending: WordInlineNode[] = [];
    const flushLink = () => {
      if (pending.length === 0) return;
      target.push({
        children: pending,
        kind: 'link',
        revisions: linkRevisions,
        url,
      });
      pending = [];
    };

    for (const item of linkChildren) {
      if (item.kind === 'inlineImageBlock') {
        flushLink();
        target.push(item);
      } else {
        pending.push(item);
      }
    }
    flushLink();
  };

  const resolveEmbeddedImage = (
    relId: string | undefined,
    alt: string | undefined,
    widthPx: number | undefined,
    heightPx: number | undefined,
    inHyperlink: boolean
  ): Extract<WordInlineNode, { kind: 'inlineImageBlock' }> | null => {
    if (inFormatChangeDeletePass > 0) return null;

    const noteImageLoss = () => {
      sawImage = true;
    };

    if (!allowImages || !images || !entries || !relId) {
      noteImageLoss();

      return null;
    }
    const rel = images.get(relId);

    if (!rel || rel.external || !rel.targetPart) {
      noteImageLoss();

      return null;
    }
    const bytes = entries.get(rel.targetPart);

    if (!bytes || bytes.byteLength === 0) {
      noteImageLoss();

      return null;
    }
    const detectedMime = detectRasterType(bytes);
    const declaredMime = contentTypes
      ? contentTypeFor(contentTypes, rel.targetPart)
      : undefined;

    if (
      !detectedMime ||
      (declaredMime &&
        declaredMime !== detectedMime &&
        !(declaredMime === 'image/jpg' && detectedMime === 'image/jpeg'))
    ) {
      noteImageLoss();

      return null;
    }
    if (bytes.byteLength > limits.maxImageBytes) {
      noteImageLoss();

      return null;
    }
    let dataUrl = imageBudget.dataUrls.get(rel.targetPart);

    if (!dataUrl) {
      if (
        !imageBudget.chargedParts.has(rel.targetPart) &&
        imageBudget.totalBytes + bytes.byteLength > limits.maxTotalImageBytes
      ) {
        noteImageLoss();

        return null;
      }
      if (!imageBudget.chargedParts.has(rel.targetPart)) {
        imageBudget.chargedParts.add(rel.targetPart);
        imageBudget.totalBytes += bytes.byteLength;
      }
      const offload = imageBudget.blobOffload;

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
        if (offload) {
          offload.inlineTotalBytes += bytes.byteLength;
        }
        dataUrl = `data:${detectedMime};base64,${bytesToBase64(bytes)}`;
      }
      imageBudget.dataUrls.set(rel.targetPart, dataUrl);
    }
    if (inHyperlink && inFormatChangeDeletePass === 0) {
      sawLinkedImage = true;
    }
    const trimmedAlt = alt?.trim() || undefined;
    const imageRevisions = activeRevisions.filter((rev) => {
      const kind = revisionsById.get(rev.id)?.kind;

      return kind !== 'rPrChange' && kind !== 'pPrChange';
    });

    return {
      ...(trimmedAlt ? { alt: trimmedAlt } : {}),
      ...(heightPx === undefined ? {} : { heightPx }),
      kind: 'inlineImageBlock',
      revisions: imageRevisions,
      url: dataUrl,
      ...(widthPx === undefined ? {} : { widthPx }),
    };
  };

  const readDrawingImage = (
    drawingEl: XmlElement,
    inHyperlink: boolean,
    reportUnsupported = true
  ): Extract<WordInlineNode, { kind: 'inlineImageBlock' }> | null => {
    const descendants = xmlElements(drawingEl);
    const picEl = descendants.find(
      (el) => PIC_NS_SET.has(el.uri) && el.local === 'pic'
    );

    if (!picEl) {
      if (
        descendants.some(
          (el) => DRAWING_NS_SET.has(el.uri) && el.local === 'blip'
        )
      ) {
        sawImage = true;
      } else if (reportUnsupported) {
        sawUnsupportedDrawing = true;
      }

      return null;
    }
    const picDescendants = xmlElements(picEl);
    const blip = picDescendants.find(
      (el) => DRAWING_NS_SET.has(el.uri) && el.local === 'blip'
    );

    if (!blip) {
      if (reportUnsupported) sawUnsupportedDrawing = true;

      return null;
    }
    const embedId =
      xmlGetAttribute(blip, 'embed', REL_NS) ??
      xmlGetAttribute(blip, 'embed', STRICT_REL_NS);

    if (!embedId) {
      sawImage = true;

      return null;
    }
    const extent = descendants.find(
      (el) => WP_NS_SET.has(el.uri) && el.local === 'extent'
    );
    const widthPx = emuToPx(xmlGetAttribute(extent, 'cx'));
    const heightPx = emuToPx(xmlGetAttribute(extent, 'cy'));
    const docPr = descendants.find(
      (el) => WP_NS_SET.has(el.uri) && el.local === 'docPr'
    );
    const cNvPr = picDescendants.find(
      (el) => PIC_NS_SET.has(el.uri) && el.local === 'cNvPr'
    );
    const alt =
      xmlGetAttribute(docPr, 'descr')?.trim() ||
      xmlGetAttribute(docPr, 'title')?.trim() ||
      xmlGetAttribute(cNvPr, 'descr')?.trim() ||
      xmlGetAttribute(cNvPr, 'title')?.trim() ||
      undefined;

    return resolveEmbeddedImage(embedId, alt, widthPx, heightPx, inHyperlink);
  };

  const readVmlImage = (
    pictEl: XmlElement,
    inHyperlink: boolean,
    reportUnsupported = true
  ): Extract<WordInlineNode, { kind: 'inlineImageBlock' }> | null => {
    const descendants = xmlElements(pictEl);
    const imageData = descendants.find(
      (el) => el.uri === VML_NS && el.local === 'imagedata'
    );

    if (!imageData) {
      // Header text watermarks (`PowerPlusWaterMarkObject*`) are decoded into `pageChrome.watermark`.
      const vmlShapes =
        container.local === 'hdr'
          ? descendants.filter(
              (el) => el.uri === VML_NS && el.local === 'shape'
            )
          : [];
      const isDecodedWatermarkOnly =
        vmlShapes.length > 0 &&
        vmlShapes.every(
          (shape) =>
            (xmlGetAttribute(shape, 'id') ?? '').startsWith(
              'PowerPlusWaterMarkObject'
            ) &&
            xmlChildElements(shape).some(
              (child) =>
                child.uri === VML_NS &&
                child.local === 'textpath' &&
                Boolean(xmlGetAttribute(child, 'string')?.trim())
            )
        );

      if (reportUnsupported && !isDecodedWatermarkOnly) {
        sawUnsupportedDrawing = true;
      }

      return null;
    }
    const relId =
      relIdAttr(imageData) ??
      xmlGetAttribute(imageData, 'relid', OFFICE_VML_NS) ??
      xmlGetAttribute(imageData, 'relid');
    const shape = descendants.find(
      (el) => el.uri === VML_NS && el.local === 'shape'
    );
    const alt =
      xmlGetAttribute(shape, 'alt')?.trim() ||
      xmlGetAttribute(imageData, 'title', OFFICE_VML_NS)?.trim() ||
      xmlGetAttribute(imageData, 'title')?.trim() ||
      undefined;

    return resolveEmbeddedImage(relId, alt, undefined, undefined, inHyperlink);
  };

  const dropProperty = (feature: WordDroppedFeature, count = 1) => {
    if (suppressTocCachedPropertyDrops > 0) return;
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
    if (revisionBudget.count >= limits.maxRevisions) {
      if (!revisionBudget.limitHit) {
        revisionBudget.limitHit = true;
        diagnostics.push(
          REVISION_LIMIT_ERROR(limits, revisionBudget.count + 1)
        );
      }

      return null;
    }
    revisionBudget.count += 1;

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
    const rawDate =
      xmlGetAttribute(
        el,
        'dateUtc',
        'http://schemas.microsoft.com/office/word/2023/wordml/word16du'
      ) ?? wordAttr(el, 'date');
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

    const moveName =
      kind === 'moveFrom'
        ? [...activeMoveFromRanges.values()].at(-1)
        : kind === 'moveTo'
          ? [...activeMoveToRanges.values()].at(-1)
          : undefined;

    revisionsById.set(id, {
      authorId: rawAuthor || 'Unknown',
      createdAt: parsedDate ?? 0,
      id,
      kind,
      ...(moveName ? { moveName } : {}),
    });

    return id;
  };

  const activeMoveFromRanges = new Map<string, string>();
  const activeMoveToRanges = new Map<string, string>();

  const handleMoveRangeElement = (el: XmlElement): boolean => {
    if (isWordElement(el, 'moveFromRangeStart')) {
      const id = wordAttr(el, 'id');
      const name = wordAttr(el, 'name');

      if (id && name) activeMoveFromRanges.set(id, name);

      return true;
    }
    if (isWordElement(el, 'moveFromRangeEnd')) {
      const id = wordAttr(el, 'id');

      if (id) activeMoveFromRanges.delete(id);

      return true;
    }
    if (isWordElement(el, 'moveToRangeStart')) {
      const id = wordAttr(el, 'id');
      const name = wordAttr(el, 'name');

      if (id && name) activeMoveToRanges.set(id, name);

      return true;
    }
    if (isWordElement(el, 'moveToRangeEnd')) {
      const id = wordAttr(el, 'id');

      if (id) activeMoveToRanges.delete(id);

      return true;
    }

    return false;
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
      if (frame.inResult && frame.wordFieldChildren) {
        return frame.wordFieldChildren;
      }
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
    fieldState: FieldState,
    formatRevision?: Readonly<{ id: string; previousMarks: DocxRunMarks }>
  ) => {
    const resolved = styles.resolveRun(
      rPr,
      paragraphStyle,
      inHyperlink || inActiveHyperlinkField(fieldState),
      currentCellBackgroundHex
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
          ...(formatRevision ? { formatRevision } : {}),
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
              revisions: currentRevisions(),
            });
          } else if (popped?.linkUrl && popped.linkChildren) {
            pushHyperlinkInlines(
              activeFieldTarget(out, fieldState),
              popped.linkChildren,
              popped.linkUrl
            );
          } else if (popped?.wordFieldInstruction && popped.wordFieldChildren) {
            if (preserveWordFields) {
              for (const s of popped.inventoryStarts) {
                consumedInventoryStarts.add(s);
              }
            }
            activeFieldTarget(out, fieldState).push({
              instruction: popped.wordFieldInstruction,
              ...(popped.inventoryStarts.length > 0
                ? { inventoryStarts: [...popped.inventoryStarts] }
                : {}),
              kind: 'wordField',
              revisions: currentRevisions(),
              text: collectWordInlinePlainText(popped.wordFieldChildren),
            });
          } else if (
            popped &&
            !popped.inResult &&
            fieldState.stack.length === 0 &&
            isAllowedDynamicWordFieldInstruction(popped.instrText)
          ) {
            if (preserveWordFields) {
              for (const s of popped.inventoryStarts) {
                consumedInventoryStarts.add(s);
              }
            }
            activeFieldTarget(out, fieldState).push({
              instruction: popped.instrText.trim(),
              ...(popped.inventoryStarts.length > 0
                ? { inventoryStarts: [...popped.inventoryStarts] }
                : {}),
              kind: 'wordField',
              revisions: currentRevisions(),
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

        if (id) {
          referencedComments.add(id);
          flushRunText();
          activeFieldTarget(out, fieldState).push({
            id,
            kind: 'commentRef',
            revisions: currentRevisions(),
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

        if (id && footnoteIds?.has(id)) {
          referencedFootnotes.add(id);
          out.push({
            kind: 'footnoteReference',
            ref: id,
            revisions: currentRevisions(),
          });
        } else if (!suppressMissingFootnoteRefDiagnostic) {
          sawUnresolvedFootnote = true;
        }
        continue;
      }
      if (isWordElement(child, 'endnoteReference')) {
        if (!suppressMissingEndnoteRefDiagnostic) {
          sawUnresolvedEndnote = true;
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
            dropProperty('background-color');
          }
          collectTextBoxParagraphs(txbx, out, paragraphStyle, inHyperlink);
        } else {
          const img = readDrawingImage(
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
            dropProperty('background-color');
          }
          collectTextBoxParagraphs(txbx, out, paragraphStyle, inHyperlink);
        } else {
          const img = readVmlImage(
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
        handleAlternateContentInRun(
          child,
          activeFieldTarget(out, fieldState),
          paragraphStyle,
          inHyperlink || inActiveHyperlinkField(fieldState)
        );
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
      const beforeSawImage = sawImage;
      const img =
        (choiceDrawing
          ? readDrawingImage(choiceDrawing, inHyperlink, false)
          : null) ??
        (fallbackPict
          ? readVmlImage(fallbackPict, inHyperlink, false)
          : null) ??
        (fallbackDrawing
          ? readDrawingImage(fallbackDrawing, inHyperlink, false)
          : null);

      if (img) {
        out.push(img);
      } else if (!beforeSawImage && !sawImage) {
        sawUnsupportedDrawing = true;
      }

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
    incomingFieldState?: FieldState
  ) => {
    const fieldState: FieldState = incomingFieldState ?? { stack: [] };
    for (const child of xmlChildElements(parent)) {
      if (isWordElement(child, 'pPr')) continue;

      if (
        isWordElement(child, 'bookmarkStart') ||
        isWordElement(child, 'bookmarkEnd')
      ) {
        handleBookmarkElement(child);
        continue;
      }

      if (handleMoveRangeElement(child)) {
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
        const oldRPr = wordChild(rPrChange, 'rPr');

        if (rPrChange) {
          const isInHyperlink =
            inHyperlink || inActiveHyperlinkField(fieldState);
          const oldRunResolved = styles.resolveRun(
            oldRPr,
            paragraphStyle,
            isInHyperlink,
            currentCellBackgroundHex
          );
          const newRunResolved = styles.resolveRun(
            rPr,
            paragraphStyle,
            isInHyperlink,
            currentCellBackgroundHex
          );
          const isSemanticNoop =
            oldRunResolved.hidden === newRunResolved.hidden &&
            dequal(oldRunResolved.marks, newRunResolved.marks);

          if (!isSemanticNoop) {
            const revId = registerRevision(rPrChange, 'rPrChange');

            if (revId) {
              const hasNonTextRunChild = xmlChildElements(child).some(
                (rc) =>
                  isWordElement(rc, 'drawing') ||
                  isWordElement(rc, 'pict') ||
                  isWordElement(rc, 'object') ||
                  isWordElement(rc, 'fldChar') ||
                  isWordElement(rc, 'instrText') ||
                  isWordElement(rc, 'footnoteReference') ||
                  isWordElement(rc, 'endnoteReference')
              );

              if (
                oldRunResolved.hidden === newRunResolved.hidden &&
                !hasNonTextRunChild
              ) {
                extractRunContent(
                  child,
                  rPr,
                  paragraphStyle,
                  inHyperlink,
                  out,
                  fieldState,
                  { id: revId, previousMarks: oldRunResolved.marks }
                );
                continue;
              }

              activeRevisions.push({ id: revId, mode: 'delete' });
              inFormatChangeDeletePass += 1;
              extractRunContent(
                child,
                oldRPr,
                paragraphStyle,
                inHyperlink,
                out,
                {
                  stack: fieldState.stack.map((frame) => ({ ...frame })),
                }
              );
              inFormatChangeDeletePass -= 1;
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
          pushHyperlinkInlines(out, linkChildren, url);
        } else {
          diagnostics.push(
            docxUnsupportedContent({
              action: 'dropped',
              feature: 'link',
              impact: 'lossy',
              message:
                'DOCX hyperlink had no resolvable destination, so only its label text was imported.',
              part,
            })
          );
          out.push(...linkChildren);
        }
        continue;
      }

      if (handleMoveRangeElement(child)) {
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
        const sdtPr = wordChild(child, 'sdtPr');
        const checked = findCheckboxInSdtPr(sdtPr);

        if (checked !== undefined) {
          out.push({
            checked,
            kind: 'checkbox',
            revisions: currentRevisions(),
          });
          continue;
        }
        const sdtTag = wordAttr(wordChild(sdtPr, 'tag'), 'val');
        const sdtContent = wordChild(child, 'sdtContent');

        if (sdtTag?.startsWith('editor:mention:') && sdtContent) {
          const encodedRef = sdtTag.slice('editor:mention:'.length);
          let ref = encodedRef;

          try {
            ref = decodeURIComponent(encodedRef);
          } catch {
            // Keep raw value when percent-encoding is malformed.
          }
          if (ref.trim().length > 0) {
            if (preserveMentions) {
              recordConsumedElement(child);
            }
            const mentionInlines: WordInlineNode[] = [];

            readInlineContainer(
              sdtContent,
              mentionInlines,
              paragraphStyle,
              inHyperlink,
              { stack: [] }
            );
            const rawText = collectWordInlinePlainText(mentionInlines).trim();
            const label = rawText.startsWith('@')
              ? rawText.slice(1).trim()
              : rawText;
            const innerRevisions =
              mentionInlines.length > 0 &&
              mentionInlines[0] &&
              'revisions' in mentionInlines[0]
                ? mentionInlines[0].revisions
                : currentRevisions();

            activeFieldTarget(out, fieldState).push({
              kind: 'mention',
              ...(label.length > 0 && label !== ref ? { label } : {}),
              ref,
              revisions:
                innerRevisions.length > 0 ? innerRevisions : currentRevisions(),
            });
            continue;
          }
        }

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

      if (isWordElement(child, 'fldSimple')) {
        const simpleInstr = wordAttr(child, 'instr')?.trim();

        if (
          simpleInstr &&
          fieldState.stack.length === 0 &&
          isAllowedDynamicWordFieldInstruction(simpleInstr)
        ) {
          if (preserveWordFields) {
            recordConsumedElement(child);
          }
          const fieldInlines: WordInlineNode[] = [];

          readInlineContainer(
            child,
            fieldInlines,
            paragraphStyle,
            inHyperlink,
            { stack: [] }
          );
          activeFieldTarget(out, fieldState).push({
            instruction: simpleInstr,
            ...(child.startCodeUnit !== undefined
              ? { inventoryStarts: [child.startCodeUnit] }
              : {}),
            kind: 'wordField',
            revisions: currentRevisions(),
            text: collectWordInlinePlainText(fieldInlines),
          });
          continue;
        }
        readInlineContainer(
          child,
          out,
          paragraphStyle,
          inHyperlink,
          fieldState
        );
        continue;
      }

      const directional =
        isWordElement(child, 'dir') || isWordElement(child, 'bdo');
      if (directional) dropProperty('text-direction');
      if (
        directional ||
        isWordElement(child, 'customXml') ||
        isWordElement(child, 'smartTag')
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

    if (incomingFieldState === undefined && fieldState.stack.length > 0) {
      for (const unclosed of fieldState.stack) {
        if (unclosed.wordFieldChildren?.length) {
          out.push(...unclosed.wordFieldChildren);
        } else if (unclosed.linkChildren?.length) {
          out.push(...unclosed.linkChildren);
        }
      }
    }
  };

  const findParagraphUserBookmark = (
    paragraph: XmlElement
  ): string | undefined => {
    const walk = (node: XmlElement): string | undefined => {
      for (const child of xmlChildElements(node)) {
        if (isWordElement(child, 'bookmarkStart')) {
          const name = wordAttr(child, 'name');

          if (
            name &&
            !bindingBookmarks?.has(name) &&
            isValidUserBookmarkSlug(name)
          ) {
            return name;
          }
          continue;
        }
        if (
          isWordElement(child, 'pPr') ||
          isWordElement(child, 'tbl') ||
          isWordElement(child, 'txbxContent')
        ) {
          continue;
        }
        const nested = walk(child);

        if (nested !== undefined) return nested;
      }

      return undefined;
    };

    return walk(paragraph);
  };

  const readSingleParagraph = (
    paragraph: XmlElement,
    pPr: XmlElement | undefined,
    listItem: DocxListItem | undefined,
    leadingUserBookmark?: string
  ): WordBlockNode[] => {
    const resolved = styles.resolveParagraph(pPr, listItem !== undefined);
    const flowProps = readParagraphFlowProps(pPr);
    const hasFlowProps = Object.keys(flowProps).length > 0;
    const paragraphBookmark =
      findParagraphUserBookmark(paragraph) ?? leadingUserBookmark;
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
      const isCommentRefOnlyRun = (el: XmlElement): boolean => {
        if (!isWordElement(el, 'r')) return false;
        const kids = xmlChildElements(el).filter(
          (c) => !isWordElement(c, 'rPr')
        );

        return (
          kids.length > 0 &&
          kids.every((c) => isWordElement(c, 'commentReference'))
        );
      };
      const unwrapRevisedMathPara = (
        el: XmlElement
      ): XmlElement | undefined => {
        if (
          !isWordElement(el, 'ins') &&
          !isWordElement(el, 'del') &&
          !isWordElement(el, 'moveTo') &&
          !isWordElement(el, 'moveFrom')
        ) {
          return undefined;
        }
        const inner = xmlChildElements(el).filter(
          (child) =>
            !isWordElement(child, 'bookmarkStart') &&
            !isWordElement(child, 'bookmarkEnd') &&
            !isWordElement(child, 'proofErr')
        );

        return inner.length === 1 && isMathEl(inner[0], 'oMathPara')
          ? inner[0]
          : undefined;
      };

      let standaloneMathPara: XmlElement | undefined;
      let mathWrapperRevisionEl: XmlElement | undefined;
      const eqCommentStarts: string[] = [];
      const eqCommentEnds: string[] = [];

      if (directChildren.length === 1) {
        const sole = directChildren[0];

        if (isMathEl(sole, 'oMathPara')) {
          standaloneMathPara = sole;
        } else {
          const revisedMath = unwrapRevisedMathPara(sole);

          if (revisedMath) {
            standaloneMathPara = revisedMath;
            mathWrapperRevisionEl = sole;
          }
        }
      } else {
        const nonCommentChildren = directChildren.filter(
          (child) =>
            !isWordElement(child, 'commentRangeStart') &&
            !isWordElement(child, 'commentRangeEnd') &&
            !isCommentRefOnlyRun(child)
        );

        if (nonCommentChildren.length === 1) {
          const sole = nonCommentChildren[0];
          const revisedMath = unwrapRevisedMathPara(sole);

          if (revisedMath) {
            standaloneMathPara = revisedMath;
            mathWrapperRevisionEl = sole;
            for (const child of directChildren) {
              if (isWordElement(child, 'commentRangeStart')) {
                const id = wordAttr(child, 'id');

                if (id) eqCommentStarts.push(id);
              } else if (isWordElement(child, 'commentRangeEnd')) {
                const id = wordAttr(child, 'id');

                if (id) eqCommentEnds.push(id);
              }
            }
          }
        }
      }

      if (
        standaloneMathPara &&
        resolved.headingLevel === undefined &&
        !resolved.isBlockquote &&
        resolved.indentPx === undefined &&
        !resolved.dropped.includes('indent') &&
        revisions.length === 0 &&
        !xmlElements(standaloneMathPara).some(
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
        const eqRevisions: ActiveWordRevision[] = [...revisions];

        if (mathWrapperRevisionEl) {
          const kind =
            mathWrapperRevisionEl.local === 'ins' ||
            mathWrapperRevisionEl.local === 'moveTo' ||
            mathWrapperRevisionEl.local === 'del' ||
            mathWrapperRevisionEl.local === 'moveFrom'
              ? mathWrapperRevisionEl.local
              : 'ins';
          const revId = registerRevision(mathWrapperRevisionEl, kind);

          if (revId) {
            eqRevisions.push({
              id: revId,
              mode: kind === 'ins' || kind === 'moveTo' ? 'insert' : 'delete',
            });
          }
        }
        const { flattenedRevisions, tex } = ommlElementToTex(
          standaloneMathPara,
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
          const eqProps: DocxImportBlockProps | undefined =
            resolved.align !== undefined ||
            resolved.firstLineIndentPx !== undefined ||
            resolved.indentEndPx !== undefined ||
            resolved.indentPx !== undefined ||
            resolved.lineHeight !== undefined ||
            resolved.spaceAfterPx !== undefined ||
            resolved.spaceBeforePx !== undefined ||
            paragraphBookmark !== undefined ||
            hasFlowProps ||
            listItem !== undefined
              ? {
                  ...(resolved.align ? { align: resolved.align } : {}),
                  ...(paragraphBookmark !== undefined
                    ? { bookmark: paragraphBookmark }
                    : {}),
                  ...(resolved.firstLineIndentPx === undefined
                    ? {}
                    : { firstLineIndentPx: resolved.firstLineIndentPx }),
                  ...(resolved.indentEndPx === undefined
                    ? {}
                    : { indentEndPx: resolved.indentEndPx }),
                  ...(resolved.indentPx === undefined
                    ? {}
                    : { indentPx: resolved.indentPx }),
                  ...flowProps,
                  ...(resolved.lineHeight === undefined
                    ? {}
                    : { lineHeight: resolved.lineHeight }),
                  ...(listItem ? { list: listItem } : {}),
                  ...(resolved.spaceAfterPx === undefined
                    ? {}
                    : { spaceAfterPx: resolved.spaceAfterPx }),
                  ...(resolved.spaceBeforePx === undefined
                    ? {}
                    : { spaceBeforePx: resolved.spaceBeforePx }),
                }
              : undefined;

          return [
            {
              ...(bindings ? { bindingIds: bindings } : {}),
              ...(eqCommentEnds.length > 0
                ? { commentEnds: eqCommentEnds }
                : {}),
              ...(eqCommentStarts.length > 0
                ? { commentStarts: eqCommentStarts }
                : {}),
              kind: 'blockEquation',
              latex: tex,
              ...(eqProps ? { props: eqProps } : {}),
              revisions: eqRevisions,
            },
          ];
        }
      }

      const inlines: WordInlineNode[] = [];

      readInlineContainer(paragraph, inlines, resolved, false);

      const bindings = blockBindings.size > 0 ? [...blockBindings] : undefined;

      if (
        inlines.every(
          (item) =>
            item.kind === 'commentStart' ||
            item.kind === 'commentEnd' ||
            item.kind === 'commentRef'
        ) &&
        !resolved.isCodeBlock &&
        hasParagraphBottomRule(pPr)
      ) {
        const commentStarts: string[] = [];
        const commentEnds: string[] = [];

        for (const item of inlines) {
          if (item.kind === 'commentStart') commentStarts.push(item.id);
          else if (item.kind === 'commentEnd') commentEnds.push(item.id);
        }

        return [
          {
            ...(bindings ? { bindingIds: bindings } : {}),
            ...(commentEnds.length > 0 ? { commentEnds } : {}),
            ...(commentStarts.length > 0 ? { commentStarts } : {}),
            kind: 'horizontalRule',
            revisions,
          },
        ];
      }

      if (
        inlines.length === 0 &&
        !listItem &&
        resolved.headingLevel === undefined &&
        !resolved.isBlockquote &&
        !resolved.isCodeBlock &&
        revisions.length === 0 &&
        (!bindings || bindings.length === 0) &&
        paragraphBookmark === undefined &&
        flowProps.pageBreakBefore !== true
      ) {
        if (resolved.align !== undefined) {
          dropProperty('alignment');
        }
        if (
          resolved.indentPx !== undefined ||
          resolved.indentEndPx !== undefined ||
          resolved.firstLineIndentPx !== undefined
        ) {
          dropProperty('indent');
        }
        if (resolved.lineHeight !== undefined) {
          dropProperty('line-height');
        }
        if (
          resolved.spaceBeforePx !== undefined ||
          resolved.spaceAfterPx !== undefined
        ) {
          dropProperty('paragraph-spacing');
        }

        return [];
      }

      const listProps: DocxImportListInfo | undefined = listItem;
      const nonListProps: DocxImportBlockProps | undefined =
        resolved.align !== undefined ||
        resolved.firstLineIndentPx !== undefined ||
        resolved.indentEndPx !== undefined ||
        resolved.indentPx !== undefined ||
        resolved.lineHeight !== undefined ||
        resolved.spaceAfterPx !== undefined ||
        resolved.spaceBeforePx !== undefined ||
        hasFlowProps
          ? {
              ...(resolved.align ? { align: resolved.align } : {}),
              ...(resolved.firstLineIndentPx !== undefined
                ? { firstLineIndentPx: resolved.firstLineIndentPx }
                : {}),
              ...(resolved.indentEndPx !== undefined
                ? { indentEndPx: resolved.indentEndPx }
                : {}),
              ...(resolved.indentPx !== undefined
                ? { indentPx: resolved.indentPx }
                : {}),
              ...flowProps,
              ...(resolved.lineHeight !== undefined
                ? { lineHeight: resolved.lineHeight }
                : {}),
              ...(resolved.spaceAfterPx !== undefined
                ? { spaceAfterPx: resolved.spaceAfterPx }
                : {}),
              ...(resolved.spaceBeforePx !== undefined
                ? { spaceBeforePx: resolved.spaceBeforePx }
                : {}),
            }
          : undefined;
      const props: DocxImportBlockProps | undefined =
        nonListProps !== undefined ||
        listProps !== undefined ||
        paragraphBookmark !== undefined
          ? {
              ...nonListProps,
              ...(paragraphBookmark !== undefined
                ? { bookmark: paragraphBookmark }
                : {}),
              ...(listProps ? { list: listProps } : {}),
            }
          : undefined;

      const pPrSectPr = wordChild(pPr, 'sectPr');

      if (wordChild(pPrSectPr, 'sectPrChange')) {
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'tracked-revision',
            impact: 'lossy',
            message:
              'Unsupported Word tracked revision "sectPrChange" was omitted.',
            part,
          })
        );
      }

      const pPrRPr = wordChild(pPr, 'rPr');
      const pBreakEls = pPrRPr
        ? xmlChildElements(pPrRPr).filter(
            (child) =>
              isWordElement(child, 'del') ||
              isWordElement(child, 'ins') ||
              isWordElement(child, 'moveFrom') ||
              isWordElement(child, 'moveTo')
          )
        : [];
      let paragraphBreak:
        | Readonly<{ mode: 'delete' | 'insert'; revision: ActiveWordRevision }>
        | undefined;
      let blockRevisions: readonly ActiveWordRevision[] = revisions;

      if (pBreakEls.length > 0 && revisions.length === 0) {
        const visibleInlines = inlines.filter(
          (item) =>
            item.kind !== 'commentStart' &&
            item.kind !== 'commentEnd' &&
            item.kind !== 'commentRef'
        );
        const matchedBlockRevisions: ActiveWordRevision[] = [];

        for (const pBreakEl of pBreakEls) {
          const breakKind =
            pBreakEl.local === 'del' ||
            pBreakEl.local === 'ins' ||
            pBreakEl.local === 'moveFrom' ||
            pBreakEl.local === 'moveTo'
              ? pBreakEl.local
              : 'del';
          const revId = registerRevision(pBreakEl, breakKind);

          if (!revId) continue;
          const mode: 'delete' | 'insert' =
            breakKind === 'ins' || breakKind === 'moveTo' ? 'insert' : 'delete';
          const allInlinesHaveSameRev =
            visibleInlines.length > 0 &&
            visibleInlines.every((item) => {
              const itemRevs =
                item.kind === 'link'
                  ? [
                      ...item.revisions,
                      ...item.children.flatMap((c) => c.revisions),
                    ]
                  : item.revisions;

              return itemRevs.some((r) => r.id === revId && r.mode === mode);
            });

          if (allInlinesHaveSameRev) {
            matchedBlockRevisions.push({ id: revId, mode });
          } else if (!paragraphBreak) {
            paragraphBreak = { mode, revision: { id: revId, mode } };
          }
        }
        if (matchedBlockRevisions.length > 0) {
          blockRevisions = matchedBlockRevisions;
        }
      }

      const buildTextBlock = (
        segmentInlines: readonly WordInlineNode[],
        segmentProps: DocxImportBlockProps | undefined,
        segmentBindings: readonly string[] | undefined,
        segmentBreak:
          | Readonly<{
              mode: 'delete' | 'insert';
              revision: ActiveWordRevision;
            }>
          | undefined = paragraphBreak
      ): WordBlockNode => {
        if (resolved.headingLevel !== undefined) {
          return {
            ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
            children: segmentInlines,
            kind: 'heading',
            level: resolved.headingLevel,
            ...(segmentBreak ? { paragraphBreak: segmentBreak } : {}),
            ...(segmentProps ? { props: segmentProps } : {}),
            revisions: blockRevisions,
          };
        }

        if (
          resolved.isCodeBlock &&
          !resolved.isBlockquote &&
          segmentInlines.every(
            (item) =>
              item.kind === 'text' ||
              item.kind === 'commentStart' ||
              item.kind === 'commentEnd' ||
              item.kind === 'commentRef'
          )
        ) {
          const codeInlines: WordInlineNode[] = segmentInlines.map((item) =>
            item.kind === 'text'
              ? {
                  ...item,
                  marks: {},
                }
              : item
          );

          return {
            ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
            children: codeInlines,
            kind: 'codeBlock',
            ...(segmentProps ? { props: segmentProps } : {}),
            revisions: blockRevisions,
          };
        }

        const paragraphBlock: WordBlockNode = {
          ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
          children: segmentInlines,
          kind: 'paragraph',
          ...(segmentBreak ? { paragraphBreak: segmentBreak } : {}),
          ...(segmentProps ? { props: segmentProps } : {}),
          revisions: blockRevisions,
        };

        if (resolved.isBlockquote) {
          const quoteProps: DocxImportBlockProps | undefined =
            segmentProps?.list ? { list: segmentProps.list } : undefined;

          return {
            ...(segmentBindings ? { bindingIds: segmentBindings } : {}),
            children: [paragraphBlock],
            kind: 'blockquote',
            ...(quoteProps ? { props: quoteProps } : {}),
            revisions: blockRevisions,
          };
        }

        return paragraphBlock;
      };

      const hasInlineImage = inlines.some(
        (item) => item.kind === 'inlineImageBlock'
      );

      if (!hasInlineImage) {
        const single = buildTextBlock(inlines, props, bindings);

        if (
          paragraphBreak &&
          single.kind !== 'paragraph' &&
          single.kind !== 'heading'
        ) {
          diagnostics.push(
            docxLossyContent({
              feature: 'tracked-revision',
              message:
                'DOCX paragraph-break tracked revision on a non-paragraph block could not be preserved losslessly.',
              part,
            })
          );
        }

        return [single];
      }

      // Split mixed text + image paragraphs into ordered blocks, attaching
      // list membership (`props.list`) only to the first emitted block.
      const emitted: WordBlockNode[] = [];
      let currentText: WordInlineNode[] = [];
      const hasVisibleInlines = (items: readonly WordInlineNode[]) =>
        items.some(
          (item) =>
            item.kind !== 'commentStart' &&
            item.kind !== 'commentEnd' &&
            item.kind !== 'commentRef'
        );

      const flushTextSegment = (isTrailing = false) => {
        if (!hasVisibleInlines(currentText)) return;
        const isFirst = emitted.length === 0;

        emitted.push(
          buildTextBlock(
            currentText,
            isFirst ? props : nonListProps,
            bindings,
            isTrailing ? paragraphBreak : undefined
          )
        );
        currentText = [];
      };

      const drainCommentMarkers = () => {
        const starts: string[] = [];
        const ends: string[] = [];

        for (const marker of currentText) {
          if (marker.kind === 'commentStart') starts.push(marker.id);
          else if (marker.kind === 'commentEnd') ends.push(marker.id);
        }
        currentText = [];

        return { ends, starts };
      };

      for (const item of inlines) {
        if (item.kind === 'inlineImageBlock') {
          flushTextSegment();
          const leadingComments = drainCommentMarkers();
          const isFirstOrAfterDeleted = emitted.every((b) =>
            b.revisions.some((r) => r.mode === 'delete')
          );
          const imgProps = isFirstOrAfterDeleted ? props : nonListProps;
          const imgRevisions = item.revisions;

          emitted.push({
            ...(item.alt ? { alt: item.alt } : {}),
            ...(bindings ? { bindingIds: bindings } : {}),
            ...(leadingComments.ends.length > 0
              ? { commentEnds: leadingComments.ends }
              : {}),
            ...(leadingComments.starts.length > 0
              ? { commentStarts: leadingComments.starts }
              : {}),
            ...(item.heightPx === undefined ? {} : { heightPx: item.heightPx }),
            kind: 'blockImage',
            ...(imgProps ? { props: imgProps } : {}),
            revisions: imgRevisions,
            url: item.url,
            ...(item.widthPx === undefined ? {} : { widthPx: item.widthPx }),
          });
        } else {
          currentText.push(item);
        }
      }
      flushTextSegment(true);
      const lastEmitted = emitted.at(-1);

      if (
        paragraphBreak &&
        (!lastEmitted ||
          (lastEmitted.kind !== 'paragraph' && lastEmitted.kind !== 'heading'))
      ) {
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'DOCX paragraph-break tracked revision on a mixed image paragraph could not be preserved losslessly.',
            part,
          })
        );
      }

      // Attach trailing comment markers after the last image to that image
      // block so comment endpoints stay anchored across mixed/image paragraphs.
      if (currentText.length > 0) {
        const last = emitted.at(-1);

        if (last?.kind === 'blockImage') {
          const trailingComments = drainCommentMarkers();

          emitted[emitted.length - 1] = {
            ...last,
            ...(trailingComments.ends.length > 0 || last.commentEnds
              ? {
                  commentEnds: [
                    ...(last.commentEnds ?? []),
                    ...trailingComments.ends,
                  ],
                }
              : {}),
            ...(trailingComments.starts.length > 0 || last.commentStarts
              ? {
                  commentStarts: [
                    ...(last.commentStarts ?? []),
                    ...trailingComments.starts,
                  ],
                }
              : {}),
          };
        } else if (emitted.length === 0) {
          emitted.push(buildTextBlock(currentText, props, bindings));
        }
      }

      return emitted;
    } finally {
      blockBindingsStack.pop();
    }
  };

  const readWordBorderEdge = (
    element: XmlElement | undefined
  ): ParsedBorderEdge | undefined => {
    if (!element) return undefined;
    const rawVal = wordAttr(element, 'val')?.trim().toLowerCase();

    if (!rawVal) return undefined;
    if (rawVal === 'none' || rawVal === 'nil') {
      return {
        border: { sizePt: 0, style: 'none' },
        isNativeSingle: false,
      };
    }
    let style: DocxBorder['style'];
    const isNativeSingle = rawVal === 'single';

    switch (rawVal) {
      case 'dashed':
      case 'dotted':
      case 'double':
      case 'single': {
        style = rawVal;
        break;
      }
      default: {
        dropProperty('border-style');
        style = 'single';
      }
    }

    const szRaw = Number(wordAttr(element, 'sz'));
    const sizePt = Number.isFinite(szRaw) && szRaw > 0 ? szRaw / 8 : undefined;
    const colorRead = readWordColor(element, 'color');
    const color = colorRead.kind === 'value' ? `#${colorRead.hex}` : undefined;

    return {
      border: {
        ...(color ? { color } : {}),
        ...(sizePt === undefined ? {} : { sizePt }),
        style,
      },
      isNativeSingle,
    };
  };

  const readTableBorders = (
    bordersEl: XmlElement | undefined,
    isRtl: boolean
  ): ParsedTableBorders | undefined => {
    if (!bordersEl) return undefined;
    const top = readWordBorderEdge(wordChild(bordersEl, 'top'));
    const bottom = readWordBorderEdge(wordChild(bordersEl, 'bottom'));
    const left = readWordBorderEdge(
      wordChild(bordersEl, 'left') ??
        wordChild(bordersEl, isRtl ? 'end' : 'start')
    );
    const right = readWordBorderEdge(
      wordChild(bordersEl, 'right') ??
        wordChild(bordersEl, isRtl ? 'start' : 'end')
    );
    const insideH = readWordBorderEdge(wordChild(bordersEl, 'insideH'));
    const insideV = readWordBorderEdge(wordChild(bordersEl, 'insideV'));

    if (!(top || bottom || left || right || insideH || insideV)) {
      return undefined;
    }

    return {
      ...(bottom ? { bottom } : {}),
      ...(insideH ? { insideH } : {}),
      ...(insideV ? { insideV } : {}),
      ...(left ? { left } : {}),
      ...(right ? { right } : {}),
      ...(top ? { top } : {}),
    };
  };

  const readWordVAlign = (
    vAlignEl: XmlElement | undefined
  ): 'bottom' | 'center' | 'top' | undefined => {
    const val = wordAttr(vAlignEl, 'val')?.trim().toLowerCase();

    if (val === 'top' || val === 'center' || val === 'bottom') {
      return val;
    }

    return undefined;
  };

  const serializeXmlElementCanonical = (element: XmlElement): string => {
    const attrs = element.attributes
      .filter((attr) => attr.prefix !== 'xmlns' && attr.name !== 'xmlns')
      .map((attr) => `${attr.uri}:${attr.local}=${attr.value}`)
      .sort()
      .join(',');
    const children = xmlChildElements(element)
      .map(serializeXmlElementCanonical)
      .join('');

    return `<${element.uri}:${element.local}[${attrs}]>${children}</>`;
  };

  const xmlSubsetSignature = (
    parent: XmlElement | undefined,
    excludedLocals: ReadonlySet<string>
  ): string => {
    if (!parent) return '';

    return xmlChildElements(parent)
      .filter((child) => !excludedLocals.has(child.local))
      .map(serializeXmlElementCanonical)
      .join('');
  };

  const TBL_PR_MODELED_LOCALS = new Set([
    'tblBorders',
    'tblInd',
    'tblPrChange',
    'tblW',
  ]);
  const TR_PR_MODELED_LOCALS = new Set([
    'del',
    'ins',
    'trHeight',
    'trPrChange',
  ]);
  const TC_PR_MODELED_LOCALS = new Set([
    'cellDel',
    'cellIns',
    'shd',
    'tcBorders',
    'tcPrChange',
    'tcW',
    'vAlign',
  ]);

  const readCellBorders = (
    bordersEl: XmlElement | undefined,
    isRtl: boolean
  ): ParsedCellBorders | undefined => {
    if (!bordersEl) return undefined;
    const top = readWordBorderEdge(wordChild(bordersEl, 'top'));
    const bottom = readWordBorderEdge(wordChild(bordersEl, 'bottom'));
    const left = readWordBorderEdge(
      wordChild(bordersEl, 'left') ??
        wordChild(bordersEl, isRtl ? 'end' : 'start')
    );
    const right = readWordBorderEdge(
      wordChild(bordersEl, 'right') ??
        wordChild(bordersEl, isRtl ? 'start' : 'end')
    );

    if (!(top || bottom || left || right)) return undefined;

    return {
      ...(bottom ? { bottom } : {}),
      ...(left ? { left } : {}),
      ...(right ? { right } : {}),
      ...(top ? { top } : {}),
    };
  };

  const readTable = (tbl: XmlElement): WordBlockNode => {
    const tableBindings = new Set<string>(activeBookmarks.values());

    blockBindingsStack.push(tableBindings);
    try {
      const tblPr = wordChild(tbl, 'tblPr');
      const bidiVisualEl = wordChild(tblPr, 'bidiVisual');
      const isRtlTable =
        bidiVisualEl !== undefined &&
        !isToggleDisabled(wordAttr(bidiVisualEl, 'val'));
      const tblShd = readWordShading(wordChild(tblPr, 'shd'));
      const tblStyleId = wordAttr(wordChild(tblPr, 'tblStyle'), 'val');
      const tblLookEl = wordChild(tblPr, 'tblLook');
      const tblLookFirstRowAttr = wordAttr(tblLookEl, 'firstRow');
      const tblLookVal = wordAttr(tblLookEl, 'val');
      const tblLookFirstRow =
        tblLookFirstRowAttr !== undefined
          ? tblLookFirstRowAttr === '1' ||
            tblLookFirstRowAttr.toLowerCase() === 'true'
          : tblLookVal !== undefined &&
            (Number.parseInt(tblLookVal, 16) & 0x00_20) !== 0;
      const isPresentationHeaderFirstRow =
        styles.isPresentationTableStyle(tblStyleId) && tblLookFirstRow;

      if (styles.hasTableStyleShading(tblStyleId)) {
        dropProperty('background-color');
      }

      const readTblIndPx = (propsEl: XmlElement | undefined) => {
        const ind = wordChild(propsEl, 'tblInd');
        const indType = wordAttr(ind, 'type')?.toLowerCase();

        return ind && (!indType || indType === 'dxa')
          ? parsePositiveTwipsPx(wordAttr(ind, 'w'))
          : undefined;
      };
      const readInheritedTblBorders = (propsEl: XmlElement | undefined) => {
        const parsed = readTableBorders(
          wordChild(propsEl, 'tblBorders'),
          isRtlTable
        );

        return parsed && !isUniformDefaultTableBorders(parsed)
          ? parsed
          : undefined;
      };
      const readGridWidthsPx = (gridEl: XmlElement | undefined) => {
        if (!gridEl) return undefined;
        const widths = xmlChildElements(gridEl)
          .filter((el) => isWordElement(el, 'gridCol'))
          .map((col) => parsePositiveTwipsPx(wordAttr(col, 'w')));

        return widths.length > 0 &&
          widths.every((w): w is number => w !== undefined)
          ? widths
          : undefined;
      };

      const marginLeftPx = readTblIndPx(tblPr);
      const parsedTblBorders = readTableBorders(
        wordChild(tblPr, 'tblBorders'),
        isRtlTable
      );
      const inheritedTblBorders =
        parsedTblBorders && !isUniformDefaultTableBorders(parsedTblBorders)
          ? parsedTblBorders
          : undefined;
      const tblGrid = wordChild(tbl, 'tblGrid');
      const validGridWidths = readGridWidthsPx(tblGrid);

      type MutableCellPropRev = {
        id: string;
        previousBackgroundColor?: string;
        previousExplicitBorders?: ParsedCellBorders;
        previousVerticalAlign?: 'bottom' | 'center' | 'top';
      };

      type MutableCell = {
        backgroundColor?: string;
        children: readonly WordBlockNode[];
        colIndex: number;
        colSpan: number;
        explicitBorders?: ParsedCellBorders;
        header: boolean;
        propertyRevision?: MutableCellPropRev;
        revision?: ActiveWordRevision;
        rowIndex: number;
        rowSpan: number;
        verticalAlign?: 'bottom' | 'center' | 'top';
      };

      const rowData: Array<{
        cells: MutableCell[];
        header: boolean;
        minHeightPx?: number;
        propertyRevision?: WordRowPropertyRevision;
        revision?: ActiveWordRevision;
      }> = [];
      // Track active vertical merge anchor cells by grid column index.
      const activeVMerge = new Map<number, MutableCell>();
      let hasGridOffset = false;
      let maxGridCols = 0;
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

      const tblGridChangeEl = wordChild(tblGrid, 'tblGridChange');
      const prevValidGridWidths = readGridWidthsPx(
        wordChild(tblGridChangeEl, 'tblGrid')
      );

      const tblPrChangeEl = wordChild(tblPr, 'tblPrChange');
      const prevTblPr = wordChild(tblPrChangeEl, 'tblPr');
      const prevMarginLeftPx = readTblIndPx(prevTblPr);
      const prevInheritedTblBorders = readInheritedTblBorders(prevTblPr);

      const readDelInsRevision = (
        propsEl: XmlElement | undefined,
        delLocal: string,
        insLocal: string
      ): Readonly<{
        revision?: ActiveWordRevision;
        skipRow?: boolean;
      }> => {
        const delEl = wordChild(propsEl, delLocal);
        const insEl = wordChild(propsEl, insLocal);

        if (delEl && insEl) {
          recordTableStructuralRevision();

          return {};
        }
        if (delEl) {
          const revId = registerRevision(delEl, 'del');

          if (revId) return { revision: { id: revId, mode: 'delete' } };
          recordTableStructuralRevision();

          return { skipRow: true };
        }
        if (insEl) {
          const revId = registerRevision(insEl, 'ins');

          if (revId) return { revision: { id: revId, mode: 'insert' } };
          recordTableStructuralRevision();
        }

        return {};
      };

      const readTrMinHeightPx = (
        propsEl: XmlElement | undefined,
        reportExactDrop: boolean
      ): number | undefined => {
        const el = wordChild(propsEl, 'trHeight');
        const hRule = wordAttr(el, 'hRule')?.toLowerCase();

        if (!el || hRule === 'auto') return undefined;
        const heightPx = parsePositiveTwipsPx(wordAttr(el, 'val'));

        if (reportExactDrop && heightPx !== undefined && hRule === 'exact') {
          dropProperty('row-height');
        }

        return heightPx;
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
          if (handleMoveRangeElement(child)) {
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

      let reportedTblShdUnsupported = false;

      walkTableChildren(tbl, 'tr', (child) => {
        const tblPrEx = wordChild(child, 'tblPrEx');
        const rowShd = readWordShading(wordChild(tblPrEx, 'shd'));
        const trPr = wordChild(child, 'trPr');

        const trPrChangeEl = wordChild(trPr, 'trPrChange');
        const rowRevResult = readDelInsRevision(trPr, 'del', 'ins');

        if (rowRevResult.skipRow) return;
        const rowRevision = rowRevResult.revision;
        const rowHeader = wordChild(trPr, 'tblHeader') !== undefined;
        const gridBefore = Number(
          wordAttr(wordChild(trPr, 'gridBefore'), 'val')
        );
        const gridAfter = Number(wordAttr(wordChild(trPr, 'gridAfter'), 'val'));

        if (
          (Number.isFinite(gridBefore) && gridBefore > 0) ||
          (Number.isFinite(gridAfter) && gridAfter > 0)
        ) {
          hasGridOffset = true;
        }

        const minHeightPx = readTrMinHeightPx(trPr, true);

        let rowPropertyRevision: WordRowPropertyRevision | undefined;

        if (trPrChangeEl) {
          const prevTrPr = wordChild(trPrChangeEl, 'trPr');
          const prevMinHeightPx = readTrMinHeightPx(prevTrPr, false);
          const unmodeledRowDiff =
            xmlSubsetSignature(trPr, TR_PR_MODELED_LOCALS) !==
            xmlSubsetSignature(prevTrPr, TR_PR_MODELED_LOCALS);

          if (
            !prevTrPr ||
            unmodeledRowDiff ||
            prevMinHeightPx === minHeightPx
          ) {
            recordTableStructuralRevision();
          } else {
            const revId = registerRevision(trPrChangeEl, 'trPrChange');

            if (revId) {
              rowPropertyRevision = {
                id: revId,
                ...(prevMinHeightPx === undefined
                  ? {}
                  : { previousMinHeightPx: prevMinHeightPx }),
              };
            } else {
              recordTableStructuralRevision();
            }
          }
        }

        const rowIndex = rowData.length;
        const cells: MutableCell[] = [];
        let colIndex = 0;

        walkTableChildren(child, 'tc', (cellEl) => {
          const tcPr = wordChild(cellEl, 'tcPr');
          const { revision: cellRevision } = readDelInsRevision(
            tcPr,
            'cellDel',
            'cellIns'
          );
          if (wordChild(tcPr, 'cellMerge')) {
            recordTableStructuralRevision();
          }
          const cellShd = readWordShading(wordChild(tcPr, 'shd'));
          const effectiveShd =
            cellShd.kind !== 'unset'
              ? cellShd
              : rowShd.kind !== 'unset'
                ? rowShd
                : tblShd;

          let backgroundColor: string | undefined;

          if (effectiveShd.kind === 'value') {
            backgroundColor = `#${effectiveShd.hex}`;
          } else if (effectiveShd.kind === 'unsupported') {
            if (
              cellShd.kind === 'unsupported' ||
              rowShd.kind === 'unsupported'
            ) {
              dropProperty('background-color');
            } else if (!reportedTblShdUnsupported) {
              reportedTblShdUnsupported = true;
              dropProperty('background-color');
            }
          }

          const explicitBorders = readCellBorders(
            wordChild(tcPr, 'tcBorders'),
            isRtlTable
          );
          const verticalAlign = readWordVAlign(wordChild(tcPr, 'vAlign'));
          const tcPrChangeEl = wordChild(tcPr, 'tcPrChange');
          let cellPropertyRevision: MutableCellPropRev | undefined;

          if (tcPrChangeEl) {
            const prevTcPr = wordChild(tcPrChangeEl, 'tcPr');
            const prevCellShd = readWordShading(wordChild(prevTcPr, 'shd'));
            const prevEffectiveShd =
              prevCellShd.kind !== 'unset'
                ? prevCellShd
                : rowShd.kind !== 'unset'
                  ? rowShd
                  : tblShd;
            const prevBackgroundColor =
              prevEffectiveShd.kind === 'value'
                ? `#${prevEffectiveShd.hex}`
                : undefined;
            const prevExplicitBorders = readCellBorders(
              wordChild(prevTcPr, 'tcBorders'),
              isRtlTable
            );
            const prevVerticalAlign = readWordVAlign(
              wordChild(prevTcPr, 'vAlign')
            );
            const unmodeledCellDiff =
              xmlSubsetSignature(tcPr, TC_PR_MODELED_LOCALS) !==
              xmlSubsetSignature(prevTcPr, TC_PR_MODELED_LOCALS);
            const modeledCellDiff =
              prevBackgroundColor !== backgroundColor ||
              JSON.stringify(prevExplicitBorders) !==
                JSON.stringify(explicitBorders) ||
              prevVerticalAlign !== verticalAlign;

            if (!prevTcPr || unmodeledCellDiff || !modeledCellDiff) {
              recordTableStructuralRevision();
            } else {
              const revId = registerRevision(tcPrChangeEl, 'tcPrChange');

              if (revId) {
                cellPropertyRevision = {
                  id: revId,
                  ...(prevBackgroundColor
                    ? { previousBackgroundColor: prevBackgroundColor }
                    : {}),
                  ...(prevExplicitBorders
                    ? { previousExplicitBorders: prevExplicitBorders }
                    : {}),
                  ...(prevVerticalAlign
                    ? { previousVerticalAlign: prevVerticalAlign }
                    : {}),
                };
              } else {
                recordTableStructuralRevision();
              }
            }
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
                if (explicitBorders?.bottom) {
                  anchor.explicitBorders = {
                    ...anchor.explicitBorders,
                    bottom: explicitBorders.bottom,
                  };
                }
                colIndex += colSpan;
                return;
              }
            }
          }

          const previousCellBackgroundHex = currentCellBackgroundHex;

          currentCellBackgroundHex =
            preserveTableStyles && effectiveShd.kind === 'value'
              ? effectiveShd.hex
              : undefined;
          const cellBlocks = readBlockContainer(cellEl);

          currentCellBackgroundHex = previousCellBackgroundHex;
          const cell: MutableCell = {
            ...(backgroundColor ? { backgroundColor } : {}),
            children:
              cellBlocks.length > 0
                ? cellBlocks
                : [{ children: [], kind: 'paragraph', revisions: [] }],
            colIndex,
            colSpan,
            ...(explicitBorders ? { explicitBorders } : {}),
            header:
              rowHeader || (rowIndex === 0 && isPresentationHeaderFirstRow),
            ...(cellPropertyRevision
              ? { propertyRevision: cellPropertyRevision }
              : {}),
            ...(cellRevision ? { revision: cellRevision } : {}),
            rowIndex,
            rowSpan: 1,
            ...(verticalAlign ? { verticalAlign } : {}),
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

        if (colIndex > maxGridCols) maxGridCols = colIndex;
        rowData.push({
          cells,
          header: rowHeader,
          ...(minHeightPx === undefined ? {} : { minHeightPx }),
          ...(rowPropertyRevision
            ? { propertyRevision: rowPropertyRevision }
            : {}),
          ...(rowRevision ? { revision: rowRevision } : {}),
        });
      });

      const hasAnyRowRevision = rowData.some(
        (row) => row.revision !== undefined
      );

      if (hasAnyRowRevision) {
        const allRowsDeleted =
          rowData.length > 0 &&
          rowData.every((row) => row.revision?.mode === 'delete');
        const spansAcrossRevisedRow = rowData.some((row, rIdx) =>
          row.cells.some((cell) => {
            if (cell.rowSpan <= 1) return false;
            const baseRev = row.revision;

            for (let k = 1; k < cell.rowSpan; k += 1) {
              const targetRow = rowData[rIdx + k];

              if (
                !targetRow ||
                targetRow.revision?.id !== baseRev?.id ||
                targetRow.revision?.mode !== baseRev?.mode
              ) {
                return true;
              }
            }

            return false;
          })
        );

        if (allRowsDeleted || spansAcrossRevisedRow) {
          recordTableStructuralRevision();
        }
      }

      const hasAnyCellRevision = rowData.some((row) =>
        row.cells.some((cell) => cell.revision !== undefined)
      );

      if (hasAnyCellRevision) {
        const tableHasMerge = rowData.some((row) =>
          row.cells.some((cell) => cell.colSpan > 1 || cell.rowSpan > 1)
        );
        const byRevisionKey = new Map<string, Map<number, number[]>>();

        rowData.forEach((row, rIdx) => {
          row.cells.forEach((cell, cIdx) => {
            if (!cell.revision) return;
            const key = `${cell.revision.mode}:${cell.revision.id}`;
            let byRow = byRevisionKey.get(key);

            if (!byRow) {
              byRow = new Map();
              byRevisionKey.set(key, byRow);
            }
            const list = byRow.get(rIdx) ?? [];

            list.push(cIdx);
            byRow.set(rIdx, list);
          });
        });

        let validWholeColumns = !tableHasMerge && rowData.length > 0;
        const firstRowLen = rowData[0]?.cells.length ?? 0;

        if (
          validWholeColumns &&
          rowData.some((row) => row.cells.length !== firstRowLen)
        ) {
          validWholeColumns = false;
        }
        if (validWholeColumns) {
          const allColsDeleted =
            firstRowLen > 0 &&
            rowData[0].cells.every((cell) => cell.revision?.mode === 'delete');

          if (allColsDeleted) validWholeColumns = false;
        }
        if (validWholeColumns) {
          for (const byRow of byRevisionKey.values()) {
            if (byRow.size !== rowData.length) {
              validWholeColumns = false;
              break;
            }
            let expected: string | null = null;

            for (let r = 0; r < rowData.length; r += 1) {
              const indices = byRow.get(r);

              if (
                !indices ||
                indices.length === 0 ||
                !indices.every((idx, pos) => idx === indices[0] + pos)
              ) {
                validWholeColumns = false;
                break;
              }
              const sig = indices.join(',');

              if (expected === null) expected = sig;
              else if (expected !== sig) {
                validWholeColumns = false;
                break;
              }
            }
            if (!validWholeColumns) break;
          }
        }

        if (!validWholeColumns) {
          recordTableStructuralRevision();
          for (const row of rowData) {
            for (const cell of row.cells) {
              cell.revision = undefined;
            }
          }
        }
      }

      const columnWidthsPx =
        !hasGridOffset &&
        validGridWidths &&
        validGridWidths.length === maxGridCols
          ? validGridWidths
          : undefined;
      const prevColumnWidthsPx =
        !hasGridOffset &&
        prevValidGridWidths &&
        columnWidthsPx &&
        prevValidGridWidths.length === columnWidthsPx.length
          ? prevValidGridWidths
          : undefined;
      const standaloneGridResize =
        !hasAnyCellRevision &&
        tblGridChangeEl !== undefined &&
        prevColumnWidthsPx !== undefined &&
        JSON.stringify(prevColumnWidthsPx) !== JSON.stringify(columnWidthsPx);

      if (!hasAnyCellRevision && tblGridChangeEl && !standaloneGridResize) {
        recordTableStructuralRevision();
      }

      let tablePropertyRevision: WordTablePropertyRevision | undefined;
      let tblBordersRevisionId: string | undefined;

      if (tblPrChangeEl) {
        const unmodeledTblDiff =
          xmlSubsetSignature(tblPr, TBL_PR_MODELED_LOCALS) !==
          xmlSubsetSignature(prevTblPr, TBL_PR_MODELED_LOCALS);
        const marginLeftChanged = prevMarginLeftPx !== marginLeftPx;
        const tblBordersChanged =
          JSON.stringify(prevInheritedTblBorders) !==
          JSON.stringify(inheritedTblBorders);
        const modeledTblDiff =
          marginLeftChanged || tblBordersChanged || standaloneGridResize;

        if (!prevTblPr || unmodeledTblDiff || !modeledTblDiff) {
          recordTableStructuralRevision();
        } else {
          const revId = registerRevision(tblPrChangeEl, 'tblPrChange');

          if (revId) {
            if (marginLeftChanged || standaloneGridResize) {
              tablePropertyRevision = {
                ...(standaloneGridResize
                  ? {
                      hasColumnWidthsChange: true,
                      previousColumnWidthsPx: prevColumnWidthsPx,
                    }
                  : {}),
                ...(marginLeftChanged
                  ? {
                      hasMarginLeftChange: true,
                      ...(prevMarginLeftPx === undefined
                        ? {}
                        : { previousMarginLeftPx: prevMarginLeftPx }),
                    }
                  : {}),
                id: revId,
              };
            }
            if (tblBordersChanged) {
              tblBordersRevisionId = revId;
            }
          } else {
            recordTableStructuralRevision();
          }
        }
      } else if (standaloneGridResize && tblGridChangeEl) {
        if (wordAttr(tblGridChangeEl, 'author')?.trim()) {
          const revId = registerRevision(tblGridChangeEl, 'tblGridChange');

          if (revId) {
            tablePropertyRevision = {
              hasColumnWidthsChange: true,
              id: revId,
              previousColumnWidthsPx: prevColumnWidthsPx,
            };
          } else {
            recordTableStructuralRevision();
          }
        } else {
          recordTableStructuralRevision();
        }
      }

      const resolveCellBordersWithTable = (
        explicit: ParsedCellBorders | undefined,
        cell: MutableCell,
        tableBorders: ParsedTableBorders | undefined
      ): ParsedCellBorders | undefined => {
        if (!tableBorders) return explicit;
        const top =
          explicit?.top ??
          (cell.rowIndex === 0 ? tableBorders.top : tableBorders.insideH);
        const bottom =
          explicit?.bottom ??
          (cell.rowIndex + cell.rowSpan >= rowCount
            ? tableBorders.bottom
            : tableBorders.insideH);
        const left =
          explicit?.left ??
          (cell.colIndex === 0 ? tableBorders.left : tableBorders.insideV);
        const right =
          explicit?.right ??
          (cell.colIndex + cell.colSpan >= maxGridCols
            ? tableBorders.right
            : tableBorders.insideV);

        if (!(top || bottom || left || right)) return explicit;

        return {
          ...(bottom ? { bottom } : {}),
          ...(left ? { left } : {}),
          ...(right ? { right } : {}),
          ...(top ? { top } : {}),
        };
      };

      const rowCount = rowData.length;
      const resolvedRows = rowData.map((row) => ({
        cells: row.cells.map((cell) => {
          const borders = resolveCellBordersWithTable(
            cell.explicitBorders,
            cell,
            inheritedTblBorders
          );
          let resolvedPropRev: WordCellPropertyRevision | undefined;

          if (cell.propertyRevision) {
            const prevBorders = resolveCellBordersWithTable(
              cell.propertyRevision.previousExplicitBorders,
              cell,
              tblBordersRevisionId
                ? prevInheritedTblBorders
                : inheritedTblBorders
            );
            const prevDocxBorders = toDocxCellBorders(prevBorders);

            resolvedPropRev = {
              id: cell.propertyRevision.id,
              ...(cell.propertyRevision.previousBackgroundColor
                ? {
                    previousBackgroundColor:
                      cell.propertyRevision.previousBackgroundColor,
                  }
                : {}),
              ...(prevDocxBorders ? { previousBorders: prevDocxBorders } : {}),
              ...(cell.propertyRevision.previousVerticalAlign
                ? {
                    previousVerticalAlign:
                      cell.propertyRevision.previousVerticalAlign,
                  }
                : {}),
            };
          } else if (tblBordersRevisionId) {
            const prevBorders = resolveCellBordersWithTable(
              cell.explicitBorders,
              cell,
              prevInheritedTblBorders
            );

            if (JSON.stringify(prevBorders) !== JSON.stringify(borders)) {
              const prevDocxBorders = toDocxCellBorders(prevBorders);

              resolvedPropRev = {
                id: tblBordersRevisionId,
                ...(cell.backgroundColor
                  ? { previousBackgroundColor: cell.backgroundColor }
                  : {}),
                ...(prevDocxBorders
                  ? { previousBorders: prevDocxBorders }
                  : {}),
                ...(cell.verticalAlign
                  ? { previousVerticalAlign: cell.verticalAlign }
                  : {}),
              };
            }
          }

          return {
            ...(cell.backgroundColor
              ? { backgroundColor: cell.backgroundColor }
              : {}),
            ...(borders ? { borders } : {}),
            children: cell.children,
            ...(cell.colSpan > 1 ? { colSpan: cell.colSpan } : {}),
            ...(cell.header ? { header: true } : {}),
            ...(resolvedPropRev ? { propertyRevision: resolvedPropRev } : {}),
            ...(cell.revision ? { revision: cell.revision } : {}),
            ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
            ...(cell.verticalAlign
              ? { verticalAlign: cell.verticalAlign }
              : {}),
          };
        }),
        ...(row.header ? { header: true } : {}),
        ...(row.minHeightPx === undefined
          ? {}
          : { minHeightPx: row.minHeightPx }),
        ...(row.propertyRevision
          ? { propertyRevision: row.propertyRevision }
          : {}),
        ...(row.revision ? { revision: row.revision } : {}),
      }));

      // Suppress identical uniform thin default borders stamped on every cell (Google Docs / LibreOffice).
      const allResolvedCells = resolvedRows.flatMap((row) => row.cells);
      const suppressUniformCellBorders =
        !parsedTblBorders && isUniformDefaultCellBorders(allResolvedCells);

      const rows: WordTableRow[] = resolvedRows.map((row) => ({
        cells: row.cells.map((cell): WordTableCell => {
          const { borders, ...rest } = cell;

          if (suppressUniformCellBorders) return rest;

          const docxBorders = toDocxCellBorders(borders);

          return docxBorders ? { ...rest, borders: docxBorders } : rest;
        }),
        ...(row.header ? { header: true } : {}),
        ...(row.minHeightPx === undefined
          ? {}
          : { minHeightPx: row.minHeightPx }),
        ...(row.propertyRevision
          ? { propertyRevision: row.propertyRevision }
          : {}),
        ...(row.revision ? { revision: row.revision } : {}),
      }));

      const bindings = tableBindings.size > 0 ? [...tableBindings] : undefined;

      return {
        ...(bindings ? { bindingIds: bindings } : {}),
        ...(columnWidthsPx ? { columnWidthsPx } : {}),
        kind: 'table',
        ...(marginLeftPx === undefined ? {} : { marginLeftPx }),
        ...(tablePropertyRevision
          ? { propertyRevision: tablePropertyRevision }
          : {}),
        revisions: currentRevisions(),
        rows,
      };
    } finally {
      blockBindingsStack.pop();
    }
  };

  /**
   * Collects `startCodeUnit`s for a `w:fldSimple` TOC and any TOC-internal
   * nested `PAGEREF`/`HYPERLINK` fields. Returns `null` if any nested field
   * has an unsupported instruction or uncapturable markup.
   */
  const collectVerifiedSimpleTocStarts = (
    tocEl: XmlElement
  ): readonly number[] | null => {
    if (hasUncapturableTocMarkup(tocEl, true)) return null;

    const starts: number[] = [];

    if (tocEl.startCodeUnit !== undefined) starts.push(tocEl.startCodeUnit);

    const nestedFieldStack: Array<{ inResult: boolean; instr: string }> = [];
    const walk = (node: XmlElement): boolean => {
      for (const child of xmlChildElements(node)) {
        if (isWordElement(child, 'fldSimple')) {
          const instr = wordAttr(child, 'instr') ?? '';

          if (!isTocNestedFieldInstruction(instr)) return false;
          if (child.startCodeUnit !== undefined) {
            starts.push(child.startCodeUnit);
          }
          if (!walk(child)) return false;
          continue;
        }
        if (isWordElement(child, 'fldChar')) {
          const fldType = wordAttr(child, 'fldCharType');

          if (fldType === 'begin') {
            nestedFieldStack.push({ inResult: false, instr: '' });
          } else if (fldType === 'separate') {
            const top = nestedFieldStack.at(-1);

            if (!top || !isTocNestedFieldInstruction(top.instr)) return false;
            top.inResult = true;
          } else if (fldType === 'end') {
            const top = nestedFieldStack.pop();

            if (!top || !isTocNestedFieldInstruction(top.instr)) return false;
          }
          continue;
        }
        if (isWordElement(child, 'instrText')) {
          const top = nestedFieldStack.at(-1);

          if (!top || top.inResult) return false;
          top.instr += xmlTextContent(child);
          if (child.startCodeUnit !== undefined) {
            starts.push(child.startCodeUnit);
          }
          continue;
        }
        if (!walk(child)) return false;
      }

      return true;
    };

    if (!walk(tocEl) || nestedFieldStack.length > 0) return null;

    return starts;
  };

  const sliceParagraphElement = (
    paragraph: XmlElement,
    contentChildren: readonly XmlElement[]
  ): XmlElement => {
    const pPr = wordChild(paragraph, 'pPr');

    return {
      ...paragraph,
      children: pPr ? [pPr, ...contentChildren] : [...contentChildren],
    };
  };

  const isNonEmptyBlock = (
    block: WordBlockNode | null
  ): block is WordBlockNode => {
    if (!block) return false;
    if (block.kind === 'paragraph' || block.kind === 'heading') {
      return block.children.length > 0;
    }

    return true;
  };

  type ComplexTocScanResult =
    | Readonly<{ kind: 'eof-unclosed' }>
    | Readonly<{ kind: 'none' }>
    | Readonly<{
        afterRuns: readonly XmlElement[];
        beforeRuns: readonly XmlElement[];
        captionCategory?: string;
        consumedStarts: readonly number[];
        endIdx: number;
        kind: 'toc';
        skippedBookmarks: readonly XmlElement[];
        tocParagraphs: readonly XmlElement[];
      }>;

  const scanParagraphComplexToc = (
    siblings: readonly XmlElement[],
    startIdx: number
  ): ComplexTocScanResult => {
    const startP = siblings[startIdx];

    if (
      !isWordElement(startP, 'p') ||
      wordChild(wordChild(startP, 'pPr'), 'pPrChange')
    ) {
      return { kind: 'none' };
    }

    const startChildren = xmlChildElements(startP).filter(
      (el) => !isWordElement(el, 'pPr')
    );

    const hasRunBegin = (el: XmlElement): boolean =>
      isWordElement(el, 'r') &&
      xmlChildElements(el).some(
        (c) =>
          isWordElement(c, 'fldChar') && wordAttr(c, 'fldCharType') === 'begin'
      );

    let beginChildIdx = -1;

    for (let i = 0; i < startChildren.length; i += 1) {
      if (hasRunBegin(startChildren[i])) {
        beginChildIdx = i;
        break;
      }
    }
    if (beginChildIdx === -1) return { kind: 'none' };

    const fieldStack: Array<{ inResult: boolean; instr: string }> = [];
    const consumedStarts: number[] = [];
    const beforeRuns = startChildren.slice(0, beginChildIdx);
    const tocParagraphs: XmlElement[] = [];
    const skippedBookmarks: XmlElement[] = [];
    let sawAnyEnd = false;
    let parsedCaptionCategory: string | undefined;

    for (let pIdx = startIdx; pIdx < siblings.length; pIdx += 1) {
      const sibling = siblings[pIdx];

      if (
        isWordElement(sibling, 'bookmarkStart') ||
        isWordElement(sibling, 'bookmarkEnd')
      ) {
        skippedBookmarks.push(sibling);
        continue;
      }
      if (!isWordElement(sibling, 'p')) {
        return { kind: 'none' };
      }
      if (wordChild(wordChild(sibling, 'pPr'), 'pPrChange')) {
        return { kind: 'none' };
      }

      const pChildren = xmlChildElements(sibling).filter(
        (el) => !isWordElement(el, 'pPr')
      );
      const startRun = pIdx === startIdx ? beginChildIdx : 0;
      const resultRuns: XmlElement[] = [];

      const visitNestedElement = (node: XmlElement): boolean => {
        if (isWordElement(node, 'fldSimple')) {
          const instr = wordAttr(node, 'instr') ?? '';

          if (!isTocNestedFieldInstruction(instr)) return false;
          if (node.startCodeUnit !== undefined) {
            consumedStarts.push(node.startCodeUnit);
          }
          for (const c of xmlChildElements(node)) {
            if (!visitNestedElement(c)) return false;
          }

          return true;
        }
        if (isWordElement(node, 'fldChar')) {
          const fldType = wordAttr(node, 'fldCharType');

          if (fldType === 'begin') {
            fieldStack.push({ inResult: false, instr: '' });
          } else if (fldType === 'separate') {
            const top = fieldStack.at(-1);

            if (!top) return false;
            if (fieldStack.length === 1) {
              const parsed = parseRepresentableTocInstruction(top.instr);

              if (!parsed) return false;
              parsedCaptionCategory = parsed.captionCategory;
            } else if (!isTocNestedFieldInstruction(top.instr)) {
              return false;
            }
            top.inResult = true;
          } else if (fldType === 'end') {
            sawAnyEnd = true;
            const top = fieldStack.pop();

            if (!top) return false;
            if (fieldStack.length === 0) {
              const parsed = parseRepresentableTocInstruction(top.instr);

              if (!parsed) return false;
              parsedCaptionCategory = parsed.captionCategory;

              return true;
            }
            if (!isTocNestedFieldInstruction(top.instr)) return false;
          }

          return true;
        }
        if (isWordElement(node, 'instrText')) {
          const top = fieldStack.at(-1);

          if (!top || top.inResult) return false;
          top.instr += xmlTextContent(node);
          if (node.startCodeUnit !== undefined) {
            consumedStarts.push(node.startCodeUnit);
          }
          if (fieldStack.length === 1) {
            const trimmed = top.instr.trimStart();

            if (
              trimmed.length > 0 &&
              !'TOC'.startsWith(trimmed.toUpperCase()) &&
              !/^TOC(?:\s|$)/i.test(trimmed)
            ) {
              return false;
            }
          }

          return true;
        }
        for (const c of xmlChildElements(node)) {
          if (!visitNestedElement(c)) return false;
        }

        return true;
      };

      for (let rIdx = startRun; rIdx < pChildren.length; rIdx += 1) {
        const el = pChildren[rIdx];

        if (hasUncapturableTocMarkup(el, true)) return { kind: 'none' };

        const wasInOuterResult =
          fieldStack.length > 0 && fieldStack[0].inResult;
        const ok = visitNestedElement(el);

        if (!ok) return { kind: 'none' };

        if (fieldStack.length === 0) {
          if (resultRuns.length > 0) {
            tocParagraphs.push(sliceParagraphElement(sibling, resultRuns));
          }
          const afterRuns = pChildren.slice(rIdx + 1);

          return {
            afterRuns,
            beforeRuns,
            ...(parsedCaptionCategory !== undefined
              ? { captionCategory: parsedCaptionCategory }
              : {}),
            consumedStarts,
            endIdx: pIdx,
            kind: 'toc',
            skippedBookmarks,
            tocParagraphs,
          };
        }

        if (wasInOuterResult && fieldStack[0].inResult) {
          resultRuns.push(el);
        }
      }

      if (resultRuns.length > 0) {
        tocParagraphs.push(sliceParagraphElement(sibling, resultRuns));
      }
    }

    return !sawAnyEnd && fieldStack.length > 0
      ? { kind: 'eof-unclosed' }
      : { kind: 'none' };
  };

  let rootBodySpans: readonly DocxRawBodySpan[] = Object.freeze([]);

  const readBlockContainer = (
    parent: XmlElement,
    suppressTocFields = false
  ): WordBlockNode[] => {
    const isRootContainer = parent === container;
    const rawBlocks: WordBlockNode[] = [];
    const rawSpans: Array<{
      blockEnd: number;
      blockStart: number;
      xmlEnd: number;
      xmlStart: number;
    }> = [];
    const siblings = xmlChildElements(parent);
    const hasTrailingSectPr = Boolean(
      isRootContainer &&
      siblings.length > 0 &&
      isWordElement(siblings.at(-1), 'sectPr')
    );
    let pendingXmlStart = -1;
    let pendingBlockStart = 0;
    const flushPendingSpan = (nextXmlStart: number) => {
      if (!isRootContainer || pendingXmlStart < 0) return;
      if (hasTrailingSectPr && pendingXmlStart === siblings.length - 1) {
        pendingXmlStart = -1;

        return;
      }
      rawSpans.push({
        blockEnd: rawBlocks.length,
        blockStart: pendingBlockStart,
        xmlEnd: nextXmlStart,
        xmlStart: pendingXmlStart,
      });
      pendingXmlStart = -1;
    };
    let unclosedComplexFieldAfter = false;
    let pendingUserBookmark: Readonly<{ id: string; name: string }> | undefined;

    for (let childIdx = 0; childIdx < siblings.length; childIdx += 1) {
      flushPendingSpan(childIdx);
      pendingXmlStart = childIdx;
      pendingBlockStart = rawBlocks.length;
      const child = siblings[childIdx];

      if (
        isWordElement(child, 'bookmarkStart') ||
        isWordElement(child, 'bookmarkEnd')
      ) {
        handleBookmarkElement(child);
        if (isWordElement(child, 'bookmarkStart')) {
          if (!pendingUserBookmark) {
            const id = wordAttr(child, 'id');
            const name = wordAttr(child, 'name');

            if (
              id &&
              name &&
              !bindingBookmarks?.has(name) &&
              isValidUserBookmarkSlug(name)
            ) {
              pendingUserBookmark = { id, name };
            }
          }
        } else if (
          pendingUserBookmark &&
          wordAttr(child, 'id') === pendingUserBookmark.id
        ) {
          pendingUserBookmark = undefined;
        }
        continue;
      }

      if (handleMoveRangeElement(child)) {
        continue;
      }

      if (isWordElement(child, 'p')) {
        const leadingUserBookmark = pendingUserBookmark?.name;

        pendingUserBookmark = undefined;
        const pPr = wordChild(child, 'pPr');
        const pPrChange = wordChild(pPr, 'pPrChange');
        const listItem = numbering.get(child);

        if (!suppressTocFields && !pPrChange) {
          const pChildren = xmlChildElements(child).filter(
            (el) => !isWordElement(el, 'pPr')
          );
          const simpleTocIndices: Array<{
            captionCategory?: string;
            index: number;
            starts: readonly number[];
          }> = [];

          for (let idx = 0; idx < pChildren.length; idx += 1) {
            const el = pChildren[idx];

            if (isWordElement(el, 'fldSimple')) {
              const parsedToc = parseRepresentableTocInstruction(
                wordAttr(el, 'instr') ?? ''
              );

              if (parsedToc) {
                const starts = collectVerifiedSimpleTocStarts(el);

                if (starts) {
                  simpleTocIndices.push({
                    ...(parsedToc.captionCategory !== undefined
                      ? { captionCategory: parsedToc.captionCategory }
                      : {}),
                    index: idx,
                    starts,
                  });
                }
              }
            }
          }

          if (simpleTocIndices.length > 0) {
            let cursor = 0;

            for (const {
              captionCategory,
              index: tocIdx,
              starts,
            } of simpleTocIndices) {
              const beforeEls = pChildren.slice(cursor, tocIdx);

              if (beforeEls.length > 0) {
                const beforeBlocks = readSingleParagraph(
                  sliceParagraphElement(child, beforeEls),
                  pPr,
                  cursor === 0 ? listItem : undefined,
                  cursor === 0 ? leadingUserBookmark : undefined
                );

                for (const b of beforeBlocks) {
                  if (isNonEmptyBlock(b)) rawBlocks.push(b);
                }
              }
              const tocEl = pChildren[tocIdx];
              const tocBindings = new Set<string>(activeBookmarks.values());

              blockBindingsStack.push(tocBindings);
              if (preserveToc) suppressTocCachedPropertyDrops += 1;
              let fallbackBlocks: WordBlockNode[] = [];

              try {
                fallbackBlocks = readSingleParagraph(
                  sliceParagraphElement(child, xmlChildElements(tocEl)),
                  pPr,
                  undefined
                ).filter(isNonEmptyBlock);
              } finally {
                if (preserveToc) suppressTocCachedPropertyDrops -= 1;
                blockBindingsStack.pop();
              }
              for (const s of starts) consumedInventoryStarts.add(s);
              const bindings =
                tocBindings.size > 0 ? [...tocBindings] : undefined;

              rawBlocks.push({
                ...(bindings ? { bindingIds: bindings } : {}),
                ...(captionCategory !== undefined ? { captionCategory } : {}),
                children: fallbackBlocks,
                kind: 'toc',
                revisions: currentRevisions(),
              });
              cursor = tocIdx + 1;
            }
            const afterEls = pChildren.slice(cursor);

            if (afterEls.length > 0) {
              const afterBlocks = readSingleParagraph(
                sliceParagraphElement(child, afterEls),
                pPr,
                undefined
              );

              for (const b of afterBlocks) {
                if (isNonEmptyBlock(b)) rawBlocks.push(b);
              }
            }
            continue;
          }

          if (!unclosedComplexFieldAfter) {
            const complexToc = scanParagraphComplexToc(siblings, childIdx);

            if (complexToc.kind === 'eof-unclosed') {
              unclosedComplexFieldAfter = true;
            } else if (complexToc.kind === 'toc') {
              if (complexToc.beforeRuns.length > 0) {
                const beforeBlocks = readSingleParagraph(
                  sliceParagraphElement(child, complexToc.beforeRuns),
                  pPr,
                  listItem,
                  leadingUserBookmark
                );

                for (const b of beforeBlocks) {
                  if (isNonEmptyBlock(b)) rawBlocks.push(b);
                }
              }
              const tocBindings = new Set<string>(activeBookmarks.values());

              blockBindingsStack.push(tocBindings);
              if (preserveToc) suppressTocCachedPropertyDrops += 1;
              const fallbackBlocks: WordBlockNode[] = [];

              try {
                for (const tocP of complexToc.tocParagraphs) {
                  const tocBlocks = readSingleParagraph(
                    tocP,
                    wordChild(tocP, 'pPr'),
                    undefined
                  );

                  for (const entry of tocBlocks) {
                    if (isNonEmptyBlock(entry)) fallbackBlocks.push(entry);
                  }
                }
              } finally {
                if (preserveToc) suppressTocCachedPropertyDrops -= 1;
                blockBindingsStack.pop();
              }
              for (const bm of complexToc.skippedBookmarks) {
                handleBookmarkElement(bm);
              }
              for (const s of complexToc.consumedStarts) {
                consumedInventoryStarts.add(s);
              }
              const bindings =
                tocBindings.size > 0 ? [...tocBindings] : undefined;

              rawBlocks.push({
                ...(bindings ? { bindingIds: bindings } : {}),
                ...(complexToc.captionCategory !== undefined
                  ? { captionCategory: complexToc.captionCategory }
                  : {}),
                children: fallbackBlocks,
                kind: 'toc',
                revisions: currentRevisions(),
              });
              if (complexToc.afterRuns.length > 0) {
                const endP = siblings[complexToc.endIdx];
                const afterBlocks = readSingleParagraph(
                  sliceParagraphElement(endP, complexToc.afterRuns),
                  wordChild(endP, 'pPr'),
                  undefined
                );

                for (const b of afterBlocks) {
                  if (isNonEmptyBlock(b)) rawBlocks.push(b);
                }
              }
              childIdx = complexToc.endIdx;
              continue;
            }
          }
        }

        if (pPrChange) {
          const oldPPr = wordChild(pPrChange, 'pPr');
          const hasDrawing = xmlElements(child).some(
            (el) => el.local === 'drawing'
          );
          const isEmptyNonDrawing =
            !hasDrawing && xmlTextContent(child).length === 0;
          const oldListItem = resolveListItem
            ? resolveListItem(oldPPr)
            : listItem;
          const oldIsHr = hasParagraphBottomRule(oldPPr);
          const newIsHr = hasParagraphBottomRule(pPr);
          const oldResolved = styles.resolveParagraph(
            oldPPr,
            oldListItem !== undefined
          );
          const newResolved = styles.resolveParagraph(
            pPr,
            listItem !== undefined
          );
          const isSemanticNoop =
            oldIsHr === newIsHr &&
            dequal(oldListItem, listItem) &&
            oldResolved.headingLevel === newResolved.headingLevel &&
            oldResolved.isBlockquote === newResolved.isBlockquote &&
            oldResolved.isCodeBlock === newResolved.isCodeBlock &&
            normalizeSemanticAlign(oldResolved.align) ===
              normalizeSemanticAlign(newResolved.align) &&
            oldResolved.indentPx === newResolved.indentPx &&
            oldResolved.indentEndPx === newResolved.indentEndPx &&
            oldResolved.firstLineIndentPx === newResolved.firstLineIndentPx &&
            oldResolved.lineHeight === newResolved.lineHeight &&
            oldResolved.spaceBeforePx === newResolved.spaceBeforePx &&
            oldResolved.spaceAfterPx === newResolved.spaceAfterPx;

          if (!isSemanticNoop) {
            const revId = registerRevision(pPrChange, 'pPrChange');

            if (revId) {
              if (isEmptyNonDrawing) {
                if (oldIsHr && !newIsHr) {
                  const pPrRPrEl = wordChild(pPr, 'rPr');
                  const insertedIds: string[] = [];

                  if (pPrRPrEl) {
                    for (const mark of xmlChildElements(pPrRPrEl)) {
                      if (
                        isWordElement(mark, 'ins') ||
                        isWordElement(mark, 'moveTo')
                      ) {
                        const insRevId = registerRevision(
                          mark,
                          mark.local === 'ins' ? 'ins' : 'moveTo'
                        );

                        if (insRevId) {
                          insertedIds.push(insRevId);
                          activeRevisions.push({
                            id: insRevId,
                            mode: 'insert',
                          });
                        }
                      }
                    }
                  }
                  activeRevisions.push({ id: revId, mode: 'delete' });
                  rawBlocks.push(
                    ...readSingleParagraph(child, oldPPr, oldListItem)
                  );
                  activeRevisions.pop();
                  activeRevisions.length -= insertedIds.length;
                  continue;
                }
                if (!oldIsHr && newIsHr) {
                  activeRevisions.push({ id: revId, mode: 'insert' });
                  rawBlocks.push(...readSingleParagraph(child, pPr, listItem));
                  activeRevisions.pop();
                  continue;
                }
              }

              const isCompatibleParagraphFormatChange =
                !oldIsHr &&
                !newIsHr &&
                !oldResolved.isBlockquote &&
                !newResolved.isBlockquote &&
                !oldResolved.isCodeBlock &&
                !newResolved.isCodeBlock &&
                !hasDrawing;

              if (isCompatibleParagraphFormatChange) {
                const emitted = readSingleParagraph(child, pPr, listItem);

                if (
                  emitted.length === 1 &&
                  (emitted[0].kind === 'paragraph' ||
                    emitted[0].kind === 'heading')
                ) {
                  const prevProps: DocxImportBlockProps | undefined =
                    oldResolved.align !== undefined ||
                    oldResolved.indentPx !== undefined ||
                    oldResolved.lineHeight !== undefined ||
                    oldListItem !== undefined
                      ? {
                          ...(oldResolved.align
                            ? { align: oldResolved.align }
                            : {}),
                          ...(oldResolved.indentPx !== undefined
                            ? { indentPx: oldResolved.indentPx }
                            : {}),
                          ...(oldResolved.lineHeight !== undefined
                            ? { lineHeight: oldResolved.lineHeight }
                            : {}),
                          ...(oldListItem ? { list: oldListItem } : {}),
                        }
                      : undefined;

                  rawBlocks.push({
                    ...emitted[0],
                    formatRevision: {
                      id: revId,
                      previousKind:
                        oldResolved.headingLevel !== undefined
                          ? 'heading'
                          : 'paragraph',
                      ...(oldResolved.headingLevel !== undefined
                        ? { previousLevel: oldResolved.headingLevel }
                        : {}),
                      ...(prevProps ? { previousProps: prevProps } : {}),
                    },
                  });
                  continue;
                }
              }

              activeRevisions.push({ id: revId, mode: 'delete' });
              inFormatChangeDeletePass += 1;
              rawBlocks.push(
                ...readSingleParagraph(child, oldPPr, oldListItem)
              );
              inFormatChangeDeletePass -= 1;
              activeRevisions.pop();

              activeRevisions.push({ id: revId, mode: 'insert' });
              rawBlocks.push(...readSingleParagraph(child, pPr, listItem));
              activeRevisions.pop();
              continue;
            }
          }
        }

        rawBlocks.push(
          ...readSingleParagraph(child, pPr, listItem, leadingUserBookmark)
        );
        continue;
      }

      if (isWordElement(child, 'tbl')) {
        pendingUserBookmark = undefined;
        rawBlocks.push(readTable(child));
        continue;
      }

      if (isWordElement(child, 'sdt')) {
        pendingUserBookmark = undefined;
        const sdtContent = wordChild(child, 'sdtContent');
        const plateTocTag = parsePlateTocSdtTag(child);

        if (
          !suppressTocFields &&
          plateTocTag !== null &&
          sdtContent &&
          isCleanPlateTocContent(sdtContent)
        ) {
          const tocBindings = new Set<string>(activeBookmarks.values());

          blockBindingsStack.push(tocBindings);
          if (preserveToc) suppressTocCachedPropertyDrops += 1;
          let fallbackBlocks: WordBlockNode[] = [];

          try {
            fallbackBlocks = readBlockContainer(sdtContent, true);
          } finally {
            if (preserveToc) suppressTocCachedPropertyDrops -= 1;
            blockBindingsStack.pop();
          }
          recordConsumedElement(child);
          const bindings = tocBindings.size > 0 ? [...tocBindings] : undefined;
          let tocRevisions = currentRevisions();

          if (tocRevisions.length === 0) {
            const sdtParas = xmlChildElements(sdtContent).filter((el) =>
              isWordElement(el, 'p')
            );
            const inferred: ActiveWordRevision[] = [];
            const seenKeys = new Set<string>();

            if (
              sdtParas.length > 0 &&
              sdtParas.every((pEl) => {
                const pRPr = wordChild(wordChild(pEl, 'pPr'), 'rPr');

                return Boolean(
                  pRPr &&
                  xmlChildElements(pRPr).some(
                    (el) =>
                      isWordElement(el, 'ins') ||
                      isWordElement(el, 'del') ||
                      isWordElement(el, 'moveTo') ||
                      isWordElement(el, 'moveFrom')
                  )
                );
              })
            ) {
              const firstPRPr = wordChild(wordChild(sdtParas[0], 'pPr'), 'rPr');

              if (firstPRPr) {
                for (const mark of xmlChildElements(firstPRPr)) {
                  if (
                    isWordElement(mark, 'ins') ||
                    isWordElement(mark, 'moveTo')
                  ) {
                    const revId = registerRevision(
                      mark,
                      mark.local === 'ins' ? 'ins' : 'moveTo'
                    );

                    if (revId && !seenKeys.has(`insert:${revId}`)) {
                      seenKeys.add(`insert:${revId}`);
                      inferred.push({ id: revId, mode: 'insert' });
                    }
                  } else if (
                    isWordElement(mark, 'del') ||
                    isWordElement(mark, 'moveFrom')
                  ) {
                    const revId = registerRevision(
                      mark,
                      mark.local === 'del' ? 'del' : 'moveFrom'
                    );

                    if (revId && !seenKeys.has(`delete:${revId}`)) {
                      seenKeys.add(`delete:${revId}`);
                      inferred.push({ id: revId, mode: 'delete' });
                    }
                  }
                }
              }
            }
            if (inferred.length > 0) {
              tocRevisions = inferred;
            }
          }

          rawBlocks.push({
            ...(bindings ? { bindingIds: bindings } : {}),
            ...(plateTocTag.captionCategory !== undefined
              ? { captionCategory: plateTocTag.captionCategory }
              : {}),
            children: fallbackBlocks,
            kind: 'toc',
            revisions: tocRevisions,
          });
          continue;
        }
        if (sdtContent) {
          const innerBlocks = readBlockContainer(sdtContent, suppressTocFields);

          if (
            !suppressTocFields &&
            (isWordTocGallerySdt(child) || plateTocTag !== null) &&
            innerBlocks.some((b) => b.kind === 'toc')
          ) {
            recordConsumedElement(child);
          }
          rawBlocks.push(...innerBlocks);
        }
        continue;
      }

      // Unwrap w:customXml and w:smartTag at block level while keeping visible content.
      if (
        isWordElement(child, 'customXml') ||
        isWordElement(child, 'smartTag')
      ) {
        rawBlocks.push(...readBlockContainer(child, suppressTocFields));
        continue;
      }

      if (handleMoveRangeElement(child)) {
        continue;
      }

      if (isWordElement(child, 'ins') || isWordElement(child, 'moveTo')) {
        const revId = registerRevision(
          child,
          child.local === 'ins' ? 'ins' : 'moveTo'
        );

        if (revId) activeRevisions.push({ id: revId, mode: 'insert' });
        rawBlocks.push(...readBlockContainer(child, suppressTocFields));
        if (revId) activeRevisions.pop();
        continue;
      }

      if (isWordElement(child, 'del') || isWordElement(child, 'moveFrom')) {
        const revId = registerRevision(
          child,
          child.local === 'del' ? 'del' : 'moveFrom'
        );

        if (revId) activeRevisions.push({ id: revId, mode: 'delete' });
        rawBlocks.push(...readBlockContainer(child, suppressTocFields));
        if (revId) activeRevisions.pop();
        continue;
      }

      if (isWordElement(child, 'sectPr')) {
        if (wordChild(child, 'sectPrChange')) {
          diagnostics.push(
            docxUnsupportedContent({
              action: 'dropped',
              feature: 'tracked-revision',
              impact: 'lossy',
              message:
                'Unsupported Word tracked revision "sectPrChange" was omitted.',
              part,
            })
          );
        }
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

    flushPendingSpan(siblings.length);

    // Merge adjacent blockquote blocks that share revision state and are not listed.
    const merged: WordBlockNode[] = [];
    const rawToMerged: number[] = [];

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
      rawToMerged.push(merged.length - 1);
    }

    if (isRootContainer) {
      const mappedSpans: DocxRawBodySpan[] = [];
      let blockCursor = 0;

      for (const span of rawSpans) {
        let blockStart: number;
        let blockEnd: number;

        if (span.blockStart < span.blockEnd) {
          blockStart = rawToMerged[span.blockStart];
          blockEnd = rawToMerged[span.blockEnd - 1] + 1;
          blockCursor = blockEnd;
        } else {
          blockStart = blockCursor;
          blockEnd = blockCursor;
        }
        const prev = mappedSpans.at(-1);

        if (
          prev &&
          span.blockStart < span.blockEnd &&
          prev.blockStart < prev.blockEnd &&
          blockStart < prev.blockEnd
        ) {
          mappedSpans[mappedSpans.length - 1] = Object.freeze({
            blockEnd: Math.max(prev.blockEnd, blockEnd),
            blockStart: Math.min(prev.blockStart, blockStart),
            xmlEnd: span.xmlEnd,
            xmlStart: prev.xmlStart,
          });
        } else {
          mappedSpans.push(
            Object.freeze({
              blockEnd,
              blockStart,
              xmlEnd: span.xmlEnd,
              xmlStart: span.xmlStart,
            })
          );
        }
      }
      const contentSiblings = hasTrailingSectPr
        ? siblings.slice(0, -1)
        : siblings;

      rootBodySpans = coalescePairedBodySpans(contentSiblings, mappedSpans);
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
        message: 'One or more DOCX embedded images could not be imported.',
        part,
      })
    );
  }
  if (sawUnsupportedDrawing) {
    diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'drawing',
        impact: 'lossy',
        message: 'DOCX contains a drawing, chart, or shape that was omitted.',
        part,
      })
    );
  }
  if (sawLinkedImage) {
    diagnostics.push(
      docxUnsupportedContent({
        action: 'unwrapped',
        feature: 'link',
        impact: 'lossy',
        message: 'A hyperlink wrapping an imported DOCX image was dropped.',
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
  if (sawUnresolvedEndnote) {
    diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'endnote',
        impact: 'lossy',
        message:
          'DOCX contains an unresolved endnote reference that was omitted.',
        part,
      })
    );
  }
  if (sawUnresolvedFootnote) {
    diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'footnote',
        impact: 'lossy',
        message:
          'DOCX contains an unresolved footnote reference that was omitted.',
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
    bodySpans: rootBodySpans,
    consumedInventoryStarts,
    diagnostics,
    droppedProperties,
    referencedComments,
    referencedFootnotes,
    revisions: Object.freeze([...revisionsById.values()]),
  });
};
