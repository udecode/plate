import {
  getHtmlComments,
  traverseHtmlElements,
} from '../../html/html-dom.internal';
import { decideInterchangeUrl, isScriptCapableUrl } from '../../interchange';
import { hasAsciiControl } from '../../interchange/url-policy';
import { bytesToBase64 } from '../internal/units';

type RtfImage = {
  hex: string;
  mimeType: string;
  spid: string;
};

const V_SHAPE_ID = /\bid="([^"]+)"/i;
const WEB_URL_PATTERN = /^https?:\/\/[^\s/]/i;
const V_SHAPE_OPEN_TAG = /<v:shape\b[^>]*>/gi;
const V_SHAPE_SPID = /\bo:spid="([^"]+)"/i;
const MAX_RTF_INPUT_CHARS = 48 * 1024 * 1024;
const MAX_RTF_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_RTF_IMAGE_BYTES = 20 * 1024 * 1024;

const getRtfImageHex = (imageData: string): string | null => {
  const [, bliptagData = ''] = imageData.split('bliptag');
  const bracketSplit = bliptagData.split('}');

  if (bracketSplit.length < 2) return null;

  const [beforeBracket, afterBracket] = bracketSplit;

  if (bracketSplit.length > 2 && beforeBracket.includes('blipuid')) {
    return afterBracket.replaceAll(/\s+/g, '');
  }

  const whitespaceMatch = /\s/.exec(beforeBracket);

  if (!whitespaceMatch) return null;

  return beforeBracket.slice(whitespaceMatch.index + 1).replaceAll(/\s+/g, '');
};

const getRtfImagesByType = (
  rtf: string,
  spidPrefix: string,
  type: string
): RtfImage[] => {
  const escapedType = type.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const [, ...images] = rtf.split(new RegExp(`${escapedType}(?![a-zA-Z])`));

  return images.reduce<RtfImage[]>((rtfImages, image) => {
    const [, imageData = ''] = image.split('shplid');
    const indexes = ['\\', '{', '\r', '\n', ' ']
      .map((character) => imageData.indexOf(character))
      .filter((index) => index !== -1);
    const idLength = Math.min(imageData.length, ...indexes);
    const id = imageData.slice(0, Math.max(0, idLength));
    const spid = id ? `${spidPrefix}${id}` : null;
    const [bliptagMeta] = imageData.split('bliptag');
    const mimeType = bliptagMeta.includes('pngblip')
      ? 'image/png'
      : bliptagMeta.includes('jpegblip')
        ? 'image/jpeg'
        : null;
    const hex = getRtfImageHex(imageData);

    if (spid && mimeType && hex) rtfImages.push({ hex, mimeType, spid });

    return rtfImages;
  }, []);
};

const getRtfImagesMap = (rtf: string): Map<string, RtfImage> => {
  const images = new Map<string, RtfImage>();
  if (rtf.length > MAX_RTF_INPUT_CHARS) return images;

  for (const image of getRtfImagesByType(rtf, 'i', String.raw`\shppict`)) {
    images.set(image.spid, image);
  }
  for (const image of getRtfImagesByType(rtf, 's', String.raw`\shp`)) {
    images.set(image.spid, image);
  }

  return images;
};

const getVShapes = (document: Document): Map<string, string> => {
  const shapes = new Map<string, string>();

  for (const comment of getHtmlComments(document)) {
    for (const shapeTag of comment.match(V_SHAPE_OPEN_TAG) ?? []) {
      const id = V_SHAPE_ID.exec(shapeTag)?.[1];
      const spid = V_SHAPE_SPID.exec(shapeTag)?.[1];

      if (id && spid) shapes.set(id, spid);
    }
  }

  return shapes;
};

const getVShapeSpid = (
  getCachedVShapes: () => Map<string, string>,
  element: Element
): string | null => {
  const normalize = (spid: string) => spid.split('_')[2] ?? null;

  if (element.tagName === 'IMG') {
    const vShapeId = element.getAttribute('v:shapes');

    if (!vShapeId) return null;

    const vShapeSpid = getCachedVShapes().get(vShapeId);

    if (vShapeSpid) return normalize(vShapeSpid);
    if (
      element.parentElement?.parentElement?.innerHTML.includes('msEquation')
    ) {
      return null;
    }

    return normalize(vShapeId);
  }
  if (!element.parentElement) return null;

  const spid = element.parentElement.getAttribute('o:spid');

  return spid ? normalize(spid) : null;
};

const hexNibble = (code: number): number => {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;

  return -1;
};

const decodeHexPairsToBytes = (compactHex: string): Uint8Array => {
  const bytes = new Uint8Array(Math.floor(compactHex.length / 2));
  let out = 0;

  for (let i = 0; i + 1 < compactHex.length;) {
    const hi = hexNibble(compactHex.charCodeAt(i));

    if (hi === -1) {
      i += 1;
      continue;
    }
    const lo = hexNibble(compactHex.charCodeAt(i + 1));

    if (lo === -1) {
      i += 2;
      continue;
    }
    bytes[out] = (hi << 4) | lo;
    out += 1;
    i += 2;
  }

  return out === bytes.length ? bytes : bytes.subarray(0, out);
};

