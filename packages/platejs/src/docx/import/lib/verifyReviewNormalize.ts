import { type Descendant, isElementNode } from '../../../core';
import type {
  EditorDocumentRecords,
  EditorStateSchemaApi,
} from '../../internal/plateAdapter.internal';
import type { ElementDecoderEntry } from './verifyReviewAdmission.internal';
import {
  extractRecordNode,
  forEachReserveRecordNode,
  isPlainRecord,
  walkOverEntries,
  canonicalizeValue,
  canonicalAlign,
  canonicalColor,
  createInlineTokenCollector,
  type InlineToken,
  normalizeLatex,
} from './verifyReviewMatcher.internal';

const ALLOWED_VERDICT_KEYS = new Set([
  'change',
  'changeId',
  'decision',
  'order',
  'outcome',
]);

const ALLOWED_VERDICT_OUTCOMES = new Set(['accepted', 'contested', 'rejected']);

const isPositiveSafeInt = (value: unknown, max?: number): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 1 &&
  (max === undefined || value <= max);

export const hasPendingMarks = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    (n) =>
      ('authored' in n && n.authored !== undefined) ||
      (isElementNode(n) && hasPendingMarks(n.children))
  );

const hasAnyReviewRecords = (
  records: EditorDocumentRecords | undefined
): boolean =>
  Boolean(
    records &&
    Object.values(records).some(
      (set) =>
        Boolean(set) && typeof set === 'object' && Object.keys(set).length > 0
    )
  );

const parseValidVerdictChange = (
  verdictKey: string,
  entry: unknown,
  maxOrder: number
): string | null => {
  if (!verdictKey) return null;
  if (entry === 'accepted' || entry === 'rejected') return verdictKey;
  if (!isPlainRecord(entry)) return null;
  if (Object.keys(entry).some((key) => !ALLOWED_VERDICT_KEYS.has(key))) {
    return null;
  }
  if (typeof entry.change !== 'string' || entry.change.length === 0) {
    return null;
  }
  if (entry.changeId !== undefined && entry.changeId !== entry.change) {
    return null;
  }
  if (
    entry.outcome !== undefined &&
    (typeof entry.outcome !== 'string' ||
      !ALLOWED_VERDICT_OUTCOMES.has(entry.outcome))
  ) {
    return null;
  }
  if (entry.decision !== undefined && typeof entry.decision !== 'string') {
    return null;
  }
  if (entry.outcome === undefined && entry.decision === undefined) return null;
  if (entry.order !== undefined && !isPositiveSafeInt(entry.order, maxOrder)) {
    return null;
  }

  return entry.change;
};

export const admitsZeroRevisionRecords = (
  records: EditorDocumentRecords | undefined
): boolean => {
  if (!records) return true;
  const verdicts = records['authored-verdicts'];

  if (
    verdicts &&
    typeof verdicts === 'object' &&
    Object.entries(verdicts).some(
      ([verdictKey, entry]) => !parseValidVerdictChange(verdictKey, entry, 0)
    )
  ) {
    return false;
  }

  return Object.entries(records).every(
    ([bucketKey, bucket]) =>
      bucketKey === 'authored-verdicts' ||
      !bucket ||
      typeof bucket !== 'object' ||
      Object.keys(bucket).length === 0
  );
};

const hasChangeIn = (
  set: Record<string, Record<string, unknown>> | undefined,
  allowed: ReadonlySet<string>
): boolean =>
  !set ||
  typeof set !== 'object' ||
  Object.values(set).every(
    (entry) =>
      isPlainRecord(entry) &&
      typeof entry.change === 'string' &&
      allowed.has(entry.change)
  );

