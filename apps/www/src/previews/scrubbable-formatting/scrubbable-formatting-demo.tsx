'use client';

import { cn } from 'cn';
import {
  MoveHorizontalIcon,
  MoveIcon,
  MoveVerticalIcon,
  Redo2Icon,
  RotateCcwIcon,
  Undo2Icon,
} from 'lucide-react';
import {
  allBlocks,
  blocksIn,
  type DecorationEntry,
  decorationFacet,
  definePlugin,
  domLeafSpecFacet,
  draw,
  type Editor as PlateEditor,
  ends,
  isCollapsed,
  isTextNode,
  type Json,
  provide,
  rangeOf,
  rootsReplace,
  schemaContribution,
  selectionOf,
  setEach,
  setMark,
  span,
  valueOf,
} from 'platejs';
import {
  EditorRoot,
  useCreateEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { AlignKit } from '@/registry/components/editor/align';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LineHeightKit } from '@/registry/components/editor/line-height';

type Kind = 'align' | 'slant' | 'underline' | 'weight';
type State = ReturnType<typeof readScrubFormatting>;
type Patch = Partial<
  Pick<State, 'align' | 'lineHeight' | 'slant' | 'underline' | 'weight'>
>;

const ALIGNS = ['left', 'center', 'right'] as const;
type Align = (typeof ALIGNS)[number];

const AXES = {
  lineHeight: {
    decimals: 2,
    max: 2.2,
    min: 1.05,
    perPx: 0.0085,
    snap: 0,
    step: 0.05,
  },
  slant: { decimals: 1, max: 20, min: -20, perPx: 0.2, snap: 0.8, step: 2 },
  underline: {
    decimals: 1,
    max: 4.5,
    min: 0,
    perPx: 0.032,
    snap: 0.2,
    step: 0.3,
  },
  weight: { decimals: 0, max: 900, min: 200, perPx: 3.5, snap: 0, step: 25 },
} as const;
const DEFAULTS = { slant: 0, underline: 0, weight: 400 } as const;

const DIALS = [
  {
    axis: 'weight',
    className: 'cursor-ew-resize',
    Cue: MoveHorizontalIcon,
    kind: 'weight',
    label: 'Weight dial (200 to 900)',
  },
  {
    axis: 'slant',
    className: 'cursor-ew-resize',
    Cue: MoveHorizontalIcon,
    kind: 'slant',
    label: 'Slant dial (forward or reverse italic)',
  },
  {
    axis: 'underline',
    className: 'cursor-ns-resize',
    Cue: MoveVerticalIcon,
    kind: 'underline',
    label: 'Underline heft dial',
  },
  {
    axis: 'lineHeight',
    className: 'cursor-move',
    Cue: MoveIcon,
    kind: 'align',
    label: 'Alignment and leading 2D dial',
  },
] as const;

