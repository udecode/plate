'use client';

import { cn } from 'cn';
import { Redo2Icon, RotateCcwIcon, Undo2Icon } from 'lucide-react';
import type { Decoration } from 'platejs';
import {
  EditorLeaf,
  type EditorLeafProps,
  EditorRoot,
  toReactPlugin,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { AlignKit } from '@/registry/components/editor/align';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { LineHeightKit } from '@/registry/components/editor/line-height';

import {
  applyScrubPatch,
  BaseScrubSlantPlugin,
  BaseScrubUnderlinePlugin,
  BaseScrubWeightPlugin,
  buildSlantWordDecorations,
  createInitialScrubValue,
  dragScrubPatch,
  formatDialReadout,
  readScrubFormatting,
  SCRUB_LIMITS,
  SCRUB_UNDERLINE_KEY,
  SCRUB_WEIGHT_KEY,
  type ScrubDialKind,
  type ScrubFormattingState,
  stepScrubDial,
  toggleScrubDial,
} from './scrubbable-formatting-engine';

const ALIGN_WIDTHS = [16, 11, 14] as const;
const INTER_VF_HREF =
  'https://fonts.googleapis.com/css2?family=Inter:wght@100..900&display=swap';
const SANS =
  "'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif";
const MONO = 'var(--font-mono), ui-monospace, SFMono-Regular, monospace';
const FOOT_BTN =
  'inline-flex h-10 w-10 items-center justify-center rounded-lg text-zinc-700 hover:bg-black/[0.06] disabled:pointer-events-none disabled:opacity-35 sm:h-8 sm:w-8 dark:text-zinc-300 dark:hover:bg-white/10';
const PILL_IDLE =
  'bg-black/[0.055] text-zinc-900 hover:bg-black/[0.09] active:bg-black/[0.12] dark:bg-white/[0.08] dark:text-zinc-100 dark:hover:bg-white/[0.13]';
const DIALS: ReadonlyArray<
  [ScrubDialKind, keyof typeof SCRUB_LIMITS, string, string]
> = [
  [
    'weight',
    'weight',
    'Weight dial (200 to 900)',
    'Drag horizontally for weight (200–900)',
  ],
  [
    'slant',
    'slant',
    'Slant dial (forward or reverse italic)',
    'Drag right/left for forward or reverse slant',
  ],
  [
    'underline',
    'underline',
    'Underline heft dial',
    'Drag vertically for underline thickness',
  ],
  [
    'align',
    'lineHeight',
    'Alignment and leading 2D dial',
    'Drag horizontally for alignment, vertically for leading',
  ],
];

type DragSession = {
  committed: boolean;
  currentX: number;
  currentY: number;
  kind: ScrubDialKind;
  moved: boolean;
  originX: number;
  originY: number;
  pointerId: number;
  rect: DOMRect;
  start: ScrubFormattingState;
};

function ScrubUnderlineLeaf(
  props: EditorLeafProps<typeof BaseScrubUnderlinePlugin>
) {
  const px = (props.text as Record<string, unknown>)[SCRUB_UNDERLINE_KEY];
  const baseStyle = props.attributes?.style as React.CSSProperties | undefined;
  const style: React.CSSProperties | undefined =
    typeof px === 'number' && px > 0
      ? {
          ...baseStyle,
          backgroundImage: 'linear-gradient(currentColor, currentColor)',
          backgroundPosition: '0 92%',
          backgroundRepeat: 'no-repeat',
          backgroundSize: `100% ${px}px`,
          boxDecorationBreak: 'clone' as const,
          paddingBottom: '0.1em',
          WebkitBoxDecorationBreak: 'clone' as const,
        }
      : baseStyle;
  return (
    <EditorLeaf {...props} attributes={{ ...props.attributes, style }}>
      {props.children}
    </EditorLeaf>
  );
}

function ScrubWeightLeaf(props: EditorLeafProps<typeof BaseScrubWeightPlugin>) {
  const w = (props.text as Record<string, unknown>)[SCRUB_WEIGHT_KEY];
  const baseStyle = props.attributes?.style as React.CSSProperties | undefined;
  const style: React.CSSProperties | undefined =
    typeof w === 'number'
      ? {
          ...baseStyle,
          fontVariationSettings: `"wght" ${w}`,
          fontWeight: w,
        }
      : baseStyle;
  return (
    <EditorLeaf {...props} attributes={{ ...props.attributes, style }}>
      {props.children}
    </EditorLeaf>
  );
}

const SCRUB_PLUGINS = [
  ...BasicBlocksKit,
  ...AlignKit,
  ...LineHeightKit,
  toReactPlugin(BaseScrubUnderlinePlugin).configure({
    component: ScrubUnderlineLeaf,
  }),
  toReactPlugin(BaseScrubWeightPlugin).configure({
    component: ScrubWeightLeaf,
  }),
  toReactPlugin(BaseScrubSlantPlugin).configure({
    decorate: {
      attributes: ({ decoration }: { decoration: Decoration }) => {
        const deg = Number(decoration.attributes?.['data-scrub-slant'] ?? 0);
        return deg === 0
          ? {}
          : {
              style: {
                display: 'inline-block',
                transform: `skewX(${-deg}deg)`,
                transformOrigin: '50% 65%',
              },
            };
      },
      read: ({ entry: [node, path] }) => buildSlantWordDecorations(node, path),
    },
  }),
];

function DialGlyph({
  fontFamily,
  kind,
  state,
}: {
  fontFamily: string;
  kind: ScrubDialKind;
  state: ScrubFormattingState;
}) {
  if (kind === 'weight') {
    const style = {
      fontFamily,
      fontVariationSettings: `"wght" ${state.weight}`,
      fontWeight: state.weight,
    };
    return <span style={style}>B</span>;
  }
  if (kind === 'slant') {
    const rotate = `rotate(${state.slant * 1.45} 10 10)`;
    return (
      <svg
        aria-hidden="true"
        className="size-5 overflow-visible"
        viewBox="0 0 20 20"
      >
        <line
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="1.9"
          transform={rotate}
          x1="10"
          x2="10"
          y1="3.5"
          y2="16.5"
        />
      </svg>
    );
  }
  if (kind === 'underline') {
    const barStyle = {
      height: `${Math.max(1, state.underline)}px`,
      opacity: state.underline > 0 ? 1 : 0.2,
    };
    return (
      <span className="flex flex-col items-center leading-none">
        <span className="text-[18px] font-normal">U</span>
        <span
          className="mt-0.5 w-4 rounded-full bg-current transition-[height,opacity] duration-75"
          style={barStyle}
        />
      </span>
    );
  }
  const gap = 3.2 + ((state.lineHeight - 1.05) / 1.15) * 3.8;
  return (
    <svg
      aria-hidden="true"
      className="size-5 overflow-visible"
      viewBox="0 0 20 20"
    >
      {ALIGN_WIDTHS.map((w, i) => {
        const x =
          state.align === 'center'
            ? (20 - w) / 2
            : state.align === 'right'
              ? 18 - w
              : 2;
        return (
          <rect
            fill="currentColor"
            height="2.1"
            key={w}
            rx="1.05"
            width={w}
            x={x}
            y={10 + (i - 1) * gap - 1.05}
          />
        );
      })}
    </svg>
  );
}

function DragVectorOverlay({
  drag,
  readout,
}: {
  drag: DragSession;
  readout: string;
}) {
  const tipX = drag.kind === 'underline' ? drag.originX : drag.currentX;
  const tipY =
    drag.kind === 'weight' || drag.kind === 'slant'
      ? drag.originY
      : drag.currentY;
  const len = Math.hypot(tipX - drag.originX, tipY - drag.originY);
  const a = Math.atan2(tipY - drag.originY, tipX - drag.originX);
  const endX = len > 11 ? tipX - Math.cos(a) * 9 : tipX;
  const endY = len > 11 ? tipY - Math.sin(a) * 9 : tipY;
  const arrow = `M${drag.originX} ${drag.originY} L${endX} ${endY} M${tipX} ${tipY} L${tipX - Math.cos(a - 0.52) * 11} ${tipY - Math.sin(a - 0.52) * 11} L${tipX - Math.cos(a + 0.52) * 11} ${tipY - Math.sin(a + 0.52) * 11} Z`;
  const hudStyle = {
    left: drag.rect.left + drag.rect.width / 2,
    top: Math.max(36, drag.rect.top - 10),
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50"
      data-slot="scrub-vector-overlay"
    >
      <div
        className="fixed -translate-x-1/2 -translate-y-full rounded-full bg-zinc-950 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-white tabular-nums shadow-md dark:bg-zinc-100 dark:text-zinc-950"
        style={hudStyle}
      >
        {readout}
      </div>
      <svg className="size-full overflow-visible">
        <circle
          cx={drag.originX}
          cy={drag.originY}
          fill="none"
          r="15"
          stroke="rgba(255,255,255,0.75)"
          strokeWidth="2"
        />
        {len >= 8 && (
          <>
            <path
              d={arrow}
              fill="#FAF9F6"
              stroke="#FAF9F6"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="6.5"
            />
            <path
              d={arrow}
              fill="#EB4320"
              stroke="#EB4320"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="3.5"
            />
          </>
        )}
        <circle
          cx={drag.originX}
          cy={drag.originY}
          fill="#FFFFFF"
          r="5.5"
          stroke="#18181B"
          strokeWidth="2.4"
        />
      </svg>
    </div>
  );
}

export default function ScrubbableFormattingDemo() {
  const [resetKey, setResetKey] = React.useState(0);
  return (
    <ScrubbableWorkbench
      key={resetKey}
      onReset={() => setResetKey((k) => k + 1)}
    />
  );
}

function ScrubbableWorkbench({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialScrubValue(),
    plugins: SCRUB_PLUGINS,
  });
  React.useEffect(() => {
    if (document.getElementById('plate-scrub-inter-vf')) return;
    document.head.append(
      Object.assign(document.createElement('link'), {
        href: INTER_VF_HREF,
        id: 'plate-scrub-inter-vf',
        rel: 'stylesheet',
      })
    );
  }, []);
  return (
    <EditorRoot editor={editor}>
      <ScrubbableSurface onReset={onReset} />
    </EditorRoot>
  );
}