export const verifyReviewRecordInvariants = (
  reviewChildren: readonly Descendant[],
  records: EditorDocumentRecords | undefined
): boolean => {
  if (!hasAnyReviewRecords(records)) return true;

  const liveChanges = new Set<string>();
  const liveCtxIds = new Set<string>();
  const recordEntryRefs = (rec: Record<string, unknown>) => {
    if (typeof rec.change === 'string') liveChanges.add(rec.change);
    if (typeof rec.ctx === 'string') liveCtxIds.add(rec.ctx);
  };

  const collectLiveRefs = (nodes: readonly Descendant[]): void => {
    for (const node of nodes) {
      const record = node as Record<string, unknown>;

      if (Array.isArray(record.authored)) {
        for (const member of record.authored) {
          if (!isPlainRecord(member)) continue;
          recordEntryRefs(member);
          walkOverEntries(member.over, (rec) => {
            recordEntryRefs(rec);
            if (isPlainRecord(rec.member)) recordEntryRefs(rec.member);
          });
          if (member.kind === 'reserve') {
            const reserveNode = extractRecordNode(member);

            if (reserveNode) collectLiveRefs([reserveNode]);
          }
        }
      }
      if (isElementNode(node)) collectLiveRefs(node.children);
    }
  };

  collectLiveRefs(reviewChildren);
  forEachReserveRecordNode(records, (node) => {
    collectLiveRefs([node]);
  });

  const contexts = records?.['authored-contexts'];

  if (contexts && typeof contexts === 'object') {
    const reachableCtxIds = new Set<string>();
    const queue = [...liveCtxIds];

    while (queue.length > 0) {
      const ctxId = queue.pop();

      if (!ctxId || reachableCtxIds.has(ctxId)) continue;
      const entry = contexts[ctxId];

      if (!entry || typeof entry !== 'object') continue;
      reachableCtxIds.add(ctxId);
      const rec = entry as Record<string, unknown>;

      if (typeof rec.base === 'string') queue.push(rec.base);
      if (isPlainRecord(rec.member) && typeof rec.member.change === 'string') {
        liveChanges.add(rec.member.change);
      }
    }
    if (Object.keys(contexts).some((key) => !reachableCtxIds.has(key))) {
      return false;
    }
  }

  if (
    !hasChangeIn(records?.['authored-reserves'], liveChanges) ||
    !hasChangeIn(records?.['authored-landed'], liveChanges)
  ) {
    return false;
  }

  const meta = records?.['authored-meta'];

  if (
    meta &&
    typeof meta === 'object' &&
    Object.keys(meta).some((changeId) => !liveChanges.has(changeId))
  ) {
    return false;
  }

  const events = records?.['authored-events'];
  const eventEntries =
    events && typeof events === 'object' ? Object.values(events) : [];
  const verdicts = records?.['authored-verdicts'];

  if (
    verdicts &&
    typeof verdicts === 'object' &&
    Object.entries(verdicts).some(
      ([verdictKey, entry]) =>
        !parseValidVerdictChange(verdictKey, entry, eventEntries.length)
    )
  ) {
    return false;
  }

  if (eventEntries.length === 0) return true;

  const nodeAuthorsByChange = new Map<string, Set<string>>();
  const collectChangeAuthors = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectChangeAuthors(item);

      return;
    }
    if (!value || typeof value !== 'object') return;
    const rec = value as Record<string, unknown>;

    if (typeof rec.change === 'string' && typeof rec.author === 'string') {
      let set = nodeAuthorsByChange.get(rec.change);

      if (!set) {
        set = new Set();
        nodeAuthorsByChange.set(rec.change, set);
      }
      set.add(rec.author);
    }
    for (const key of ['authored', 'over', 'children'] as const) {
      if (Array.isArray(rec[key])) collectChangeAuthors(rec[key]);
    }
    if (rec.member) collectChangeAuthors(rec.member);
  };

  collectChangeAuthors(reviewChildren);
  if (contexts && typeof contexts === 'object') {
    collectChangeAuthors(Object.values(contexts));
  }

  const scopeClocks = new Map<string, Set<number>>();

  for (const entry of eventEntries) {
    if (
      !isPlainRecord(entry) ||
      typeof entry.author !== 'string' ||
      typeof entry.change !== 'string' ||
      !liveChanges.has(entry.change) ||
      typeof entry.scope !== 'string' ||
      !isPositiveSafeInt(entry.clock) ||
      !isPositiveSafeInt(entry.lamport, eventEntries.length) ||
      !nodeAuthorsByChange.get(entry.change)?.has(entry.author)
    ) {
      return false;
    }
    let clocks = scopeClocks.get(entry.scope);

    if (!clocks) {
      clocks = new Set<number>();
      scopeClocks.set(entry.scope, clocks);
    }
    if (clocks.has(entry.clock)) return false;
    clocks.add(entry.clock);
  }
  for (const entry of eventEntries) {
    const rec = entry as Record<string, unknown>;
    const scopeMax = scopeClocks.get(rec.scope as string)?.size ?? 0;

    if ((rec.clock as number) > scopeMax) return false;
    if (rec.vv && typeof rec.vv === 'object') {
      for (const [seenScope, seenClock] of Object.entries(
        rec.vv as Record<string, unknown>
      )) {
        if (
          !isPositiveSafeInt(seenClock, scopeClocks.get(seenScope)?.size ?? 0)
        ) {
          return false;
        }
      }
    }
  }

  return true;
};

