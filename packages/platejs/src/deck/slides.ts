import { isRecord } from '../internal/engine-kit';

/** Strategy for partitioning a document into slides (`'auto'` splits on headings, horizontal rules, and framed boards). */
export type DeckSplitMode = 'auto' | 'frames' | 'headings' | 'hr';

/** Ordering strategy for board frames promoted to slides (`'spatial'` sorts rows top-to-bottom then left-to-right; `'stored'` preserves canvas order). */
export type DeckFrameOrder = 'spatial' | 'stored';

/** Width and height dimensions in pixels of a projected slide stage. */
export type DeckStageSize = Readonly<{
  height: number;
  width: number;
}>;

/** Built-in presentation theme identifier accepted by `DECK_THEMES` and theme resolvers. */
export type DeckThemeName = 'dark' | 'editorial' | 'minimal' | 'swiss';

/** Color, typography, and spacing tokens applied when rendering a presentation deck. */
export type DeckThemeTokens = Readonly<{
  accent: string;
  background: string;
  bodySizePx?: number;
  border: string;
  codeBackground: string;
  fontFamily: string;
  foreground: string;
  headingFontFamily: string;
  heroSizePx?: number;
  muted: string;
  mutedForeground: string;
  radiusPx?: number;
  surface: string;
}>;

/** Ordered list of built-in presentation theme names used for theme validation and cycling. */
export const DECK_THEME_NAMES: readonly DeckThemeName[] = Object.freeze([
  'minimal',
  'editorial',
  'swiss',
  'dark',
]);

/** Frozen preset map of built-in presentation themes keyed by `DeckThemeName`. */
export const DECK_THEMES: Readonly<Record<DeckThemeName, DeckThemeTokens>> =
  Object.freeze({
    dark: Object.freeze({
      accent: '#60a5fa',
      background: '#09090b',
      bodySizePx: 24,
      border: '#27272a',
      codeBackground: '#18181b',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      foreground: '#f4f4f5',
      headingFontFamily: 'system-ui, -apple-system, sans-serif',
      heroSizePx: 54,
      muted: '#18181b',
      mutedForeground: '#a1a1aa',
      radiusPx: 12,
      surface: '#111113',
    }),
    editorial: Object.freeze({
      accent: '#b45309',
      background: '#faf8f5',
      bodySizePx: 24,
      border: '#e5dfd5',
      codeBackground: '#f2ece2',
      fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
      foreground: '#1c1917',
      headingFontFamily: 'Georgia, Cambria, "Times New Roman", serif',
      heroSizePx: 56,
      muted: '#f2ece2',
      mutedForeground: '#57534e',
      radiusPx: 8,
      surface: '#ffffff',
    }),
    minimal: Object.freeze({
      accent: '#2563eb',
      background: '#ffffff',
      bodySizePx: 24,
      border: '#e5e7eb',
      codeBackground: '#f3f4f6',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      foreground: '#111827',
      headingFontFamily: 'system-ui, -apple-system, sans-serif',
      heroSizePx: 52,
      muted: '#f3f4f6',
      mutedForeground: '#6b7280',
      radiusPx: 12,
      surface: '#ffffff',
    }),
    swiss: Object.freeze({
      accent: '#dc2626',
      background: '#ffffff',
      bodySizePx: 23,
      border: '#111827',
      codeBackground: '#f4f4f5',
      fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
      foreground: '#09090b',
      headingFontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
      heroSizePx: 58,
      muted: '#f4f4f5',
      mutedForeground: '#52525b',
      radiusPx: 2,
      surface: '#ffffff',
    }),
  });

/** Check whether an unknown value is a built-in `DeckThemeName` present in `DECK_THEMES`. */
export function isDeckThemeName(value: unknown): value is DeckThemeName {
  return typeof value === 'string' && Object.hasOwn(DECK_THEMES, value);
}

/**
 * Resolve a built-in theme name, custom token object, or `undefined` (defaulting
 * to `'minimal'`) into `DeckThemeTokens`; throws a `TypeError` for unknown theme names.
 */
