import {
  decideUrl,
  isBlobUri,
  isScriptCapableUrl,
  isScriptUrl,
} from '../../../internal/utils/urlPolicy';
import { throwIfDocxAborted } from '../../internal/abort';
import { docxUnsupportedContent } from '../../internal/diagnostics';
import {
  DEFAULT_DOCX_IMPORT_LIMITS,
  DocxPackageError,
  readBoundedDocxPackage,
  resolveDocxImportLimits,
  type BoundedDocxPackage,
} from '../../internal/docxPackage';
import {
  contentTypeFor,
  decodeXml,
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
import {
  isWordElement,
  parseXmlTree,
  wordAttr,
  xmlElements,
} from '../../internal/xmlTree';

// Raster types Word displays; the writer declares a content type for each.
const WORD_RASTER_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ['image/bmp', 'bmp'],
  ['image/gif', 'gif'],
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
]);

// Written output is ours, so import limits do not bound it.
export const OUTPUT_LIMITS = resolveDocxImportLimits(
  Object.fromEntries(
    Object.keys(DEFAULT_DOCX_IMPORT_LIMITS).map((limit) => [
      limit,
      Number.MAX_SAFE_INTEGER,
    ])
  )
);

const decodeBase64Bytes = (base64: string): Uint8Array | null => {
  try {
    const normalized = base64.includes('%')
      ? decodeURIComponent(base64)
      : base64;
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    return bytes;
  } catch {
    return null;
  }
};

export const getImageDimensions = (
  bytes: Uint8Array
): Readonly<{ height: number; width: number }> => {
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width =
      ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>>
      0;
    const height =
      ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>>
      0;

    if (width > 0 && height > 0) return { height, width };
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    let offset = 2;

    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];

      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      if (
        marker === 0x00 ||
        marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd9)
      ) {
        offset += 2;
        continue;
      }
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8];

        if (width > 0 && height > 0) return { height, width };
        break;
      }
      const segmentLength = (bytes[offset + 2] << 8) | bytes[offset + 3];

      if (segmentLength < 2) break;
      offset += 2 + segmentLength;
    }

    return { height: 100, width: 100 };
  }
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);

    if (width > 0 && height > 0) return { height, width };
  }
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width =
      bytes[18] | (bytes[19] << 8) | (bytes[20] << 16) | (bytes[21] << 24);
    const height = Math.abs(
      bytes[22] | (bytes[23] << 8) | (bytes[24] << 16) | (bytes[25] << 24)
    );

    if (width > 0 && height > 0) return { height, width };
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

/**
 * Resolve an image URL or data URL into embedded Word raster bytes, enforcing
 * URL safety and `allowRemoteImages`.
 */
/** Structural content-addressed blob reader satisfied by `BlobStore` (`platejs/workspace/blobs`). */
export type DocxBlobSource = Readonly<{
  read(
    uri: string,
    options?: Readonly<{ signal?: AbortSignal }>
  ): Promise<Uint8Array | null>;
}>;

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
    return {
      ok: false,
      reason:
        decision.reason === 'empty'
          ? 'it has no source'
          : 'its source is unsafe or malformed',
      unsafeScript: isScriptUrl(source),
    };
  }

  let bytes: Uint8Array | null = null;

  if (/^data:/iu.test(decision.url)) {
    const comma = decision.url.indexOf(',');

    if (comma !== -1 && /;base64$/iu.test(decision.url.slice(0, comma))) {
      bytes = decodeBase64Bytes(decision.url.slice(comma + 1));
    }
  } else if (/^https?:/iu.test(decision.url)) {
    if (!allowRemoteImages) {
      return {
        ok: false,
        reason: 'remote images are fetched only with allowRemoteImages',
        unsafeScript: false,
      };
    }
    try {
      const response = await fetch(decision.url, { signal });

      throwIfDocxAborted(signal);
      if (!response.ok) {
        return {
          ok: false,
          reason: 'its remote source could not be fetched',
          unsafeScript: false,
        };
      }
      bytes = new Uint8Array(await response.arrayBuffer());
      throwIfDocxAborted(signal);
    } catch {
      if (signal?.aborted) throwIfDocxAborted(signal);

      return {
        ok: false,
        reason: 'its remote source could not be fetched',
        unsafeScript: false,
      };
    }
  } else if (isBlobUri(decision.url) && blobs) {
    try {
      bytes = await blobs.read(decision.url, { signal });
      throwIfDocxAborted(signal);
      if (!bytes) {
        return {
          ok: false,
          reason: 'its blob source could not be found in the blob store',
          unsafeScript: false,
        };
      }
    } catch {
      if (signal?.aborted) throwIfDocxAborted(signal);

      return {
        ok: false,
        reason: 'its blob source could not be read from the blob store',
        unsafeScript: false,
      };
    }
  } else {
    return {
      ok: false,
      reason: 'a relative or blob source has no file to embed',
      unsafeScript: false,
    };
  }

  if (!bytes || bytes.length === 0) {
    return {
      ok: false,
      reason: 'Word cannot display its format',
      unsafeScript: false,
    };
  }

  const mimeType = detectRasterType(bytes);
  const extension = mimeType ? WORD_RASTER_EXTENSIONS.get(mimeType) : undefined;

  if (!mimeType || !extension) {
    return {
      ok: false,
      reason: 'Word cannot display its format',
      unsafeScript: false,
    };
  }

  const { height, width } = getImageDimensions(bytes);

  return {
    image: { bytes, extension, height, mimeType, width },
    ok: true,
  };
};

