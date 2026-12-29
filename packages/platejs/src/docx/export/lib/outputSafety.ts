import { throwIfDocxAborted } from '../../internal/abort';
import { docxUnsupportedContent } from '../../internal/diagnostics';
import {
  type BoundedDocxPackage,
  DEFAULT_DOCX_IMPORT_LIMITS,
  DocxPackageError,
  readBoundedDocxPackage,
  resolveDocxImportLimits,
} from '../../internal/docxPackage';
import {
  decideUrl,
  isCanonicalBlobUri,
  isScriptCapableUrl,
  isScriptUrl,
} from '../../internal/listAndTableHelpers.internal';
import {
  contentTypeFor,
  decodeXml,
  DocxParts,
  readContentTypes,
} from '../../internal/packageParts';
import {
  describeDocxSourceViolation,
  detectRasterType,
  findDocxSourceViolations,
  isDocxHyperlinkTarget,
} from '../../internal/sourceEligibility';
import {
  collectHiddenStyleInfo,
  elementHasHiddenText,
} from '../../internal/sourceEnvelope';
import type { DocxDiagnostic, DocxErrorDiagnostic } from '../../internal/types';
import * as X from '../../internal/xmlTree';
import { fetchSafeRemoteDocxImage } from './remoteImageFetch.internal';
import { isHiddenWordProperty } from './sourceXmlHelpers.internal';

const WORD_RASTER_EXTENSIONS = new Map<string, string>([
  ['image/bmp', 'bmp'],
  ['image/gif', 'gif'],
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
]);

export const OUTPUT_LIMITS = resolveDocxImportLimits(
  Object.fromEntries(
    Object.keys(DEFAULT_DOCX_IMPORT_LIMITS).map((k) => [
      k,
      Number.MAX_SAFE_INTEGER,
    ])
  )
);

const decodeBase64Bytes = (base64: string): Uint8Array | null => {
  try {
    const bin = atob(
      base64.includes('%') ? decodeURIComponent(base64) : base64
    );
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
};

const getImageDimensions = (
  b: Uint8Array
): Readonly<{ height: number; width: number }> => {
  const u32 = (o: number) =>
    ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  if (
    b.length >= 24 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47
  ) {
    const w = u32(16);
    const h = u32(20);
    if (w > 0 && h > 0) return { height: h, width: w };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    for (let off = 2; off + 8 < b.length;) {
      if (b[off] !== 0xff) {
        off += 1;
        continue;
      }
      const m = b[off + 1];
      if (m === 0xff) {
        off += 1;
        continue;
      }
      if (m === 0 || m === 1 || (m >= 0xd0 && m <= 0xd9)) {
        off += 2;
        continue;
      }
      if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
        const h = (b[off + 5] << 8) | b[off + 6];
        const w = (b[off + 7] << 8) | b[off + 8];
        if (w > 0 && h > 0) return { height: h, width: w };
        break;
      }
      const len = (b[off + 2] << 8) | b[off + 3];
      if (len < 2) break;
      off += 2 + len;
    }
    return { height: 100, width: 100 };
  }
  if (
    b.length >= 10 &&
    b[0] === 0x47 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x38
  ) {
    const w = b[6] | (b[7] << 8);
    const h = b[8] | (b[9] << 8);
    if (w > 0 && h > 0) return { height: h, width: w };
  }
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) {
    const w = b[18] | (b[19] << 8) | (b[20] << 16) | (b[21] << 24);
    const h = Math.abs(b[22] | (b[23] << 8) | (b[24] << 16) | (b[25] << 24));
    if (w > 0 && h > 0) return { height: h, width: w };
  }
  return { height: 100, width: 100 };
};

export type ResolvedDocxImage = Readonly<{
  bytes: Uint8Array;
  extension: string;
  height: number;
  mimeType: string;
  width: number;
}>;
export type DocxImageResolution =
  | Readonly<{ image: ResolvedDocxImage; ok: true }>
  | Readonly<{ ok: false; reason: string; unsafeScript: boolean }>;
