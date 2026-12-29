import { type Descendant, isElementNode, isTextNode } from '../../../core';
import { parseCssColorToHex } from '../../internal/colors';
import {
  dequal,
  type EditorStateSchemaApi,
} from '../../internal/plateAdapter.internal';
import { canonicalizeValue, isPlainRecord } from './reviewRestore';
import type { ElementDecoderEntry } from './verifyRestoredReview';

type MarksSig = {
  color: string;
  fill: string;
  highlight: boolean;
  other: string;
};
type InlineTok =
  | { children: InlineTok[]; detail: string; kind: 'inline'; type: string }
  | { kind: 'text'; marks: MarksSig; text: string };
type RP<T> = { raw?: string; value?: T };
type NormLevel = {
  extra?: string;
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
};
type NormTab = { alignment: string; positionPx: number };

const BAD = Symbol('bad');
const EMPTY_RP: RP<never> = {};
const TWIP_KEYS = [
  'firstLineIndent',
  'indentEnd',
  'indentStart',
  'spaceAfter',
  'spaceBefore',
] as const;
const INLINE_IGN = new Set('authored children id type'.split(' '));
const BLOCK_IGN = new Set(
  'align alt authored backgroundColor caption checked children colSizes colSpan columnWidths firstLineIndent height heightPx id indent indentEnd indentStart latex level lineHeight listId listLevels listRestart listStyle listType naturalHeight naturalWidth ref rowSpan size spaceAfter spaceBefore tabStops textAlign type url width widthPx'.split(
    ' '
  )
);
const EXACT_KEYS = [
  'type',
  'isLeaf',
  'level',
  'checked',
  'url',
  'alt',
  'latex',
  'ref',
  'textAlign',
  'lineHeight',
  'listType',
  'listStyle',
  'listRestart',
  'imageRawWidth',
  'imageRawHeight',
  'colSpan',
  'rowSpan',
  'backgroundColor',
  'otherProps',
] as const;

const normLatex = (v: string) =>
  v.replaceAll(/\s+/g, '').replaceAll(/\{([A-Za-z0-9])\}/g, '$1');
const canonColor = (v: unknown) =>
  typeof v === 'string' && v.trim()
    ? (parseCssColorToHex(v.trim()) ?? v.trim().toLowerCase())
    : '';
const canonAlign = (v: unknown) =>
  v === 'end' || v === 'right'
    ? 'right'
    : v === 'center' || v === 'justify'
      ? v
      : '';
const approx = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const defListStyle = (t?: string) =>
  t === 'numbered' ? 'decimal' : t === 'bulleted' ? 'disc' : undefined;

const toRP = <T>(
  v: unknown,
  parse: (x: unknown) => T | undefined | typeof BAD
): RP<T> => {
  if (v === undefined) return EMPTY_RP;
  const p = parse(v);
  return p === BAD
    ? { raw: JSON.stringify(canonicalizeValue(v)) }
    : { value: p };
};

const rpEq = <T>(
  a: RP<T> | undefined,
  b: RP<T> | undefined,
  eq: (x: T, y: T) => boolean
) => {
  const l = a ?? EMPTY_RP;
  const r = b ?? EMPTY_RP;
  if (l.raw !== r.raw) return false;
  return l.value === undefined
    ? r.value === undefined
    : r.value !== undefined && eq(l.value, r.value);
};

const isLightHex = (hex: string) =>
  hex.length === 6 &&
  hex !== 'FFFFFF' &&
  0.2126 * Number.parseInt(hex.slice(0, 2), 16) +
    0.7152 * Number.parseInt(hex.slice(2, 4), 16) +
    0.0722 * Number.parseInt(hex.slice(4, 6), 16) >
    128;

const textMarksOf = (rec: Record<string, unknown>): MarksSig => {
  const other: string[] = [];
  for (const k of Object.keys(rec).sort()) {
    if (
      k === 'text' ||
      k === 'authored' ||
      k === 'color' ||
      k === 'backgroundColor' ||
      k === 'highlight'
    ) {
      continue;
    }
    if (rec[k] !== undefined && rec[k] !== false) {
      other.push(`${k}=${JSON.stringify(canonicalizeValue(rec[k]))}`);
    }
  }
  return {
    color: canonColor(rec.color),
    fill:
      canonColor(rec.backgroundColor) ||
      (rec.highlight === true ? '' : canonColor(rec.highlight)),
    highlight: rec.highlight === true,
    other: other.join(';'),
  };
};