function ScrubbableSurface({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { canRedo, canUndo, redo, undo } = useEditorHistory();
  const state = useEditorSelector(editor, readScrubFormatting, {
    equalityFn: (a, b) =>
      a.weight === b.weight &&
      a.slant === b.slant &&
      a.underline === b.underline &&
      a.align === b.align &&
      a.lineHeight === b.lineHeight &&
      a.hasRangeSelection === b.hasRangeSelection,
  });
  const [fontMode, setFontMode] = React.useState<'mono' | 'sans'>('sans');
  const [drag, setDrag] = React.useState<DragSession | null>(null);
  const dragRef = React.useRef<DragSession | null>(null);
  const fontFamily = fontMode === 'mono' ? MONO : SANS;

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        !(e.metaKey || e.ctrlKey) ||
        typeof e.key !== 'string' ||
        e.key.toLowerCase() !== 'z'
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || target?.tagName === 'INPUT') return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [redo, undo]);

  const startDrag = (
    kind: ScrubDialKind,
    e: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const s: DragSession = {
      committed: false,
      currentX: e.clientX,
      currentY: e.clientY,
      kind,
      moved: false,
      originX: e.clientX,
      originY: e.clientY,
      pointerId: e.pointerId,
      rect: e.currentTarget.getBoundingClientRect(),
      start: readScrubFormatting(editor),
    };
    dragRef.current = s;
    setDrag(s);
  };

  const moveDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const cur = dragRef.current;
    if (!cur || cur.pointerId !== e.pointerId) return;
    const dx = e.clientX - cur.originX;
    const dy = e.clientY - cur.originY;
    const moved = cur.moved || Math.hypot(dx, dy) >= 5;
    const next: DragSession = {
      ...cur,
      currentX: e.clientX,
      currentY: e.clientY,
      moved,
    };
    if (moved) {
      applyScrubPatch(
        editor,
        dragScrubPatch(cur.kind, cur.start, dx, dy),
        cur.committed ? 'merge' : 'new-batch'
      );
      next.committed = true;
    }
    dragRef.current = next;
    setDrag(next);
  };

  const endDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const cur = dragRef.current;
    if (!cur || cur.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!cur.moved) toggleScrubDial(editor, cur.kind);
    dragRef.current = null;
    setDrag(null);
  };

  const onDialKey = (
    kind: ScrubDialKind,
    e: React.KeyboardEvent<HTMLButtonElement>
  ) => {
    if (typeof e.key !== 'string') return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (stepScrubDial(editor, kind, e.key)) e.preventDefault();
  };

  const slantLabel =
    state.slant > 0
      ? `+${state.slant.toFixed(0)}°`
      : `${state.slant.toFixed(0)}°`;

  return (
    <div
      className="flex h-full min-h-0 flex-col items-center justify-center overflow-y-auto bg-[#ECEBE6] px-3 py-4 sm:px-6 sm:py-8 dark:bg-zinc-950"
      data-slot="scrubbable-formatting-demo"
    >
      <div className="flex w-full max-w-[540px] flex-col gap-3">
        <div className="overflow-hidden rounded-[24px] border border-black/[0.08] bg-[#FAF9F6] shadow-[0_22px_60px_-24px_rgba(0,0,0,0.18),0_2px_8px_rgba(0,0,0,0.04)] dark:border-white/10 dark:bg-zinc-900">
          <div
            aria-label="Scrubbable formatting toolbar"
            className="flex items-center gap-1.5 border-b border-black/[0.06] px-3 py-3 sm:gap-2 sm:px-4 sm:py-3.5 dark:border-white/[0.08]"
            role="toolbar"
          >
            {DIALS.map(([kind, field, label, title], i) => {
              const lim = SCRUB_LIMITS[field];
              const active = drag?.kind === kind;
              const cls = cn(
                'relative inline-flex h-11 shrink-0 touch-none items-center justify-center rounded-2xl text-[20px] transition-colors outline-none select-none focus-visible:ring-[3px] focus-visible:ring-[#EB4320]/45 sm:h-12',
                kind === 'align' ? 'w-14 sm:w-16' : 'w-11 sm:w-12',
                active
                  ? 'bg-[#EB4320] text-white shadow-[0_8px_20px_-6px_rgba(235,67,32,0.55)]'
                  : PILL_IDLE
              );
              return (
                <React.Fragment key={kind}>
                  {i === 3 && (
                    <div className="mx-0.5 h-6 w-px shrink-0 bg-black/[0.08] dark:bg-white/10" />
                  )}
                  <button
                    aria-label={label}
                    aria-valuemax={lim.max}
                    aria-valuemin={lim.min}
                    aria-valuenow={state[field]}
                    aria-valuetext={formatDialReadout(kind, state)}
                    className={cls}
                    data-dial={kind}
                    onKeyDown={(e) => onDialKey(kind, e)}
                    onPointerCancel={endDrag}
                    onPointerDown={(e) => startDrag(kind, e)}
                    onPointerMove={moveDrag}
                    onPointerUp={endDrag}
                    role="slider"
                    title={title}
                    type="button"
                  >
                    <DialGlyph
                      fontFamily={fontFamily}
                      kind={kind}
                      state={state}
                    />
                  </button>
                </React.Fragment>
              );
            })}
            <button
              aria-label={`Switch variable typeface (${fontMode})`}
              className={cn(
                'ml-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-[15px] font-medium transition-colors outline-none select-none focus-visible:ring-[3px] focus-visible:ring-[#EB4320]/45 sm:h-12 sm:w-12',
                PILL_IDLE
              )}
              data-dial="font"
              onClick={() =>
                setFontMode((m) => (m === 'sans' ? 'mono' : 'sans'))
              }
              style={{ fontFamily }}
              title="Toggle Sans / Mono variable font"
              type="button"
            >
              Aa
            </button>
          </div>

          <EditorContainer className="h-auto min-h-[240px] sm:min-h-[280px]">
            <Editor
              aria-label="Scrubbable formatting editor"
              className="min-h-[240px] px-5 pt-6 pb-8 text-[20px] tracking-[-0.015em] [text-wrap:pretty] [overflow-wrap:anywhere] text-zinc-950 outline-none sm:min-h-[280px] sm:px-7 sm:pt-7 sm:pb-10 sm:text-[28px] dark:text-zinc-50 [&_[data-editor-node='element']]:py-0"
              placeholder="Type or drag any dial above..."
              style={{ fontFamily }}
              variant="none"
            />
          </EditorContainer>

          <div className="flex items-center justify-between gap-1.5 border-t border-black/[0.06] bg-black/[0.018] px-3 py-1.5 text-xs text-zinc-600 sm:px-4 sm:py-2 dark:border-white/[0.08] dark:bg-white/[0.02] dark:text-zinc-400">
            <div className="flex min-w-0 items-center gap-x-1.5 overflow-hidden whitespace-nowrap tabular-nums sm:gap-x-2.5">
              <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-zinc-800 dark:text-zinc-200">
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    state.hasRangeSelection ? 'bg-[#EB4320]' : 'bg-emerald-500'
                  )}
                />
                <span className="hidden sm:inline">
                  {state.hasRangeSelection ? 'Selection' : 'Whole text'}
                </span>
                <span className="sm:hidden">
                  {state.hasRangeSelection ? 'Sel' : 'All'}
                </span>
              </span>
              <span>W{Math.round(state.weight)}</span>
              <span>S{slantLabel}</span>
              <span>U{state.underline.toFixed(1)}</span>
              <span>L{state.lineHeight.toFixed(2)}×</span>
            </div>
            <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
              <button
                aria-label="Undo last scrub"
                className={FOOT_BTN}
                disabled={!canUndo}
                onClick={() => undo()}
                title="Undo (⌘Z)"
                type="button"
              >
                <Undo2Icon className="size-3.5" />
              </button>
              <button
                aria-label="Redo scrub"
                className={FOOT_BTN}
                disabled={!canRedo}
                onClick={() => redo()}
                title="Redo (⇧⌘Z)"
                type="button"
              >
                <Redo2Icon className="size-3.5" />
              </button>
              <button
                aria-label="Reset specimen"
                className={cn(FOOT_BTN, 'sm:w-auto sm:gap-1 sm:px-2')}
                onClick={onReset}
                title="Reset specimen"
                type="button"
              >
                <RotateCcwIcon className="size-3.5 sm:size-3" />
                <span className="hidden sm:inline">Reset</span>
              </button>
            </div>
          </div>
        </div>

        <p className="text-center text-xs text-balance text-zinc-600 dark:text-zinc-400">
          Drag B / I horizontally, U vertically, or Align in 2D · Arrow keys
          adjust · ⌘Z undoes in 1 step
        </p>
      </div>
      {drag && (
        <DragVectorOverlay
          drag={drag}
          readout={formatDialReadout(drag.kind, state)}
        />
      )}
    </div>
  );
}
