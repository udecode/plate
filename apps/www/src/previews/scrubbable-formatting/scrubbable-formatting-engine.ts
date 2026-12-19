import {
  type Decoration,
  type Descendant,
  definePlugin,
  type Editor,
  ElementApi,
  property,
  RangeApi,
  TextApi,
  type Value,
} from 'platejs';

export const SCRUB_WEIGHT_KEY = 'scrubWeight' as const;
export const SCRUB_SLANT_KEY = 'scrubSlant' as const;
export const SCRUB_UNDERLINE_KEY = 'scrubUnderline' as const;

export type ScrubDialKind = 'align' | 'slant' | 'underline' | 'weight';
export type ScrubAlign = 'center' | 'left' | 'right';
export type ScrubFormattingState = Readonly<{
  align: ScrubAlign;
  hasRangeSelection: boolean;
  lineHeight: number;
  slant: number;
  underline: number;
  weight: number;
}>;
export type ScrubPatch = Partial<
  Omit<ScrubFormattingState, 'hasRangeSelection'>
>;

export const SCRUB_LIMITS = {
  lineHeight: { def: 1.45, max: 2.2, min: 1.05, step: 0.05 },
  slant: { def: 0, max: 20, min: -20, step: 2 },
  underline: { def: 0, max: 4.5, min: 0, step: 0.3 },
  weight: { def: 400, max: 900, min: 200, step: 25 },
} as const;

const ALIGNS: readonly ScrubAlign[] = ['left', 'center', 'right'];
const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const roundTo = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
const numMark = <K extends string>(key: K, def: number) =>
  definePlugin(key, {
    schema: { mark: property.number({ default: def, omitDefault: true }) },
  });

export const BaseScrubWeightPlugin = numMark(SCRUB_WEIGHT_KEY, 400);
export const BaseScrubSlantPlugin = numMark(SCRUB_SLANT_KEY, 0);
export const BaseScrubUnderlinePlugin = numMark(SCRUB_UNDERLINE_KEY, 0);
export const BaseScrubFormattingPlugins = [
  BaseScrubWeightPlugin,
  BaseScrubSlantPlugin,
  BaseScrubUnderlinePlugin,
] as const;

export const createInitialScrubValue = (): Value => [
  {
    children: [
      { text: 'Dial ' },
      { [SCRUB_WEIGHT_KEY]: 780, text: 'weight' },
      { text: ' from hairline to heavy,' },
    ],
    id: 'scrub-line-1',
    lineHeight: 1.45,
    textAlign: 'left',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'tilt ' },
      { [SCRUB_SLANT_KEY]: 15, text: 'italics' },
      { text: ' forward or back,' },
    ],
    id: 'scrub-line-2',
    lineHeight: 1.45,
    textAlign: 'left',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'and give ' },
      {
        [SCRUB_UNDERLINE_KEY]: 3.2,
        [SCRUB_WEIGHT_KEY]: 620,
        text: 'underlines',
      },
      { text: ' real mass.' },
    ],
    id: 'scrub-line-3',
    lineHeight: 1.45,
    textAlign: 'left',
    type: 'paragraph',
  },
];

export const dragScrubPatch = (
  kind: ScrubDialKind,
  s: ScrubFormattingState,
  dx: number,
  dy: number
): ScrubPatch => {
  if (kind === 'weight') {
    return { weight: clamp(Math.round(s.weight + dx * 3.5), 200, 900) };
  }
  if (kind === 'slant') {
    const next = clamp(roundTo(s.slant + dx * 0.2, 1), -20, 20);
    return { slant: Math.abs(next) < 0.8 ? 0 : next };
  }
  if (kind === 'underline') {
    const next = clamp(roundTo(s.underline + dy * 0.032, 1), 0, 4.5);
    return { underline: next < 0.2 ? 0 : next };
  }
  return {
    align: ALIGNS[clamp(ALIGNS.indexOf(s.align) + Math.round(dx / 44), 0, 2)],
    lineHeight: clamp(roundTo(s.lineHeight + dy * 0.0085, 2), 1.05, 2.2),
  };
};

const readNum = (rec: Record<string, unknown>, key: string, def: number) =>
  typeof rec[key] === 'number' && Number.isFinite(rec[key]) ? rec[key] : def;

export const readScrubFormatting = (editor: Editor): ScrubFormattingState => {
  const sel = editor.read.selection();
  const hasRangeSelection = Boolean(sel && !RangeApi.isCollapsed(sel));
  const blocks = editor.read.value().children;
  const block = blocks[sel ? sel.anchor.path[0] : 0] ?? blocks[0];
  const bRec = ElementApi.isElement(block)
    ? (block as Record<string, unknown>)
    : {};
  let leaf: unknown = ElementApi.isElement(block) ? block.children[0] : null;
  if (sel) {
    const start = RangeApi.start(sel);
    const first = editor.read.nodes.get(start.path)?.[0];
    const lastIdx = start.path.at(-1);
    leaf =
      hasRangeSelection &&
      lastIdx !== undefined &&
      TextApi.isText(first) &&
      start.offset === first.text.length
        ? (editor.read.nodes.get([
            ...start.path.slice(0, -1),
            lastIdx + 1,
          ])?.[0] ?? first)
        : first;
  }
  const tRec = TextApi.isText(leaf) ? (leaf as Record<string, unknown>) : {};
  const align =
    bRec.textAlign === 'center' || bRec.textAlign === 'right'
      ? bRec.textAlign
      : 'left';
  return {
    align,
    hasRangeSelection,
    lineHeight: readNum(bRec, 'lineHeight', 1.45),
    slant: readNum(tRec, SCRUB_SLANT_KEY, 0),
    underline: readNum(tRec, SCRUB_UNDERLINE_KEY, 0),
    weight: readNum(tRec, SCRUB_WEIGHT_KEY, 400),
  };
};