const marksEq = (a: MarksSig, b: MarksSig) =>
  a.other === b.other &&
  a.color === b.color &&
  (a.highlight && a.fill === ''
    ? b.highlight || isLightHex(b.fill)
    : a.fill === b.fill && a.highlight === b.highlight);

const tokensEq = (
  a: readonly InlineTok[],
  b: readonly InlineTok[]
): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x.kind !== y.kind) return false;
    if (x.kind === 'text' && y.kind === 'text') {
      if (x.text !== y.text || !marksEq(x.marks, y.marks)) return false;
    } else if (
      x.kind === 'inline' &&
      y.kind === 'inline' &&
      (x.type !== y.type ||
        x.detail !== y.detail ||
        !tokensEq(x.children, y.children))
    ) {
      return false;
    }
  }
  return true;
};

const parseListLevels = (value: unknown): RP<Record<string, NormLevel>> =>
  toRP(value, (v) => {
    if (!isPlainRecord(v)) return BAD;
    const levels: Record<string, NormLevel> = {};
    for (const key of Object.keys(v).sort()) {
      const rec = v[key];
      if (!isPlainRecord(rec)) return BAD;
      const extraRec: Record<string, unknown> = {};
      const entry: NormLevel = {};
      for (const prop of Object.keys(rec).sort()) {
        const val = rec[prop];
        if (val === undefined) continue;
        if (prop === 'label' && typeof val === 'string') {
          if (val !== `%${key}.`) entry.label = val;
        } else if (
          prop === 'start' &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          if (val !== 1) entry.start = val;
        } else if (
          prop === 'restartAfter' &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          entry.restartAfter = val;
        } else if (prop === 'style' && typeof val === 'string' && val) {
          entry.style = val;
        } else {
          extraRec[prop] = canonicalizeValue(val);
        }
      }
      if (Object.keys(extraRec).length > 0) {
        entry.extra = JSON.stringify(extraRec);
      }
      if (Object.keys(entry).length > 0) levels[key] = entry;
    }
    return Object.keys(levels).length > 0 ? levels : undefined;
  });

const parsePx = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string' && /^\d+(?:\.\d+)?px$/i.test(v.trim())) {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
};

const parseTabStops = (value: unknown): RP<NormTab[]> =>
  toRP(value, (v) => {
    if (!Array.isArray(v)) return BAD;
    const stops: NormTab[] = [];
    for (const item of v) {
      if (!isPlainRecord(item)) return BAD;
      const keys = Object.keys(item).filter((k) => item[k] !== undefined);
      if (
        keys.length !== 2 ||
        typeof item.alignment !== 'string' ||
        typeof item.positionPx !== 'number' ||
        !Number.isFinite(item.positionPx)
      ) {
        return BAD;
      }
      stops.push({ alignment: item.alignment, positionPx: item.positionPx });
    }
    return stops.length > 0 ? stops : undefined;
  });

type NormBlock = {
  alt?: string;
  backgroundColor: string;
  checked?: boolean;
  children: NormBlock[];
  colSpan: number;
  columnWidths?: RP<number[]>;
  firstLineIndent?: RP<number>;
  ignoreIndent: boolean;
  imageHeight?: number;
  imageRawHeight?: string;
  imageRawWidth?: string;
  imageWidth?: number;
  indent: number;
  indentEnd?: RP<number>;
  indentStart?: RP<number>;
  inlines: InlineTok[];
  isLeaf: boolean;
  latex?: string;
  level?: number;
  lineHeight?: number;
  listLevels?: RP<Record<string, NormLevel>>;
  listRestart?: number;
  listStyle?: string;
  listType?: string;
  otherProps: string;
  ref?: string;
  rowSpan: number;
  spaceAfter?: RP<number>;
  spaceBefore?: RP<number>;
  tabStops?: RP<NormTab[]>;
  textAlign: string;
  type: string;
  url?: string;
};