export function resolveDeckTheme(
  theme?: DeckThemeName | DeckThemeTokens
): DeckThemeTokens {
  if (!theme) return DECK_THEMES.minimal;
  if (typeof theme === 'string') {
    if (!isDeckThemeName(theme)) {
      throw new TypeError(`Unsupported deck theme "${String(theme)}".`);
    }

    return DECK_THEMES[theme];
  }

  return theme;
}

/** Cycle to the next built-in theme name in `DECK_THEME_NAMES`, wrapping from last to first. */
export function getNextDeckTheme(current: DeckThemeName): DeckThemeName {
  const index = DECK_THEME_NAMES.indexOf(current);

  return DECK_THEME_NAMES[(index + 1) % DECK_THEME_NAMES.length] ?? 'minimal';
}

/** Convert a built-in theme name or token object into CSS custom properties for styling a deck container. */
export function deckThemeToCssVars(
  theme: DeckThemeName | DeckThemeTokens
): Readonly<Record<string, string>> {
  const tokens = resolveDeckTheme(theme);

  return {
    '--background': tokens.background,
    '--border': tokens.border,
    '--card': tokens.surface,
    '--card-foreground': tokens.foreground,
    '--deck-accent': tokens.accent,
    '--deck-bg': tokens.background,
    '--deck-body-size': `${tokens.bodySizePx ?? 24}px`,
    '--deck-border': tokens.border,
    '--deck-code-bg': tokens.codeBackground,
    '--deck-fg': tokens.foreground,
    '--deck-font-body': tokens.fontFamily,
    '--deck-font-heading': tokens.headingFontFamily,
    '--deck-hero-size': `${tokens.heroSizePx ?? 52}px`,
    '--deck-muted': tokens.muted,
    '--deck-muted-fg': tokens.mutedForeground,
    '--deck-radius': `${tokens.radiusPx ?? 12}px`,
    '--deck-surface': tokens.surface,
    '--foreground': tokens.foreground,
    '--muted': tokens.muted,
    '--muted-foreground': tokens.mutedForeground,
  };
}

/** Element type names matched when splitting slides, reading board frames, and extracting notes or footnotes. */
export type DeckNodeTypes = Readonly<{
  board: string;
  boardArrow: string;
  boardFrame: string;
  boardNote: string;
  callout: string;
  details: string;
  footnote: string;
  footnoteDefinition: string;
  heading: string;
  horizontalRule: string;
  summary: string;
}>;

/** Minimal read-only JSON node shape accepted by headless deck projection and lens selection. */
export type DeckJsonNode = Readonly<Record<string, unknown>> &
  Readonly<{
    children?: readonly DeckJsonNode[];
    text?: string;
    type?: string;
  }>;