type NormalizedListLevelEntry = Readonly<{
  extra: string | undefined;
  label: string | undefined;
  restartAfter: number | undefined;
  start: number | undefined;
  style: string | undefined;
}>;

type RawOrParsed<T> = Readonly<{
  raw: string | undefined;
  value: T | undefined;
}>;

type TwipScalar = RawOrParsed<number>;

type NormalizedTabStop = Readonly<{
  alignment: string;
  positionPx: number;
}>;

type NormalizedTabStops = RawOrParsed<readonly NormalizedTabStop[]>;

const INVALID = Symbol('invalid');
const EMPTY_RAW_OR_PARSED: RawOrParsed<never> = {
  raw: undefined,
  value: undefined,
};

const rawOrParsed = <T>(
  value: unknown,
  parse: (v: unknown) => T | undefined | typeof INVALID
): RawOrParsed<T> => {
  if (value === undefined) return EMPTY_RAW_OR_PARSED;
  const parsed = parse(value);

  return parsed === INVALID
    ? { raw: JSON.stringify(canonicalizeValue(value)), value: undefined }
    : { raw: undefined, value: parsed };
};

const approxMatch = (a: number, b: number, tolerance: number): boolean =>
  Math.abs(a - b) <= tolerance;

const rawOrParsedMatch = <T>(
  a: RawOrParsed<T> | undefined,
  b: RawOrParsed<T> | undefined,
  eq: (x: T, y: T) => boolean
): boolean => {
  const left = a ?? EMPTY_RAW_OR_PARSED;
  const right = b ?? EMPTY_RAW_OR_PARSED;

  if (left.raw !== right.raw) return false;
  if (left.value === undefined) return right.value === undefined;

  return right.value !== undefined && eq(left.value, right.value);
};

const defaultListStyleForType = (
  listType: string | undefined
): string | undefined =>
  listType === 'numbered'
    ? 'decimal'
    : listType === 'bulleted'
      ? 'disc'
      : undefined;

const canonicalListStyle = (
  listType: string | undefined,
  listStyle: unknown,
  listLevels: unknown,
  indent: number
): string | undefined => {
  if (typeof listStyle === 'string' && listStyle.length > 0) {
    return listStyle;
  }
  if (
    listType &&
    listLevels &&
    typeof listLevels === 'object' &&
    !Array.isArray(listLevels)
  ) {
    const levelEntry = (listLevels as Record<string, unknown>)[
      String(Math.max(1, indent))
    ];

    if (
      levelEntry &&
      typeof levelEntry === 'object' &&
      !Array.isArray(levelEntry)
    ) {
      const levelStyle = (levelEntry as Record<string, unknown>).style;

      if (typeof levelStyle === 'string' && levelStyle.length > 0) {
        return levelStyle;
      }
    }
  }

  return defaultListStyleForType(listType);
};

