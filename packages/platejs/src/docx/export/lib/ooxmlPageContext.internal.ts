import type { PageSettings } from '../../../pagination';
import {
  resolveDocxSectionsFromPageSettings,
  type ResolvedDocxSection,
} from '../../internal/pageLayout';
import { pixelToTwip, pointToTwip } from '../../internal/units';
import { isValidUserBookmarkSlug } from '../../internal/wordFields';
import {
  RELATIONSHIPS_NAMESPACE,
  WORD_MAIN_NAMESPACE,
  WORD_MATH_NAMESPACE,
} from '../../internal/xmlTree';
import type { CompiledBlock, CompiledDocxDocument } from './compileAst';

export const FOOTER_FILE_NAME = 'footerGenerated';

export const NS = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  cdr: 'http://schemas.openxmlformats.org/drawingml/2006/chartDrawing',
  contentTypes: 'http://schemas.openxmlformats.org/package/2006/content-types',
  coreProperties:
    'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
  corePropertiesRelation:
    'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
  customXml: 'http://schemas.openxmlformats.org/officeDocument/2006/customXml',
  dc: 'http://purl.org/dc/elements/1.1/',
  dcmitype: 'http://purl.org/dc/dcmitype/',
  dcterms: 'http://purl.org/dc/terms/',
  fontTable: `${RELATIONSHIPS_NAMESPACE}/fontTable`,
  footers: `${RELATIONSHIPS_NAMESPACE}/footer`,
  footnotes: `${RELATIONSHIPS_NAMESPACE}/footnotes`,
  headers: `${RELATIONSHIPS_NAMESPACE}/header`,
  hyperlinks: `${RELATIONSHIPS_NAMESPACE}/hyperlink`,
  images: `${RELATIONSHIPS_NAMESPACE}/image`,
  m: WORD_MATH_NAMESPACE,
  numbering: `${RELATIONSHIPS_NAMESPACE}/numbering`,
  o: 'urn:schemas-microsoft-com:office:office',
  officeDocumentRelation: `${RELATIONSHIPS_NAMESPACE}/officeDocument`,
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  r: RELATIONSHIPS_NAMESPACE,
  relationship: 'http://schemas.openxmlformats.org/package/2006/relationships',
  settingsRelation: `${RELATIONSHIPS_NAMESPACE}/settings`,
  sl: 'http://schemas.openxmlformats.org/schemaLibrary/2006/main',
  styles: `${RELATIONSHIPS_NAMESPACE}/styles`,
  themes: `${RELATIONSHIPS_NAMESPACE}/theme`,
  v: 'urn:schemas-microsoft-com:vml',
  ve: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  vt: 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes',
  w: WORD_MAIN_NAMESPACE,
  w10: 'urn:schemas-microsoft-com:office:word',
  w14: 'http://schemas.microsoft.com/office/word/2010/wordml',
  w15: 'http://schemas.microsoft.com/office/word/2012/wordml',
  w16cex: 'http://schemas.microsoft.com/office/word/2018/wordml/cex',
  w16cid: 'http://schemas.microsoft.com/office/word/2016/wordml/cid',
  webSettingsRelation: `${RELATIONSHIPS_NAMESPACE}/webSettings`,
  wne: 'http://schemas.microsoft.com/office/word/2006/wordml',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
} as const;

export const REVIEW_ITEM_ID = '{3F8A7C52-1D6B-4E29-9C0B-5A4E7D2B9F61}';

const LANDSCAPE_WIDTH = 15_840;
const LANDSCAPE_HEIGHT = 12_240;
export const TABLE_CELL_MARGIN = 160;
export const MIN_NARROWED_WIDTH = 360;

/** Page margin dimensions in twips (twentieths of a point) or CSS unit strings. */
export type Margins = {
  bottom?: number | string;
  footer?: number | string;
  gutter?: number | string;
  header?: number | string;
  left?: number | string;
  right?: number | string;
  top?: number | string;
};

/** Page width and height in twips (twentieths of a point) or CSS unit strings. */
export type PageSize = {
  height?: number | string;
  width?: number | string;
};

export type ResolvedMargins = Readonly<{
  bottom: number;
  footer: number;
  gutter: number;
  header: number;
  left: number;
  right: number;
  top: number;
}>;

const DEFAULT_MARGINS: ResolvedMargins = {
  bottom: 1440,
  footer: 720,
  gutter: 0,
  header: 720,
  left: 1440,
  right: 1440,
  top: 1440,
};