/** Serialized document input passed to `projectDeck`, including main blocks, optional child roots, and live-block records. */
export type DeckDocumentInput = Readonly<{
  children: readonly DeckJsonNode[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly DeckJsonNode[]>>;
}>;

/** Scoped document slice emitted for a single slide, holding only that slide's blocks, referenced roots, and live-block records. */
export type DeckSlideDocument = Readonly<{
  children: readonly DeckJsonNode[];
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly DeckJsonNode[]>>;
}>;

/** Origin pointer linking an extracted speaker note back to its top-level block index or board shape. */
export type DeckSlideNoteSource = Readonly<{
  blockIndex?: number;
  boardRootKey?: string;
  shapeId?: string;
}>;

/** Provenance metadata mapping a projected slide back to its source blocks, board frame, footnotes, and redactions. */
export type DeckSlideSource = Readonly<{
  anchorBlockId?: string;
  blockIds?: readonly string[];
  blockIndices?: readonly number[];
  boardRootKey?: string;
  documentSlideIndex?: number;
  excludedBoardRootKeys?: readonly string[];
  footnoteDefBlockIndices?: readonly number[];
  frameId?: string;
  frameName?: string;
  hasNestedRedactions?: boolean;
  noteSources?: readonly DeckSlideNoteSource[];
  titleSource?: 'fallback' | 'frame' | 'heading';
}>;

/** Minimal slide descriptor used to compute stable lens keys and select visible root indices without a full `DeckSlide`. */
export type DeckSlideLensTarget = Readonly<{
  anchorBlockId?: string;
  blockIds?: readonly string[];
  boardRootKey?: string;
  documentSlideIndex?: number;
  excludedBoardRootKeys?: readonly string[];
  frameId?: string;
  id?: string;
  kind: 'document' | 'frame';
  slideIndex?: number;
}>;

/** Single projected slide entry containing its scoped document, stage geometry, speaker notes, visibility flag, and provenance. */
export type DeckSlide = Readonly<{
  document: DeckSlideDocument;
  durationSeconds?: number;
  hidden: boolean;
  id: string;
  index: number;
  kind: 'document' | 'frame';
  notesBlocks: readonly DeckJsonNode[];
  notesText: string;
  slideNumber: number;
  source: DeckSlideSource;
  stageSize: DeckStageSize;
  title: string;
}>;

/** Aggregate counters collected during projection for extracted notes, hidden slides, stripped off-frame shapes, and source slides. */
export type DeckProjectionStats = Readonly<{
  extractedNoteCount: number;
  hiddenSlideCount: number;
  strippedOffFrameShapeCount: number;
  totalSourceSlides: number;
}>;

/** Complete result of `projectDeck`, containing the ordered slide list, aggregate projection stats, and resolved title. */
export type DeckProjection = Readonly<{
  slides: readonly DeckSlide[];
  stats: DeckProjectionStats;
  title: string;
}>;

/** Context supplied to a custom `isSpeakerNote` predicate indicating whether the node is inside a board and the active type map. */
export type DeckSpeakerNoteContext = Readonly<{
  inBoard: boolean;
  types: DeckNodeTypes;
}>;

/** Candidate descriptor passed to `isHiddenSlide` to decide whether a document section or board frame is hidden. */
export type DeckHiddenSlideCandidate = Readonly<{
  boardRootKey?: string;
  frameId?: string;
  kind: 'document' | 'frame';
  title: string;
}>;

/** Configuration options controlling slide splitting, board frame ordering, speaker-note detection, hidden filtering, and stage defaults. */
export type ProjectDeckOptions = Readonly<{
  defaultStageSize?: DeckStageSize;
  frameOrder?: DeckFrameOrder;
  getHeadingLevel?: (node: DeckJsonNode) => number | null;
  headingLevels?: readonly number[];
  includeHidden?: boolean;
  isHiddenSlide?: (candidate: DeckHiddenSlideCandidate) => boolean;
  isSpeakerNote?: (
    node: DeckJsonNode,
    context: DeckSpeakerNoteContext
  ) => boolean;
  splitBy?: DeckSplitMode;
  title?: string;
  types?: Partial<DeckNodeTypes>;
}>;

/** Default 16:9 widescreen stage dimensions (`1280x720`) used for document slides when `defaultStageSize` is omitted. */
export const DEFAULT_DECK_STAGE_SIZE: DeckStageSize = Object.freeze({
  height: 720,
  width: 1280,
});

/** Default element type map matched during deck projection when `options.types` does not override a field. */
export const DEFAULT_DECK_NODE_TYPES: DeckNodeTypes = Object.freeze({
  board: 'board',
  boardArrow: 'boardArrow',
  boardFrame: 'boardFrame',
  boardNote: 'boardNote',
  callout: 'callout',
  details: 'details',
  footnote: 'footnote',
  footnoteDefinition: 'footnoteDefinition',
  heading: 'heading',
  horizontalRule: 'horizontalRule',
  summary: 'summary',
});

export type MutableSlideDraft = {
  blockIndices: number[];
  blocks: DeckJsonNode[];
  durationSeconds?: number;
  hidden: boolean;
  notesBlocks: DeckJsonNode[];
  notesLines: string[];
  noteSources: DeckSlideNoteSource[];
  title: string;
};

export const FRAME_SLIDE_SOURCE = new WeakMap<
  DeckSlideDocument,
  Readonly<{
    block: DeckJsonNode;
    rawShapes: readonly DeckJsonNode[];
    records: unknown;
  }>
>();

const sameRefArray = (
  left: readonly unknown[] | undefined,
  right: readonly unknown[] | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;

  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }

  return true;
};