const parseListLevels = (
  value: unknown
): RawOrParsed<Readonly<Record<string, NormalizedListLevelEntry>>> =>
  rawOrParsed(value, (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return INVALID;
    const levels: Record<string, NormalizedListLevelEntry> = {};

    for (const key of Object.keys(v).sort()) {
      const entry = (v as Record<string, unknown>)[key];

      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return INVALID;
      }
      const rec = entry as Record<string, unknown>;
      const extraRecord: Record<string, unknown> = {};
      let label: string | undefined;
      let restartAfter: number | undefined;
      let start: number | undefined;
      let style: string | undefined;

      for (const prop of Object.keys(rec).sort()) {
        const val = rec[prop];

        if (val === undefined) continue;
        if (prop === 'label' && typeof val === 'string') {
          if (val !== `%${key}.`) label = val;
        } else if (
          prop === 'start' &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          if (val !== 1) start = val;
        } else if (
          prop === 'restartAfter' &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          restartAfter = val;
        } else if (
          prop === 'style' &&
          typeof val === 'string' &&
          val.length > 0
        ) {
          style = val;
        } else {
          extraRecord[prop] = canonicalizeValue(val);
        }
      }
      const extra =
        Object.keys(extraRecord).length > 0
          ? JSON.stringify(extraRecord)
          : undefined;

      if (
        label !== undefined ||
        restartAfter !== undefined ||
        start !== undefined ||
        style !== undefined ||
        extra !== undefined
      ) {
        levels[key] = { extra, label, restartAfter, start, style };
      }
    }

    return Object.keys(levels).length > 0 ? levels : undefined;
  });

const parseTwipScalar = (value: unknown): TwipScalar =>
  rawOrParsed(value, (v) =>
    typeof v === 'number' && Number.isFinite(v) ? v : INVALID
  );

const twipScalarMatch = (
  a: TwipScalar | undefined,
  b: TwipScalar | undefined
): boolean => rawOrParsedMatch(a, b, (x, y) => approxMatch(x, y, 0.1));

const parseNormalizedTabStops = (value: unknown): NormalizedTabStops =>
  rawOrParsed(value, (v) => {
    if (!Array.isArray(v)) return INVALID;
    const stops: NormalizedTabStop[] = [];

    for (const item of v) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return INVALID;
      }
      const rec = item as Record<string, unknown>;
      const keys = Object.keys(rec).filter((k) => rec[k] !== undefined);

      if (
        keys.length !== 2 ||
        typeof rec.alignment !== 'string' ||
        typeof rec.positionPx !== 'number' ||
        !Number.isFinite(rec.positionPx)
      ) {
        return INVALID;
      }
      stops.push({ alignment: rec.alignment, positionPx: rec.positionPx });
    }

    return stops.length > 0 ? stops : undefined;
  });

const tabStopsMatch = (
  a: NormalizedTabStops | undefined,
  b: NormalizedTabStops | undefined
): boolean =>
  rawOrParsedMatch(
    a,
    b,
    (x, y) =>
      x.length === y.length &&
      x.every(
        (stop, idx) =>
          stop.alignment === y[idx].alignment &&
          approxMatch(stop.positionPx, y[idx].positionPx, 0.1)
      )
  );

const parseColumnWidths = (value: unknown): RawOrParsed<readonly number[]> =>
  rawOrParsed(value, (v) =>
    Array.isArray(v) &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
      ? (v as number[])
      : INVALID
  );