export type RelationshipEntry = Readonly<{
  id: string;
  target: string;
  targetMode?: 'External' | 'Internal';
  type: string;
}>;

export type FontEntry = Readonly<{
  fontName: string;
  genericFontName: string;
}>;

export type OoxmlBookmarkEntry = Readonly<{
  id: number;
  name: string;
}>;

export const narrowedWidth = (width: number, less: number) =>
  Math.max(MIN_NARROWED_WIDTH, width - less);

const parseTwipUnit = (
  value: number | string | undefined,
  fallback: number,
  allowZero = false
): number => {
  const admit = (twips: number) => {
    if (!Number.isFinite(twips)) return fallback;
    const rounded = Math.round(twips);

    return rounded < 0 || (!allowZero && rounded === 0) ? fallback : rounded;
  };

  if (typeof value === 'number') return admit(value);
  if (typeof value !== 'string') return fallback;
  const match = /^(\d+(?:\.\d+)?)(px|pt|in|cm|mm)?$/i.exec(value.trim());

  if (!match) return fallback;
  const n = Number.parseFloat(match[1]);

  switch (match[2]?.toLowerCase()) {
    case 'px': {
      return admit(pixelToTwip(n));
    }
    case 'pt': {
      return admit(pointToTwip(n));
    }
    case 'in': {
      return admit(n * 1440);
    }
    case 'cm': {
      return admit((n * 1440) / 2.54);
    }
    case 'mm': {
      return admit((n * 1440) / 25.4);
    }
    default: {
      return admit(n);
    }
  }
};

export const resolvePageLayoutContext = (
  options: Readonly<{
    margins?: Margins;
    orientation?: 'landscape' | 'portrait';
    pageSettings?: PageSettings;
    pageSize?: PageSize;
  }>
) => {
  const m = options.margins;
  const explicitMargins: ResolvedMargins | undefined = m
    ? {
        bottom: parseTwipUnit(m.bottom, DEFAULT_MARGINS.bottom, true),
        footer: parseTwipUnit(m.footer, DEFAULT_MARGINS.footer, true),
        gutter: parseTwipUnit(m.gutter, DEFAULT_MARGINS.gutter, true),
        header: parseTwipUnit(m.header, DEFAULT_MARGINS.header, true),
        left: parseTwipUnit(m.left, DEFAULT_MARGINS.left, true),
        right: parseTwipUnit(m.right, DEFAULT_MARGINS.right, true),
        top: parseTwipUnit(m.top, DEFAULT_MARGINS.top, true),
      }
    : undefined;
  const resolvedSections: readonly ResolvedDocxSection[] | undefined =
    options.pageSettings
      ? resolveDocxSectionsFromPageSettings(
          options.pageSettings,
          {
            ...(explicitMargins ? { margins: explicitMargins } : {}),
            ...(options.orientation
              ? { orientation: options.orientation }
              : {}),
            ...(options.pageSize
              ? (() => {
                  const effOrient =
                    options.orientation ??
                    options.pageSettings.orientation ??
                    'portrait';
                  const rawW = parseTwipUnit(
                    options.pageSize.width,
                    LANDSCAPE_HEIGHT
                  );
                  const rawH = parseTwipUnit(
                    options.pageSize.height,
                    LANDSCAPE_WIDTH
                  );

                  return {
                    pageHeight: effOrient === 'portrait' ? rawH : rawW,
                    pageWidth: effOrient === 'portrait' ? rawW : rawH,
                  };
                })()
              : {}),
          },
          DEFAULT_MARGINS
        )
      : undefined;
  const firstSection = resolvedSections?.[0];
  const orientation =
    firstSection?.orientation ?? options.orientation ?? 'portrait';
  const isPortrait = orientation === 'portrait';
  const rawWidth = parseTwipUnit(options.pageSize?.width, LANDSCAPE_HEIGHT);
  const rawHeight = parseTwipUnit(options.pageSize?.height, LANDSCAPE_WIDTH);
  const pageWidth =
    firstSection?.pageWidth ?? (isPortrait ? rawWidth : rawHeight);
  const pageHeight =
    firstSection?.pageHeight ?? (isPortrait ? rawHeight : rawWidth);
  const margins: ResolvedMargins = firstSection?.margins ??
    explicitMargins ?? { ...DEFAULT_MARGINS };

  return {
    availableDocumentSpace: Math.max(
      MIN_NARROWED_WIDTH,
      pageWidth - margins.left - margins.right
    ),
    margins,
    orientation,
    pageHeight,
    pageWidth,
    resolvedSections,
  };
};