const sameShallowRecords = (
  left: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined,
  right: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  for (const setKey of leftKeys) {
    if (!Object.hasOwn(right, setKey)) return false;
    const leftSet = left[setKey];
    const rightSet = right[setKey];

    if (leftSet === rightSet) continue;
    if (!leftSet || !rightSet) return false;

    const itemKeys = Object.keys(leftSet);
    const rightItemKeys = Object.keys(rightSet);

    if (itemKeys.length !== rightItemKeys.length) return false;
    for (const itemKey of itemKeys) {
      if (
        !Object.hasOwn(rightSet, itemKey) ||
        leftSet[itemKey] !== rightSet[itemKey]
      ) {
        return false;
      }
    }
  }

  return true;
};

const sameSlideRoots = (
  left: Readonly<Record<string, readonly DeckJsonNode[]>> | undefined,
  right: Readonly<Record<string, readonly DeckJsonNode[]>> | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    if (!sameRefArray(left[key], right[key])) return false;
  }

  return true;
};

const sameDeckSlideDocument = (
  previous: DeckSlide,
  next: DeckSlide
): boolean => {
  if (previous.document === next.document) return true;

  const prevFrame = FRAME_SLIDE_SOURCE.get(previous.document);
  const nextFrame = FRAME_SLIDE_SOURCE.get(next.document);

  if (prevFrame && nextFrame) {
    return (
      prevFrame.block === nextFrame.block &&
      prevFrame.rawShapes === nextFrame.rawShapes &&
      prevFrame.records === nextFrame.records
    );
  }

  return (
    sameRefArray(previous.document.children, next.document.children) &&
    sameSlideRoots(previous.document.roots, next.document.roots) &&
    sameShallowRecords(previous.document.records, next.document.records)
  );
};

const sameDeckSlide = (previous: DeckSlide, next: DeckSlide): boolean =>
  previous === next ||
  (previous.id === next.id &&
    previous.index === next.index &&
    previous.slideNumber === next.slideNumber &&
    previous.kind === next.kind &&
    previous.hidden === next.hidden &&
    previous.title === next.title &&
    previous.notesText === next.notesText &&
    previous.durationSeconds === next.durationSeconds &&
    previous.stageSize.width === next.stageSize.width &&
    previous.stageSize.height === next.stageSize.height &&
    previous.source.anchorBlockId === next.source.anchorBlockId &&
    previous.source.boardRootKey === next.source.boardRootKey &&
    previous.source.documentSlideIndex === next.source.documentSlideIndex &&
    previous.source.frameId === next.source.frameId &&
    previous.source.hasNestedRedactions === next.source.hasNestedRedactions &&
    sameRefArray(previous.source.blockIndices, next.source.blockIndices) &&
    sameRefArray(previous.notesBlocks, next.notesBlocks) &&
    sameDeckSlideDocument(previous, next));

/**
 * Reconcile a fresh `DeckProjection` against the previous one so unchanged
 * sibling slides preserve their exact `DeckSlide` and `slide.document` object
 * references across keystrokes.
 */
export function reconcileDeckProjection(
  previous: DeckProjection | null,
  next: DeckProjection
): DeckProjection {
  if (!previous) return next;

  const previousById = new Map<string, DeckSlide>();

  for (const slide of previous.slides) {
    previousById.set(slide.id, slide);
  }

  let allReused = previous.slides.length === next.slides.length;
  const reconciledSlides = next.slides.map((slide, index) => {
    const candidate = previousById.get(slide.id);

    if (candidate && sameDeckSlide(candidate, slide)) {
      if (previous.slides[index] !== candidate) allReused = false;

      return candidate;
    }

    allReused = false;

    return slide;
  });

  if (
    allReused &&
    previous.title === next.title &&
    previous.stats.extractedNoteCount === next.stats.extractedNoteCount &&
    previous.stats.hiddenSlideCount === next.stats.hiddenSlideCount &&
    previous.stats.strippedOffFrameShapeCount ===
      next.stats.strippedOffFrameShapeCount &&
    previous.stats.totalSourceSlides === next.stats.totalSourceSlides
  ) {
    return previous;
  }

  return {
    ...next,
    slides: reconciledSlides,
  };
}