const columnWidthsMatch = (
  a: RawOrParsed<readonly number[]> | undefined,
  b: RawOrParsed<readonly number[]> | undefined
): boolean => {
  const left = a ?? EMPTY_RAW_OR_PARSED;
  const right = b ?? EMPTY_RAW_OR_PARSED;

  if (left.raw !== right.raw) return false;
  if (left.value === undefined) return true;

  const rightValues = right.value;

  return (
    rightValues !== undefined &&
    left.value.length === rightValues.length &&
    left.value.every((w, idx) => approxMatch(w, rightValues[idx], 3))
  );
};

const parsePxNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string' && /^\d+(?:\.\d+)?px$/i.test(value.trim())) {
    const parsed = Number.parseFloat(value);

    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }

  return undefined;
};

const nonPxDimension = (value: unknown): string | undefined =>
  value === undefined || parsePxNumber(value) !== undefined
    ? undefined
    : JSON.stringify(canonicalizeValue(value));

const effectiveImageDimensions = (
  record: Record<string, unknown>
): Readonly<{
  height: number | undefined;
  rawHeight: string | undefined;
  rawWidth: string | undefined;
  width: number | undefined;
}> => {
  const naturalWidth = parsePxNumber(record.naturalWidth);
  const naturalHeight = parsePxNumber(record.naturalHeight);
  const width = parsePxNumber(record.width) ?? naturalWidth;
  const height =
    parsePxNumber(record.height) ??
    (width !== undefined &&
    naturalWidth !== undefined &&
    naturalHeight !== undefined
      ? Math.round((width / naturalWidth) * naturalHeight)
      : naturalHeight);

  return {
    height,
    rawHeight: nonPxDimension(record.height),
    rawWidth: nonPxDimension(record.width),
    width,
  };
};

const imageDimensionsMatch = (
  reviewDim: number | undefined,
  wordDim: number | undefined
): boolean =>
  reviewDim === undefined ||
  (wordDim !== undefined && approxMatch(reviewDim, wordDim, 2));

type ReviewNormalizeContext = Readonly<{
  defaultBlockType: string;
  editorSchema: EditorStateSchemaApi;
  generated: Readonly<{
    element: ReadonlySet<string>;
    text: ReadonlySet<string>;
  }>;
  imageDecoders: readonly ElementDecoderEntry[];
}>;

export const TWIP_BLOCK_KEYS = [
  'firstLineIndent',
  'indentEnd',
  'indentStart',
  'spaceAfter',
  'spaceBefore',
] as const;

const BLOCK_CHECKED_OR_EPHEMERAL_KEYS = new Set([
  'align',
  'alt',
  'authored',
  'backgroundColor',
  'caption',
  'checked',
  'children',
  'colSizes',
  'colSpan',
  'columnWidths',
  'firstLineIndent',
  'height',
  'heightPx',
  'id',
  'indent',
  'indentEnd',
  'indentStart',
  'latex',
  'level',
  'lineHeight',
  'listId',
  'listLevels',
  'listRestart',
  'listStyle',
  'listType',
  'naturalHeight',
  'naturalWidth',
  'ref',
  'rowSpan',
  'size',
  'spaceAfter',
  'spaceBefore',
  'tabStops',
  'textAlign',
  'type',
  'url',
  'width',
  'widthPx',
]);

type NormalizedBlock = Readonly<{
  alt?: string;
  backgroundColor: string;
  checked?: boolean;
  children: readonly NormalizedBlock[];
  colSpan: number;
  columnWidths?: RawOrParsed<readonly number[]>;
  firstLineIndent?: TwipScalar;
  ignoreIndent: boolean;
  imageHeight?: number;
  imageRawHeight?: string;
  imageRawWidth?: string;
  imageWidth?: number;
  indent: number;
  indentEnd?: TwipScalar;
  indentStart?: TwipScalar;
  inlines: readonly InlineToken[];
  isLeaf: boolean;
  latex?: string;
  level?: number;
  lineHeight?: number;
  listLevels?: RawOrParsed<Readonly<Record<string, NormalizedListLevelEntry>>>;
  listRestart?: number;
  listStyle?: string;
  listType?: string;
  otherProps: string;
  ref?: string;
  rowSpan: number;
  spaceAfter?: TwipScalar;
  spaceBefore?: TwipScalar;
  tabStops?: NormalizedTabStops;
  textAlign: string;
  type: string;
  url?: string;
}>;