/** Reader for resolving stored media URIs during DOCX export. */
export type DocxBlobSource = Readonly<{
  read(
    uri: string,
    options?: Readonly<{ signal?: AbortSignal }>
  ): Promise<Uint8Array | null>;
}>;

const imageFail = (
  reason: string,
  unsafeScript = false
): DocxImageResolution => ({ ok: false, reason, unsafeScript });

export const resolveDocxImage = async (
  source: string,
  {
    allowRemoteImages = false,
    blobs,
    signal,
  }: Readonly<{
    allowRemoteImages?: boolean;
    blobs?: DocxBlobSource;
    signal?: AbortSignal;
  }>
): Promise<DocxImageResolution> => {
  throwIfDocxAborted(signal);
  const decision = decideUrl('image', source);
  if (!decision.ok) {
    return imageFail(
      decision.reason === 'empty'
        ? 'it has no source'
        : 'its source is unsafe or malformed',
      isScriptUrl(source)
    );
  }
  let bytes: Uint8Array | null = null;
  if (/^data:/iu.test(decision.url)) {
    const comma = decision.url.indexOf(',');
    if (comma !== -1 && /;base64$/iu.test(decision.url.slice(0, comma))) {
      bytes = decodeBase64Bytes(decision.url.slice(comma + 1));
    }
  } else if (/^https?:/iu.test(decision.url)) {
    if (!allowRemoteImages) {
      return imageFail('remote images are fetched only with allowRemoteImages');
    }
    bytes = await fetchSafeRemoteDocxImage(decision.url, signal);
    throwIfDocxAborted(signal);
    if (!bytes) return imageFail('its remote source could not be fetched');
  } else if (isCanonicalBlobUri(decision.url) && blobs) {
    try {
      bytes = await blobs.read(decision.url, { signal });
      throwIfDocxAborted(signal);
      if (!bytes) {
        return imageFail(
          'its blob source could not be found in the blob store'
        );
      }
    } catch {
      if (signal?.aborted) throwIfDocxAborted(signal);
      return imageFail('its blob source could not be read from the blob store');
    }
  } else return imageFail('a relative or blob source has no file to embed');

  if (!bytes?.length) return imageFail('Word cannot display its format');
  const mimeType = detectRasterType(bytes);
  const extension = mimeType ? WORD_RASTER_EXTENSIONS.get(mimeType) : undefined;
  if (!mimeType || !extension) {
    return imageFail('Word cannot display its format');
  }
  const { height, width } = getImageDimensions(bytes);
  return { image: { bytes, extension, height, mimeType, width }, ok: true };
};

export type DocxLinkResolution =
  | Readonly<{ kind: 'bookmark'; target: string }>
  | Readonly<{ kind: 'external'; target: string }>
  | Readonly<{ diagnostic: DocxDiagnostic | null; kind: 'unwrapped' }>;

export const resolveDocxLinkUrl = (url: string): DocxLinkResolution => {
  const href = url.replace(/^ +| +$/gu, '');
  if (href.length > 1 && href.startsWith('#')) {
    return { kind: 'bookmark', target: href.slice(1) };
  }
  if (isDocxHyperlinkTarget(href)) return { kind: 'external', target: href };
  return {
    diagnostic:
      href !== '' && href !== '#'
        ? docxUnsupportedContent({
            action: 'unwrapped',
            feature: 'link',
            impact: isScriptCapableUrl(href) ? 'lossless' : 'lossy',
            message: decideUrl('navigation', href).ok
              ? 'A relative link has no document base in DOCX, so its text was kept without the destination.'
              : 'An unsafe link destination was removed and its text was kept.',
          })
        : null,
    kind: 'unwrapped',
  };
};

