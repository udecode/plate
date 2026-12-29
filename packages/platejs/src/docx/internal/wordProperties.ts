import { WORD_HIGHLIGHT_COLORS } from './colors';
import type {
  DocxBlockProps,
  DocxRunMarks,
  DocxTableCell,
  DocxTableRow,
  DocxTabStop,
} from './docxMappingTypes.internal';
import { parsePositiveTwipsPx, pixelToTwip, twipToPixel } from './units';
import {
  decodeRows,
  type DocxRow,
  el,
  encodeRows,
  isToggleDisabled,
  isWordElement,
  wordAttr,
  wordChild,
  wordValue,
  xmlChildElements,
  type XmlElement,
} from './xmlTree';

export type WordColor =
  | Readonly<{ hex: string; kind: 'value' }>
  | Readonly<{ kind: 'unset' }>
  | Readonly<{ kind: 'unsupported' }>;

const HEX_COLOR = /^[\da-f]{6}$/i;
const UNSET_COLOR: WordColor = { kind: 'unset' };
const UNSUPPORTED_COLOR: WordColor = { kind: 'unsupported' };
const colorValue = (hex: string): WordColor => ({
  hex: hex.toLowerCase(),
  kind: 'value',
});
const valueXml = (name: string, value: string | number | undefined) =>
  value === undefined ? undefined : el(name, { 'w:val': value });