const listLevelsMatch = (a: NormalizedBlock, b: NormalizedBlock): boolean => {
  if (a.listLevels?.raw !== b.listLevels?.raw) return false;
  const aLevels = a.listLevels?.value;

  if (aLevels === undefined) return true;
  const bLevels = b.listLevels?.value;
  const defaultStyle = defaultListStyleForType(a.listType);
  const depthKey = String(Math.max(1, a.indent));
  const keys = new Set([
    ...Object.keys(aLevels),
    ...(bLevels ? Object.keys(bLevels) : []),
  ]);

  for (const key of keys) {
    const aEntry = aLevels[key];
    const bEntry = bLevels?.[key];

    if (!aEntry) {
      if (!bEntry) continue;
      // ooxmlBuilder pads omitted levels 1..9 with default format/label/start.
      if (
        bEntry.extra !== undefined ||
        bEntry.label !== undefined ||
        bEntry.start !== undefined ||
        bEntry.restartAfter !== undefined ||
        (bEntry.style !== undefined && bEntry.style !== defaultStyle)
      ) {
        return false;
      }
      continue;
    }
    if (
      aEntry.extra !== bEntry?.extra ||
      aEntry.label !== bEntry?.label ||
      aEntry.start !== bEntry?.start ||
      aEntry.restartAfter !== bEntry?.restartAfter
    ) {
      return false;
    }
    const aStyle =
      aEntry.style ??
      (key === depthKey ? a.listStyle : undefined) ??
      defaultStyle;
    const bStyle =
      bEntry?.style ??
      (key === depthKey ? b.listStyle : undefined) ??
      defaultStyle;

    if (aStyle !== bStyle) return false;
  }

  return true;
};