const NON_REVIEW_DISALLOWED = new Set(
  'del delInstrText delText ins moveFrom moveFromRangeEnd moveFromRangeStart moveTo moveToRangeEnd moveToRangeStart'.split(
    ' '
  )
);
const STORY_CT_RE =
  /wordprocessingml\.(?:document\.main|header|footer|endnotes|footnotes|comments)\+xml$/i;
const STORY_ROOTS = new Set(
  'comments document endnotes footnotes ftr hdr'.split(' ')
);

const findNonReviewDisclosureLeak = (
  pkg: BoundedDocxPackage
): Readonly<{ detail: string; part: string }> | null => {
  const parts = pkg.entries instanceof DocxParts ? pkg.entries : undefined;
  const ctBytes = pkg.entries.get('[Content_Types].xml');
  const contentTypes = ctBytes
    ? readContentTypes(ctBytes, parts?.cachedXml(ctBytes))
    : null;
  const hiddenStyles = collectHiddenStyleInfo(pkg);
  for (const [part, bytes] of pkg.entries) {
    const ct = contentTypes ? contentTypeFor(contentTypes, part) : undefined;
    const isStory =
      part === pkg.mainDocumentPart ||
      (ct !== undefined && STORY_CT_RE.test(ct));
    const lower = part.toLowerCase();
    if (
      !isStory &&
      (!lower.endsWith('.xml') ||
        part === '[Content_Types].xml' ||
        lower.endsWith('.rels'))
    ) {
      continue;
    }
    let doc = parts?.cachedXml(bytes);
    if (!doc) {
      try {
        doc = X.parseXmlTree(decodeXml(bytes));
      } catch {
        if (isStory) {
          return { detail: 'a story XML part could not be parsed', part };
        }
        continue;
      }
    }
    if (
      !isStory &&
      !(
        X.isWordElement(doc.root, doc.root.local) &&
        STORY_ROOTS.has(doc.root.local)
      )
    ) {
      continue;
    }
    for (const el of X.xmlElements(doc)) {
      if (!X.isWordElement(el, el.local)) continue;
      if (NON_REVIEW_DISALLOWED.has(el.local) || el.local.endsWith('Change')) {
        return {
          detail: `it contains tracked revision markup <w:${el.local}> in a non-review export`,
          part,
        };
      }
      if (
        isHiddenWordProperty(el.local) &&
        !X.isToggleDisabled(X.wordAttr(el, 'val'))
      ) {
        return {
          detail: `it contains hidden text markup <w:${el.local}> in a non-review export`,
          part,
        };
      }
    }
    if (elementHasHiddenText(doc.root, hiddenStyles)) {
      return {
        detail:
          'it contains style-hidden text (w:vanish or w:webHidden via styles.xml) in a non-review export',
        part,
      };
    }
  }
  return null;
};

const withheld = (detail: string, part?: string): DocxErrorDiagnostic =>
  Object.freeze({
    code: 'invalid-package' as const,
    message: `The generated DOCX was withheld because ${detail}.`,
    part,
    severity: 'error' as const,
  });

export const checkDocxOutput = async (
  blob: Blob,
  signal?: AbortSignal,
  options?: Readonly<{ projection?: 'accepted' | 'proposed' | 'review' }>
): Promise<DocxErrorDiagnostic | null> => {
  let pkg: BoundedDocxPackage;
  let violations: ReturnType<typeof findDocxSourceViolations>;
  try {
    pkg = await readBoundedDocxPackage(blob, OUTPUT_LIMITS, signal);
    violations = findDocxSourceViolations(pkg);
  } catch (error) {
    if (error instanceof DocxPackageError) return error.diagnostic;
    throw error;
  }
  const [violation] = violations;
  if (violation) {
    return withheld(describeDocxSourceViolation(violation), violation.part);
  }
  if (
    options?.projection === 'accepted' ||
    options?.projection === 'proposed'
  ) {
    const leak = findNonReviewDisclosureLeak(pkg);
    if (leak) return withheld(leak.detail, leak.part);
  }
  return null;
};
