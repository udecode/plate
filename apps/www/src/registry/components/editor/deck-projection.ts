export type DeckSplitMode = 'auto' | 'frames' | 'headings' | 'hr';

export type DeckFrameOrder = 'spatial' | 'stored';

export type DeckStageSize = Readonly<{
  height: number;
  width: number;
}>;

export type DeckThemeName = 'dark' | 'editorial' | 'minimal' | 'swiss';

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

export const DECK_THEME_NAMES: readonly DeckThemeName[] = Object.freeze([
  'minimal',
  'editorial',
  'swiss',
  'dark',
]);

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

export function isDeckThemeName(value: unknown): value is DeckThemeName {
  return typeof value === 'string' && Object.hasOwn(DECK_THEMES, value);
}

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

export function getNextDeckTheme(current: DeckThemeName): DeckThemeName {
  const index = DECK_THEME_NAMES.indexOf(current);

  return DECK_THEME_NAMES[(index + 1) % DECK_THEME_NAMES.length] ?? 'minimal';
}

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

export type DeckJsonNode = Readonly<Record<string, unknown>> &
  Readonly<{
    children?: readonly DeckJsonNode[];
    text?: string;
    type?: string;
  }>;

export type DeckDocumentInput = Readonly<{
  children: readonly DeckJsonNode[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly DeckJsonNode[]>>;
}>;

export type DeckSlideDocument = Readonly<{
  children: readonly DeckJsonNode[];
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly DeckJsonNode[]>>;
}>;

export type DeckSlideNoteSource = Readonly<{
  blockIndex?: number;
  boardRootKey?: string;
  shapeId?: string;
}>;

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

export type DeckProjectionStats = Readonly<{
  extractedNoteCount: number;
  hiddenSlideCount: number;
  strippedOffFrameShapeCount: number;
  totalSourceSlides: number;
}>;

export type DeckProjection = Readonly<{
  slides: readonly DeckSlide[];
  stats: DeckProjectionStats;
  title: string;
}>;

export type DeckSpeakerNoteContext = Readonly<{
  inBoard: boolean;
  types: DeckNodeTypes;
}>;

export type DeckHiddenSlideCandidate = Readonly<{
  boardRootKey?: string;
  frameId?: string;
  kind: 'document' | 'frame';
  title: string;
}>;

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

export const DEFAULT_DECK_STAGE_SIZE: DeckStageSize = Object.freeze({
  height: 720,
  width: 1280,
});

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

type BoardPoint = Readonly<{ x: number; y: number }>;

type BoardSize = Readonly<{ height: number; width: number }>;

type BoardFrameInfo = Readonly<{
  hidden: boolean;
  name: string;
  node: DeckJsonNode;
  origin: BoardPoint;
  place: BoardPoint;
  shapeId: string;
  size: BoardSize;
  storedIndex: number;
  zIndex: string;
}>;

type FramePlaceValue = Readonly<{
  frame: string;
  frameOrigin: BoardPoint;
  x: number;
  y: number;
}>;

type ArrowEndValue =
  | BoardPoint
  | Readonly<{
      anchor: readonly [number, number];
      shape: string;
      x: number;
      y: number;
    }>;

type MutableSlideDraft = {
  blockIndices: number[];
  blocks: DeckJsonNode[];
  durationSeconds?: number;
  hidden: boolean;
  notesBlocks: DeckJsonNode[];
  notesLines: string[];
  noteSources: DeckSlideNoteSource[];
  title: string;
};

const FRAME_SLIDE_SOURCE = new WeakMap<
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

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

function collectSlideScopedLiveBlockRecords(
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

function isPoint(value: unknown): value is BoardPoint {
  return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

function isSize(value: unknown): value is BoardSize {
  return (
    isRecord(value) &&
    isFiniteNumber(value.width) &&
    isFiniteNumber(value.height) &&
    value.width > 0 &&
    value.height > 0
  );
}

function isFramedShapePlace(value: unknown): value is FramePlaceValue {
  return (
    isRecord(value) &&
    typeof value.frame === 'string' &&
    value.frame.length > 0 &&
    isPoint(value.frameOrigin) &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y)
  );
}

function isArrowEnd(value: unknown): value is ArrowEndValue {
  if (
    !isRecord(value) ||
    !isFiniteNumber(value.x) ||
    !isFiniteNumber(value.y)
  ) {
    return false;
  }

  if (value.shape === undefined && value.anchor === undefined) return true;

  return (
    typeof value.shape === 'string' &&
    value.shape.length > 0 &&
    Array.isArray(value.anchor) &&
    value.anchor.length === 2 &&
    isFiniteNumber(value.anchor[0]) &&
    isFiniteNumber(value.anchor[1])
  );
}

function isBoundArrowEnd(
  end: ArrowEndValue
): end is Extract<ArrowEndValue, { shape: string }> {
  return 'shape' in end;
}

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

function extractBlockLines(nodes: readonly DeckJsonNode[]): string {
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

function resolveHeadingLevel(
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

function parseDetailsNoteSummary(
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

function stripStickyNotePrefix(text: string): string {
  const trimmed = text.trim();

  if (STICKY_NOTE_PREFIX_RE.test(trimmed)) {
    return trimmed.replace(STICKY_NOTE_PREFIX_RE, '').trim();
  }

  if (STICKY_NOTE_CN_PREFIX_RE.test(trimmed)) {
    return trimmed.replace(STICKY_NOTE_CN_PREFIX_RE, '').trim();
  }

  return trimmed;
}

function defaultIsSpeakerNote(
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

function defaultIsHiddenSlide(candidate: DeckHiddenSlideCandidate): boolean {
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

function extractTitleDuration(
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

function extractDurationFromNotes(notesText: string): number | undefined {
  for (const line of notesText.split('\n')) {
    const match = NOTES_DURATION_LINE_RE.exec(line.trim());

    if (match?.[1]) {
      const parsed = parseDeckDurationSeconds(match[1]);

      if (parsed !== undefined) return parsed;
    }
  }

  return undefined;
}

function extractNoteTextFromBlock(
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

function getBoardShapesRootKey(node: DeckJsonNode): string | null {
  if (!isRecord(node.childRoots)) return null;

  const { shapes } = node.childRoots;

  return typeof shapes === 'string' && shapes.length > 0 ? shapes : null;
}

function readBoardFrame(
  node: DeckJsonNode,
  storedIndex: number,
  types: DeckNodeTypes,
  isHidden: (candidate: DeckHiddenSlideCandidate) => boolean,
  boardRootKey?: string
): BoardFrameInfo | null {
  if (node.type !== types.boardFrame) return null;
  if (!isRecord(node.place) || !isSize(node.size)) return null;

  const rawPlace = node.place;

  if (
    !isFiniteNumber(rawPlace.x) ||
    !isFiniteNumber(rawPlace.y) ||
    !isPoint(rawPlace.origin)
  ) {
    return null;
  }

  const shapeId =
    typeof node.shapeId === 'string' && node.shapeId.length > 0
      ? node.shapeId
      : `frame-${storedIndex}`;
  const rawName = typeof node.name === 'string' ? node.name.trim() : '';
  const hidden = isHidden({
    ...(boardRootKey ? { boardRootKey } : {}),
    frameId: shapeId,
    kind: 'frame',
    title: rawName,
  });

  return {
    hidden,
    name: rawName,
    node,
    origin: { x: rawPlace.origin.x, y: rawPlace.origin.y },
    place: { x: rawPlace.x, y: rawPlace.y },
    shapeId,
    size: { height: node.size.height, width: node.size.width },
    storedIndex,
    zIndex: typeof node.zIndex === 'string' ? node.zIndex : '',
  };
}

function isFramedBoardRoot(
  shapes: readonly DeckJsonNode[],
  types: DeckNodeTypes
): boolean {
  for (const shape of shapes) {
    if (shape.type === types.boardFrame) return true;
    if (isFramedShapePlace(shape.place)) return true;
  }

  return false;
}

function orderBoardFrames(
  frames: readonly BoardFrameInfo[],
  order: DeckFrameOrder
): readonly BoardFrameInfo[] {
  if (order === 'stored' || frames.length <= 1) {
    return [...frames];
  }

  const byY = [...frames].sort((a, b) => {
    if (a.place.y !== b.place.y) return a.place.y - b.place.y;
    if (a.place.x !== b.place.x) return a.place.x - b.place.x;
    if (a.shapeId !== b.shapeId) return a.shapeId.localeCompare(b.shapeId);

    return a.storedIndex - b.storedIndex;
  });

  const rows: BoardFrameInfo[][] = [];

  for (const frame of byY) {
    const currentRow = rows.at(-1);

    if (!currentRow) {
      rows.push([frame]);
      continue;
    }

    const firstInRow = currentRow[0];

    if (!firstInRow) {
      rows.push([frame]);
      continue;
    }

    const rowTop = firstInRow.place.y;
    let rowMinHeight = firstInRow.size.height;

    for (const item of currentRow) {
      if (item.size.height < rowMinHeight) rowMinHeight = item.size.height;
    }

    const threshold = Math.max(rowMinHeight * 0.5, 40);

    if (frame.place.y < rowTop + threshold) {
      currentRow.push(frame);
    } else {
      rows.push([frame]);
    }
  }

  const ordered: BoardFrameInfo[] = [];

  for (const row of rows) {
    row.sort((a, b) => {
      if (a.place.x !== b.place.x) return a.place.x - b.place.x;
      if (a.place.y !== b.place.y) return a.place.y - b.place.y;
      if (a.shapeId !== b.shapeId) return a.shapeId.localeCompare(b.shapeId);

      return a.storedIndex - b.storedIndex;
    });
    ordered.push(...row);
  }

  return ordered;
}

function sortBoardShapesPaintOrder(
  shapes: readonly DeckJsonNode[],
  frameType: string
): DeckJsonNode[] {
  return [...shapes].sort((a, b) => {
    const layerA = a.type === frameType ? 0 : 1;
    const layerB = b.type === frameType ? 0 : 1;

    if (layerA !== layerB) return layerA - layerB;

    const zA = typeof a.zIndex === 'string' ? a.zIndex : '';
    const zB = typeof b.zIndex === 'string' ? b.zIndex : '';

    if (zA !== zB) return zA < zB ? -1 : 1;

    const idA = typeof a.shapeId === 'string' ? a.shapeId : '';
    const idB = typeof b.shapeId === 'string' ? b.shapeId : '';

    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
}

function pointInsideFrame(point: BoardPoint, frame: BoardFrameInfo): boolean {
  return (
    point.x >= frame.place.x &&
    point.x <= frame.place.x + frame.size.width &&
    point.y >= frame.place.y &&
    point.y <= frame.place.y + frame.size.height
  );
}

function shiftArrowEnd(
  end: ArrowEndValue,
  dx: number,
  dy: number
): ArrowEndValue {
  if (isBoundArrowEnd(end)) {
    return {
      anchor: [end.anchor[0], end.anchor[1]],
      shape: end.shape,
      x: end.x - dx,
      y: end.y - dy,
    };
  }

  return {
    x: end.x - dx,
    y: end.y - dy,
  };
}

function projectSingleFrameShapes(
  shapes: readonly DeckJsonNode[],
  frame: BoardFrameInfo,
  types: DeckNodeTypes,
  isNote: (node: DeckJsonNode, context: DeckSpeakerNoteContext) => boolean
): Readonly<{
  extractedNoteBlocks: readonly DeckJsonNode[];
  extractedNoteLines: readonly string[];
  shapes: readonly DeckJsonNode[];
  strippedOffFrameCount: number;
}> {
  const keptMembers: DeckJsonNode[] = [];
  const keptMemberIds = new Set<string>();
  const extractedNoteBlocks: DeckJsonNode[] = [];
  const extractedNoteLines: string[] = [];
  const candidateArrows: DeckJsonNode[] = [];
  let strippedOffFrameCount = 0;

  for (const shape of shapes) {
    if (shape.type === types.boardFrame) continue;

    if (shape.type === types.boardArrow) {
      candidateArrows.push(shape);
      continue;
    }

    if (
      !isFramedShapePlace(shape.place) ||
      shape.place.frame !== frame.shapeId
    ) {
      strippedOffFrameCount += 1;
      continue;
    }

    if (isNote(shape, { inBoard: true, types })) {
      extractedNoteBlocks.push(shape);
      const rawText = extractBlockLines(
        Array.isArray(shape.children) ? shape.children : [shape]
      );
      const cleaned = stripStickyNotePrefix(rawText);

      if (cleaned.length > 0) extractedNoteLines.push(cleaned);
      continue;
    }

    const projectedX = frame.origin.x + shape.place.x - frame.place.x;
    const projectedY = frame.origin.y + shape.place.y - frame.place.y;
    const projectedShape: DeckJsonNode = {
      ...shape,
      place: { x: projectedX, y: projectedY },
    };

    keptMembers.push(projectedShape);
    if (typeof shape.shapeId === 'string' && shape.shapeId.length > 0) {
      keptMemberIds.add(shape.shapeId);
    }
  }

  const keptArrows: DeckJsonNode[] = [];

  for (const arrow of candidateArrows) {
    if (!isArrowEnd(arrow.start) || !isArrowEnd(arrow.end)) {
      strippedOffFrameCount += 1;
      continue;
    }

    const startOk = isBoundArrowEnd(arrow.start)
      ? keptMemberIds.has(arrow.start.shape)
      : pointInsideFrame(arrow.start, frame);
    const endOk = isBoundArrowEnd(arrow.end)
      ? keptMemberIds.has(arrow.end.shape)
      : pointInsideFrame(arrow.end, frame);

    if (!startOk || !endOk) {
      strippedOffFrameCount += 1;
      continue;
    }

    keptArrows.push({
      ...arrow,
      end: shiftArrowEnd(arrow.end, frame.place.x, frame.place.y),
      start: shiftArrowEnd(arrow.start, frame.place.x, frame.place.y),
    });
  }

  return {
    extractedNoteBlocks,
    extractedNoteLines,
    shapes: sortBoardShapesPaintOrder(
      [...keptMembers, ...keptArrows],
      types.boardFrame
    ),
    strippedOffFrameCount,
  };
}

function sanitizeInlineBoardRoot(
  shapes: readonly DeckJsonNode[],
  types: DeckNodeTypes,
  isNote: (node: DeckJsonNode, context: DeckSpeakerNoteContext) => boolean,
  isHidden: (candidate: DeckHiddenSlideCandidate) => boolean,
  includeHidden: boolean,
  boardRootKey?: string
): Readonly<{
  dropBoard: boolean;
  extractedNoteBlocks: readonly DeckJsonNode[];
  extractedNoteLines: readonly string[];
  extractedNoteSources: readonly DeckSlideNoteSource[];
  shapes: readonly DeckJsonNode[];
  strippedOffFrameCount: number;
}> {
  const frames = new Map<string, BoardFrameInfo>();

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];

    if (!shape) continue;

    const info = readBoardFrame(shape, i, types, isHidden, boardRootKey);

    if (info) frames.set(info.shapeId, info);
  }

  const hasAnyFrame = frames.size > 0 || isFramedBoardRoot(shapes, types);
  const visibleFrameIds = new Set<string>();

  for (const [id, info] of frames) {
    if (includeHidden || !info.hidden) visibleFrameIds.add(id);
  }

  if (hasAnyFrame && visibleFrameIds.size === 0) {
    return {
      dropBoard: true,
      extractedNoteBlocks: [],
      extractedNoteLines: [],
      extractedNoteSources: [],
      shapes: [],
      strippedOffFrameCount: shapes.filter(
        (shape) => shape.type !== types.boardFrame
      ).length,
    };
  }

  const keptNonArrows: DeckJsonNode[] = [];
  const keptIds = new Set<string>();
  const shapeFrameById = new Map<string, string>();
  const extractedNoteBlocks: DeckJsonNode[] = [];
  const extractedNoteLines: string[] = [];
  const extractedNoteSources: DeckSlideNoteSource[] = [];
  const candidateArrows: DeckJsonNode[] = [];
  let strippedOffFrameCount = 0;

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];

    if (!shape) continue;
    if (shape.type === types.boardArrow) {
      candidateArrows.push(shape);
      continue;
    }

    if (shape.type === types.boardFrame) {
      const id =
        typeof shape.shapeId === 'string' && shape.shapeId.length > 0
          ? shape.shapeId
          : `frame-${i}`;

      if (visibleFrameIds.has(id)) {
        keptNonArrows.push(shape);
        keptIds.add(id);
        shapeFrameById.set(id, id);
      } else {
        strippedOffFrameCount += 1;
      }

      continue;
    }

    if (
      hasAnyFrame &&
      (!isFramedShapePlace(shape.place) ||
        !visibleFrameIds.has(shape.place.frame))
    ) {
      strippedOffFrameCount += 1;
      continue;
    }

    if (isNote(shape, { inBoard: true, types })) {
      extractedNoteBlocks.push(shape);
      extractedNoteSources.push({
        ...(boardRootKey ? { boardRootKey } : {}),
        ...(typeof shape.shapeId === 'string' && shape.shapeId.length > 0
          ? { shapeId: shape.shapeId }
          : {}),
      });
      const cleaned = stripStickyNotePrefix(
        extractBlockLines(
          Array.isArray(shape.children) ? shape.children : [shape]
        )
      );

      if (cleaned.length > 0) extractedNoteLines.push(cleaned);
      continue;
    }

    keptNonArrows.push(shape);
    if (typeof shape.shapeId === 'string' && shape.shapeId.length > 0) {
      keptIds.add(shape.shapeId);
      if (isFramedShapePlace(shape.place)) {
        shapeFrameById.set(shape.shapeId, shape.place.frame);
      }
    }
  }

  const resolveArrowEndVisibleFrame = (end: ArrowEndValue): string | null => {
    if (isBoundArrowEnd(end)) {
      return shapeFrameById.get(end.shape) ?? null;
    }

    for (const frameId of visibleFrameIds) {
      const info = frames.get(frameId);

      if (info && pointInsideFrame(end, info)) {
        return frameId;
      }
    }

    return null;
  };

  const keptArrows: DeckJsonNode[] = [];

  for (const arrow of candidateArrows) {
    if (!isArrowEnd(arrow.start) || !isArrowEnd(arrow.end)) {
      strippedOffFrameCount += 1;
      continue;
    }

    const startBoundMissing =
      isBoundArrowEnd(arrow.start) && !keptIds.has(arrow.start.shape);
    const endBoundMissing =
      isBoundArrowEnd(arrow.end) && !keptIds.has(arrow.end.shape);

    if (startBoundMissing || endBoundMissing) {
      strippedOffFrameCount += 1;
      continue;
    }

    if (hasAnyFrame) {
      const startFrame = resolveArrowEndVisibleFrame(arrow.start);
      const endFrame = resolveArrowEndVisibleFrame(arrow.end);

      if (!startFrame || !endFrame || startFrame !== endFrame) {
        strippedOffFrameCount += 1;
        continue;
      }
    }

    keptArrows.push(arrow);
  }

  return {
    dropBoard: false,
    extractedNoteBlocks,
    extractedNoteLines,
    extractedNoteSources,
    shapes: sortBoardShapesPaintOrder(
      [...keptNonArrows, ...keptArrows],
      types.boardFrame
    ),
    strippedOffFrameCount,
  };
}

function collectReferencedRoots(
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

        const rootNodes = sanitizedRoots.get(rootKey) ?? allRoots?.[rootKey];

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

function collectFootnoteRefs(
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

function stripNotesRecursively(
  nodes: readonly DeckJsonNode[],
  types: DeckNodeTypes,
  isNote: (node: DeckJsonNode, context: DeckSpeakerNoteContext) => boolean,
  isHidden: (candidate: DeckHiddenSlideCandidate) => boolean,
  includeHidden: boolean,
  allRoots: Readonly<Record<string, readonly DeckJsonNode[]>> | undefined,
  sanitizedRoots: Map<string, readonly DeckJsonNode[]>,
  notesOut: {
    blocks: DeckJsonNode[];
    lines: string[];
    nestedRedactionCount: number;
    sources: DeckSlideNoteSource[];
    strippedOffFrameCount: number;
  },
  getHeadingLevel?: (node: DeckJsonNode) => number | null,
  stripNestedHiddenHeadings = false,
  visitedRoots = new Set<string>(),
  currentBlockIndex?: number
): DeckJsonNode[] {
  const out: DeckJsonNode[] = [];
  let nestedHiddenLevel: number | null = null;

  for (const node of nodes) {
    if (stripNestedHiddenHeadings && !includeHidden) {
      const level = resolveHeadingLevel(node, types, getHeadingLevel);

      if (level !== null) {
        const rawTitle = extractDeckNodeText(node).trim();
        const headingHidden = isHidden({ kind: 'document', title: rawTitle });

        if (nestedHiddenLevel !== null && level <= nestedHiddenLevel) {
          nestedHiddenLevel = null;
        }

        if (headingHidden && nestedHiddenLevel === null) {
          nestedHiddenLevel = level;
        }

        if (nestedHiddenLevel !== null || headingHidden) {
          notesOut.nestedRedactionCount += 1;
          continue;
        }
      } else if (nestedHiddenLevel !== null) {
        notesOut.nestedRedactionCount += 1;
        continue;
      }
    }

    if (isNote(node, { inBoard: false, types })) {
      if (stripNestedHiddenHeadings) {
        notesOut.nestedRedactionCount += 1;
      }
      notesOut.blocks.push(node);
      notesOut.sources.push(
        currentBlockIndex !== undefined ? { blockIndex: currentBlockIndex } : {}
      );
      const text = extractNoteTextFromBlock(node, types);

      if (text.length > 0) notesOut.lines.push(text);
      continue;
    }

    if (node.type === types.board) {
      const rootKey = getBoardShapesRootKey(node);
      const rawShapes = rootKey ? allRoots?.[rootKey] : undefined;

      if (rootKey && Array.isArray(rawShapes)) {
        const sanitized = sanitizeInlineBoardRoot(
          rawShapes,
          types,
          isNote,
          isHidden,
          includeHidden,
          rootKey
        );

        notesOut.blocks.push(...sanitized.extractedNoteBlocks);
        notesOut.lines.push(...sanitized.extractedNoteLines);
        notesOut.sources.push(...sanitized.extractedNoteSources);
        notesOut.strippedOffFrameCount += sanitized.strippedOffFrameCount;
        if (sanitized.dropBoard) {
          notesOut.nestedRedactionCount += 1;
          continue;
        }
        sanitizedRoots.set(rootKey, sanitized.shapes);
      }

      out.push(node);
      continue;
    }

    if (isRecord(node.childRoots) && allRoots) {
      for (const rootKey of Object.values(node.childRoots)) {
        if (
          typeof rootKey !== 'string' ||
          rootKey.length === 0 ||
          visitedRoots.has(rootKey)
        ) {
          continue;
        }

        const rootNodes = allRoots[rootKey];

        if (!Array.isArray(rootNodes)) continue;

        visitedRoots.add(rootKey);
        const sanitizedRootNodes = stripNotesRecursively(
          rootNodes,
          types,
          isNote,
          isHidden,
          includeHidden,
          allRoots,
          sanitizedRoots,
          notesOut,
          getHeadingLevel,
          true,
          visitedRoots,
          currentBlockIndex
        );

        sanitizedRoots.set(rootKey, sanitizedRootNodes);
      }
    }

    if (Array.isArray(node.children)) {
      const hasElementChildren = node.children.some(
        (child) => isRecord(child) && typeof child.type === 'string'
      );

      if (hasElementChildren) {
        const nextChildren = stripNotesRecursively(
          node.children as readonly DeckJsonNode[],
          types,
          isNote,
          isHidden,
          includeHidden,
          allRoots,
          sanitizedRoots,
          notesOut,
          getHeadingLevel,
          true,
          visitedRoots,
          currentBlockIndex
        );

        if (nextChildren.length === 0) continue;
        out.push({ ...node, children: nextChildren });
        continue;
      }
    }

    out.push(node);
  }

  return out;
}

export function projectDeck(
  document: DeckDocumentInput,
  options: ProjectDeckOptions = {}
): DeckProjection {
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const splitBy: DeckSplitMode = options.splitBy ?? 'auto';
  const frameOrder: DeckFrameOrder = options.frameOrder ?? 'spatial';
  const defaultStageSize = options.defaultStageSize ?? DEFAULT_DECK_STAGE_SIZE;
  const includeHidden = options.includeHidden ?? false;
  const headingLevels = new Set<number>(options.headingLevels ?? [1, 2]);
  const isNote = options.isSpeakerNote ?? defaultIsSpeakerNote;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;

  const rawChildren = Array.isArray(document.children) ? document.children : [];
  const allRoots = document.roots;

  const footnoteDefsByRef = new Map<
    string,
    Readonly<{ blockIndex: number; node: DeckJsonNode }>
  >();
  const mainBlocks: Array<{ block: DeckJsonNode; index: number }> = [];
  let scanHiddenLevel: number | null = null;

  for (let i = 0; i < rawChildren.length; i += 1) {
    const block = rawChildren[i];

    if (!block) continue;

    const scanLevel = resolveHeadingLevel(
      block,
      types,
      options.getHeadingLevel
    );

    if (scanLevel !== null) {
      const rawTitle = extractDeckNodeText(block).trim();
      const headingHidden = isHidden({ kind: 'document', title: rawTitle });

      if (scanHiddenLevel !== null && scanLevel <= scanHiddenLevel) {
        scanHiddenLevel = null;
      }

      if (headingHidden && scanHiddenLevel === null) {
        scanHiddenLevel = scanLevel;
      }
    } else if (block.type === types.horizontalRule && splitBy === 'hr') {
      scanHiddenLevel = null;
    }

    if (
      block.type === types.footnoteDefinition &&
      typeof block.ref === 'string' &&
      block.ref.length > 0
    ) {
      if (includeHidden || scanHiddenLevel === null) {
        footnoteDefsByRef.set(block.ref, { blockIndex: i, node: block });
      }

      continue;
    }

    mainBlocks.push({ block, index: i });
  }

  const emitted: Array<{
    document: DeckSlideDocument;
    durationSeconds?: number;
    hidden: boolean;
    kind: 'document' | 'frame';
    notesBlocks: DeckJsonNode[];
    notesText: string;
    source: DeckSlideSource;
    stageSize: DeckStageSize;
    title: string;
  }> = [];

  let extractedNoteCount = 0;
  let hiddenSlideCount = 0;
  let strippedOffFrameShapeCount = 0;
  let hiddenHeadingLevel: number | null = null;
  let hiddenHeadingIsSplit = false;
  const expandedBoardRootKeys: string[] = [];
  const draftState: { current: MutableSlideDraft | null } = { current: null };

  const flushCurrent = () => {
    const draft = draftState.current;

    if (!draft) return;

    draftState.current = null;

    const sanitizedRoots = new Map<string, readonly DeckJsonNode[]>();
    const notesOut = {
      blocks: [...draft.notesBlocks],
      lines: [...draft.notesLines],
      nestedRedactionCount: 0,
      sources: [...draft.noteSources],
      strippedOffFrameCount: 0,
    };

    const cleanedBlocks: DeckJsonNode[] = [];
    const keptBlockIndices: number[] = [];

    for (let i = 0; i < draft.blocks.length; i += 1) {
      const block = draft.blocks[i];
      const blockIndex = draft.blockIndices[i];

      if (!block || blockIndex === undefined) continue;

      const cleaned = stripNotesRecursively(
        [block],
        types,
        isNote,
        isHidden,
        includeHidden,
        allRoots,
        sanitizedRoots,
        notesOut,
        options.getHeadingLevel,
        false,
        new Set<string>(),
        blockIndex
      );

      for (const kept of cleaned) {
        cleanedBlocks.push(kept);
        keptBlockIndices.push(blockIndex);
      }
    }

    if (cleanedBlocks.length === 0) {
      strippedOffFrameShapeCount += notesOut.strippedOffFrameCount;
      extractedNoteCount += notesOut.blocks.length - draft.notesBlocks.length;

      return;
    }

    const refs = collectFootnoteRefs(cleanedBlocks, types.footnote);
    const attachedDefs: DeckJsonNode[] = [];
    const attachedDefIndices: number[] = [];

    for (const ref of refs) {
      const def = footnoteDefsByRef.get(ref);

      if (!def) continue;

      const cleanedDefs = stripNotesRecursively(
        [def.node],
        types,
        isNote,
        isHidden,
        includeHidden,
        allRoots,
        sanitizedRoots,
        notesOut,
        options.getHeadingLevel,
        false,
        new Set<string>(),
        def.blockIndex
      );

      for (const keptDef of cleanedDefs) {
        attachedDefs.push(keptDef);
        attachedDefIndices.push(def.blockIndex);
      }
    }

    strippedOffFrameShapeCount += notesOut.strippedOffFrameCount;
    extractedNoteCount += notesOut.blocks.length - draft.notesBlocks.length;

    const finalChildren =
      attachedDefs.length > 0
        ? [...cleanedBlocks, ...attachedDefs]
        : cleanedBlocks;
    const roots = collectReferencedRoots(
      finalChildren,
      allRoots,
      sanitizedRoots
    );
    const slideRecords = collectSlideScopedLiveBlockRecords(
      finalChildren,
      roots,
      document.records
    );

    const blockIds: string[] = [];

    for (const kept of cleanedBlocks) {
      if (typeof kept.id === 'string' && kept.id.length > 0) {
        blockIds.push(kept.id);
      }
    }

    const notesText = notesOut.lines.join('\n\n');
    const durationSeconds =
      draft.durationSeconds ?? extractDurationFromNotes(notesText);

    emitted.push({
      document: {
        children: finalChildren,
        ...(slideRecords ? { records: slideRecords } : {}),
        ...(roots ? { roots } : {}),
      },
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      hidden: draft.hidden,
      kind: 'document',
      notesBlocks: notesOut.blocks,
      notesText,
      source: {
        ...(blockIds[0] ? { anchorBlockId: blockIds[0] } : {}),
        ...(blockIds.length > 0 ? { blockIds } : {}),
        blockIndices: keptBlockIndices,
        ...(attachedDefIndices.length > 0
          ? { footnoteDefBlockIndices: attachedDefIndices }
          : {}),
        ...(notesOut.nestedRedactionCount > 0
          ? { hasNestedRedactions: true }
          : {}),
        ...(notesOut.sources.length > 0
          ? { noteSources: notesOut.sources }
          : {}),
        titleSource: draft.title ? 'heading' : 'fallback',
      },
      stageSize: defaultStageSize,
      title: draft.title,
    });
  };

  const ensureCurrent = (hidden: boolean, title = ''): MutableSlideDraft => {
    if (!draftState.current) {
      draftState.current = {
        blockIndices: [],
        blocks: [],
        hidden,
        notesBlocks: [],
        notesLines: [],
        noteSources: [],
        title,
      };
    }

    return draftState.current;
  };

  const expandBoards = splitBy === 'auto' || splitBy === 'frames';
  const splitOnHeadings = splitBy === 'auto' || splitBy === 'headings';
  const splitOnHr = splitBy === 'auto' || splitBy === 'hr';

  for (let pos = 0; pos < mainBlocks.length; pos += 1) {
    const entry = mainBlocks[pos];

    if (!entry) continue;

    const { block, index } = entry;

    const headingLevel = resolveHeadingLevel(
      block,
      types,
      options.getHeadingLevel
    );

    if (headingLevel !== null) {
      const rawTitle = extractDeckNodeText(block).trim();
      const headingHidden = isHidden({ kind: 'document', title: rawTitle });

      const isSplitHeading = splitOnHeadings && headingLevels.has(headingLevel);

      if (hiddenHeadingLevel !== null && headingLevel <= hiddenHeadingLevel) {
        hiddenHeadingLevel = null;
        hiddenHeadingIsSplit = false;
      }

      if (headingHidden && hiddenHeadingLevel === null) {
        hiddenHeadingLevel = headingLevel;
        hiddenHeadingIsSplit = isSplitHeading;
      }

      const effectiveHidden = hiddenHeadingLevel !== null || headingHidden;

      if (splitBy === 'frames') continue;

      if (
        isSplitHeading &&
        draftState.current &&
        draftState.current.blocks.length > 0
      ) {
        flushCurrent();
      } else if (!isSplitHeading && effectiveHidden && !includeHidden) {
        // Non-splitting hidden subheading (for example `[hidden] h3` inside a
        // visible `h2` slide): drop its subtree without hiding the parent slide.
        continue;
      }

      const parsedHeading = extractTitleDuration(rawTitle);
      const target = ensureCurrent(
        isSplitHeading ? effectiveHidden : false,
        parsedHeading.title
      );

      if (!target.title) target.title = parsedHeading.title;
      if (
        target.durationSeconds === undefined &&
        parsedHeading.durationSeconds !== undefined
      ) {
        target.durationSeconds = parsedHeading.durationSeconds;
      }
      if (isSplitHeading && effectiveHidden) target.hidden = true;
      target.blocks.push(block);
      target.blockIndices.push(index);
      continue;
    }

    if (block.type === types.horizontalRule) {
      if (splitBy === 'frames') continue;
      if (splitOnHr) {
        flushCurrent();
        if (splitBy === 'hr' || !hiddenHeadingIsSplit) {
          hiddenHeadingLevel = null;
          hiddenHeadingIsSplit = false;
        }
      } else {
        const target = ensureCurrent(hiddenHeadingLevel !== null);

        target.blocks.push(block);
        target.blockIndices.push(index);
      }

      continue;
    }

    if (block.type === types.board) {
      const rootKey = getBoardShapesRootKey(block);
      const rawShapes = rootKey ? allRoots?.[rootKey] : undefined;
      const isFramed =
        Array.isArray(rawShapes) && isFramedBoardRoot(rawShapes, types);

      if (expandBoards && rootKey && Array.isArray(rawShapes) && isFramed) {
        flushCurrent();
        if (!expandedBoardRootKeys.includes(rootKey)) {
          expandedBoardRootKeys.push(rootKey);
        }

        const rawFrames: BoardFrameInfo[] = [];

        for (let fi = 0; fi < rawShapes.length; fi += 1) {
          const shape = rawShapes[fi];

          if (!shape) continue;

          const info = readBoardFrame(shape, fi, types, isHidden, rootKey);

          if (info) rawFrames.push(info);
        }

        const boardInHiddenSection = hiddenHeadingLevel !== null;
        const framesToOrder: BoardFrameInfo[] = [];

        for (const frame of rawFrames) {
          const frameHidden = boardInHiddenSection || frame.hidden;

          if (frameHidden && !includeHidden) {
            hiddenSlideCount += 1;
            continue;
          }

          framesToOrder.push(frame);
        }

        const orderedFrames = orderBoardFrames(framesToOrder, frameOrder);

        // Consume consecutive following `details` blocks that target a board frame
        // (`Notes: <Frame Name>`) so they attach to matching frames and never leak
        // onto a subsequent document slide even when the targeted frame is hidden.
        const trailingFrameNotes = new Map<
          string,
          {
            blocks: DeckJsonNode[];
            lines: string[];
            sources: DeckSlideNoteSource[];
          }
        >();

        while (pos + 1 < mainBlocks.length) {
          const nextEntry = mainBlocks[pos + 1];

          if (!nextEntry) break;

          const nextBlock = nextEntry.block;
          const summaryCheck = parseDetailsNoteSummary(nextBlock, types);

          if (!summaryCheck.matched || !summaryCheck.targetFrameName) break;

          pos += 1;
          extractedNoteCount += 1;
          const key = summaryCheck.targetFrameName.toLowerCase();
          const bucket = trailingFrameNotes.get(key) ?? {
            blocks: [],
            lines: [],
            sources: [],
          };

          bucket.blocks.push(nextBlock);
          bucket.sources.push({ blockIndex: nextEntry.index });
          const text = extractNoteTextFromBlock(nextBlock, types);

          if (text.length > 0) bucket.lines.push(text);
          trailingFrameNotes.set(key, bucket);
        }

        for (const frame of orderedFrames) {
          const frameHidden = boardInHiddenSection || frame.hidden;
          const projected = projectSingleFrameShapes(
            rawShapes,
            frame,
            types,
            isNote
          );

          strippedOffFrameShapeCount += projected.strippedOffFrameCount;
          extractedNoteCount += projected.extractedNoteBlocks.length;

          const parsedFrameTitle = extractTitleDuration(frame.name);
          const cleanedFrameTitle = parsedFrameTitle.title;
          const rawFrameKey = frame.name.toLowerCase();
          const cleanedFrameKey = cleanedFrameTitle.toLowerCase();
          const matchedTrailing =
            (rawFrameKey.length > 0
              ? trailingFrameNotes.get(rawFrameKey)
              : undefined) ??
            (cleanedFrameKey.length > 0 && cleanedFrameKey !== rawFrameKey
              ? trailingFrameNotes.get(cleanedFrameKey)
              : undefined);
          const notesBlocks = [
            ...projected.extractedNoteBlocks,
            ...(matchedTrailing?.blocks ?? []),
          ];
          const notesLines = [
            ...projected.extractedNoteLines,
            ...(matchedTrailing?.lines ?? []),
          ];
          const frameNotesText = notesLines.join('\n\n');
          const frameDurationSeconds =
            parsedFrameTitle.durationSeconds ??
            extractDurationFromNotes(frameNotesText);
          const noteSources: DeckSlideNoteSource[] = [
            ...projected.extractedNoteBlocks.map((shape) => ({
              boardRootKey: rootKey,
              ...(typeof shape.shapeId === 'string' && shape.shapeId.length > 0
                ? { shapeId: shape.shapeId }
                : {}),
            })),
            ...(matchedTrailing?.sources ?? []),
          ];

          const frameBoardNode: DeckJsonNode = {
            ...block,
            childRoots: { shapes: rootKey },
            height: frame.size.height,
          };

          const frameRoots = collectReferencedRoots(
            [frameBoardNode],
            allRoots,
            new Map<string, readonly DeckJsonNode[]>([
              [rootKey, projected.shapes],
            ])
          ) ?? { [rootKey]: projected.shapes };

          const frameSlideRecords = collectSlideScopedLiveBlockRecords(
            [frameBoardNode],
            frameRoots,
            document.records
          );

          const frameSlideDocument: DeckSlideDocument = {
            children: [frameBoardNode],
            ...(frameSlideRecords ? { records: frameSlideRecords } : {}),
            roots: frameRoots,
          };

          FRAME_SLIDE_SOURCE.set(frameSlideDocument, {
            block,
            rawShapes,
            records: document.records?.liveBlockStateDoc,
          });

          emitted.push({
            document: frameSlideDocument,
            ...(frameDurationSeconds !== undefined
              ? { durationSeconds: frameDurationSeconds }
              : {}),
            hidden: frameHidden,
            kind: 'frame',
            notesBlocks,
            notesText: frameNotesText,
            source: {
              blockIndices: [index],
              boardRootKey: rootKey,
              frameId: frame.shapeId,
              frameName: frame.name || undefined,
              ...(noteSources.length > 0 ? { noteSources } : {}),
              titleSource: cleanedFrameTitle ? 'frame' : 'fallback',
            },
            stageSize: {
              height: frame.size.height,
              width: frame.size.width,
            },
            title: cleanedFrameTitle || 'Board frame',
          });
        }

        continue;
      }

      if (splitBy === 'frames') continue;

      if (isFramed && (!rootKey || !Array.isArray(rawShapes))) {
        continue;
      }
    }

    if (splitBy === 'frames') continue;

    if (
      hiddenHeadingLevel !== null &&
      !includeHidden &&
      !hiddenHeadingIsSplit &&
      (!draftState.current || !draftState.current.hidden)
    ) {
      continue;
    }

    if (isNote(block, { inBoard: false, types })) {
      extractedNoteCount += 1;
      if (draftState.current) {
        draftState.current.notesBlocks.push(block);
        draftState.current.noteSources.push({ blockIndex: index });
        const text = extractNoteTextFromBlock(block, types);

        if (text.length > 0) draftState.current.notesLines.push(text);
      }

      continue;
    }

    const target = ensureCurrent(hiddenHeadingLevel !== null);

    target.blocks.push(block);
    target.blockIndices.push(index);
  }

  flushCurrent();

  const visibleSlides: DeckSlide[] = [];
  let visibleDocumentSlideCount = 0;

  for (const item of emitted) {
    if (item.hidden && !includeHidden) {
      hiddenSlideCount += 1;
      continue;
    }

    const slideIndex = visibleSlides.length;
    const slideNumber = slideIndex + 1;
    const fallbackTitle = `Slide ${slideNumber}`;
    let { source } = item;

    if (item.kind === 'document') {
      source = {
        ...source,
        documentSlideIndex: visibleDocumentSlideCount,
        ...(expandedBoardRootKeys.length > 0
          ? { excludedBoardRootKeys: expandedBoardRootKeys }
          : {}),
      };
      visibleDocumentSlideCount += 1;
    }

    visibleSlides.push({
      document: item.document,
      ...(item.durationSeconds !== undefined
        ? { durationSeconds: item.durationSeconds }
        : {}),
      hidden: item.hidden,
      id: `slide-${slideNumber}`,
      index: slideIndex,
      kind: item.kind,
      notesBlocks: item.notesBlocks,
      notesText: item.notesText,
      slideNumber,
      source,
      stageSize: item.stageSize,
      title: item.title || fallbackTitle,
    });
  }

  const deckTitle =
    options.title?.trim() || visibleSlides[0]?.title || 'Presentation';

  return {
    slides: visibleSlides,
    stats: {
      extractedNoteCount,
      hiddenSlideCount,
      strippedOffFrameShapeCount,
      totalSourceSlides: visibleSlides.length + hiddenSlideCount,
    },
    title: deckTitle,
  };
}

function isDeckSlide(
  value: DeckSlide | DeckSlideLensTarget
): value is DeckSlide {
  return 'source' in value;
}

function normalizeSlideLensTarget(
  slide: DeckSlide | DeckSlideLensTarget
): DeckSlideLensTarget {
  if (isDeckSlide(slide)) {
    return {
      anchorBlockId: slide.source.anchorBlockId,
      blockIds: slide.source.blockIds,
      boardRootKey: slide.source.boardRootKey,
      documentSlideIndex: slide.source.documentSlideIndex,
      excludedBoardRootKeys: slide.source.excludedBoardRootKeys,
      frameId: slide.source.frameId,
      id: slide.id,
      kind: slide.kind,
      slideIndex: slide.index,
    };
  }

  return slide;
}

/**
 * Return a stable slide identity key that stays constant while editing blocks
 * inside the slide so mounted `<EditorRoot lens={...}>` views preserve focus
 * and selection.
 */
export function getDeckSlideKey(
  slide: DeckSlide | DeckSlideLensTarget
): string {
  const target = normalizeSlideLensTarget(slide);

  if (target.kind === 'frame') {
    return `frame:${target.boardRootKey ?? 'board'}:${target.frameId ?? target.id ?? String(target.slideIndex ?? 0)}`;
  }

  if (target.anchorBlockId) {
    return `block:${target.anchorBlockId}`;
  }

  return `doc:${target.documentSlideIndex ?? target.slideIndex ?? 0}`;
}

function selectDocumentSlideMainIndices(
  children: readonly DeckJsonNode[],
  target: DeckSlideLensTarget,
  options: ProjectDeckOptions
): readonly number[] {
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const splitBy: DeckSplitMode = options.splitBy ?? 'auto';
  const includeHidden = options.includeHidden ?? false;
  const headingLevels = new Set<number>(options.headingLevels ?? [1, 2]);
  const isNote = options.isSpeakerNote ?? defaultIsSpeakerNote;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;
  const excludedBoards = new Set<string>(target.excludedBoardRootKeys);

  if (splitBy === 'frames') return [];

  const footnoteDefIndexByRef = new Map<string, number>();
  const mainBlocks: Array<{ block: DeckJsonNode; index: number }> = [];
  let scanHiddenLevel: number | null = null;

  for (let i = 0; i < children.length; i += 1) {
    const block = children[i];

    if (!block) continue;

    const scanLevel = resolveHeadingLevel(
      block,
      types,
      options.getHeadingLevel
    );

    if (scanLevel !== null) {
      const rawTitle = extractDeckNodeText(block).trim();
      const headingHidden = isHidden({ kind: 'document', title: rawTitle });

      if (scanHiddenLevel !== null && scanLevel <= scanHiddenLevel) {
        scanHiddenLevel = null;
      }

      if (headingHidden && scanHiddenLevel === null) {
        scanHiddenLevel = scanLevel;
      }
    } else if (block.type === types.horizontalRule && splitBy === 'hr') {
      scanHiddenLevel = null;
    }

    if (
      block.type === types.footnoteDefinition &&
      typeof block.ref === 'string' &&
      block.ref.length > 0
    ) {
      if (includeHidden || scanHiddenLevel === null) {
        footnoteDefIndexByRef.set(block.ref, i);
      }
      continue;
    }

    mainBlocks.push({ block, index: i });
  }

  type SlidePartition = {
    blockIds: Set<string>;
    blockIndices: number[];
    blocks: DeckJsonNode[];
    hidden: boolean;
  };

  const partitions: SlidePartition[] = [];
  const state: { current: SlidePartition | null } = { current: null };
  let hiddenHeadingLevel: number | null = null;
  let hiddenHeadingIsSplit = false;

  const flush = () => {
    if (!state.current) return;
    if (state.current.blockIndices.length > 0) {
      partitions.push(state.current);
    }
    state.current = null;
  };

  const ensure = (hidden: boolean): SlidePartition => {
    if (!state.current) {
      state.current = {
        blockIds: new Set<string>(),
        blockIndices: [],
        blocks: [],
        hidden,
      };
    }

    return state.current;
  };

  const pushBlock = (
    partition: SlidePartition,
    block: DeckJsonNode,
    index: number
  ) => {
    partition.blocks.push(block);
    partition.blockIndices.push(index);
    if (typeof block.id === 'string' && block.id.length > 0) {
      partition.blockIds.add(block.id);
    }
  };

  const expandBoards = splitBy === 'auto';
  const splitOnHeadings = splitBy === 'auto' || splitBy === 'headings';
  const splitOnHr = splitBy === 'auto' || splitBy === 'hr';

  for (let pos = 0; pos < mainBlocks.length; pos += 1) {
    const entry = mainBlocks[pos];

    if (!entry) continue;

    const { block, index } = entry;
    const headingLevel = resolveHeadingLevel(
      block,
      types,
      options.getHeadingLevel
    );

    if (headingLevel !== null) {
      const rawTitle = extractDeckNodeText(block).trim();
      const headingHidden = isHidden({ kind: 'document', title: rawTitle });
      const isSplitHeading = splitOnHeadings && headingLevels.has(headingLevel);

      if (hiddenHeadingLevel !== null && headingLevel <= hiddenHeadingLevel) {
        hiddenHeadingLevel = null;
        hiddenHeadingIsSplit = false;
      }

      if (headingHidden && hiddenHeadingLevel === null) {
        hiddenHeadingLevel = headingLevel;
        hiddenHeadingIsSplit = isSplitHeading;
      }

      const effectiveHidden = hiddenHeadingLevel !== null || headingHidden;

      if (isSplitHeading && state.current && state.current.blocks.length > 0) {
        flush();
      } else if (!isSplitHeading && effectiveHidden && !includeHidden) {
        continue;
      }

      const partition = ensure(isSplitHeading ? effectiveHidden : false);

      if (isSplitHeading && effectiveHidden) partition.hidden = true;
      pushBlock(partition, block, index);
      continue;
    }

    if (block.type === types.horizontalRule) {
      if (splitOnHr) {
        flush();
        if (splitBy === 'hr' || !hiddenHeadingIsSplit) {
          hiddenHeadingLevel = null;
          hiddenHeadingIsSplit = false;
        }
      } else {
        pushBlock(ensure(hiddenHeadingLevel !== null), block, index);
      }
      continue;
    }

    if (block.type === types.board && expandBoards) {
      const rootKey = getBoardShapesRootKey(block);

      if (rootKey && excludedBoards.has(rootKey)) {
        flush();
        while (pos + 1 < mainBlocks.length) {
          const nextEntry = mainBlocks[pos + 1];

          if (!nextEntry) break;
          const summaryCheck = parseDetailsNoteSummary(nextEntry.block, types);

          if (!summaryCheck.matched || !summaryCheck.targetFrameName) break;
          pos += 1;
        }
        continue;
      }
    }

    if (
      hiddenHeadingLevel !== null &&
      !includeHidden &&
      !hiddenHeadingIsSplit &&
      (!state.current || !state.current.hidden)
    ) {
      continue;
    }

    if (isNote(block, { inBoard: false, types })) {
      continue;
    }

    pushBlock(ensure(hiddenHeadingLevel !== null), block, index);
  }

  flush();

  const visiblePartitions = includeHidden
    ? partitions
    : partitions.filter((partition) => !partition.hidden);

  let matched: SlidePartition | undefined;

  const { anchorBlockId } = target;

  if (anchorBlockId) {
    matched = visiblePartitions.find((partition) =>
      partition.blockIds.has(anchorBlockId)
    );
  }

  if (!matched && target.blockIds && target.blockIds.length > 0) {
    for (const id of target.blockIds) {
      const found = visiblePartitions.find((partition) =>
        partition.blockIds.has(id)
      );

      if (found) {
        matched = found;
        break;
      }
    }
  }

  const hasIdAnchor = Boolean(
    target.anchorBlockId || (target.blockIds && target.blockIds.length > 0)
  );

  if (!matched && !hasIdAnchor) {
    const fallbackIdx = target.documentSlideIndex ?? target.slideIndex ?? 0;

    matched = visiblePartitions[fallbackIdx];
  }

  if (!matched) return [];

  const selected = new Set<number>(matched.blockIndices);
  const refs = collectFootnoteRefs(matched.blocks, types.footnote);

  for (const ref of refs) {
    const defIndex = footnoteDefIndexByRef.get(ref);

    if (defIndex !== undefined) selected.add(defIndex);
  }

  return [...selected].sort((a, b) => a - b);
}

function isBoardShapesRoot(
  children: readonly DeckJsonNode[],
  types: DeckNodeTypes
): boolean {
  for (const node of children) {
    if (
      node.type === types.boardFrame ||
      node.type === types.boardNote ||
      node.type === types.boardArrow
    ) {
      return true;
    }
  }

  return false;
}

function selectInlineBoardRootIndices(
  shapes: readonly DeckJsonNode[],
  types: DeckNodeTypes,
  isNote: (node: DeckJsonNode, context: DeckSpeakerNoteContext) => boolean,
  isHidden: (candidate: DeckHiddenSlideCandidate) => boolean,
  includeHidden: boolean,
  boardRootKey: string
): readonly number[] {
  const frames = new Map<string, BoardFrameInfo>();

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];

    if (!shape) continue;
    const info = readBoardFrame(shape, i, types, isHidden, boardRootKey);

    if (info) frames.set(info.shapeId, info);
  }

  const hasAnyFrame = frames.size > 0 || isFramedBoardRoot(shapes, types);
  const visibleFrameIds = new Set<string>();

  for (const [id, info] of frames) {
    if (includeHidden || !info.hidden) visibleFrameIds.add(id);
  }

  if (hasAnyFrame && visibleFrameIds.size === 0) return [];

  const keptIndices: number[] = [];
  const keptIds = new Set<string>();
  const shapeFrameById = new Map<string, string>();
  const candidateArrows: Array<{ index: number; shape: DeckJsonNode }> = [];

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];

    if (!shape) continue;
    if (shape.type === types.boardArrow) {
      candidateArrows.push({ index: i, shape });
      continue;
    }

    if (shape.type === types.boardFrame) {
      const id =
        typeof shape.shapeId === 'string' && shape.shapeId.length > 0
          ? shape.shapeId
          : `frame-${i}`;

      if (visibleFrameIds.has(id)) {
        keptIndices.push(i);
        keptIds.add(id);
        shapeFrameById.set(id, id);
      }
      continue;
    }

    if (
      hasAnyFrame &&
      (!isFramedShapePlace(shape.place) ||
        !visibleFrameIds.has(shape.place.frame))
    ) {
      continue;
    }

    if (isNote(shape, { inBoard: true, types })) {
      continue;
    }

    keptIndices.push(i);
    if (typeof shape.shapeId === 'string' && shape.shapeId.length > 0) {
      keptIds.add(shape.shapeId);
      if (isFramedShapePlace(shape.place)) {
        shapeFrameById.set(shape.shapeId, shape.place.frame);
      }
    }
  }

  const resolveArrowEndVisibleFrame = (end: ArrowEndValue): string | null => {
    if (isBoundArrowEnd(end)) {
      return shapeFrameById.get(end.shape) ?? null;
    }

    for (const frameId of visibleFrameIds) {
      const info = frames.get(frameId);

      if (info && pointInsideFrame(end, info)) return frameId;
    }

    return null;
  };

  for (const { index, shape: arrow } of candidateArrows) {
    if (!isArrowEnd(arrow.start) || !isArrowEnd(arrow.end)) continue;

    const startMissing =
      isBoundArrowEnd(arrow.start) && !keptIds.has(arrow.start.shape);
    const endMissing =
      isBoundArrowEnd(arrow.end) && !keptIds.has(arrow.end.shape);

    if (startMissing || endMissing) continue;

    if (hasAnyFrame) {
      const startFrame = resolveArrowEndVisibleFrame(arrow.start);
      const endFrame = resolveArrowEndVisibleFrame(arrow.end);

      if (!startFrame || !endFrame || startFrame !== endFrame) continue;
    }

    keptIndices.push(index);
  }

  return keptIndices.sort((a, b) => a - b);
}

function selectFrameBoardMainIndices(
  children: readonly DeckJsonNode[],
  boardRootKey: string,
  options: ProjectDeckOptions
): readonly number[] {
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const includeHidden = options.includeHidden ?? false;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;
  const splitBy: DeckSplitMode = options.splitBy ?? 'auto';
  let hiddenHeadingLevel: number | null = null;

  for (let i = 0; i < children.length; i += 1) {
    const block = children[i];

    if (!block) continue;

    const headingLevel = resolveHeadingLevel(
      block,
      types,
      options.getHeadingLevel
    );

    if (headingLevel !== null) {
      const rawTitle = extractDeckNodeText(block).trim();
      const headingHidden = isHidden({ kind: 'document', title: rawTitle });

      if (hiddenHeadingLevel !== null && headingLevel <= hiddenHeadingLevel) {
        hiddenHeadingLevel = null;
      }

      if (headingHidden && hiddenHeadingLevel === null) {
        hiddenHeadingLevel = headingLevel;
      }
      continue;
    }

    if (block.type === types.horizontalRule && splitBy === 'hr') {
      hiddenHeadingLevel = null;
      continue;
    }

    if (block.type === types.board) {
      const rootKey = getBoardShapesRootKey(block);

      if (rootKey === boardRootKey) {
        if (!includeHidden && hiddenHeadingLevel !== null) return [];

        return [i];
      }
    }
  }

  return [];
}

function selectSingleFrameBoardIndices(
  shapes: readonly DeckJsonNode[],
  frameId: string,
  boardRootKey: string,
  options: ProjectDeckOptions
): readonly number[] {
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const includeHidden = options.includeHidden ?? false;
  const isNote = options.isSpeakerNote ?? defaultIsSpeakerNote;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;

  let targetFrame: BoardFrameInfo | null = null;
  let targetFrameIndex = -1;

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];

    if (!shape) continue;
    const info = readBoardFrame(shape, i, types, isHidden, boardRootKey);

    if (info && info.shapeId === frameId) {
      targetFrame = info;
      targetFrameIndex = i;
      break;
    }
  }

  if (!targetFrame || (targetFrame.hidden && !includeHidden)) return [];

  const keptIndices: number[] = [targetFrameIndex];
  const keptMemberIds = new Set<string>([targetFrame.shapeId]);
  const candidateArrows: Array<{ index: number; shape: DeckJsonNode }> = [];

  for (let i = 0; i < shapes.length; i += 1) {
    if (i === targetFrameIndex) continue;
    const shape = shapes[i];

    if (!shape || shape.type === types.boardFrame) continue;
    if (shape.type === types.boardArrow) {
      candidateArrows.push({ index: i, shape });
      continue;
    }

    if (
      !isFramedShapePlace(shape.place) ||
      shape.place.frame !== targetFrame.shapeId
    ) {
      continue;
    }

    if (isNote(shape, { inBoard: true, types })) {
      continue;
    }

    keptIndices.push(i);
    if (typeof shape.shapeId === 'string' && shape.shapeId.length > 0) {
      keptMemberIds.add(shape.shapeId);
    }
  }

  for (const { index, shape: arrow } of candidateArrows) {
    if (!isArrowEnd(arrow.start) || !isArrowEnd(arrow.end)) continue;

    const startOk = isBoundArrowEnd(arrow.start)
      ? keptMemberIds.has(arrow.start.shape)
      : pointInsideFrame(arrow.start, targetFrame);
    const endOk = isBoundArrowEnd(arrow.end)
      ? keptMemberIds.has(arrow.end.shape)
      : pointInsideFrame(arrow.end, targetFrame);

    if (startOk && endOk) {
      keptIndices.push(index);
    }
  }

  return keptIndices.sort((a, b) => a - b);
}

/**
 * Select the visible top-level block indices for `root` belonging to one
 * projected slide while excluding speaker notes, `[draft]`/`[hidden]` sections,
 * other slides, and off-frame board scratchpads. Pure and zero-dependency so
 * both client lenses and server/worker bundles share identical selection rules.
 */
export function selectDeckSlideRootIndices(
  children: readonly DeckJsonNode[],
  root: string,
  slide: DeckSlide | DeckSlideLensTarget,
  options: ProjectDeckOptions = {}
): readonly number[] {
  const target = normalizeSlideLensTarget(slide);
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const includeHidden = options.includeHidden ?? false;
  const isNote = options.isSpeakerNote ?? defaultIsSpeakerNote;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;

  if (target.kind === 'frame') {
    if (!target.boardRootKey || !target.frameId) return [];
    if (root === 'main') {
      return selectFrameBoardMainIndices(
        children,
        target.boardRootKey,
        options
      );
    }
    if (root === target.boardRootKey) {
      return selectSingleFrameBoardIndices(
        children,
        target.frameId,
        target.boardRootKey,
        options
      );
    }

    return children.map((_, idx) => idx);
  }

  if (root === 'main') {
    return selectDocumentSlideMainIndices(children, target, options);
  }

  if (isBoardShapesRoot(children, types)) {
    return selectInlineBoardRootIndices(
      children,
      types,
      isNote,
      isHidden,
      includeHidden,
      root
    );
  }

  return children.map((_, idx) => idx);
}