export const readWordColor = (
  element: XmlElement | undefined,
  attrName = 'val',
  theme = 'themeColor'
): WordColor => {
  if (!element) return UNSET_COLOR;
  const val = wordAttr(element, attrName);
  if (val && HEX_COLOR.test(val)) return colorValue(val);
  return (val === undefined || val === 'auto') && !wordAttr(element, theme)
    ? UNSET_COLOR
    : UNSUPPORTED_COLOR;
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
  if (val === 'yellow') return { kind: 'mark' };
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
  | 'backgroundColor'
  | 'bold'
  | 'color'
  | 'italic'
  | 'script'
  | 'strikethrough'
  | 'underline'
> & {
  complexSize?: number;
  font?: string;
  fontSize?: number;
  highlight?: string;
  style?: string;
};

type RunRow = DocxRow<PartialRunFormat, RunValues>;
const runRows: readonly RunRow[] = [
  ['rStyle', null, (v, n) => valueXml(n, v.style)],
  [
    'rFonts',
    (e, out) => {
      if (['ascii', 'hAnsi', 'cs', 'eastAsia'].some((a) => wordAttr(e, a))) {
        out.fontFamily = true;
      }
    },
    ({ font }, n) =>
      font ? el(n, { 'w:ascii': font, 'w:hAnsi': font }) : undefined,
  ],
  ...(
    [
      ['b', 'bold'],
      ['i', 'italic'],
      ['strike', 'strikethrough'],
    ] as const
  ).map<RunRow>(([tag, key]) => [
    tag,
    (node, out) => {
      out[key] = toggleState(node);
    },
    (values, n) =>
      values[key]
        ? el(n, key === 'strikethrough' ? { 'w:val': 'true' } : undefined)
        : undefined,
  ]),
  [
    'color',
    (e, out) => {
      out.color = readWordColor(e);
    },
    (v, n) => valueXml(n, v.color),
  ],
  [
    'sz',
    (_, out) => {
      out.fontSize = true;
    },
    (v, n) => valueXml(n, v.fontSize),
  ],
  ['szCs', null, (v, n) => valueXml(n, v.complexSize)],
  [
    'highlight',
    (e, out) => {
      out.highlight = readWordHighlight(e);
    },
    (v, n) => valueXml(n, v.highlight),
  ],
  [
    'u',
    (e, out) => {
      out.underline = wordAttr(e, 'val')?.toLowerCase() !== 'none';
    },
    (v, n) => valueXml(n, v.underline ? 'single' : undefined),
  ],
  [
    'shd',
    (e, out) => {
      out.backgroundColor = readWordShading(e);
    },
    (v, n) =>
      v.backgroundColor
        ? el(n, { 'w:fill': v.backgroundColor, 'w:val': 'clear' })
        : undefined,
  ],
  [
    'vertAlign',
    (e, out) => {
      const s = wordAttr(e, 'val')?.toLowerCase();
      if (s === 'superscript') out.script = 'sup';
      else if (s === 'subscript') out.script = 'sub';
    },
    ({ script }, n) =>
      valueXml(
        n,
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

const TAB_ALIGNS: Record<string, DocxTabStop['alignment']> = {
  center: 'center',
  end: 'right',
  left: 'left',
  right: 'right',
  start: 'left',
};

const readParagraphTabStops = (
  pPr: XmlElement | undefined
): readonly DocxTabStop[] => {
  const tabs = wordChild(pPr, 'tabs');
  if (!tabs) return [];
  const stops: DocxTabStop[] = [];
  for (const tab of xmlChildElements(tabs)) {
    if (!isWordElement(tab, 'tab')) continue;
    const alignment = TAB_ALIGNS[wordAttr(tab, 'val')?.toLowerCase() ?? ''];
    const pos = Number.parseInt(wordAttr(tab, 'pos') ?? '', 10);
    if (alignment && Number.isFinite(pos) && pos >= 0) {
      stops.push({ alignment, positionPx: twipToPixel(pos) });
    }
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
    stops.map((s) =>
      el('w:tab', { 'w:val': s.alignment, 'w:pos': pixelToTwip(s.positionPx) })
    )
  );

type RowFormat = {
  cantSplit?: boolean;
  exact?: boolean;
  header?: boolean;
  minHeightPx?: number;
};
const rowRows: ReadonlyArray<DocxRow<RowFormat, RowFormat>> = [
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
  decodeRows(rowRows, parent, {});
export const writeRowPr = (
  { cantSplit, header }: Pick<DocxTableRow, 'cantSplit' | 'header'>,
  minHeightPx: number | undefined
) => encodeRows(rowRows, { cantSplit, header, minHeightPx });

type CellGeometry = { colSpan?: number; merge?: 'continue' | 'restart' };
const spanRows: ReadonlyArray<DocxRow<CellGeometry, CellGeometry>> = [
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
  decodeRows(spanRows, parent, {});
export const writeCellSpan = (colSpan: number, merge?: CellGeometry['merge']) =>
  encodeRows(spanRows, { colSpan, merge });

type CellFormat = {
  shading?: WordColor;
  verticalAlign?: DocxTableCell['verticalAlign'];
};
const cellRows: ReadonlyArray<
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
  const { shading, verticalAlign } = decodeRows(cellRows, parent, {});
  const effective =
    shading && shading.kind !== 'unset'
      ? shading
      : row.kind !== 'unset'
        ? row
        : table;
  return {
    backgroundColor:
      effective.kind === 'value' ? `#${effective.hex}` : undefined,
    inherited: shading?.kind !== 'unsupported' && row.kind !== 'unsupported',
    unsupported: effective.kind === 'unsupported',
    verticalAlign,
  };
};
export const writeCellPr = (
  backgroundColor: string | undefined,
  verticalAlign: DocxTableCell['verticalAlign']
) => encodeRows(cellRows, { backgroundColor, verticalAlign });

const tableRows: ReadonlyArray<
  DocxRow<{ marginLeftPx?: number }, { marginLeftPx?: number }>
> = [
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
  decodeRows(tableRows, parent, {}).marginLeftPx;
export const writeTableIndent = (marginLeftPx: number | undefined) =>
  encodeRows(tableRows, { marginLeftPx });

const UNSUPPORTED_INDENTS = [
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

const parseNonNegPx = (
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
  for (const attr of UNSUPPORTED_INDENTS) {
    const raw = wordAttr(ind, attr);
    if (raw !== undefined) {
      unsupported[attr] = Number.isFinite(Number(raw))
        ? Number(raw) !== 0
        : raw.trim() !== '';
    }
  }
  const read = (name: string, alias?: string) => {
    const px = parseNonNegPx(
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
  const before = parseNonNegPx(wordAttr(node, 'before'));
  const after = parseNonNegPx(wordAttr(node, 'after'));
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
  after?: number;
  align?: DocxBlockProps['align'];
  before?: number;
  firstLine?: number;
  left?: number;
  line?: number;
  right?: number;
};
const READ_ALIGNS: Record<string, PartialParagraphFormat['align']> = {
  both: 'justify',
  center: 'center',
  end: 'end',
  left: 'unset',
  right: 'right',
  start: 'unset',
};
const WRITE_ALIGNS: Record<string, string> = {
  center: 'center',
  end: 'right',
  justify: 'both',
  left: 'left',
  right: 'right',
  start: 'left',
};
const paragraphRows: ReadonlyArray<
  DocxRow<PartialParagraphFormat, Spacing, [listItem: boolean]>
> = [
  [
    'spacing',
    readSpacing,
    ({ after, before, line }, tag) =>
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
    ({ firstLine, left, right }, tag) =>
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
      out.align = Object.hasOwn(READ_ALIGNS, align)
        ? READ_ALIGNS[align]
        : undefined;
      out.alignUnsupported = out.align === undefined;
    },
    ({ align }, tag) => valueXml(tag, align ? WRITE_ALIGNS[align] : undefined),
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