const EDITOR_CLASS = cn(
  'relative z-10 mx-auto min-h-full max-w-[880px] px-6 pt-8 pb-12 text-[17px] tracking-[-0.011em] whitespace-pre-wrap [text-wrap:pretty] [overflow-wrap:anywhere] text-zinc-800 outline-none selection:bg-transparent selection:text-current sm:px-10 sm:pt-16 sm:text-[21px] dark:text-zinc-200 [&>div]:pb-4',
  '[&_:is(h1,h2,h6)]:m-0 [&_:is(h1,h2,h6)]:p-0 [&_:is(h1,h2,h6)]:[font-family:inherit] [&_:is(h1,h2,h6)]:font-normal',
  '[&_h1]:text-[56px] [&_h1]:tracking-[-0.035em] [&_h1]:whitespace-pre-line [&_h1]:text-balance [&_h1]:text-zinc-950 sm:[&_h1]:text-[84px] dark:[&_h1]:text-zinc-50',
  '[&_h2]:pt-4 [&_h2]:text-[22px] [&_h2]:tracking-[-0.02em] [&_h2]:text-balance [&_h2]:text-zinc-600 sm:[&_h2]:pt-5 sm:[&_h2]:text-[30px] dark:[&_h2]:text-zinc-400',
  '[&_h6]:pt-5 [&_h6]:pb-3 [&_h6]:text-sm [&_h6]:tracking-normal [&_h6]:text-zinc-500 sm:[&_h6]:pt-6 sm:[&_h6]:pb-6 dark:[&_h6]:text-zinc-400',
  "[&_[style*='--ss']]:inline-block [&_[style*='--ss']]:[transform:skewX(var(--ss))] [&_[style*='--ss']]:[transform-origin:50%_60%] [&_h1_[style*='--ss']]:[transform:translateX(var(--sx,0px))_skewX(var(--ss))]",
  "[&_[style*='--su']]:[--su-h:max(1px,round(nearest,min(calc(var(--su-n)*0.048em),calc(var(--su-n)*1.5px)),1px))] [&_[style*='--su']]:[box-decoration-break:clone] [&_[style*='--su']]:[border-bottom:var(--su-h)_solid_currentColor] [&_[style*='--su']]:pb-[max(2px,round(up,0.08em,1px))] [&_[style*='--su']]:[-webkit-box-decoration-break:clone]"
);

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
const num = (v: unknown, def: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v : def;

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

export const ScrubFormattingPlugin = definePlugin({
  key: 'scrubFormatting',
  build() {
    return [
      schemaContribution(
        {
          marks: {
            scrubSlant: { kind: 'number' },
            scrubUnderline: { kind: 'number' },
            scrubWeight: { kind: 'number' },
          },
        },
        'scrubFormatting'
      ),
      provide(domLeafSpecFacet, {
        renderer: (w) =>
          typeof w === 'number'
            ? draw({
                attrs: { style: `--sw:${w};font-weight:${w}` },
                tag: 'span',
              })
            : null,
        type: 'scrubWeight',
      }),
      provide(domLeafSpecFacet, {
        renderer: (u) =>
          typeof u === 'number' && u > 0
            ? draw({
                attrs: { style: `--su:${u}px;--su-n:${u}` },
                tag: 'span',
              })
            : null,
        type: 'scrubUnderline',
      }),
      provide(decorationFacet, {
        decorate: ({ state, visible }) => {
          const ranges =
            visible.length > 0 ? visible : [span(0, state.doc.size())];
          const out: Decoration[] = [];
          for (const range of ranges) {
            for (const [, at, n] of state.doc.nodes(range)) {
              if (!isTextNode(n)) continue;
              const deg = num(n.scrubSlant, 0);
              if (!deg) continue;
              for (const m of n.text.matchAll(/\S+/gu)) {
                if (m.index === undefined) continue;
                out.push({
                  kind: 'mark',
                  range: span(
                    at.pos + m.index,
                    at.pos + m.index + m[0].length,
                    at.root
                  ),
                  spec: draw({
                    attrs: {
                      'data-scrub-slant': `${deg}`,
                      style:
                        deg > 0
                          ? `--ss:${-deg}deg;--sx:${round(-deg * 0.0038, 4)}em`
                          : `--ss:${-deg}deg`,
                    },
                    tag: 'span',
                  }),
                });
              }
            }
          }
          return out;
        },
        pluginKey: 'scrubFormatting',
      }),
    ];
  },
});

/** Leading each block is set at before anyone touches the dial. */
const blockLeading = (block: Record<string, unknown>) =>
  block.type === 'heading'
    ? block.level === 1
      ? 1.05
      : block.level === 2
        ? 1.35
        : 1.5
    : 1.6;

export const createInitialScrubValue = () =>
  [
    {
      children: [
        { scrubWeight: 300, text: 'The ' },
        { scrubWeight: 860, text: 'weight' },
        { scrubWeight: 300, text: ' of a word' },
      ],
      level: 1,
      type: 'heading',
    },
    {
      children: [
        {
          scrubSlant: 10,
          text: 'Before a sentence tells you anything, it has already stood a certain way on the page.',
        },
      ],
      level: 2,
      type: 'heading',
    },
    {
      children: [
        { scrubWeight: 600, text: 'Ines Marlow' },
        { text: '  ·  Letterpress notes, spring' },
      ],
      level: 6,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'My grandfather set type by hand, and he judged a page with his thumb before he read a word of it. Bold was never volume to him. It was ',
        },
        { scrubWeight: 760, text: 'more metal against the paper' },
        {
          text: ', a line he could find in the dark because it had bitten deeper.',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [
        { text: 'Italics came out of Venice in 1501, a narrow, ' },
        { scrubSlant: 14, text: 'leaning' },
        {
          text: ' hand that let a whole Virgil travel in a coat pocket. The underline is older and blunter: one stroke that says ',
        },
        { scrubUnderline: 2.8, scrubWeight: 560, text: 'look here' },
        { text: ', exactly as heavy as the hand that drew it.' },
      ],
      type: 'paragraph',
    },
  ].map((block, i) => ({
    ...block,
    id: `scrub-${i + 1}`,
    lineHeight: blockLeading(block),
    textAlign: 'left',
  }));

/** The value covering most of the scope, and whether anything disagrees. */
const summarize = <T,>(rows: ReadonlyArray<readonly [T, number]>, def: T) => {
  const totals = new Map<T, number>();
  for (const [value, size] of rows) {
    totals.set(value, (totals.get(value) ?? 0) + size);
  }
  let [value, best] = [def, 0];
  for (const [candidate, size] of totals) {
    if (size > best) [value, best] = [candidate, size];
  }
  return { mixed: totals.size > 1, value };
};

export const readScrubFormatting = (editor: PlateEditor) => {
  const sel = selectionOf(editor);
  const selRange = rangeOf(sel);
  const range = selRange && !isCollapsed(selRange) ? selRange : null;
  const targetSpan = range ?? span(0, editor.doc.size());
  const { from: rangeFrom, to: rangeTo } = ends(targetSpan);

  const weights: Array<readonly [number, number]> = [];
  const slants: Array<readonly [number, number]> = [];
  const underlines: Array<readonly [number, number]> = [];
  for (const [, at, leaf] of editor.doc.nodes(targetSpan)) {
    if (!isTextNode(leaf)) continue;
    const from = Math.max(at.pos, rangeFrom);
    const to = Math.min(at.pos + leaf.text.length, rangeTo);
    if (to <= from) continue;
    weights.push([num(leaf.scrubWeight, DEFAULTS.weight), to - from]);
    slants.push([num(leaf.scrubSlant, DEFAULTS.slant), to - from]);
    underlines.push([num(leaf.scrubUnderline, DEFAULTS.underline), to - from]);
  }

  const aligns: Array<readonly [Align, number]> = [];
  const leadings: Array<readonly [number, number]> = [];
  let releaded = false;
  const blocks = range ? blocksIn(editor, range) : [...allBlocks(editor)];
  for (const { node: block } of blocks) {
    const seeded = blockLeading(block);
    const leading = num(block.lineHeight, seeded);
    aligns.push([ALIGNS.find((a) => a === block.textAlign) ?? 'left', 1]);
    leadings.push([leading, 1]);
    releaded ||= leading !== seeded;
  }

  const align = summarize<Align>(aligns, 'left');
  const lineHeight = summarize(leadings, 1.6);
  const slant = summarize<number>(slants, DEFAULTS.slant);
  const underline = summarize<number>(underlines, DEFAULTS.underline);
  const weight = summarize<number>(weights, DEFAULTS.weight);
  const mixed = {
    align: align.mixed,
    lineHeight: lineHeight.mixed,
    slant: slant.mixed,
    underline: underline.mixed,
    weight: weight.mixed,
  };

  return {
    align: align.value,
    applied: {
      align:
        (!mixed.align && align.value !== 'left') ||
        (!mixed.lineHeight && releaded),
      slant: !mixed.slant && slant.value !== DEFAULTS.slant,
      underline: !mixed.underline && underline.value !== DEFAULTS.underline,
      weight: !mixed.weight && weight.value !== DEFAULTS.weight,
    },
    hasRangeSelection: range !== null,
    lineHeight: lineHeight.value,
    mixed,
    slant: slant.value,
    underline: underline.value,
    weight: weight.value,
  };
};

const shallowEqual = <T extends object>(a: T, b: T) =>
  (Object.keys(a) as Array<keyof T>).every((k) => a[k] === b[k]);
const sameState = (a: State, b: State) =>
  shallowEqual(a.mixed, b.mixed) &&
  shallowEqual(a.applied, b.applied) &&
  shallowEqual({ ...a, applied: 0, mixed: 0 }, { ...b, applied: 0, mixed: 0 });

export const dragScrubPatch = (
  kind: Kind,
  s: State,
  dx: number,
  dy: number
): Patch => {
  const f = kind === 'align' ? 'lineHeight' : kind;
  const ax = AXES[f];
  const delta = kind === 'align' || kind === 'underline' ? dy : dx;
  const raw = clamp(
    round(s[f] + delta * ax.perPx, ax.decimals),
    ax.min,
    ax.max
  );
  const value = Math.abs(raw) < ax.snap ? 0 : raw;
  if (kind !== 'align') return { [kind]: value };

  const column = Math.round(dx / 44);
  const patch: Patch = {};
  // Sliding sideways must not flatten mixed leading, nor the reverse.
  if (column !== 0 || !s.mixed.align) {
    patch.align = ALIGNS[clamp(ALIGNS.indexOf(s.align) + column, 0, 2)];
  }
  if (Math.abs(dy) >= 12 || !s.mixed.lineHeight) patch.lineHeight = value;
  return patch;
};

export const applyScrubPatch = (
  editor: PlateEditor,
  patch: Patch,
  history: 'merge' | 'new-batch' = 'new-batch'
) =>
  editor.update(
    (tx) => {
      const sel = selectionOf(editor);
      const selRange = rangeOf(sel);
      const range = selRange && !isCollapsed(selRange) ? selRange : null;
      const targetSpan = range ?? span(0, tx.state.doc.size());
      for (const [k, v, d] of [
        ['scrubWeight', patch.weight, DEFAULTS.weight],
        ['scrubSlant', patch.slant, DEFAULTS.slant],
        ['scrubUnderline', patch.underline, DEFAULTS.underline],
      ] as const) {
        if (v === undefined) continue;
        setMark(tx, k, v === d ? null : v, targetSpan);
      }
      const block: Record<string, Json> = {};
      if (patch.align) block.textAlign = patch.align;
      if (patch.lineHeight !== undefined) block.lineHeight = patch.lineHeight;
      if (Object.keys(block).length > 0) {
        const blocks = range ? blocksIn(tx, range) : [...allBlocks(tx)];
        setEach(tx, blocks, block);
      }
    },
    { merge: history === 'merge' }
  );

/**
 * One drag, one undo step. The batch opens on the first move that changes the
 * document, so a still start never merges into the previous gesture.
 */
export const startScrub = (editor: PlateEditor, kind: Kind) => {
  const start = readScrubFormatting(editor);
  let opened = false;
  return (dx: number, dy: number) => {
    const before = valueOf(editor);
    applyScrubPatch(
      editor,
      dragScrubPatch(kind, start, dx, dy),
      opened ? 'merge' : 'new-batch'
    );
    opened ||= valueOf(editor) !== before;
  };
};

const stepAxis = (f: keyof typeof AXES, v: number, d: number) => {
  const ax = AXES[f];
  return clamp(round(v + d * ax.step, ax.decimals), ax.min, ax.max);
};

export const stepScrubDial = (
  editor: PlateEditor,
  kind: Kind,
  key: unknown
) => {
  if (typeof key !== 'string') return false;
  const s = readScrubFormatting(editor);
  const d =
    { ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1 }[key] ?? 0;
  let next: Patch | null = null;
  if (key === 'Enter' || key === ' ') {
    next =
      kind === 'align'
        ? { align: ALIGNS[(ALIGNS.indexOf(s.align) + 1) % 3] }
        : kind === 'weight'
          ? { weight: !s.mixed.weight && s.weight >= 600 ? 400 : 750 }
          : {
              [kind]:
                !s.mixed[kind] && s[kind] ? 0 : kind === 'slant' ? 15 : 1.8,
            };
  } else if (kind === 'align' && d) {
    next =
      key === 'ArrowLeft' || key === 'ArrowRight'
        ? { align: ALIGNS[clamp(ALIGNS.indexOf(s.align) + d, 0, 2)] }
        : { lineHeight: stepAxis('lineHeight', s.lineHeight, d) };
  } else if (kind !== 'align' && d) {
    const flip =
      kind !== 'underline' && (key === 'ArrowUp' || key === 'ArrowDown');
    next = { [kind]: stepAxis(kind, s[kind], flip ? -d : d) };
  } else if (kind !== 'align') {
    const edge = {
      '0': DEFAULTS[kind],
      End: AXES[kind].max,
      Home: AXES[kind].min,
    }[key];
    if (edge !== undefined) next = { [kind]: edge };
  }
  if (!next) return false;
  applyScrubPatch(editor, next);
  return true;
};

const formatState = (s: State) => ({
  align: s.mixed.align
    ? 'Align Mixed'
    : `${s.align[0].toUpperCase()}${s.align.slice(1)}`,
  lineHeight: s.mixed.lineHeight
    ? 'Leading Mixed'
    : `Leading ${s.lineHeight.toFixed(2)}×`,
  slant: s.mixed.slant
    ? 'Slant Mixed'
    : `Slant ${s.slant > 0 ? '+' : ''}${s.slant.toFixed(0)}°`,
  underline: s.mixed.underline
    ? 'Underline Mixed'
    : s.underline
      ? `Underline ${s.underline.toFixed(1)}px`
      : 'Underline off',
  weight: s.mixed.weight ? 'Weight Mixed' : `Weight ${Math.round(s.weight)}`,
});

const formatDial = (kind: Kind, s: State) => {
  const text = formatState(s);
  if (kind !== 'align') return text[kind];
  return s.mixed.lineHeight
    ? text.align
    : `${text.align} · ${s.lineHeight.toFixed(2)}×`;
};

function DialGlyph({ kind, state: s }: { kind: Kind; state: State }) {
  if (kind === 'weight') {
    return (
      <span
        className="inline-flex w-[15px] justify-center"
        style={{ fontWeight: s.mixed.weight ? 700 : s.weight }}
      >
        B
      </span>
    );
  }
  if (kind === 'slant') {
    return (
      <svg
        aria-hidden
        className="h-[14.5px] w-2.5 overflow-visible"
        fill="none"
        stroke="currentColor"
        style={{ transform: `skewX(${s.mixed.slant ? -12 : -s.slant}deg)` }}
        viewBox="0 0 10 14.5"
      >
        <path d="M5 .8v12.9" strokeWidth="2.2" />
        <path d="M1.2.8h7.6M1.2 13.7h7.6" strokeWidth="1.6" />
      </svg>
    );
  }
  if (kind === 'underline') {
    const heft = s.mixed.underline ? 2 : s.underline;
    return (
      <span className="relative inline-flex w-[15px] justify-center font-medium">
        U
        <i
          className={cn(
            'absolute inset-x-0 top-[calc(100%-1px)] rounded-full bg-current',
            !heft && 'opacity-30'
          )}
          style={{ height: Math.max(1, heft) }}
        />
      </span>
    );
  }
  return (
    <span
      className={cn(
        'flex w-4 flex-col',
        s.align === 'center' && 'items-center',
        s.align === 'right' && 'items-end'
      )}
      style={{ gap: 1.4 + ((s.lineHeight - 1.05) / 1.15) * 3.8 }}
    >
      <i className="h-0.5 w-4 rounded-full bg-current" />
      <i className="h-0.5 w-[11px] rounded-full bg-current" />
      <i className="h-0.5 w-3.5 rounded-full bg-current" />
    </span>
  );
}

const THUMB = 'absolute size-2 rounded-full bg-[#FF6B47]';
const progress = (f: keyof typeof AXES, v: number) =>
  (v - AXES[f].min) / (AXES[f].max - AXES[f].min);

function ScrubHud({
  anchor,
  kind,
  state: s,
}: {
  anchor: DOMRect;
  kind: Kind;
  state: State;
}) {
  const above = anchor.top >= 44;
  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none fixed z-50 flex h-8 -translate-x-1/2 items-center gap-2.5 rounded-full bg-zinc-950 px-3 text-[13px] font-medium whitespace-nowrap text-white tabular-nums shadow-[0_6px_20px_-6px_rgba(0,0,0,0.45)] dark:ring-1 dark:ring-white/15',
        above && '-translate-y-full'
      )}
      data-slot="scrub-hud"
      style={{
        left: clamp(
          anchor.left + anchor.width / 2,
          88,
          document.documentElement.clientWidth - 88
        ),
        top: above ? anchor.top - 8 : anchor.bottom + 8,
      }}
    >
      {kind === 'align' ? (
        <span className="relative size-5 rounded-[5px] bg-white/15">
          <i className="absolute inset-x-1 top-1/2 h-px bg-white/25" />
          <i className="absolute inset-y-1 left-1/2 w-px bg-white/25" />
          <i
            className={THUMB}
            style={{
              transform: `translate(${ALIGNS.indexOf(s.align) * 6}px, ${progress('lineHeight', s.lineHeight) * 12}px)`,
            }}
          />
        </span>
      ) : kind === 'underline' ? (
        <span className="relative h-5 w-2">
          <i className="absolute inset-y-0 left-[3px] w-0.5 rounded-full bg-white/30" />
          <i
            className={THUMB}
            style={{
              transform: `translateY(${progress(kind, s.underline) * 12}px)`,
            }}
          />
        </span>
      ) : (
        <span className="relative h-2 w-12">
          <i className="absolute inset-x-0 top-[3px] h-0.5 rounded-full bg-white/30" />
          <i
            className={THUMB}
            style={{
              transform: `translateX(${progress(kind, s[kind]) * 40}px)`,
            }}
          />
        </span>
      )}
      <span>{formatDial(kind, s)}</span>
    </div>
  );
}

