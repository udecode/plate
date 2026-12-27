import { WORD_HIGHLIGHT_COLORS } from './colors';
import type {
  DocxBlockProps,
  DocxTabStop,
  DocxRunMarks,
  DocxTableCell,
  DocxTableRow,
} from './docxMappingTypes.internal';
import { twipToPixel, pixelToTwip, parsePositiveTwipsPx } from './units';
import {
  wordValue,
  type DocxRow,
  decodeRows,
  encodeRows,
  isToggleDisabled,
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
  el,
} from './xmlTree';

export type WordColor =
  | Readonly<{ hex: string; kind: 'value' }>
  | Readonly<{ kind: 'unset' }>
  | Readonly<{ kind: 'unsupported' }>;

const HEX_COLOR = /^[\da-f]{6}$/i;
const UNSET_COLOR: WordColor = Object.freeze({ kind: 'unset' });
const UNSUPPORTED_COLOR: WordColor = Object.freeze({ kind: 'unsupported' });

const colorValue = (hex: string): WordColor =>
  Object.freeze({ hex: hex.toLowerCase(), kind: 'value' });

export const readWordColor = (
  element: XmlElement | undefined,
  attrName = 'val',
  theme = 'themeColor'
): WordColor => {
  if (!element) return UNSET_COLOR;
  const val = wordAttr(element, attrName);

  if (val && HEX_COLOR.test(val)) return colorValue(val);
  if ((val === undefined || val === 'auto') && !wordAttr(element, theme)) {
    return UNSET_COLOR;
  }

  return UNSUPPORTED_COLOR;
};

export const readWordShading = (element: XmlElement | undefined): WordColor => {
  if (!element) return UNSET_COLOR;
  const pattern = wordAttr(element, 'val');

  if (pattern === 'nil') return UNSET_COLOR;
  if (pattern && pattern !== 'clear') return UNSUPPORTED_COLOR;
  return readWordColor(element, 'fill', 'themeFill');
};

const readWordHighlight = (
  element: XmlElement | undefined
): WordColor | Readonly<{ kind: 'mark' }> => {
  if (!element) return UNSET_COLOR;
  const val = wordAttr(element, 'val');

  if (val === undefined || val === 'none') return UNSET_COLOR;
  if (val === 'yellow') return Object.freeze({ kind: 'mark' });
  const hex = WORD_HIGHLIGHT_COLORS.get(val);

  return hex ? colorValue(hex) : UNSUPPORTED_COLOR;
};

export const toggleState = (
  element: XmlElement | undefined
): boolean | undefined =>
  element ? !isToggleDisabled(wordAttr(element, 'val')) : undefined;

export type PartialRunFormat = {
  backgroundColor?: WordColor;
  bold?: boolean;
  caps?: boolean;
  characterSpacing?: boolean;
  code?: boolean;
  color?: WordColor;
  doubleStrike?: boolean;
  fontFamily?: boolean;
  fontSize?: boolean;
  hidden?: boolean;
  highlight?: WordColor | Readonly<{ kind: 'mark' }>;
  italic?: boolean;
  kbd?: boolean;
  script?: 'sub' | 'sup';
  smallCaps?: boolean;
  strikethrough?: boolean;
  underline?: boolean;
  vanish?: boolean;
  webHidden?: boolean;
};

type RunValues = Pick<
  DocxRunMarks,
  | 'bold'
  | 'italic'
  | 'script'
  | 'strikethrough'
  | 'underline'
  | 'backgroundColor'
  | 'color'
> & {
  font?: string;
  fontSize?: number;
  highlight?: string;
  style?: string;
  complexSize?: number;
};

const valueXml = (name: string, value: string | number | undefined) =>
  value === undefined ? undefined : el(name, { 'w:val': value });

type RunRow = DocxRow<PartialRunFormat, RunValues>;
const RUN_TOGGLES = [
  ['b', 'bold'],
  ['i', 'italic'],
  ['strike', 'strikethrough'],
] as const;

