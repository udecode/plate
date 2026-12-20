'use client';

import { cn } from 'cn';
import {
  MousePointerClickIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PenToolIcon,
  PlusIcon,
  RotateCcwIcon,
  Undo2Icon,
} from 'lucide-react';
import { InkContent, InkPlugin } from 'platejs/ink/react';
import {
  EditorRoot,
  toReactPlugin,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';

import {
  CleanReadingMarginRail,
  SpaceInkBlockSlot,
  SpaceInkContext,
  SpaceInkPocketElement,
} from './spaceink-annotations';
import {
  BaseSpaceInkPocketPlugin,
  CAVEAT_HREF,
  collectSpaceInkPockets,
  computeMarginStage,
  createInitialSpaceInkValue,
  INITIAL_MARGIN_NOTES,
  insertSpaceInkPocket,
  type PocketLayout,
  SPACEINK_SWATCHES,
  startHorizontalDrag,
  TYPOGRAPHY_PRESETS,
  type TypographyPreset,
} from './spaceink-model';

const ICON_BTN =
  'inline-flex size-8 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-200/70 disabled:opacity-35 dark:text-zinc-400 dark:hover:bg-zinc-800';
const DOCK_BTN =
  'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors';
const DOCK_IDLE =
  'text-stone-700 hover:bg-stone-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800';
const DOCK_ON = 'bg-stone-900 text-white dark:bg-zinc-100 dark:text-zinc-950';
const POCKETS: ReadonlyArray<readonly [PocketLayout, string]> = [
  ['wrapped', 'Wrap'],
  ['between-lines', 'Lines'],
  ['between-words', 'Words'],
];
const wave = (n: number, y: number, amp: number, p: number) =>
  Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return [0.01 + t * 0.98, y + Math.sin(t * 5) * amp, p] as const;
  });

function SpaceInkOverlayContent(props: { children: React.ReactNode }) {
  return (
    <InkContent
      {...props}
      className="[--ink-highlight-blend:multiply] dark:[--ink-highlight-blend:screen]"
    />
  );
}

const SPACEINK_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  InkPlugin.configure({ slots: { wrapContent: SpaceInkOverlayContent } }),
  toReactPlugin(BaseSpaceInkPocketPlugin).configure({
    component: SpaceInkPocketElement,
    slots: {
      wrapNode: {
        component: SpaceInkBlockSlot,
        match: ({ renderPath }) => renderPath.length === 1,
      },
    },
  }),
];

export function SpaceInkWorkbench({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialSpaceInkValue(),
    plugins: SPACEINK_PLUGINS,
    userId: 'reader',
  });
  return (
    <EditorRoot editor={editor}>
      <SpaceInkSurface onReset={onReset} />
    </EditorRoot>
  );
}

