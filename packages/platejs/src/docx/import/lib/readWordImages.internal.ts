import {
  contentTypeFor,
  type DocxContentTypeIndex,
} from '../../internal/packageParts';
import { detectRasterType } from '../../internal/sourceEligibility';
import type { DocxImportLimits } from '../../internal/types';
import { bytesToBase64, emuToPx } from '../../internal/units';
import {
  RELATIONSHIPS_NAMESPACE,
  STRICT_RELATIONSHIPS_NAMESPACE,
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  type XmlElement,
} from '../../internal/xmlTree';
import type { PartImageRelationship } from './opcRelationships';
import {
  DRAWING_NS_SET,
  OFFICE_VML_NS,
  PIC_NS_SET,
  relIdAttr,
  VML_NS,
  WP_NS_SET,
} from './readWordHelpers';
import type {
  ActiveWordRevision,
  CollectedWordRevision,
  DocxImportImageBudget,
  WordInlineNode,
} from './readWordTypes';

export interface ReadWordImageContext {
  activeRevisions: ActiveWordRevision[];
  readonly allowImages: boolean;
  readonly container: XmlElement;
  readonly contentTypes: DocxContentTypeIndex | undefined;
  readonly entries: ReadonlyMap<string, Uint8Array> | undefined;
  readonly imageBudget: DocxImportImageBudget;
  readonly images: ReadonlyMap<string, PartImageRelationship> | undefined;
  inFormatChangeDeletePass: number;
  readonly limits: DocxImportLimits;
  revisionsById: Map<string, CollectedWordRevision>;
  sawImage: boolean;
  sawLinkedImage: boolean;
  sawUnsupportedDrawing: boolean;
}

const resolveEmbeddedImage = (
  ctx: ReadWordImageContext,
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
  const imageRevisions = ctx.activeRevisions.filter((rev) => {
    const kind = ctx.revisionsById.get(rev.id)?.kind;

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

export const readDrawingImage = (
  ctx: ReadWordImageContext,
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
      ctx.sawImage = true;
    } else if (reportUnsupported) {
      ctx.sawUnsupportedDrawing = true;
    }

    return null;
  }
  const picDescendants = xmlElements(picEl);
  const blip = picDescendants.find(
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
  const extent = descendants.find(
    (el) => WP_NS_SET.has(el.uri) && el.local === 'extent'
  );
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

  return resolveEmbeddedImage(
    ctx,
    embedId,
    alt,
    emuToPx(xmlGetAttribute(extent, 'cx')),
    emuToPx(xmlGetAttribute(extent, 'cy')),
    inHyperlink
  );
};

export const readVmlImage = (
  ctx: ReadWordImageContext,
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
      ctx.container.local === 'hdr'
        ? descendants.filter((el) => el.uri === VML_NS && el.local === 'shape')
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
      ctx.sawUnsupportedDrawing = true;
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

  return resolveEmbeddedImage(
    ctx,
    relId,
    alt,
    undefined,
    undefined,
    inHyperlink
  );
};