const runRows: readonly RunRow[] = [
  ['rStyle', null, (v, name) => valueXml(name, v.style)],
  [
    'rFonts',
    (e, out) => {
      if (
        ['ascii', 'hAnsi', 'cs', 'eastAsia'].some((attr) => wordAttr(e, attr))
      ) {
        out.fontFamily = true;
      }
    },
    ({ font }, name) =>
      font ? el(name, { 'w:ascii': font, 'w:hAnsi': font }) : undefined,
  ],
  ...RUN_TOGGLES.map<RunRow>(([tag, key]) => [
    tag,
    (node, out) => {
      out[key] = toggleState(node);
    },
    (values, name) =>
      values[key]
        ? el(name, key === 'strikethrough' ? { 'w:val': 'true' } : undefined)
        : undefined,
  ]),
  [
    'color',
    (e, out) => {
      out.color = readWordColor(e);
    },
    (v, name) => valueXml(name, v.color),
  ],
  [
    'sz',
    (_, out) => {
      out.fontSize = true;
    },
    (v, name) => valueXml(name, v.fontSize),
  ],
  ['szCs', null, (v, name) => valueXml(name, v.complexSize)],
  [
    'highlight',
    (e, out) => {
      out.highlight = readWordHighlight(e);
    },
    (v, name) => valueXml(name, v.highlight),
  ],
  [
    'u',
    (e, out) => {
      out.underline = wordAttr(e, 'val')?.toLowerCase() !== 'none';
    },
    (v, name) => valueXml(name, v.underline ? 'single' : undefined),
  ],
  [
    'shd',
    (e, out) => {
      out.backgroundColor = readWordShading(e);
    },
    (v, name) =>
      v.backgroundColor
        ? el(name, { 'w:fill': v.backgroundColor, 'w:val': 'clear' })
        : undefined,
  ],
  [
    'vertAlign',
    (e, out) => {
      const script = wordAttr(e, 'val')?.toLowerCase();
      if (script === 'superscript') out.script = 'sup';
      if (script === 'subscript') out.script = 'sub';
    },
    ({ script }, name) =>
      valueXml(
        name,
        script === 'sub'
          ? 'subscript'
          : script === 'sup'
            ? 'superscript'
            : undefined
      ),
  ],
];

export const writeRunPr = (values: RunValues) => encodeRows(runRows, values);
export const readRunPr = (parent: XmlElement | undefined): PartialRunFormat => {
  if (!parent) return {};
  const out = decodeRows(runRows, parent, {});
  const vanish = toggleState(wordChild(parent, 'vanish'));
  const webHidden = toggleState(wordChild(parent, 'webHidden'));
  if (vanish !== undefined || webHidden !== undefined) {
    out.hidden = Boolean(vanish || webHidden);
  }
  for (const [tag, key] of [
    ['dstrike', 'doubleStrike'],
    ['caps', 'caps'],
    ['smallCaps', 'smallCaps'],
  ] as const) {
    const value = toggleState(wordChild(parent, tag));
    if (value !== undefined) out[key] = value;
  }
  const spacing = wordValue(parent, 'spacing');
  if (spacing !== undefined && Number(spacing) !== 0) {
    out.characterSpacing = true;
  }
  return out;
};
const WORD_TAB_ALIGNMENTS = new Map<string, DocxTabStop['alignment']>([
  ['center', 'center'],
  ['end', 'right'],
  ['left', 'left'],
  ['right', 'right'],
  ['start', 'left'],
]);

// Direct `w:tabs` only; `clear`, `bar`, `decimal`, and `num` stops are skipped.
const readParagraphTabStops = (
  pPr: XmlElement | undefined
): readonly DocxTabStop[] => {
  const tabs = wordChild(pPr, 'tabs');

  if (!tabs) return [];
  const stops: DocxTabStop[] = [];

  for (const tab of xmlChildElements(tabs)) {
    if (!isWordElement(tab, 'tab')) continue;
    const alignment = WORD_TAB_ALIGNMENTS.get(
      wordAttr(tab, 'val')?.toLowerCase() ?? ''
    );
    const pos = Number.parseInt(wordAttr(tab, 'pos') ?? '', 10);

    if (!alignment || !Number.isFinite(pos) || pos < 0) continue;
    stops.push({ alignment, positionPx: twipToPixel(pos) });
  }

  return stops;
};