export const createReviewTreeMatcher = ({
  defaultBlockType,
  editorSchema,
  generated,
  imageDecoders,
}: Readonly<{
  defaultBlockType: string;
  editorSchema: EditorStateSchemaApi;
  generated: Readonly<{
    element: ReadonlySet<string>;
    text: ReadonlySet<string>;
  }>;
  imageDecoders: readonly ElementDecoderEntry[];
}>) => {
  const collectInl = (
    nodes: readonly Descendant[],
    out: InlineTok[] = []
  ): InlineTok[] => {
    for (const n of nodes) {
      if (isTextNode(n)) {
        if (!n.text) continue;
        const marks = textMarksOf(n);
        const prev = out.at(-1);
        if (prev?.kind === 'text' && dequal(prev.marks, marks)) {
          prev.text += n.text;
        } else out.push({ kind: 'text', marks, text: n.text });
      } else if (editorSchema.isInline(n)) {
        const payload: Record<string, unknown> = {};
        for (const k of Object.keys(n).sort()) {
          if (INLINE_IGN.has(k) || generated.element.has(k)) continue;
          const v = (n as Record<string, unknown>)[k];
          if (v !== undefined) {
            payload[k] =
              k === 'latex' && typeof v === 'string'
                ? normLatex(v)
                : canonicalizeValue(v);
          }
        }
        out.push({
          children: editorSchema.isVoid(n) ? [] : collectInl(n.children),
          detail:
            Object.keys(payload).length > 0 ? JSON.stringify(payload) : '',
          kind: 'inline',
          type: n.type,
        });
      }
    }
    return out;
  };

  const mk = (fields: Partial<NormBlock>): NormBlock => ({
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

  const normTree = (
    nodes: readonly Descendant[],
    ignQuote = false
  ): NormBlock[] => {
    const out: NormBlock[] = [];
    for (const node of nodes) {
      if (!isElementNode(node) || editorSchema.isInline(node)) continue;
      const rec = node as Record<string, unknown>;
      const isVoid = editorSchema.isVoid(node);
      const listType =
        typeof rec.listType === 'string' ? rec.listType : undefined;
      const indent =
        typeof rec.indent === 'number' && rec.indent > 0 ? rec.indent : 0;
      const twips: Partial<Record<(typeof TWIP_KEYS)[number], RP<number>>> = {};
      for (const k of TWIP_KEYS) {
        twips[k] = toRP(rec[k], (v) =>
          typeof v === 'number' && Number.isFinite(v) ? v : BAD
        );
      }
      const other: Record<string, unknown> = {};
      for (const k of Object.keys(rec).sort()) {
        if (
          !BLOCK_IGN.has(k) &&
          !generated.element.has(k) &&
          rec[k] !== undefined
        ) {
          other[k] = canonicalizeValue(rec[k]);
        }
      }
      const lvlEntry =
        listType && isPlainRecord(rec.listLevels)
          ? rec.listLevels[String(Math.max(1, indent))]
          : undefined;
      const listStyle =
        typeof rec.listStyle === 'string' && rec.listStyle
          ? rec.listStyle
          : isPlainRecord(lvlEntry) &&
              typeof lvlEntry.style === 'string' &&
              lvlEntry.style
            ? lvlEntry.style
            : defListStyle(listType);
      const common: Partial<NormBlock> = {
        ...twips,
        alt: typeof rec.alt === 'string' && rec.alt ? rec.alt : undefined,
        ignoreIndent: ignQuote,
        indent,
        listLevels: parseListLevels(rec.listLevels),
        listRestart:
          typeof rec.listRestart === 'number' ? rec.listRestart : undefined,
        listStyle,
        listType,
        otherProps: Object.keys(other).length > 0 ? JSON.stringify(other) : '',
        tabStops: parseTabStops(rec.tabStops),
        textAlign: canonAlign(rec.textAlign),
        type: node.type,
        url: typeof rec.url === 'string' ? rec.url : undefined,
      };

      if (imageDecoders.some((e) => e.targetType === node.type)) {
        const cap = collectInl(node.children);
        const natW = parsePx(rec.naturalWidth);
        const natH = parsePx(rec.naturalHeight);
        const w = parsePx(rec.width) ?? natW;
        const h =
          parsePx(rec.height) ??
          (w !== undefined && natW && natH
            ? Math.round((w / natW) * natH)
            : natH);
        out.push(
          mk({
            ...common,
            imageHeight: h,
            imageRawHeight:
              rec.height === undefined || parsePx(rec.height) !== undefined
                ? undefined
                : JSON.stringify(canonicalizeValue(rec.height)),
            imageRawWidth:
              rec.width === undefined || parsePx(rec.width) !== undefined
                ? undefined
                : JSON.stringify(canonicalizeValue(rec.width)),
            imageWidth: w,
          })
        );
        if (cap.length > 0) out.push(mk({ ignoreIndent: true, inlines: cap }));
        continue;
      }

      const isLeaf =
        isVoid ||
        !node.children.some(
          (c) => isElementNode(c) && !editorSchema.isInline(c)
        );
      out.push(
        mk({
          ...common,
          backgroundColor: canonColor(rec.backgroundColor),
          checked: typeof rec.checked === 'boolean' ? rec.checked : undefined,
          children: isLeaf
            ? []
            : normTree(node.children, ignQuote || node.type === 'blockquote'),
          colSpan:
            typeof rec.colSpan === 'number' && rec.colSpan > 1
              ? rec.colSpan
              : 1,
          columnWidths: toRP(rec.columnWidths, (v) =>
            Array.isArray(v) &&
            v.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
              ? (v as number[])
              : BAD
          ),
          inlines: isLeaf && !isVoid ? collectInl(node.children) : [],
          isLeaf,
          latex:
            typeof rec.latex === 'string' ? normLatex(rec.latex) : undefined,
          level: typeof rec.level === 'number' ? rec.level : undefined,
          lineHeight:
            typeof rec.lineHeight === 'number' &&
            Number.isFinite(rec.lineHeight)
              ? Math.round(rec.lineHeight * 100) / 100
              : undefined,
          ref: typeof rec.ref === 'string' ? rec.ref : undefined,
          rowSpan:
            typeof rec.rowSpan === 'number' && rec.rowSpan > 1
              ? rec.rowSpan
              : 1,
        })
      );
    }
    return out;
  };

  const levelsEq = (a: NormBlock, b: NormBlock) => {
    if (a.listLevels?.raw !== b.listLevels?.raw) return false;
    const al = a.listLevels?.value;
    if (!al) return true;
    const bl = b.listLevels?.value;
    const def = defListStyle(a.listType);
    const depth = String(Math.max(1, a.indent));
    for (const k of new Set([
      ...Object.keys(al),
      ...(bl ? Object.keys(bl) : []),
    ])) {
      const ae = al[k];
      const be = bl?.[k];
      if (!ae) {
        if (
          be &&
          (be.extra !== undefined ||
            be.label !== undefined ||
            be.start !== undefined ||
            be.restartAfter !== undefined ||
            (be.style !== undefined && be.style !== def))
        ) {
          return false;
        }
        continue;
      }
      if (
        ae.extra !== be?.extra ||
        ae.label !== be?.label ||
        ae.start !== be?.start ||
        ae.restartAfter !== be?.restartAfter
      ) {
        return false;
      }
      if (
        (ae.style ?? (k === depth ? a.listStyle : undefined) ?? def) !==
        (be?.style ?? (k === depth ? b.listStyle : undefined) ?? def)
      ) {
        return false;
      }
    }
    return true;
  };

  const isEmptyBlk = (b: NormBlock): boolean =>
    (b.type === defaultBlockType &&
      b.isLeaf &&
      b.inlines.length === 0 &&
      b.otherProps === '') ||
    (b.type === 'blockquote' && !b.isLeaf && b.children.every(isEmptyBlk));

  const isEmptyRow = (b: NormBlock) =>
    b.type === 'tableRow' &&
    !b.isLeaf &&
    b.children.every(
      (c) =>
        c.type === 'tableCell' &&
        c.backgroundColor === '' &&
        c.children.every(isEmptyBlk)
    );

  const stripEmpties = (
    len: number,
    blocks: readonly NormBlock[],
    pred: (b: NormBlock) => boolean
  ) => {
    if (blocks.length <= len || !blocks.some(pred)) return blocks;
    const f = blocks.filter((b) => !pred(b));
    return f.length === len ? f : blocks;
  };

  const oneEq = (
    a: NormBlock,
    b: NormBlock,
    stripP: boolean,
    stripR: boolean
  ): boolean => {
    const colA = a.columnWidths ?? EMPTY_RP;
    const colB = b.columnWidths ?? EMPTY_RP;
    const colsOk =
      colA.raw === colB.raw &&
      (colA.value === undefined ||
        (colB.value !== undefined &&
          colA.value.length === colB.value.length &&
          colA.value.every((w, i) =>
            approx(w, colB.value?.[i] ?? Number.NaN, 3)
          )));
    if (
      EXACT_KEYS.some((k) => a[k] !== b[k]) ||
      TWIP_KEYS.some((k) => !rpEq(a[k], b[k], (x, y) => approx(x, y, 0.1))) ||
      !levelsEq(a, b) ||
      !colsOk ||
      !rpEq(
        a.tabStops,
        b.tabStops,
        (x, y) =>
          x.length === y.length &&
          x.every(
            (s, i) =>
              s.alignment === y[i].alignment &&
              approx(s.positionPx, y[i].positionPx, 0.1)
          )
      ) ||
      (a.imageWidth !== undefined &&
        (b.imageWidth === undefined ||
          !approx(a.imageWidth, b.imageWidth, 2))) ||
      (a.imageHeight !== undefined &&
        (b.imageHeight === undefined ||
          !approx(a.imageHeight, b.imageHeight, 2))) ||
      (!a.ignoreIndent && !b.ignoreIndent && a.indent !== b.indent)
    ) {
      return false;
    }
    return (
      tokensEq(a.inlines, b.inlines) &&
      blocksEq(a.children, b.children, stripP, stripR)
    );
  };

  const blocksEq = (
    revBlks: readonly NormBlock[],
    wordBlks: readonly NormBlock[],
    stripP: boolean,
    stripR: boolean
  ): boolean => {
    let aligned = stripP
      ? stripEmpties(revBlks.length, wordBlks, isEmptyBlk)
      : wordBlks;
    if (stripR) aligned = stripEmpties(revBlks.length, aligned, isEmptyRow);
    let wi = 0;

    for (const a of revBlks) {
      const fc =
        a.type === 'blockquote' && a.listType !== undefined
          ? a.children[0]
          : undefined;
      if (fc && (fc.type !== defaultBlockType || fc.listType !== undefined)) {
        const m = aligned[wi];
        if (
          m &&
          isEmptyBlk(m) &&
          m.type === defaultBlockType &&
          m.listType === a.listType &&
          m.listStyle === a.listStyle &&
          m.listRestart === a.listRestart &&
          m.indent === a.indent
        ) {
          let cur = wi + 1;
          let ok = true;
          for (const ch of a.children) {
            if (cur >= aligned.length) {
              ok = false;
              break;
            }
            const wb = aligned[cur];
            const matchC = (t: NormBlock) =>
              oneEq(
                { ...ch, ignoreIndent: true },
                { ...t, ignoreIndent: true },
                stripP,
                stripR
              );
            if (
              ch.type === defaultBlockType &&
              wb.type === 'blockquote' &&
              wb.children.length === 1 &&
              matchC(wb.children[0])
            ) {
              cur += 1;
              continue;
            }
            if (!matchC(wb)) {
              ok = false;
              break;
            }
            cur += 1;
            if (
              ch.type === 'table' &&
              cur < aligned.length &&
              isEmptyBlk(aligned[cur]) &&
              aligned[cur].listType === undefined
            ) {
              cur += 1;
            }
          }
          if (ok) {
            wi = cur;
            continue;
          }
        }
      }
      if (wi >= aligned.length || !oneEq(a, aligned[wi], stripP, stripR)) {
        return false;
      }
      wi += 1;
    }
    return wi === aligned.length;
  };

  return (
    revNodes: readonly Descendant[],
    wordNodes: readonly Descendant[],
    stripP: boolean,
    stripR: boolean
  ) => blocksEq(normTree(revNodes), normTree(wordNodes), stripP, stripR);
};