export const cleanWordHtmlImageElements = (
  document: Document,
  rtf: string,
  rootNode: Node,
  onOversizedImage?: () => void
): void => {
  const rtfImagesMap = rtf ? getRtfImagesMap(rtf) : new Map<string, RtfImage>();
  let cachedVShapes: Map<string, string> | undefined;
  const getCachedVShapes = () => {
    cachedVShapes ??= getVShapes(document);

    return cachedVShapes;
  };
  let totalRtfBytes = 0;

  traverseHtmlElements(rootNode, (element) => {
    if (!['IMG', 'V:IMAGEDATA'].includes(element.tagName)) return true;

    const replaceShapeWithImage = (src: string) => {
      const shape = element.parentElement;

      if (!shape) return;
      const imageElement = document.createElement('img');
      const alt = shape.getAttribute('alt') || element.getAttribute('o:title');

      imageElement.setAttribute('src', src);
      if (alt) imageElement.setAttribute('alt', alt);
      shape.replaceWith(imageElement);
    };

    const removeOversizedTarget = () => {
      const target =
        element.tagName === 'IMG' ? element : element.parentElement;

      if (!target) return;
      const alt =
        (element.tagName === 'IMG'
          ? element.getAttribute('alt')
          : target.getAttribute('alt') || element.getAttribute('o:title')) ??
        '';

      if (alt.trim()) {
        target.replaceWith(document.createTextNode(alt));
      } else {
        target.remove();
      }
    };

    if (element.tagName === 'IMG') {
      const src = element.getAttribute('src');

      if (!rtf || !src?.startsWith('file://')) return true;
    }

    const vShapeSpid = getVShapeSpid(getCachedVShapes, element);
    const rtfImage = vShapeSpid ? rtfImagesMap.get(vShapeSpid) : undefined;

    if (!rtfImage) {
      const alt = element.getAttribute('alt');

      if (element.tagName !== 'IMG') {
        const fallbackSrc = element.getAttribute('src') ?? '';
        replaceShapeWithImage(
          isScriptCapableUrl(fallbackSrc) ? '' : fallbackSrc
        );
      } else if (
        alt &&
        WEB_URL_PATTERN.test(alt) &&
        decideInterchangeUrl('image', alt).ok
      ) {
        element.setAttribute('src', alt);
      }

      return true;
    }

    // Check decoded byte size from raw hex length before allocating byte buffers.
    const compactHex = rtfImage.hex.replaceAll(/\s+/g, '');
    const decodedBytes = Math.floor(compactHex.length / 2);

    if (
      decodedBytes > MAX_RTF_IMAGE_BYTES ||
      totalRtfBytes + decodedBytes > MAX_TOTAL_RTF_IMAGE_BYTES
    ) {
      onOversizedImage?.();
      removeOversizedTarget();

      return true;
    }

    const bytes = decodeHexPairsToBytes(compactHex);

    totalRtfBytes += bytes.byteLength;

    const dataUri = `data:${rtfImage.mimeType};base64,${bytesToBase64(bytes)}`;

    if (element.tagName === 'IMG') {
      element.setAttribute('src', dataUri);
    } else {
      replaceShapeWithImage(dataUri);
    }

    return true;
  });
};

const isAllowedUploadBlobUrl = (rawSrc: string): boolean => {
  const trimmed = rawSrc.trim();
  if (!/^blob:/i.test(trimmed)) return false;
  if (hasAsciiControl(trimmed) || /\s/.test(trimmed)) return false;

  const pageOrigin =
    typeof globalThis.location?.origin === 'string'
      ? globalThis.location.origin
      : undefined;
  if (pageOrigin && /^https?:\/\//i.test(pageOrigin)) {
    return decideInterchangeUrl('image', trimmed, { origin: pageOrigin }).ok;
  }

  const inner = trimmed.slice('blob:'.length);
  try {
    const parsed = new URL(inner);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.host.length > 0
    );
  } catch {
    return false;
  }
};

export const stashUploadBlobImages = (
  body: HTMLElement,
  allowUploadBlobs: boolean
): Readonly<{
  blobMap: Map<string, string>;
  rejectedBlobCount: number;
}> => {
  const blobMap = new Map<string, string>();
  let rejectedBlobCount = 0;

  traverseHtmlElements(body, (element) => {
    if (element.tagName !== 'IMG') return true;
    const rawSrc = element.getAttribute('src');
    if (!rawSrc || !/^blob:/i.test(rawSrc.trim())) return true;
    if (!allowUploadBlobs || !isAllowedUploadBlobUrl(rawSrc)) {
      element.removeAttribute('src');
      rejectedBlobCount += 1;
      return true;
    }

    const token = `https://editor-blob-image.invalid/${blobMap.size}`;
    blobMap.set(token, rawSrc.trim());
    element.setAttribute('src', token);
    return true;
  });

  return { blobMap, rejectedBlobCount };
};