const FLOW_KEYS = [
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'widowControl',
] as const;
type Flow = Partial<Record<(typeof FLOW_KEYS)[number], boolean>>;
const flowRows = FLOW_KEYS.map<DocxRow<Flow, DocxBlockProps>>((key) => [
  key,
  (node, out) => {
    const raw = wordAttr(node, 'val');
    if (isToggleDisabled(raw)) out[key] = false;
    else if (
      ['', '1', 'true', 'on'].includes(raw?.trim().toLowerCase() ?? '')
    ) {
      out[key] = true;
    }
  },
  (values, tag) =>
    values[key] === true
      ? el(tag)
      : values[key] === false && key !== 'pageBreakBefore'
        ? valueXml(tag, '0')
        : undefined,
]);
export const readParagraphFlowProps = (parent: XmlElement | undefined) => {
  const flow = decodeRows(flowRows, parent, {});
  const tabStops = readParagraphTabStops(parent);
  return tabStops.length ? { ...flow, tabStops } : flow;
};
export const writeParagraphFlow = (block: DocxBlockProps) =>
  encodeRows(flowRows, block);

export const writeTabStops = (stops: readonly DocxTabStop[]) =>
  el(
    'w:tabs',
    undefined,
    stops.map((stop) =>
      el('w:tab', {
        'w:val': stop.alignment,
        'w:pos': pixelToTwip(stop.positionPx),
      })
    )
  );

type RowFormat = {
  cantSplit?: boolean;
  header?: boolean;
  minHeightPx?: number;
  exact?: boolean;
};
const rowProperties: ReadonlyArray<DocxRow<RowFormat, RowFormat>> = [
  [
    'trHeight',
    (node, out) => {
      const rule = wordAttr(node, 'hRule')?.toLowerCase();
      if (rule === 'auto') return;
      out.minHeightPx = parsePositiveTwipsPx(wordAttr(node, 'val'));
      out.exact = rule === 'exact' && out.minHeightPx !== undefined;
    },
    ({ minHeightPx }, tag) =>
      minHeightPx === undefined
        ? undefined
        : el(tag, { 'w:hRule': 'atLeast', 'w:val': pixelToTwip(minHeightPx) }),
  ],
  [
    'cantSplit',
    (node, out) => {
      out.cantSplit = toggleState(node);
    },
    (v, tag) => (v.cantSplit ? el(tag) : undefined),
  ],
  [
    'tblHeader',
    (_, out) => {
      out.header = true;
    },
    (v, tag) => (v.header ? el(tag) : undefined),
  ],
];
export const readRowPr = (parent: XmlElement | undefined) =>
  decodeRows(rowProperties, parent, {});
export const writeRowPr = (
  { cantSplit, header }: Pick<DocxTableRow, 'cantSplit' | 'header'>,
  minHeightPx: number | undefined
) => encodeRows(rowProperties, { cantSplit, header, minHeightPx });

type CellGeometry = { colSpan?: number; merge?: 'continue' | 'restart' };
const spans: ReadonlyArray<DocxRow<CellGeometry, CellGeometry>> = [
  [
    'gridSpan',
    (node, out) => {
      const n = Number(wordAttr(node, 'val'));
      if (Number.isInteger(n) && n > 1) out.colSpan = n;
    },
    (v, tag) =>
      v.colSpan && v.colSpan > 1 ? valueXml(tag, v.colSpan) : undefined,
  ],
  [
    'vMerge',
    (node, out) => {
      out.merge = wordAttr(node, 'val') === 'restart' ? 'restart' : 'continue';
    },
    (v, tag) => valueXml(tag, v.merge),
  ],
];
export const readCellSpan = (parent: XmlElement | undefined) =>
  decodeRows(spans, parent, {});
export const writeCellSpan = (colSpan: number, merge?: CellGeometry['merge']) =>
  encodeRows(spans, { colSpan, merge });