export const applyScrubPatch = (
  editor: Editor,
  patch: ScrubPatch,
  historyMode: 'merge' | 'new-batch' = 'new-batch'
) => {
  editor.update({ history: historyMode }, (tx) => {
    const sel = editor.read.selection();
    const target = sel && !RangeApi.isCollapsed(sel) ? sel : [];
    for (const [key, val, def] of [
      [SCRUB_WEIGHT_KEY, patch.weight, 400],
      [SCRUB_SLANT_KEY, patch.slant, 0],
      [SCRUB_UNDERLINE_KEY, patch.underline, 0],
    ] as const) {
      if (val === undefined) continue;
      const opts = { at: target, match: TextApi.isText, split: true };
      if (val === def) tx.nodes.unset(key, opts);
      else tx.nodes.set({ [key]: val }, opts);
    }
    if (patch.align !== undefined || patch.lineHeight !== undefined) {
      tx.nodes.set(
        {
          ...(patch.align !== undefined ? { textAlign: patch.align } : {}),
          ...(patch.lineHeight !== undefined
            ? { lineHeight: patch.lineHeight }
            : {}),
        },
        {
          at: target,
          match: (n: Descendant) =>
            ElementApi.isElement(n) &&
            (n.type === 'paragraph' || n.type === 'heading'),
        }
      );
    }
  });
};

export const toggleScrubDial = (editor: Editor, kind: ScrubDialKind) => {
  const s = readScrubFormatting(editor);
  applyScrubPatch(
    editor,
    kind === 'weight'
      ? { weight: s.weight >= 600 ? 400 : 750 }
      : kind === 'slant'
        ? { slant: s.slant === 0 ? 15 : 0 }
        : kind === 'underline'
          ? { underline: s.underline > 0 ? 0 : 1.8 }
          : { align: ALIGNS[(ALIGNS.indexOf(s.align) + 1) % 3] }
  );
};

export const stepScrubDial = (
  editor: Editor,
  kind: ScrubDialKind,
  key: string
): boolean => {
  if (key === 'Enter' || key === ' ') {
    toggleScrubDial(editor, kind);
    return true;
  }
  const s = readScrubFormatting(editor);
  const bump = (field: keyof typeof SCRUB_LIMITS, dir: number, dec: number) => {
    const { max, min, step } = SCRUB_LIMITS[field];
    applyScrubPatch(editor, {
      [field]: clamp(roundTo(s[field] + dir * step, dec), min, max),
    });
    return true;
  };
  if (kind === 'align') {
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      applyScrubPatch(editor, {
        align:
          ALIGNS[
            clamp(
              ALIGNS.indexOf(s.align) + (key === 'ArrowRight' ? 1 : -1),
              0,
              2
            )
          ],
      });
      return true;
    }
    return key === 'ArrowDown' || key === 'ArrowUp'
      ? bump('lineHeight', key === 'ArrowDown' ? 1 : -1, 2)
      : false;
  }
  const inc =
    kind === 'underline'
      ? key === 'ArrowDown' || key === 'ArrowRight'
      : key === 'ArrowRight' || key === 'ArrowUp';
  const dec =
    kind === 'underline'
      ? key === 'ArrowUp' || key === 'ArrowLeft'
      : key === 'ArrowLeft' || key === 'ArrowDown';
  if (inc || dec) return bump(kind, inc ? 1 : -1, kind === 'weight' ? 0 : 1);
  if (key === 'Home' || key === 'End' || key === '0') {
    const lim = SCRUB_LIMITS[kind];
    applyScrubPatch(editor, {
      [kind]: key === '0' ? lim.def : key === 'Home' ? lim.min : lim.max,
    });
    return true;
  }
  return false;
};

export const formatDialReadout = (
  kind: ScrubDialKind,
  s: ScrubFormattingState
) =>
  kind === 'weight'
    ? `Weight ${Math.round(s.weight)}`
    : kind === 'slant'
      ? `Slant ${s.slant > 0 ? `+${s.slant.toFixed(0)}` : s.slant.toFixed(0)}°`
      : kind === 'underline'
        ? s.underline === 0
          ? 'Underline off'
          : `Heft ${s.underline.toFixed(1)}px`
        : `${s.align === 'center' ? 'Center' : s.align === 'right' ? 'Right' : 'Left'} · ${s.lineHeight.toFixed(2)}×`;

export const buildSlantWordDecorations = (
  node: unknown,
  path: readonly number[]
): Decoration[] => {
  if (!TextApi.isText(node)) return [];
  const deg = (node as Record<string, unknown>)[SCRUB_SLANT_KEY];
  if (typeof deg !== 'number' || deg === 0) return [];
  return [...node.text.matchAll(/\S+/gu)].map((m) => ({
    attributes: { 'data-scrub-slant': String(deg) },
    key: `slant:${path.join(',')}:${m.index}-${m.index + m[0].length}`,
    range: {
      anchor: { offset: m.index, path },
      focus: { offset: m.index + m[0].length, path },
    },
  }));
};