const DETAILS_NOTE_SUMMARY_RE =
  /^(?:(?:speaker|presenter)\s+notes?(?:\s*[:\-–—](.*))?|notes(?:\s*:(.*))?)$/i;

const DETAILS_NOTE_CN_RE = /^备注(?:\s*[:：-](.*))?$/;

const STICKY_NOTE_PREFIX_RE =
  /^(?:(?:speaker|presenter)\s+notes?\s*[:\-–—]|notes\s*:)\s*/i;

const STICKY_NOTE_CN_PREFIX_RE = /^备注\s*[:：-]\s*/;

const HIDDEN_MARKER_RE = /^\[(?:draft|hidden)\](?:\s+|$)/i;

const TITLE_DURATION_TAG_RE =
  /\s*\[(\d{1,3}m(?:\s*\d{1,2}s)?|\d{1,4}s|\d{1,2}:\d{2})\]\s*$/i;

const NOTES_DURATION_LINE_RE =
  /^(?:duration|time|budget)\s*[:\-–—]\s*(\d{1,3}m(?:\s*\d{1,2}s)?|\d{1,4}s|\d{1,2}:\d{2})$/i;

const MAX_SLIDE_DURATION_SECONDS = 7200;

const LEGACY_HEADING_RE = /^h([1-6])$/i;

function collectLiveBlockIdsInNodes(
  nodes: readonly DeckJsonNode[],
  out: Set<string>,
  depth = 0
): void {
  if (depth > 32) return;
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    if (
      node.type === 'liveBlock' &&
      typeof node.id === 'string' &&
      node.id.length > 0
    ) {
      out.add(node.id);
    }
    if (Array.isArray(node.children)) {
      collectLiveBlockIdsInNodes(node.children, out, depth + 1);
    }
  }
}

export function collectSlideScopedLiveBlockRecords(
  children: readonly DeckJsonNode[],
  roots: Readonly<Record<string, readonly DeckJsonNode[]>> | undefined,
  documentRecords:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
): Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined {
  if (!documentRecords || !isRecord(documentRecords.liveBlockStateDoc)) {
    return undefined;
  }
  const ids = new Set<string>();
  collectLiveBlockIdsInNodes(children, ids);
  if (roots) {
    for (const rootNodes of Object.values(roots)) {
      collectLiveBlockIdsInNodes(rootNodes, ids);
    }
  }
  if (ids.size === 0) return undefined;

  const sourceSet = documentRecords.liveBlockStateDoc;
  const scoped: Record<string, unknown> = {};
  let kept = 0;
  for (const id of ids) {
    if (Object.hasOwn(sourceSet, id)) {
      scoped[id] = sourceSet[id];
      kept += 1;
    }
  }
  if (kept === 0) return undefined;
  return { liveBlockStateDoc: scoped };
}

/** Recursively concatenate all descendant text leaves inside a `DeckJsonNode` without inserting separators. */
export function extractDeckNodeText(node: DeckJsonNode): string {
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.children)) return '';

  const parts: string[] = [];

  for (const child of node.children) {
    if (isRecord(child)) {
      const text = extractDeckNodeText(child);

      if (text.length > 0) parts.push(text);
    }
  }

  return parts.join('');
}

export function extractBlockLines(nodes: readonly DeckJsonNode[]): string {
  const lines: string[] = [];

  for (const node of nodes) {
    if (typeof node.text === 'string') {
      const trimmed = node.text.trim();

      if (trimmed.length > 0) lines.push(trimmed);
      continue;
    }

    if (Array.isArray(node.children)) {
      const hasNestedBlocks = node.children.some(
        (child) => isRecord(child) && Array.isArray(child.children)
      );

      if (hasNestedBlocks) {
        const nested = extractBlockLines(
          node.children as readonly DeckJsonNode[]
        );

        if (nested.length > 0) lines.push(nested);
      } else {
        const text = extractDeckNodeText(node).trim();

        if (text.length > 0) lines.push(text);
      }
    }
  }

  return lines.join('\n');
}