type CellFormat = {
  shading?: WordColor;
  verticalAlign?: DocxTableCell['verticalAlign'];
};
const cellProperties: ReadonlyArray<
  DocxRow<CellFormat, Pick<DocxTableCell, 'backgroundColor' | 'verticalAlign'>>
> = [
  [
    'shd',
    (node, out) => {
      out.shading = readWordShading(node);
    },
    (v, tag) =>
      v.backgroundColor
        ? el(tag, { 'w:fill': v.backgroundColor, 'w:val': 'clear' })
        : undefined,
  ],
  [
    'vAlign',
    (node, out) => {
      const val = wordAttr(node, 'val')?.trim().toLowerCase();
      if (val === 'top' || val === 'center' || val === 'bottom') {
        out.verticalAlign = val;
      }
    },
    (v, tag) => valueXml(tag, v.verticalAlign),
  ],
];
export const readCellPr = (
  parent: XmlElement | undefined,
  row: WordColor,
  table: WordColor
) => {
  const { shading, verticalAlign } = decodeRows(cellProperties, parent, {});
  const effective =
    shading && shading.kind !== 'unset'
      ? shading
      : row.kind !== 'unset'
        ? row
        : table;
  return {
    verticalAlign,
    backgroundColor:
      effective.kind === 'value' ? `#${effective.hex}` : undefined,
    unsupported: effective.kind === 'unsupported',
    inherited: shading?.kind !== 'unsupported' && row.kind !== 'unsupported',
  };
};
export const writeCellPr = (
  backgroundColor: string | undefined,
  verticalAlign: DocxTableCell['verticalAlign']
) => encodeRows(cellProperties, { backgroundColor, verticalAlign });

type TableFormat = { marginLeftPx?: number };
const tableProperties: ReadonlyArray<DocxRow<TableFormat, TableFormat>> = [
  [
    'tblInd',
    (node, out) => {
      const type = wordAttr(node, 'type')?.toLowerCase();
      if (!type || type === 'dxa') {
        out.marginLeftPx = parsePositiveTwipsPx(wordAttr(node, 'w'));
      }
    },
    ({ marginLeftPx }, tag) =>
      marginLeftPx !== undefined && marginLeftPx > 0
        ? el(tag, { 'w:w': pixelToTwip(marginLeftPx), 'w:type': 'dxa' })
        : undefined,
  ],
];
export const readTblIndPx = (parent: XmlElement | undefined) =>
  decodeRows(tableProperties, parent, {}).marginLeftPx;
export const writeTableIndent = (marginLeftPx: number | undefined) =>
  encodeRows(tableProperties, { marginLeftPx });

const UNSUPPORTED_INDENT_ATTRIBUTES = [
  'endChars',
  'firstLineChars',
  'hangingChars',
  'leftChars',
  'rightChars',
  'startChars',
] as const;

export type PartialParagraphFormat = {
  align?: DocxBlockProps['align'] | 'unset';
  alignUnsupported?: boolean;
  firstLineIndentPx?: number | 'unset';
  hasBackground?: boolean;
  indentEndPx?: number | 'unset';
  indentPx?: number | 'unset';
  indentUnsupportedAttrs?: Readonly<Record<string, boolean>>;
  lineHeight?: number;
  lineHeightUnsupported?: boolean;
  spaceAfterPx?: number;
  spaceBeforePx?: number;
};

const parseNonNegativeAttrPx = (
  raw: string | undefined
): number | 'invalid' | undefined => {
  if (raw === undefined || raw.trim() === '') return undefined;
  const twips = Number(raw);

  return Number.isFinite(twips) && twips >= 0 ? twipToPixel(twips) : 'invalid';
};