function SpaceInkSurface({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { canUndo, undo } = useEditorHistory();
  const pockets = useEditorSelector(
    editor,
    (ed) => collectSpaceInkPockets(ed.read.value()),
    {
      equalityFn: (a, b) =>
        a.length === b.length && a.every((p, i) => p === b[i]),
    }
  );

  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = React.useState(960);
  const [typography, setTypography] =
    React.useState<TypographyPreset>('editorial');
  const [columnWidth, setColumnWidth] = React.useState<number>(
    TYPOGRAPHY_PRESETS.editorial.col
  );
  const [resizingColumn, setResizingColumn] = React.useState(false);
  const [cleanReading, setCleanReading] = React.useState(false);
  const [activePocketId, setActivePocketId] = React.useState<string | null>(
    null
  );
  const [inkToolOn, setInkToolOn] = React.useState(false);
  const [activeColor, setActiveColor] = React.useState<string>(
    SPACEINK_SWATCHES[0][0]
  );
  const [pocketTray, setPocketTray] = React.useState(false);

  React.useEffect(() => {
    if (!document.getElementById('plate-spaceink-caveat')) {
      document.head.append(
        Object.assign(document.createElement('link'), {
          href: CAVEAT_HREF,
          id: 'plate-spaceink-caveat',
          rel: 'stylesheet',
        })
      );
    }
    const el = stageRef.current;
    if (!el) return undefined;
    const update = () => setStageWidth(el.clientWidth || 960);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin);
    ink.api.setTool(
      inkToolOn
        ? { brush: { color: activeColor, opacity: 1, size: 2.4 }, type: 'draw' }
        : null
    );
    if (inkToolOn) ink.api.setFingerDraws(true);
  }, [activeColor, editor, inkToolOn]);

  React.useEffect(() => {
    let stop = false;
    let tries = 0;
    let raf = 0;
    const seed = () => {
      if (stop) return;
      const ink = editor.plugin(InkPlugin);
      if (ink.read.marks().length > 0) return;
      if (
        !ink.api.measureAnchor({
          blockId: 'spaceink-p1',
          kind: 'text',
          text: 'margins were never empty space',
        })?.segmentBoxes.length
      ) {
        if (tries < 12) {
          tries += 1;
          raf = requestAnimationFrame(seed);
        }
        return;
      }
      const now = Date.now();
      (
        [
          [
            'spaceink-p1',
            'margins were never empty space',
            '#c2410c',
            1,
            2,
            wave(24, 0.94, 0.04, 0.58),
          ],
          [
            'spaceink-p3',
            'a page that refuses to move',
            '#f59e0b',
            0.32,
            14,
            wave(18, 0.52, 0.02, 0.5),
          ],
        ] as const
      ).forEach(([blockId, text, color, opacity, size, samples], idx) =>
        ink.api.addAnchoredMark({
          at: now + idx * 4000,
          brush: { color, opacity, size },
          history: 'skip',
          samples,
          target: { blockId, kind: 'text', text },
        })
      );
    };
    raf = requestAnimationFrame(seed);
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
    };
  }, [editor]);

  const isMobile = stageWidth < 640;
  const usableWidth = Math.max(
    280,
    Math.min(stageWidth - (cleanReading && !isMobile ? 224 : 0), 900)
  );
  const maxColWidth = Math.max(
    300,
    Math.min(790, usableWidth - (isMobile ? 32 : 76))
  );
  const effectiveColWidth = isMobile
    ? usableWidth - 32
    : Math.min(maxColWidth, Math.max(340, columnWidth));
  const leftPad = isMobile
    ? 16
    : Math.max(
        28,
        Math.min(68, Math.floor((usableWidth - effectiveColWidth) * 0.22))
      );
  const rightPad = isMobile
    ? 16
    : Math.max(24, usableWidth - leftPad - effectiveColWidth);
  const availableMarginPx = isMobile ? 28 : Math.max(0, rightPad - 12);

  const pocketIndexById = React.useMemo(
    () => new Map(pockets.map((p, idx) => [p.pocketId, idx + 1])),
    [pockets]
  );
  const ctxValue = React.useMemo(
    () => ({
      activeColor,
      activePocketId,
      availableMarginPx,
      cleanReading,
      pocketIndexById,
      setActivePocketId,
    }),
    [
      activeColor,
      activePocketId,
      availableMarginPx,
      cleanReading,
      pocketIndexById,
    ]
  );

  const typo = TYPOGRAPHY_PRESETS[typography];
  const longNote = INITIAL_MARGIN_NOTES.find((n) => !n.shortLabel);
  const currentStage = longNote
    ? computeMarginStage(longNote, availableMarginPx)
    : 'bare-margin';
  const railProps = {
    activePocketId,
    onRestoreInline: () => setCleanReading(false),
    onSelectPocket: setActivePocketId,
    pockets,
  };
  const stepColumn = (delta: number) =>
    setColumnWidth((w) => Math.min(maxColWidth, Math.max(340, w + delta)));

  return (
    <SpaceInkContext.Provider value={ctxValue}>
      <div
        className="flex h-full min-h-0 flex-col bg-[#F5F2EB] text-stone-900 dark:bg-zinc-950 dark:text-zinc-100"
        data-margin-stage-summary={currentStage}
        data-slot="spaceink-demo"
      >
        <header className="flex h-11 shrink-0 items-center justify-between gap-1.5 border-b border-stone-200/90 bg-[#FCFBF8]/95 px-2.5 backdrop-blur-xs sm:px-4 dark:border-zinc-800 dark:bg-zinc-900/95">
          <div
            aria-label="Reader typography"
            className="inline-flex items-center rounded-lg bg-stone-200/65 p-0.5 dark:bg-zinc-800"
            role="group"
          >
            {(['compact', 'editorial', 'reader'] as const).map((preset) => (
              <button
                aria-pressed={typography === preset}
                className={cn(
                  'rounded-md px-2 py-1 text-xs font-medium transition-colors sm:px-2.5',
                  typography === preset
                    ? 'bg-[#FCFBF8] text-stone-950 shadow-2xs dark:bg-zinc-700 dark:text-white'
                    : 'text-stone-600 hover:text-stone-900 dark:text-zinc-400'
                )}
                data-typography={preset}
                key={preset}
                onClick={() => {
                  setTypography(preset);
                  setColumnWidth(TYPOGRAPHY_PRESETS[preset].col);
                }}
                type="button"
              >
                {TYPOGRAPHY_PRESETS[preset].label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5">
            <button
              aria-pressed={cleanReading}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                cleanReading
                  ? 'border-amber-600/50 bg-amber-500/15 text-amber-950 dark:border-amber-400/50 dark:bg-amber-950/50 dark:text-amber-200'
                  : 'border-stone-300/80 bg-[#FCFBF8] text-stone-800 hover:bg-stone-100 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200'
              )}
              data-slot="spaceink-clean-toggle"
              onClick={() => setCleanReading((v) => !v)}
              type="button"
            >
              {cleanReading ? (
                <PanelRightCloseIcon className="size-3.5" />
              ) : (
                <PanelRightOpenIcon className="size-3.5" />
              )}
              <span className="max-[420px]:hidden">
                {cleanReading ? 'Pockets inline' : 'Clean reading'}
              </span>
              <span className="min-[421px]:hidden">
                {cleanReading ? 'Inline' : 'Clean'}
              </span>
            </button>
            <button
              aria-label="Undo"
              className={ICON_BTN}
              disabled={!canUndo}
              onClick={() => undo()}
              type="button"
            >
              <Undo2Icon className="size-3.5" />
            </button>
            <button
              aria-label="Reset draft"
              className={ICON_BTN}
              onClick={onReset}
              type="button"
            >
              <RotateCcwIcon className="size-3.5" />
            </button>
          </div>
        </header>

        <div
          className="relative flex min-h-0 flex-1 overflow-hidden"
          ref={stageRef}
        >
          <EditorFrame className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-[#FCFBF8] dark:bg-zinc-900">
            <EditorContainer className="bg-transparent">
              <div className="relative mx-auto" style={{ width: usableWidth }}>
                <Editor
                  aria-label="Editable SpaceInk essay"
                  className="pt-8 pb-24 outline-none sm:pt-10 [&_.editor-paragraph]:mb-4 [&_h2]:mt-0 [&_h2]:mb-1.5 [&_h2]:text-[1.55em] [&_h2]:leading-tight [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-6 [&>div:nth-child(2)]:font-sans [&>div:nth-child(2)]:text-xs [&>div:nth-child(2)]:tracking-wide [&>div:nth-child(2)]:text-stone-500 dark:[&>div:nth-child(2)]:text-zinc-400"
                  style={{
                    fontFamily: typo.font,
                    fontSize: `${typo.px}px`,
                    lineHeight: typo.lh,
                    paddingLeft: leftPad,
                    paddingRight: rightPad,
                  }}
                  variant="none"
                />
                {!isMobile && (
                  <div
                    aria-label="Resize reading column width"
                    aria-valuemax={maxColWidth}
                    aria-valuemin={340}
                    aria-valuenow={effectiveColWidth}
                    className="group/col absolute inset-y-4 z-30 flex w-6 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-amber-600/40"
                    data-ink-ui=""
                    data-slot="spaceink-width-handle"
                    data-state={resizingColumn ? 'resizing' : 'idle'}
                    onKeyDown={(e) => {
                      const delta =
                        e.key === 'ArrowRight'
                          ? 28
                          : e.key === 'ArrowLeft'
                            ? -28
                            : 0;
                      if (!delta) return;
                      e.preventDefault();
                      stepColumn(delta);
                    }}
                    onPointerDown={(e) => {
                      e.currentTarget.focus();
                      startHorizontalDrag(
                        e,
                        effectiveColWidth,
                        340,
                        maxColWidth,
                        setColumnWidth,
                        setResizingColumn
                      );
                    }}
                    role="slider"
                    style={{ left: leftPad + effectiveColWidth + 12 }}
                    tabIndex={0}
                    title="Drag to resize column and test 3-stage margin reflow"
                  >
                    <div className="h-full border-l border-dashed border-stone-300/80 transition-colors group-hover/col:border-amber-600/60 group-data-[state=resizing]/col:border-amber-600 dark:border-zinc-700" />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none sticky top-1/2 flex h-8 w-2.5 -translate-y-1/2 items-center justify-center rounded-full border border-stone-300 bg-[#FCFBF8] shadow-xs dark:border-zinc-700 dark:bg-zinc-900"
                    >
                      <span className="h-3.5 w-0.5 rounded-full bg-stone-400 dark:bg-zinc-500" />
                    </span>
                  </div>
                )}
              </div>
              {cleanReading && isMobile && (
                <CleanReadingMarginRail {...railProps} compact />
              )}
            </EditorContainer>
          </EditorFrame>
          {cleanReading && !isMobile && (
            <CleanReadingMarginRail {...railProps} compact={false} />
          )}

          <div
            aria-label="SpaceInk tools"
            className="pointer-events-auto absolute bottom-3.5 left-1/2 z-40 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-1 rounded-full border border-stone-300/85 bg-[#FCFBF8]/95 px-2 py-1.5 shadow-[0_12px_36px_-14px_rgba(24,24,27,0.28)] backdrop-blur-md dark:border-zinc-700/85 dark:bg-zinc-900/95"
            data-ink-ui=""
            data-slot="spaceink-dock"
            role="toolbar"
          >
            {pocketTray ? (
              <>
                <span className="px-1.5 text-xs font-medium text-stone-500 dark:text-zinc-400">
                  Part:
                </span>
                {POCKETS.map(([layout, label]) => (
                  <button
                    className="rounded-full bg-stone-900/6 px-2.5 py-1 text-xs font-medium text-stone-900 hover:bg-amber-600 hover:text-white dark:bg-white/10 dark:text-zinc-100"
                    data-insert-pocket={layout}
                    key={layout}
                    onClick={() => {
                      if (cleanReading) setCleanReading(false);
                      if (inkToolOn) setInkToolOn(false);
                      setActivePocketId(insertSpaceInkPocket(editor, layout));
                      setPocketTray(false);
                    }}
                    type="button"
                  >
                    {label}
                  </button>
                ))}
                <button
                  className={cn('rounded-full px-2 py-1 text-xs', DOCK_IDLE)}
                  onClick={() => setPocketTray(false)}
                  type="button"
                >
                  Done
                </button>
              </>
            ) : (
              <>
                <button
                  aria-pressed={!inkToolOn}
                  className={cn(DOCK_BTN, !inkToolOn ? DOCK_ON : DOCK_IDLE)}
                  onClick={() => setInkToolOn(false)}
                  type="button"
                >
                  <MousePointerClickIcon className="size-3.5" />
                  Edit
                </button>
                <button
                  aria-pressed={inkToolOn}
                  className={cn(DOCK_BTN, inkToolOn ? DOCK_ON : DOCK_IDLE)}
                  onClick={() => setInkToolOn((v) => !v)}
                  type="button"
                >
                  <PenToolIcon
                    className="size-3.5"
                    style={{ color: inkToolOn ? undefined : activeColor }}
                  />
                  Ink
                </button>
                <span className="mx-0.5 h-4 w-px bg-stone-300/80 dark:bg-zinc-700" />
                <button
                  className={cn(DOCK_BTN, DOCK_IDLE)}
                  data-slot="spaceink-add-pocket"
                  onClick={() => setPocketTray(true)}
                  type="button"
                >
                  <PlusIcon className="size-3.5" />
                  Pocket
                </button>
                <span className="mx-0.5 h-4 w-px bg-stone-300/80 dark:bg-zinc-700" />
                {SPACEINK_SWATCHES.map(([color, label]) => (
                  <button
                    aria-label={`Ink color ${label}`}
                    className={cn(
                      'flex size-6 items-center justify-center rounded-full',
                      activeColor === color &&
                        'ring-2 ring-stone-900/35 ring-offset-1 dark:ring-white/40'
                    )}
                    key={color}
                    onClick={() => setActiveColor(color)}
                    type="button"
                  >
                    <span
                      className="size-3.5 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                  </button>
                ))}
              </>
            )}
          </div>
        </div>
      </div>
    </SpaceInkContext.Provider>
  );
}