export function resolveHeadingLevel(
  node: DeckJsonNode,
  types: DeckNodeTypes,
  custom?: (node: DeckJsonNode) => number | null
): number | null {
  if (custom) {
    const level = custom(node);

    return typeof level === 'number' && level >= 1 && level <= 6 ? level : null;
  }

  if (node.type === types.heading) {
    const raw = node.level;

    if (
      typeof raw === 'number' &&
      Number.isInteger(raw) &&
      raw >= 1 &&
      raw <= 6
    ) {
      return raw;
    }

    return 1;
  }

  if (typeof node.type === 'string') {
    const match = LEGACY_HEADING_RE.exec(node.type);

    if (match) return Number(match[1]);
  }

  return null;
}

export function parseDetailsNoteSummary(
  node: DeckJsonNode,
  types: DeckNodeTypes
): { matched: true; targetFrameName: string | null } | { matched: false } {
  if (node.type !== types.details || !Array.isArray(node.children)) {
    return { matched: false };
  }

  const firstChild = node.children[0];

  if (!isRecord(firstChild) || firstChild.type !== types.summary) {
    return { matched: false };
  }

  const summaryText = extractDeckNodeText(firstChild).trim();
  const enMatch = DETAILS_NOTE_SUMMARY_RE.exec(summaryText);

  if (enMatch) {
    const target = (enMatch[1] ?? enMatch[2] ?? '').trim();

    return {
      matched: true,
      targetFrameName: target.length > 0 ? target : null,
    };
  }

  const cnMatch = DETAILS_NOTE_CN_RE.exec(summaryText);

  if (cnMatch) {
    const target = (cnMatch[1] ?? '').trim();

    return {
      matched: true,
      targetFrameName: target.length > 0 ? target : null,
    };
  }

  return { matched: false };
}

function isStickySpeakerNote(
  node: DeckJsonNode,
  types: DeckNodeTypes
): boolean {
  if (node.type !== types.boardNote) return false;

  const text = extractBlockLines(
    Array.isArray(node.children) ? node.children : [node]
  ).trim();

  return (
    STICKY_NOTE_PREFIX_RE.test(text) || STICKY_NOTE_CN_PREFIX_RE.test(text)
  );
}

export function stripStickyNotePrefix(text: string): string {
  const trimmed = text.trim();

  if (STICKY_NOTE_PREFIX_RE.test(trimmed)) {
    return trimmed.replace(STICKY_NOTE_PREFIX_RE, '').trim();
  }

  if (STICKY_NOTE_CN_PREFIX_RE.test(trimmed)) {
    return trimmed.replace(STICKY_NOTE_CN_PREFIX_RE, '').trim();
  }

  return trimmed;
}

export function defaultIsSpeakerNote(
  node: DeckJsonNode,
  context: DeckSpeakerNoteContext
): boolean {
  if (context.inBoard) {
    return isStickySpeakerNote(node, context.types);
  }

  if (
    node.type === context.types.callout &&
    typeof node.variant === 'string' &&
    node.variant.toLowerCase() === 'speaker-notes'
  ) {
    return true;
  }

  return parseDetailsNoteSummary(node, context.types).matched;
}

export function defaultIsHiddenSlide(
  candidate: DeckHiddenSlideCandidate
): boolean {
  return HIDDEN_MARKER_RE.test(candidate.title.trim());
}

/**
 * Parse a slide time budget token (`90s`, `2m`, `1m30s`, `01:30`) into bounded
 * positive integer seconds (`1..7200`), or `undefined` when invalid.
 */
export function parseDeckDurationSeconds(raw: string): number | undefined {
  const value = raw.trim().toLowerCase();

  if (!value) return undefined;

  const colonMatch = /^(\d{1,2}):(\d{2})$/.exec(value);

  if (colonMatch) {
    const mins = Number(colonMatch[1]);
    const secs = Number(colonMatch[2]);

    if (secs >= 60) return undefined;
    const total = mins * 60 + secs;

    return total >= 1 && total <= MAX_SLIDE_DURATION_SECONDS
      ? total
      : undefined;
  }

  const msMatch = /^(?:(\d{1,3})m)?\s*(?:(\d{1,4})s)?$/.exec(value);

  if (!msMatch || (!msMatch[1] && !msMatch[2])) return undefined;

  const mins = msMatch[1] ? Number(msMatch[1]) : 0;
  const secs = msMatch[2] ? Number(msMatch[2]) : 0;
  const total = mins * 60 + secs;

  return total >= 1 && total <= MAX_SLIDE_DURATION_SECONDS ? total : undefined;
}