const readIndent = (
  ind: XmlElement,
  out: PartialParagraphFormat,
  listItem: boolean
) => {
  const unsupported: Record<string, boolean> = {};
  for (const attr of UNSUPPORTED_INDENT_ATTRIBUTES) {
    const raw = wordAttr(ind, attr);
    if (raw !== undefined) {
      unsupported[attr] = Number.isFinite(Number(raw))
        ? Number(raw) !== 0
        : raw.trim() !== '';
    }
  }
  const read = (name: string, alias?: string) => {
    const px = parseNonNegativeAttrPx(
      wordAttr(ind, name) ?? (alias ? wordAttr(ind, alias) : undefined)
    );
    if (px !== undefined) unsupported[name] = px === 'invalid';
    return typeof px === 'number' ? px : undefined;
  };
  const end = read('end', 'right');
  if (end !== undefined) out.indentEndPx = end || 'unset';
  if (!listItem) {
    const start = read('start', 'left');
    if (start !== undefined) out.indentPx = start || 'unset';
    const hanging = read('hanging');
    const first = read('firstLine');
    if (hanging || first) out.firstLineIndentPx = hanging ? -hanging : first;
    else if (hanging === 0 || first === 0) out.firstLineIndentPx = 'unset';
  }
  if (Object.keys(unsupported).length) out.indentUnsupportedAttrs = unsupported;
};

const readSpacing = (node: XmlElement, out: PartialParagraphFormat) => {
  const before = parseNonNegativeAttrPx(wordAttr(node, 'before'));
  const after = parseNonNegativeAttrPx(wordAttr(node, 'after'));
  if (typeof before === 'number') out.spaceBeforePx = before;
  if (typeof after === 'number') out.spaceAfterPx = after;
  const raw = wordAttr(node, 'line');
  if (!raw?.trim()) return;
  const line = Number(raw);
  const auto =
    (wordAttr(node, 'lineRule') ?? 'auto').trim().toLowerCase() === 'auto';
  out.lineHeightUnsupported = !auto || !Number.isFinite(line) || line <= 0;
  out.lineHeight = out.lineHeightUnsupported ? undefined : line / 240;
};

type Spacing = {
  before?: number;
  after?: number;
  line?: number;
  left?: number;
  right?: number;
  firstLine?: number;
  align?: DocxBlockProps['align'];
};
const paragraphAlignments = new Map<string, PartialParagraphFormat['align']>([
  ['start', 'unset'],
  ['left', 'unset'],
  ['both', 'justify'],
  ['center', 'center'],
  ['right', 'right'],
  ['end', 'end'],
]);
const writeAlignments = new Map([
  ['start', 'left'],
  ['end', 'right'],
  ['justify', 'both'],
  ['left', 'left'],
  ['right', 'right'],
  ['center', 'center'],
]);
const paragraphRows: ReadonlyArray<
  DocxRow<PartialParagraphFormat, Spacing, [listItem: boolean]>
> = [
  [
    'spacing',
    readSpacing,
    ({ before, after, line }, tag) =>
      before === undefined && after === undefined && line === undefined
        ? undefined
        : el(tag, {
            'w:before': before,
            'w:after': after,
            'w:line': line,
            'w:lineRule': 'auto',
          }),
  ],
  [
    'ind',
    readIndent,
    ({ left, right, firstLine }, tag) =>
      left === undefined && right === undefined && firstLine === undefined
        ? undefined
        : el(tag, {
            'w:firstLine': firstLine && firstLine > 0 ? firstLine : undefined,
            'w:hanging': firstLine && firstLine < 0 ? -firstLine : undefined,
            'w:left': left,
            'w:right': right,
          }),
  ],
  [
    'jc',
    (node, out) => {
      const align = wordAttr(node, 'val')?.toLowerCase();
      if (!align) return;
      out.align = paragraphAlignments.get(align);
      out.alignUnsupported = out.align === undefined;
    },
    ({ align }, tag) => valueXml(tag, align && writeAlignments.get(align)),
  ],
  [
    'shd',
    (node, out) => {
      if (readWordShading(node).kind !== 'unset') out.hasBackground = true;
    },
    null,
  ],
];
export const readParagraphPr = (
  parent: XmlElement | undefined,
  listItem: boolean
) => decodeRows(paragraphRows, parent, {}, listItem);
export const writeParagraphLayout = (spacing: Spacing) =>
  encodeRows(paragraphRows, spacing);