export const createBookmarkRegistry = (
  compiled: CompiledDocxDocument,
  initialBookmarkId: number
) => {
  let nextBookmarkId = initialBookmarkId;
  const allocateBookmarkId = (): number => {
    const id = nextBookmarkId;

    nextBookmarkId += 1;

    return id;
  };
  const namedBookmarksByLower = new Map<string, OoxmlBookmarkEntry>();
  const opaqueBookmarks = new Map<string, OoxmlBookmarkEntry>();

  const registerBookmarks = (blocks: readonly CompiledBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        let sameAsNamed = false;

        if (
          block.namedBookmark &&
          isValidUserBookmarkSlug(block.namedBookmark)
        ) {
          const lower = block.namedBookmark.toLowerCase();

          if (!namedBookmarksByLower.has(lower)) {
            namedBookmarksByLower.set(lower, {
              id: allocateBookmarkId(),
              name: block.namedBookmark,
            });
          }
          sameAsNamed = block.bookmark === block.namedBookmark;
        }
        const opaqueKeys: string[] = [];

        if (block.bookmark && !sameAsNamed) opaqueKeys.push(block.bookmark);
        if (block.bookmarkAliases) {
          for (const alias of block.bookmarkAliases) {
            if (alias && alias !== block.namedBookmark) opaqueKeys.push(alias);
          }
        }
        if (opaqueKeys.length > 0) {
          const existing =
            block.bookmark && !sameAsNamed
              ? opaqueBookmarks.get(block.bookmark)
              : undefined;
          const targetEntry =
            existing ??
            (() => {
              const id = allocateBookmarkId();

              return { id, name: `bookmark_${id}` };
            })();

          for (const key of opaqueKeys) {
            if (!opaqueBookmarks.has(key)) {
              opaqueBookmarks.set(key, targetEntry);
            }
          }
        }
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        registerBookmarks(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            registerBookmarks(cell.children);
          }
        }
      }
    }
  };

  registerBookmarks(compiled.blocks);
  for (const fn of compiled.footnotes) registerBookmarks(fn.blocks);
  if (compiled.storyBlocks) {
    for (const storyBlocks of compiled.storyBlocks.values()) {
      registerBookmarks(storyBlocks);
    }
  }

  const emittedBookmarkIds = new Set<number>();
  const decodeBookmarkTarget = (target: string) => {
    try {
      return decodeURIComponent(target);
    } catch {
      try {
        return decodeURI(target);
      } catch {
        return target;
      }
    }
  };
  const resolveBookmarkTarget = (target: string) => {
    const direct =
      namedBookmarksByLower.get(target.toLowerCase()) ??
      opaqueBookmarks.get(target);

    if (direct) return direct;
    const decoded = decodeBookmarkTarget(target);

    return decoded === target
      ? undefined
      : (namedBookmarksByLower.get(decoded.toLowerCase()) ??
          opaqueBookmarks.get(decoded));
  };

  const resolveWordFieldInstruction = (instruction: string): string => {
    const match =
      /^(\s*(?:PAGE)?REF\s+)(?:"([^"]+)"|([^\s\\]+))([\s\S]*)$/i.exec(
        instruction
      );

    if (!match) return instruction;
    const [, prefix, quotedTarget, bareTarget, suffix] = match;
    const target = quotedTarget ?? bareTarget;
    const resolved = target ? resolveBookmarkTarget(target) : undefined;

    return resolved ? `${prefix}${resolved.name}${suffix}` : instruction;
  };

  const reviewBookmarkIds = new Map<string, number>();
  const getReviewBookmarkId = (name: string): number => {
    let id = reviewBookmarkIds.get(name);

    if (id === undefined) {
      id = allocateBookmarkId();
      reviewBookmarkIds.set(name, id);
    }

    return id;
  };

  return {
    allocateBookmarkId,
    emittedBookmarkIds,
    getNextBookmarkId: () => nextBookmarkId,
    getReviewBookmarkId,
    namedBookmarksByLower,
    opaqueBookmarks,
    resolveBookmarkTarget,
    resolveWordFieldInstruction,
  };
};