export function extractTitleDuration(
  raw: string
): Readonly<{ durationSeconds?: number; title: string }> {
  const withoutHidden = raw.trim().replace(HIDDEN_MARKER_RE, '').trim();
  const match = TITLE_DURATION_TAG_RE.exec(withoutHidden);

  if (!match?.[1]) {
    return { title: withoutHidden };
  }

  const durationSeconds = parseDeckDurationSeconds(match[1]);

  if (durationSeconds === undefined) {
    return { title: withoutHidden };
  }

  return {
    durationSeconds,
    title: withoutHidden.slice(0, match.index).trim(),
  };
}

export function extractDurationFromNotes(
  notesText: string
): number | undefined {
  for (const line of notesText.split('\n')) {
    const match = NOTES_DURATION_LINE_RE.exec(line.trim());

    if (match?.[1]) {
      const parsed = parseDeckDurationSeconds(match[1]);

      if (parsed !== undefined) return parsed;
    }
  }

  return undefined;
}

export function extractNoteTextFromBlock(
  node: DeckJsonNode,
  types: DeckNodeTypes
): string {
  if (node.type === types.details && Array.isArray(node.children)) {
    const body = node.children.slice(1);

    return extractBlockLines(body);
  }

  return extractBlockLines(
    Array.isArray(node.children) ? node.children : [node]
  );
}

export function getBoardShapesRootKey(node: DeckJsonNode): string | null {
  if (!isRecord(node.childRoots)) return null;

  const { shapes } = node.childRoots;

  return typeof shapes === 'string' && shapes.length > 0 ? shapes : null;
}

export function collectReferencedRoots(
  nodes: readonly DeckJsonNode[],
  allRoots: Readonly<Record<string, readonly DeckJsonNode[]>> | undefined,
  sanitizedRoots: Map<string, readonly DeckJsonNode[]>
): Record<string, readonly DeckJsonNode[]> | undefined {
  if (!allRoots && sanitizedRoots.size === 0) return undefined;

  const collected: Record<string, readonly DeckJsonNode[]> = {};
  const queue: DeckJsonNode[] = [...nodes];

  while (queue.length > 0) {
    const current = queue.shift();

    if (!current) continue;

    if (isRecord(current.childRoots)) {
      for (const rootKey of Object.values(current.childRoots)) {
        if (typeof rootKey !== 'string' || rootKey.length === 0) continue;
        if (rootKey in collected) continue;

        const rootNodes =
          sanitizedRoots.get(rootKey) ??
          (allRoots && Object.hasOwn(allRoots, rootKey)
            ? allRoots[rootKey]
            : undefined);

        if (Array.isArray(rootNodes)) {
          collected[rootKey] = rootNodes;
          for (const child of rootNodes) {
            queue.push(child);
          }
        }
      }
    }

    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        if (isRecord(child)) queue.push(child);
      }
    }
  }

  return Object.keys(collected).length > 0 ? collected : undefined;
}

export function collectFootnoteRefs(
  nodes: readonly DeckJsonNode[],
  footnoteType: string
): Set<string> {
  const refs = new Set<string>();
  const stack: DeckJsonNode[] = [...nodes];

  while (stack.length > 0) {
    const current = stack.pop();

    if (!current) continue;

    if (
      (current.type === footnoteType ||
        (footnoteType === DEFAULT_DECK_NODE_TYPES.footnote &&
          current.type === 'footnoteReference')) &&
      typeof current.ref === 'string' &&
      current.ref.length > 0
    ) {
      refs.add(current.ref);
    }

    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        if (isRecord(child)) stack.push(child);
      }
    }
  }

  return refs;
}