function FooterButton({
  children,
  className,
  icon: Icon,
  ...props
}: React.ComponentProps<'button'> & { icon: typeof Undo2Icon }) {
  return (
    <button
      className={cn(
        'inline-flex size-9 items-center justify-center rounded-lg text-zinc-700 outline-none hover:bg-black/[0.06] focus-visible:ring-[3px] focus-visible:ring-[#EB4320]/45 disabled:pointer-events-none disabled:opacity-35 sm:size-8 dark:text-zinc-300 dark:hover:bg-white/10',
        className
      )}
      // Keeps the caret, and the mobile keyboard, exactly as they were.
      onPointerDown={(e) => e.preventDefault()}
      type="button"
      {...props}
    >
      <Icon className="size-3.5" />
      {children}
    </button>
  );
}

const nudgeCue = (el: SVGSVGElement | null) => {
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return undefined;
  }
  const nudge = el.animate(
    { transform: ['none', 'translateX(3px)', 'translateX(-3px)', 'none'] },
    {
      delay: 900,
      duration: 700,
      easing: 'cubic-bezier(0.77, 0, 0.175, 1)',
      iterations: 2,
    }
  );
  return () => nudge.cancel();
};

export default function ScrubbableFormattingDemo() {
  const editor = useCreateEditor({
    initialValue: createInitialScrubValue(),
    plugins: [
      ...BasicBlocksKit,
      ...AlignKit,
      ...LineHeightKit,
      ScrubFormattingPlugin,
    ],
  });
  const { canRedo, canUndo, redo, undo } = useEditorHistory({
    editor,
  });
  const state = useEditorSelector(readScrubFormatting, {
    equalityFn: sameState,
    editor,
  });
  const [active, setActive] = React.useState<{
    anchor: DOMRect;
    kind: Kind;
  } | null>(null);
  const [selectionRects, setSelectionRects] = React.useState<
    ReadonlyArray<{ height: number; left: number; top: number; width: number }>
  >([]);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const gesture = React.useRef<{
    moved: boolean;
    pointerId: number;
    scrub: ReturnType<typeof startScrub>;
    x: number;
    y: number;
  } | null>(null);

  const measureSelection = React.useCallback(() => {
    const host = containerRef.current;
    const domSel = window.getSelection();
    if (
      !host ||
      !domSel ||
      domSel.isCollapsed ||
      domSel.rangeCount === 0 ||
      !host.contains(domSel.anchorNode) ||
      !host.contains(domSel.focusNode)
    ) {
      setSelectionRects((prev) => (prev.length ? [] : prev));
      return;
    }
    const box = host.getBoundingClientRect();
    const range = domSel.getRangeAt(0);
    const slanted = [
      ...host.querySelectorAll<HTMLElement>('[data-scrub-slant]'),
    ]
      .filter((el) => range.intersectsNode(el))
      .map((el) => ({
        deg: Number(el.dataset.scrubSlant) || 0,
        rect: el.getBoundingClientRect(),
      }));
    const raw = [...range.getClientRects()].filter(
      (r) => r.width > 0.5 && r.height > 0.5
    );
    // Drop boxes fully contained inside a sibling rect on the same line,
    // and trim skewed empty-ascent air on slanted words so adjacent letters stay clear.
    const rects = raw
      .filter(
        (r, i) =>
          !raw.some(
            (o, j) =>
              i !== j &&
              o.left <= r.left + 0.5 &&
              o.right >= r.right - 0.5 &&
              o.top <= r.top + 0.5 &&
              o.bottom >= r.bottom - 0.5
          )
      )
      .map((r) => {
        let { left, right } = r;
        const cy = r.top + r.height / 2;
        const match = slanted.find(
          ({ rect }) =>
            cy >= rect.top &&
            cy <= rect.bottom &&
            Math.abs(rect.left + rect.width / 2 - (r.left + r.width / 2)) <=
              Math.max(8, rect.width * 0.15)
        );
        if (match && match.deg !== 0) {
          const { deg, rect } = match;
          const tan = Math.abs(Math.tan((deg * Math.PI) / 180));
          const skewTop = 0.6 * rect.height * tan;
          const skewBot = 0.4 * rect.height * tan;
          const baseLeft = deg < 0 ? rect.left + skewTop : rect.left + skewBot;
          const baseRight =
            deg < 0 ? rect.right - skewBot : rect.right - skewTop;
          const edge = Math.min(0.08 * rect.height, 5);
          left = baseLeft + (deg < 0 ? -0.22 : 0.22) * rect.height * tan - edge;
          right = baseRight + (deg < 0 ? 0.28 : 0.3) * rect.height * tan + edge;
        }
        return {
          height: r.height,
          left: left - box.left + host.scrollLeft,
          top: r.top - box.top + host.scrollTop,
          width: Math.max(1, right - left),
        };
      });
    setSelectionRects(rects);
  }, []);

  React.useLayoutEffect(() => {
    measureSelection();
  }, [measureSelection, state]);

  React.useEffect(() => {
    document.addEventListener('selectionchange', measureSelection);
    window.addEventListener('resize', measureSelection);
    return () => {
      document.removeEventListener('selectionchange', measureSelection);
      window.removeEventListener('resize', measureSelection);
    };
  }, [measureSelection]);

  React.useEffect(() => {
    if (document.getElementById('plate-scrub-inter-vf')) return;
    document.head.append(
      Object.assign(document.createElement('link'), {
        href: 'https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,100..900&display=swap',
        id: 'plate-scrub-inter-vf',
        rel: 'stylesheet',
      })
    );
  }, []);

  const onPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    kind: Kind
  ) => {
    if (gesture.current || (e.button !== 0 && e.pointerType === 'mouse')) {
      return;
    }
    const el = e.currentTarget;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    // preventDefault keeps the text selection but also leaves an embedding
    // page holding the keyboard, so claim it for arrow keys and undo.
    if (document.activeElement?.closest('[contenteditable="true"]')) {
      window.focus();
    } else {
      el.focus({ focusVisible: false, preventScroll: true });
    }
    gesture.current = {
      moved: false,
      pointerId: e.pointerId,
      scrub: startScrub(editor, kind),
      x: e.clientX,
      y: e.clientY,
    };
    setActive({ anchor: el.getBoundingClientRect(), kind });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (g?.pointerId !== e.pointerId) return;
    const [dx, dy] = [e.clientX - g.x, e.clientY - g.y];
    g.moved ||= Math.hypot(dx, dy) >= 5;
    if (g.moved) g.scrub(dx, dy);
  };

  const onPointerEnd = (e: React.PointerEvent, kind: Kind) => {
    const g = gesture.current;
    if (g?.pointerId !== e.pointerId) return;
    if (!g.moved && e.type === 'pointerup') {
      stepScrubDial(editor, kind, 'Enter');
    }
    gesture.current = null;
    setActive(null);
  };

  return (
    <EditorRoot editor={editor}>
      <EditorFrame
        className="items-center bg-[#ECEBE6] pt-9 font-['Inter',var(--font-sans),system-ui,sans-serif] sm:px-10 sm:pt-8 sm:pb-6 dark:bg-zinc-950"
        data-slot="scrubbable-formatting-demo"
      >
        <div className="flex min-h-0 w-full max-w-[1200px] flex-1 flex-col overflow-hidden rounded-t-[24px] border border-black/[0.08] bg-[#FCFBF9] shadow-[0_22px_60px_-24px_rgba(0,0,0,0.18),0_2px_8px_rgba(0,0,0,0.04)] max-sm:border-x-0 max-sm:border-b-0 sm:rounded-b-[24px] dark:border-white/10 dark:bg-zinc-900">
          <div className="shrink-0 border-b border-black/[0.06] px-3 py-2.5 sm:px-10 sm:py-3 dark:border-white/[0.08]">
            <div className="mx-auto flex max-w-[800px] flex-wrap items-center gap-2 sm:flex-nowrap">
              <div
                aria-label="Formatting dials"
                className="flex items-center gap-1.5 max-sm:w-full sm:gap-2"
                role="toolbar"
              >
                {DIALS.map(({ axis, className, Cue, kind, label }) => (
                  <button
                    aria-label={label}
                    aria-valuemax={AXES[axis].max}
                    aria-valuemin={AXES[axis].min}
                    aria-valuenow={state[axis]}
                    aria-valuetext={formatDial(kind, state)}
                    className={cn(
                      'inline-flex h-11 touch-none items-center justify-center gap-2 rounded-2xl text-[20px] leading-none transition-colors duration-150 outline-none select-none focus-visible:ring-[3px] focus-visible:ring-[#EB4320]/45 max-sm:flex-1 sm:h-12 sm:px-4',
                      kind === 'weight' && 'max-sm:flex-[1.7]',
                      className,
                      active?.kind === kind
                        ? 'bg-[#EB4320] text-white'
                        : state.applied[kind]
                          ? 'bg-[#EB4320]/[0.13] text-[#A32A0E] hover:bg-[#EB4320]/20 dark:bg-[#EB4320]/25 dark:text-[#FFB29E] dark:hover:bg-[#EB4320]/35'
                          : 'bg-black/[0.045] text-zinc-900 hover:bg-black/[0.08] dark:bg-white/[0.07] dark:text-zinc-100 dark:hover:bg-white/[0.12]'
                    )}
                    data-applied={state.applied[kind]}
                    data-dial={kind}
                    key={kind}
                    onKeyDown={(e) =>
                      stepScrubDial(editor, kind, e.key) && e.preventDefault()
                    }
                    onPointerCancel={(e) => onPointerEnd(e, kind)}
                    onPointerDown={(e) => onPointerDown(e, kind)}
                    onPointerMove={onPointerMove}
                    onPointerUp={(e) => onPointerEnd(e, kind)}
                    role="slider"
                    type="button"
                  >
                    <DialGlyph kind={kind} state={state} />
                    {kind === 'weight' && (
                      <span
                        className={cn(
                          'text-[13px] font-medium',
                          active?.kind !== 'weight' &&
                            !state.applied.weight &&
                            'text-[#C83615] dark:text-[#FF8566]'
                        )}
                      >
                        Drag
                      </span>
                    )}
                    <Cue
                      aria-hidden
                      className={cn(
                        'size-3.5',
                        kind === 'weight' &&
                          active?.kind !== 'weight' &&
                          !state.applied.weight
                          ? 'text-[#C83615] opacity-85 dark:text-[#FF8566]'
                          : 'opacity-65'
                      )}
                      ref={kind === 'weight' ? nudgeCue : undefined}
                    />
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2 max-sm:w-full sm:ms-auto sm:justify-end">
                <span
                  className={cn(
                    'inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap transition-colors select-none',
                    state.hasRangeSelection
                      ? 'bg-[#EB4320]/[0.12] text-[#A32A0E] dark:bg-[#EB4320]/25 dark:text-[#FFB29E]'
                      : 'bg-black/[0.04] text-zinc-600 dark:bg-white/[0.07] dark:text-zinc-400'
                  )}
                  data-slot="scrub-scope"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-1.5 rounded-full',
                      state.hasRangeSelection
                        ? 'bg-[#EB4320]'
                        : 'bg-zinc-400 dark:bg-zinc-500'
                    )}
                  />
                  {state.hasRangeSelection ? 'Selection' : 'Whole text'}
                </span>
                <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
                  <FooterButton
                    aria-label="Undo last scrub"
                    disabled={!canUndo}
                    icon={Undo2Icon}
                    onClick={() => undo()}
                  />
                  <FooterButton
                    aria-label="Redo scrub"
                    disabled={!canRedo}
                    icon={Redo2Icon}
                    onClick={() => redo()}
                  />
                  <FooterButton
                    aria-label="Reset text"
                    className="sm:w-auto sm:gap-1.5 sm:px-2.5"
                    icon={RotateCcwIcon}
                    onClick={() =>
                      editor.update((tx) =>
                        rootsReplace(tx, undefined, createInitialScrubValue())
                      )
                    }
                  >
                    <span className="hidden sm:inline">Reset</span>
                  </FooterButton>
                </div>
              </div>
            </div>
          </div>
          <EditorContainer className="relative" ref={containerRef}>
            {selectionRects.length > 0 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-0"
              >
                {selectionRects.map((r, i) => (
                  <span
                    className="absolute rounded-[3px] bg-[#EB4320]/18 dark:bg-[#EB4320]/30"
                    key={i}
                    style={{
                      height: r.height,
                      left: r.left,
                      top: r.top,
                      width: r.width,
                    }}
                  />
                ))}
              </div>
            )}
            <Editor
              aria-label="Scrubbable formatting editor"
              className={EDITOR_CLASS}
              placeholder="Write a line worth setting…"
              variant="none"
            />
          </EditorContainer>
        </div>
        {active && <ScrubHud {...active} state={state} />}
      </EditorFrame>
    </EditorRoot>
  );
}