export type DocxLinkResolution =
  | Readonly<{ kind: 'bookmark'; target: string }>
  | Readonly<{ kind: 'external'; target: string }>
  | Readonly<{ diagnostic: DocxDiagnostic | null; kind: 'unwrapped' }>;

/**
 * Validate a hyperlink destination for Word export. Bookmark anchors (`#id`)
 * and absolute safe URLs are preserved; relative or unsafe URLs unwrap to plain
 * text with an `unsupported-content` warning (`feature: 'link'`).
 */
export const resolveDocxLinkUrl = (url: string): DocxLinkResolution => {
  const href = url.replace(/^ +| +$/gu, '');

  if (href.length > 1 && href.startsWith('#')) {
    return { kind: 'bookmark', target: href.slice(1) };
  }
  if (isDocxHyperlinkTarget(href)) {
    return { kind: 'external', target: href };
  }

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

const NON_REVIEW_DISALLOWED_ELEMENTS = new Set([
  'del',
  'delInstrText',
  'delText',
  'ins',
  'moveFrom',
  'moveFromRangeEnd',
  'moveFromRangeStart',
  'moveTo',
  'moveToRangeEnd',
  'moveToRangeStart',
]);

const STORY_CONTENT_TYPE_PATTERN =
  /wordprocessingml\.(?:document\.main|header|footer|endnotes|footnotes|comments)\+xml$/i;
const STORY_ROOT_LOCALS = new Set([
  'comments',
  'document',
  'endnotes',
  'footnotes',
  'ftr',
  'hdr',
]);

const isToggleDisabled = (value: string | undefined): boolean =>
  value === '0' ||
  value?.toLowerCase() === 'false' ||
  value?.toLowerCase() === 'off';

const findNonReviewDisclosureLeak = (
  pkg: BoundedDocxPackage
): Readonly<{ detail: string; part: string }> | null => {
  const ctBytes = pkg.entries.get('[Content_Types].xml');
  const contentTypes = ctBytes ? readContentTypes(ctBytes) : null;
  const hiddenStyles = collectHiddenStyleInfo(pkg);

  for (const [part, bytes] of pkg.entries) {
    const ct = contentTypes ? contentTypeFor(contentTypes, part) : undefined;
    const isDeclaredStory =
      part === pkg.mainDocumentPart ||
      (ct !== undefined && STORY_CONTENT_TYPE_PATTERN.test(ct));

    if (!isDeclaredStory && !part.toLowerCase().endsWith('.xml')) {
      continue;
    }
    if (
      !isDeclaredStory &&
      (part === '[Content_Types].xml' || part.toLowerCase().endsWith('.rels'))
    ) {
      continue;
    }

    let doc: ReturnType<typeof parseXmlTree>;

    try {
      doc = parseXmlTree(decodeXml(bytes));
    } catch {
      if (isDeclaredStory) {
        return { detail: 'a story XML part could not be parsed', part };
      }
      continue;
    }

    const isStoryRoot =
      isDeclaredStory ||
      (isWordElement(doc.root, doc.root.local) &&
        STORY_ROOT_LOCALS.has(doc.root.local));

    if (!isStoryRoot) continue;

    for (const el of xmlElements(doc)) {
      if (!isWordElement(el, el.local)) continue;
      if (
        NON_REVIEW_DISALLOWED_ELEMENTS.has(el.local) ||
        el.local.endsWith('Change')
      ) {
        return {
          detail: `it contains tracked revision markup <w:${el.local}> in a non-review export`,
          part,
        };
      }
      if (
        (el.local === 'vanish' || el.local === 'webHidden') &&
        !isToggleDisabled(wordAttr(el, 'val'))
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

/**
 * Check written output against the same passive vocabulary that admits a
 * retained source, and enforce non-review disclosure safety so no active,
 * revision, or hidden-text content leaves the exporter unexpectedly.
 */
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
    return Object.freeze({
      code: 'invalid-package' as const,
      message: `The generated DOCX was withheld because ${describeDocxSourceViolation(
        violation
      )}.`,
      part: violation.part,
      severity: 'error' as const,
    });
  }

  if (
    options?.projection === 'accepted' ||
    options?.projection === 'proposed'
  ) {
    const leak = findNonReviewDisclosureLeak(pkg);

    if (leak) {
      return Object.freeze({
        code: 'invalid-package' as const,
        message: `The generated DOCX was withheld because ${leak.detail}.`,
        part: leak.part,
        severity: 'error' as const,
      });
    }
  }

  return null;
};