export const createReviewTreeNormalizer = ({
  defaultBlockType,
  editorSchema,
  generated,
  imageDecoders,
}: ReviewNormalizeContext) => {
  const collectInlines = createInlineTokenCollector(
    editorSchema,
    generated.element
  );

  const isNormalizedListedNonPlainQuote = (block: NormalizedBlock): boolean => {
    const first =
      block.type === 'blockquote' && block.listType !== undefined
        ? block.children[0]
        : undefined;

    return Boolean(
      first && (first.type !== defaultBlockType || first.listType !== undefined)
    );
  };

  const otherBlockPropsOf = (record: Record<string, unknown>): string => {
    const payload: Record<string, unknown> = {};

    for (const key of Object.keys(record).sort()) {
      if (
        BLOCK_CHECKED_OR_EPHEMERAL_KEYS.has(key) ||
        generated.element.has(key)
      ) {
        continue;
      }
      const value = record[key];

      if (value !== undefined) {
        payload[key] = canonicalizeValue(value);
      }
    }

    return Object.keys(payload).length > 0 ? JSON.stringify(payload) : '';
  };

  const makeNormalizedBlock = (
    fields: Partial<NormalizedBlock>
  ): NormalizedBlock => ({
    backgroundColor: '',
    children: [],
    colSpan: 1,
    ignoreIndent: false,
    indent: 0,
    inlines: [],
    isLeaf: true,
    otherProps: '',
    rowSpan: 1,
    textAlign: '',
    type: defaultBlockType,
    ...fields,
  });

  const sharedBlockFields = (
    record: Record<string, unknown>,
    nodeType: string,
    listType: string | undefined,
    ignoreIndent: boolean
  ): Partial<NormalizedBlock> => {
    const indent =
      typeof record.indent === 'number' && record.indent > 0
        ? record.indent
        : 0;
    const twips: Partial<Record<(typeof TWIP_BLOCK_KEYS)[number], TwipScalar>> =
      {};

    for (const key of TWIP_BLOCK_KEYS) {
      twips[key] = parseTwipScalar(record[key]);
    }

    return {
      ...twips,
      alt:
        typeof record.alt === 'string' && record.alt.length > 0
          ? record.alt
          : undefined,
      ignoreIndent,
      indent,
      listLevels: parseListLevels(record.listLevels),
      listRestart:
        typeof record.listRestart === 'number' ? record.listRestart : undefined,
      listStyle: canonicalListStyle(
        listType,
        record.listStyle,
        record.listLevels,
        indent
      ),
      listType,
      otherProps: otherBlockPropsOf(record),
      tabStops: parseNormalizedTabStops(record.tabStops),
      textAlign: canonicalAlign(record.textAlign),
      type: nodeType,
      url: typeof record.url === 'string' ? record.url : undefined,
    };
  };

  const normalizeTree = (
    nodes: readonly Descendant[],
    ignoreQuoteChildIndent = false
  ): NormalizedBlock[] => {
    const out: NormalizedBlock[] = [];

    for (const node of nodes) {
      if (!isElementNode(node) || editorSchema.isInline(node)) {
        continue;
      }
      const record = node as Record<string, unknown>;
      const isVoid = editorSchema.isVoid(node);
      const listType =
        typeof record.listType === 'string' ? record.listType : undefined;
      const common = sharedBlockFields(
        record,
        node.type,
        listType,
        ignoreQuoteChildIndent
      );

      if (imageDecoders.some((entry) => entry.targetType === node.type)) {
        const captionInlines = collectInlines(node.children);
        const dims = effectiveImageDimensions(record);

        out.push(
          makeNormalizedBlock({
            ...common,
            imageHeight: dims.height,
            imageRawHeight: dims.rawHeight,
            imageRawWidth: dims.rawWidth,
            imageWidth: dims.width,
          })
        );
        if (captionInlines.length > 0) {
          out.push(
            makeNormalizedBlock({
              ignoreIndent: true,
              inlines: captionInlines,
            })
          );
        }
        continue;
      }

      const isLeaf =
        isVoid ||
        !node.children.some(
          (c) => isElementNode(c) && !editorSchema.isInline(c)
        );

      out.push(
        makeNormalizedBlock({
          ...common,
          backgroundColor: canonicalColor(record.backgroundColor),
          checked:
            typeof record.checked === 'boolean' ? record.checked : undefined,
          children: isLeaf
            ? []
            : normalizeTree(
                node.children,
                ignoreQuoteChildIndent || node.type === 'blockquote'
              ),
          colSpan:
            typeof record.colSpan === 'number' && record.colSpan > 1
              ? record.colSpan
              : 1,
          columnWidths: parseColumnWidths(record.columnWidths),
          inlines: isLeaf && !isVoid ? collectInlines(node.children) : [],
          isLeaf,
          latex:
            typeof record.latex === 'string'
              ? normalizeLatex(record.latex)
              : undefined,
          level: typeof record.level === 'number' ? record.level : undefined,
          lineHeight:
            typeof record.lineHeight === 'number' &&
            Number.isFinite(record.lineHeight)
              ? Math.round(record.lineHeight * 100) / 100
              : undefined,
          ref: typeof record.ref === 'string' ? record.ref : undefined,
          rowSpan:
            typeof record.rowSpan === 'number' && record.rowSpan > 1
              ? record.rowSpan
              : 1,
        })
      );
    }

    return out;
  };

  return {
    columnWidthsMatch,
    defaultBlockType,
    imageDimensionsMatch,
    isNormalizedListedNonPlainQuote,
    listLevelsMatch,
    normalizeTree,
    tabStopsMatch,
    twipScalarMatch,
  };
};

export type ReviewTreeNormalizer = ReturnType<
  typeof createReviewTreeNormalizer
>;
export type ReviewNormalizedBlock = ReturnType<
  ReviewTreeNormalizer['normalizeTree']
>[number];
