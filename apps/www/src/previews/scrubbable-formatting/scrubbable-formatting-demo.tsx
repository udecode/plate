'use client';

import { Redo2Icon, RotateCcwIcon, Undo2Icon } from 'lucide-react';
import {
  BaseLineHeightPlugin,
  BaseTextAlignPlugin,
  definePlugin,
  type Editor as PlateEditor,
  ElementApi,
  property,
  RangeApi,
  TextApi,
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
import { Editor, EditorFrame } from '@/registry/components/editor/editor';
import { LineHeightKit } from '@/registry/components/editor/line-height';

type Kind = 'align' | 'slant' | 'underline' | 'weight';
type State = ReturnType<typeof readScrubFormatting>;
type Patch = Partial<Omit<State, 'hasRangeSelection'>>;

const ALIGNS = ['left', 'center', 'right'] as const;
type Align = (typeof ALIGNS)[number];
const AXES = {
  lineHeight: [1.05, 2.2, 1.45, 0.05, 2, 0.0085, 0],
  slant: [-20, 20, 0, 2, 1, 0.2, 0.8],
  underline: [0, 4.5, 0, 0.3, 1, 0.032, 0.2],
  weight: [200, 900, 400, 25, 0, 3.5, 0],
} as const;
const DIALS = [
  ['weight', 'weight', 'Weight dial (200 to 900)'],
  ['slant', 'slant', 'Slant dial (forward or reverse italic)'],
  ['underline', 'underline', 'Underline heft dial'],
  ['align', 'lineHeight', 'Alignment and leading 2D dial'],
] as const;
const PILL =
  'relative inline-flex h-11 shrink-0 touch-none items-center justify-center rounded-2xl transition-colors outline-none select-none focus-visible:ring-[3px] focus-visible:ring-[#EB4320]/45 sm:h-12';
const IDLE =
  'bg-black/[0.055] text-zinc-900 hover:bg-black/[0.09] active:bg-black/[0.12] dark:bg-white/[0.08] dark:text-zinc-100 dark:hover:bg-white/[0.13]';
const EDITOR_CLS =
  "min-h-[240px] px-5 pt-6 pb-8 text-[20px] tracking-[-0.015em] [text-wrap:pretty] [overflow-wrap:anywhere] text-zinc-950 outline-none sm:min-h-[280px] sm:px-7 sm:pt-7 sm:pb-10 sm:text-[28px] dark:text-zinc-50 [&_[style*='--ss']]:inline-block [&_[style*='--ss']]:[transform-origin:50%_65%] [&_[style*='--ss']]:[transform:skewX(var(--ss))] [&_[style*='--su']]:[background-image:linear-gradient(currentColor,currentColor)] [&_[style*='--su']]:[box-decoration-break:clone] [&_[style*='--su']]:[background-size:100%_var(--su)] [&_[style*='--su']]:[background-position:0_92%] [&_[style*='--su']]:bg-no-repeat [&_[style*='--su']]:pb-[0.1em] [&_[style*='--su']]:[-webkit-box-decoration-break:clone] [&_[style*='--sw']]:[font-variation-settings:'wght'_var(--sw)] [&_[data-editor-node='element']]:py-0";

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
const num = (v: unknown, def: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v : def;
const tp = (d: number) => ({
  placement: 'text' as const,
  value: property.number({ default: d, omitDefault: true }),
});

export const ScrubFormattingPlugin = definePlugin('scrubFormatting', {
  decorate: {
    read: ({ entry: [n, path] }) => {
      const deg = TextApi.isText(n) ? num(n.scrubSlant, 0) : 0;
      return deg
        ? [...(n as { text: string }).text.matchAll(/\S+/gu)].map((m) => ({
            attributes: {
              'data-scrub-slant': `${deg}`,
              style: { '--ss': `${-deg}deg` },
            },
            key: `s:${path.join(',')}:${m.index}`,
            range: {
              anchor: { offset: m.index, path },
              focus: { offset: m.index + m[0].length, path },
            },
          }))
        : [];
    },
  },
  dom: {
    leaf: ({ scrubUnderline: u, scrubWeight: w }: Record<string, unknown>) => {
      const s: Record<string, string | number> = {};
      if (typeof w === 'number') s['--sw'] = `${(s.fontWeight = w)}`;
      if (typeof u === 'number' && u > 0) s['--su'] = `${u}px`;
      return s['--sw'] || s['--su'] ? { style: s, tags: ['span'] } : {};
    },
  },
  schema: {
    properties: {
      scrubSlant: tp(0),
      scrubUnderline: tp(0),
      scrubWeight: tp(400),
    },
  },
});

export const createInitialScrubValue = () =>
  (
    [
      [
        'Dial ',
        { scrubWeight: 780, text: 'weight' },
        ' from hairline to heavy,',
      ],
      ['tilt ', { scrubSlant: 15, text: 'italics' }, ' forward or back,'],
      [
        'and give ',
        { scrubUnderline: 3.2, scrubWeight: 620, text: 'underlines' },
        ' real mass.',
      ],
    ] as const
  ).map(([a, m, b], i) => ({
    children: [{ text: a }, m, { text: b }],
    id: `scrub-${i + 1}`,
    lineHeight: 1.45,
    textAlign: 'left',
    type: 'paragraph',
  }));

export const dragScrubPatch = (
  kind: Kind,
  s: State,
  dx: number,
  dy: number
): Patch => {
  const f = kind === 'align' ? 'lineHeight' : kind;
  const ax = AXES[f];
  const delta = kind === 'align' || kind === 'underline' ? dy : dx;
  const raw = clamp(round(s[f] + delta * ax[5], ax[4]), ax[0], ax[1]);
  const val = ax[6] && Math.abs(raw) < ax[6] ? 0 : raw;
  return kind === 'align'
    ? {
        align:
          ALIGNS[clamp(ALIGNS.indexOf(s.align) + Math.round(dx / 44), 0, 2)],
        lineHeight: val,
      }
    : { [kind]: val };
};

export const readScrubFormatting = (editor: PlateEditor) => {
  const sel = editor.read.selection();
  const hasRangeSelection = Boolean(sel && !RangeApi.isCollapsed(sel));
  const start = sel && RangeApi.start(sel);
  const p = start?.path ?? [0, 0];
  let leaf = editor.read.nodes.get(p)?.[0];
  if (
    hasRangeSelection &&
    start &&
    TextApi.isText(leaf) &&
    start.offset === leaf.text.length
  ) {
    leaf =
      editor.read.nodes.get([...p.slice(0, -1), (p.at(-1) ?? 0) + 1])?.[0] ??
      leaf;
  }
  const t = (TextApi.isText(leaf) ? leaf : {}) as Record<string, unknown>;
  const a = editor.plugin(BaseTextAlignPlugin).read.value();
  return {
    align: (a === 'center' || a === 'right' ? a : 'left') as Align,
    hasRangeSelection,
    lineHeight: num(editor.plugin(BaseLineHeightPlugin).read.value(), 1.45),
    slant: num(t.scrubSlant, 0),
    underline: num(t.scrubUnderline, 0),
    weight: num(t.scrubWeight, 400),
  };
};

export const applyScrubPatch = (
  editor: PlateEditor,
  patch: Patch,
  history: 'merge' | 'new-batch' = 'new-batch'
) =>
  editor.update({ history }, (tx) => {
    const sel = editor.read.selection();
    const at = sel && !RangeApi.isCollapsed(sel) ? sel : [];
    const o = { at, match: TextApi.isText, split: true };
    for (const [k, v, d] of [
      ['scrubWeight', patch.weight, 400],
      ['scrubSlant', patch.slant, 0],
      ['scrubUnderline', patch.underline, 0],
    ] as const) {
      if (v === undefined) continue;
      if (v === d) tx.nodes.unset(k, o);
      else tx.nodes.set({ [k]: v }, o);
    }
    const blk: Record<string, unknown> = {};
    if (patch.align) blk.textAlign = patch.align;
    if (patch.lineHeight !== undefined) blk.lineHeight = patch.lineHeight;
    if (blk.textAlign || blk.lineHeight) {
      tx.nodes.set(blk, { at, match: ElementApi.isElement });
    }
  });

const stepAxis = (f: keyof typeof AXES, v: number, d: number) =>
  clamp(round(v + d * AXES[f][3], AXES[f][4]), AXES[f][0], AXES[f][1]);

export const stepScrubDial = (
  editor: PlateEditor,
  kind: Kind,
  key: unknown
) => {
  if (typeof key !== 'string') return false;
  const s = readScrubFormatting(editor);
  const d =
    { ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1 }[key] ?? 0;
  const edge = { '0': 2, End: 1, Home: 0 }[key];
  let next: Patch | null = null;
  if (key === 'Enter' || key === ' ') {
    next =
      kind === 'align'
        ? { align: ALIGNS[(ALIGNS.indexOf(s.align) + 1) % 3] }
        : kind === 'weight'
          ? { weight: s.weight >= 600 ? 400 : 750 }
          : { [kind]: s[kind] ? 0 : kind === 'slant' ? 15 : 1.8 };
  } else if (kind === 'align' && d) {
    next =
      key === 'ArrowLeft' || key === 'ArrowRight'
        ? { align: ALIGNS[clamp(ALIGNS.indexOf(s.align) + d, 0, 2)] }
        : { lineHeight: stepAxis('lineHeight', s.lineHeight, d) };
  } else if (kind !== 'align' && d) {
    const flip =
      kind !== 'underline' && (key === 'ArrowUp' || key === 'ArrowDown');
    next = { [kind]: stepAxis(kind, s[kind], flip ? -d : d) };
  } else if (kind !== 'align' && edge !== undefined) {
    next = { [kind]: AXES[kind][edge] };
  }
  if (!next) return false;
  applyScrubPatch(editor, next);
  return true;
};

const fmtReadout = (kind: Kind, s: State) =>
  kind === 'weight'
    ? `Weight ${Math.round(s.weight)}`
    : kind === 'slant'
      ? `Slant ${s.slant > 0 ? '+' : ''}${s.slant.toFixed(0)}°`
      : kind === 'underline'
        ? s.underline
          ? `Heft ${s.underline.toFixed(1)}px`
          : 'Underline off'
        : `${s.align[0].toUpperCase()}${s.align.slice(1)} · ${s.lineHeight.toFixed(2)}×`;

const FootBtn = ({
  children,
  className = '',
  icon: Icon,
  ...p
}: React.ComponentProps<'button'> & { icon: typeof Undo2Icon }) => (
  <button
    className={`inline-flex h-10 w-10 items-center justify-center rounded-lg text-zinc-700 hover:bg-black/[0.06] disabled:pointer-events-none disabled:opacity-35 sm:h-8 sm:w-8 dark:text-zinc-300 dark:hover:bg-white/10 ${className}`}
    type="button"
    {...p}
  >
    <Icon className="size-3.5" />
    {children}
  </button>
);

const glyph = (kind: Kind, s: State) =>
  kind === 'weight' ? (
    <span style={{ fontWeight: s.weight }}>B</span>
  ) : kind === 'slant' ? (
    <i
      className="h-3.5 w-0.5 rounded-full bg-current"
      style={{ transform: `rotate(${s.slant * 1.45}deg)` }}
    />
  ) : kind === 'underline' ? (
    <span className="flex flex-col items-center text-[18px] leading-none">
      U
      <i
        className="mt-0.5 w-4 rounded-full bg-current"
        style={{
          height: Math.max(1, s.underline),
          opacity: s.underline ? 1 : 0.2,
        }}
      />
    </span>
  ) : (
    <span
      className={`flex w-4 flex-col ${s.align === 'center' ? 'items-center' : s.align === 'right' ? 'items-end' : 'items-start'}`}
      style={{ gap: 1.4 + ((s.lineHeight - 1.05) / 1.15) * 3.8 }}
    >
      <i className="h-0.5 w-4 rounded-full bg-current" />
      <i className="h-0.5 w-[11px] rounded-full bg-current" />
      <i className="h-0.5 w-3.5 rounded-full bg-current" />
    </span>
  );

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
  const { canRedo, canUndo, redo, undo } = useEditorHistory({ editor });
  const state = useEditorSelector(editor, readScrubFormatting, {
    equalityFn: (a, b) =>
      Object.keys(a).every((k) => a[k as keyof State] === b[k as keyof State]),
  });
  const [mono, setMono] = React.useState(false);
  const [drag, setDrag] = React.useState<
    readonly [Kind, number, number, number, number] | null
  >(null);
  const ref = React.useRef<
    [Kind, number, number, number, State, boolean] | null
  >(null);
  const fontFamily = mono
    ? 'var(--font-mono), ui-monospace, monospace'
    : "'Inter', -apple-system, system-ui, sans-serif";

  React.useEffect(() => {
    if (document.getElementById('plate-scrub-inter-vf')) return;
    document.head.append(
      Object.assign(document.createElement('link'), {
        href: 'https://fonts.googleapis.com/css2?family=Inter:wght@100..900&display=swap',
        id: 'plate-scrub-inter-vf',
        rel: 'stylesheet',
      })
    );
  }, []);

  const onPtr = (e: React.PointerEvent<HTMLButtonElement>) => {
    const { clientX: x, clientY: y, currentTarget: el, pointerId: p } = e;
    if (e.type === 'pointerdown') {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      el.setPointerCapture(p);
      const k = el.dataset.dial as Kind;
      ref.current = [k, x, y, p, readScrubFormatting(editor), false];
      setDrag([k, x, y, 0, 0]);
      return;
    }
    if (ref.current?.[3] !== p) return;
    const [k, ox, oy, , s, moved] = ref.current;
    if (e.type === 'pointermove') {
      const [dx, dy] = [x - ox, y - oy];
      const m = moved || Math.hypot(dx, dy) >= 5;
      if (m) {
        applyScrubPatch(
          editor,
          dragScrubPatch(k, s, dx, dy),
          moved ? 'merge' : 'new-batch'
        );
      }
      ref.current[5] = m;
      setDrag([
        k,
        ox,
        oy,
        k === 'underline' ? 0 : dx,
        k === 'weight' || k === 'slant' ? 0 : dy,
      ]);
      return;
    }
    if (el.hasPointerCapture(p)) el.releasePointerCapture(p);
    if (!moved) stepScrubDial(editor, k, 'Enter');
    ref.current = null;
    setDrag(null);
  };

  const sel = state.hasRangeSelection;
  const len = drag ? Math.hypot(drag[3], drag[4]) : 0;

  return (
    <EditorRoot editor={editor}>
      <EditorFrame
        className="items-center justify-center overflow-y-auto bg-[#ECEBE6] px-3 py-4 sm:px-6 sm:py-8 dark:bg-zinc-950"
        data-slot="scrubbable-formatting-demo"
      >
        <div className="flex w-full max-w-[540px] flex-col gap-3">
          <div className="overflow-hidden rounded-[24px] border border-black/[0.08] bg-[#FAF9F6] shadow-[0_22px_60px_-24px_rgba(0,0,0,0.18),0_2px_8px_rgba(0,0,0,0.04)] dark:border-white/10 dark:bg-zinc-900">
            <div
              className="flex items-center gap-1.5 border-b border-black/[0.06] px-3 py-3 sm:gap-2 sm:px-4 sm:py-3.5 dark:border-white/[0.08]"
              role="toolbar"
              style={{ fontFamily }}
            >
              {DIALS.map(([kind, f, label], i) => (
                <button
                  aria-label={label}
                  aria-valuemax={AXES[f][1]}
                  aria-valuemin={AXES[f][0]}
                  aria-valuenow={state[f]}
                  aria-valuetext={fmtReadout(kind, state)}
                  className={`${PILL} text-[20px] ${i === 3 ? "ml-2 w-14 before:pointer-events-none before:absolute before:-left-2 before:h-6 before:w-px before:bg-black/[0.08] before:content-[''] sm:w-16 dark:before:bg-white/10" : 'w-11 sm:w-12'} ${drag?.[0] === kind ? 'bg-[#EB4320] text-white shadow-[0_8px_20px_-6px_rgba(235,67,32,0.55)]' : IDLE}`}
                  data-dial={kind}
                  key={kind}
                  onKeyDown={(e) =>
                    stepScrubDial(editor, kind, e.key) && e.preventDefault()
                  }
                  onPointerCancel={onPtr}
                  onPointerDown={onPtr}
                  onPointerMove={onPtr}
                  onPointerUp={onPtr}
                  role="slider"
                  type="button"
                >
                  {glyph(kind, state)}
                </button>
              ))}
              <button
                aria-label={mono ? 'Switch to sans' : 'Switch to mono'}
                className={`${PILL} ${IDLE} ml-auto w-11 text-[15px] font-medium sm:w-12`}
                data-dial="font"
                onClick={() => setMono((m) => !m)}
                type="button"
              >
                Aa
              </button>
            </div>
            <Editor
              aria-label="Scrubbable formatting editor"
              className={EDITOR_CLS}
              placeholder="Type or drag any dial above..."
              style={{ fontFamily }}
              variant="none"
            />
            <div className="flex items-center justify-between gap-1.5 border-t border-black/[0.06] bg-black/[0.018] px-3 py-1.5 text-xs text-zinc-600 sm:px-4 sm:py-2 dark:border-white/[0.08] dark:bg-white/[0.02] dark:text-zinc-400">
              <div className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap tabular-nums">
                <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-zinc-800 dark:text-zinc-200">
                  <i
                    className={`size-1.5 rounded-full ${sel ? 'bg-[#EB4320]' : 'bg-emerald-500'}`}
                  />
                  <span className="sm:hidden">{sel ? 'Sel' : 'All'}</span>
                  <span className="hidden sm:inline">
                    {sel ? 'Selection' : 'Whole text'}
                  </span>
                </span>
                <span className="truncate [word-spacing:0.3em] sm:[word-spacing:0.45em]">{`W${Math.round(state.weight)} S${state.slant > 0 ? '+' : ''}${state.slant.toFixed(0)}° U${state.underline.toFixed(1)} L${state.lineHeight.toFixed(2)}×`}</span>
              </div>
              <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
                <FootBtn
                  aria-label="Undo last scrub"
                  disabled={!canUndo}
                  icon={Undo2Icon}
                  onClick={() => undo()}
                />
                <FootBtn
                  aria-label="Redo scrub"
                  disabled={!canRedo}
                  icon={Redo2Icon}
                  onClick={() => redo()}
                />
                <FootBtn
                  aria-label="Reset specimen"
                  className="sm:w-auto sm:gap-1 sm:px-2"
                  icon={RotateCcwIcon}
                  onClick={() =>
                    editor.update({ history: 'new-batch' }, (tx) =>
                      tx.value.replace({ children: createInitialScrubValue() })
                    )
                  }
                >
                  <span className="hidden sm:inline">Reset</span>
                </FootBtn>
              </div>
            </div>
          </div>
          <p className="text-center text-xs text-balance text-zinc-600 dark:text-zinc-400">
            Drag B / I horizontally, U vertically, or Align in 2D · Arrow keys
            adjust · ⌘Z undoes in 1 step
          </p>
        </div>
        {drag && (
          <div
            aria-hidden
            className="pointer-events-none fixed z-50"
            data-slot="scrub-vector-overlay"
            style={{ left: drag[1], top: drag[2] }}
          >
            <div className="absolute -top-9 left-0 -translate-x-1/2 -translate-y-full rounded-full bg-zinc-950 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-white tabular-nums shadow-md dark:bg-zinc-100 dark:text-zinc-950">
              {fmtReadout(drag[0], state)}
            </div>
            {len >= 8 && (
              <div
                className="absolute h-[3.5px] origin-left rounded-full bg-[#EB4320] shadow-[0_0_0_1.5px_#FAF9F6]"
                style={{
                  transform: `translateY(-50%) rotate(${Math.atan2(drag[4], drag[3])}rad)`,
                  width: len,
                }}
              >
                <i className="absolute top-1/2 -right-0.5 size-2.5 -translate-y-1/2 rotate-45 border-t-[3px] border-r-[3px] border-[#EB4320]" />
              </div>
            )}
            <i className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-zinc-900 bg-white ring-4 ring-white/60" />
          </div>
        )}
      </EditorFrame>
    </EditorRoot>
  );
}
