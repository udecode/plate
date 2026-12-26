'use client';

import { PanelRightOpenIcon, RotateCcwIcon, Undo2Icon } from 'lucide-react';
import { provide, slotFacet, valueGet } from 'platejs';
import { inkCopy, inkShownMarks } from 'platejs/labs/ink';
import { InkContent, InkPlugin, inkSetTool } from 'platejs/labs/ink/react';
import {
  EditorRoot,
  nodeView,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { observeResize } from '@/registry/lib/resize-observer';

import { SpaceInkDock } from './spaceink-dock';
import {
  alignMarginStacks,
  ProgramTargets,
  SpaceInkBlockSlot,
} from './spaceink-margin';
import * as M from './spaceink-model';
import { MarginRail, SpaceInkPocketElement } from './spaceink-pocket';
import { Btn, SpaceInkContext } from './spaceink-ui';

const MIN_COL = 340;
const ICON =
  'inline-flex size-8 items-center justify-center rounded-lg text-foreground/80 hover:bg-muted disabled:text-muted-foreground disabled:opacity-35';

const reveal = (selector: string, block: ScrollLogicalPosition) => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const behavior = reduced ? 'auto' : 'smooth';
  const scroll = () =>
    document.querySelector(selector)?.scrollIntoView({ behavior, block });
  requestAnimationFrame(() => requestAnimationFrame(scroll));
};

const sameItems = <T,>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

function WidthHandle({
  col,
  left,
  maxCol,
  onChange,
}: {
  col: number;
  left: number;
  maxCol: number;
  onChange: (col: number) => void;
}) {
  const grab = React.useRef(0);
  return (
    <div
      aria-label="Resize column"
      aria-valuemax={maxCol}
      aria-valuemin={MIN_COL}
      aria-valuenow={col}
      className="group/col absolute inset-y-4 z-[55] flex w-6 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center outline-none"
      data-ink-ui=""
      data-slot="spaceink-width-handle"
      onKeyDown={(e) => {
        const step = { ArrowLeft: -28, ArrowRight: 28 }[e.key];
        if (!step) return;
        e.preventDefault();
        onChange(col + step);
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        grab.current = col - e.clientX;
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          onChange(Math.round(grab.current + e.clientX));
        }
      }}
      role="slider"
      style={{ left: left + col + 12 }}
      tabIndex={0}
    >
      <div className="h-full border-l border-dashed border-border/50 group-hover/col:border-amber-600/60" />
      <span className="pointer-events-none sticky top-1/2 flex h-8 w-2.5 -translate-y-1/2 items-center justify-center rounded-full border bg-card opacity-0 transition-opacity duration-150 group-hover/col:opacity-100 group-focus-visible/col:opacity-100 before:h-3.5 before:w-0.5 before:rounded-full before:bg-muted-foreground/50" />
    </div>
  );
}

const SPACEINK_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  InkPlugin,
  provide(slotFacet, {
    component: InkContent,
    name: 'wrapContent',
    pluginKey: InkPlugin.key,
  }),
  M.BaseSpaceInkPocketPlugin,
  nodeView({
    component: SpaceInkPocketElement,
    hydrate: 'eager',
    type: M.BaseSpaceInkPocketPlugin.key,
  }),
  provide(slotFacet, {
    component: SpaceInkBlockSlot,
    name: 'wrapNode',
    pluginKey: M.BaseSpaceInkPocketPlugin.key,
  }),
];

export function SpaceInkWorkbench({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: M.createInitialSpaceInkValue(),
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
    (ed) => M.collectSpaceInkPockets(valueGet(ed)),
    sameItems
  );
  const marks = useEditorSelector(editor, inkShownMarks, sameItems);
  const kind = useViewStore(InkPlugin, (s) => M.programKindOf(s.tool));
  const stageRef = React.useRef<HTMLDivElement>(null);
  const [stageW, setStageW] = React.useState(960);
  const [preset, setPreset] = React.useState<M.TypographyPreset>('editorial');
  const type = M.TYPOGRAPHY_PRESETS[preset];
  const [colW, setColW] = React.useState<number>(type.col);
  const [clean, setClean] = React.useState(false);
  const [freshId, setFreshId] = React.useState<string | null>(null);

  const cards = M.resolveSpaceInkProgramCards(marks, (id) =>
    inkCopy(editor, id)
  );

  const isMobile = stageW < 640;
  const paneW = Math.max(280, stageW - (clean && !isMobile ? 240 : 0));
  const usable = clean || isMobile ? paneW : Math.min(paneW, 1080);
  // Text plus a 300px note lane sits centered at the preset width, and the left
  // edge then holds still while the column is dragged.
  const lane = Math.max(28, Math.floor((usable - type.col - 300) / 2));
  const maxCol = Math.max(300, usable - (clean ? 56 : lane + 40));
  const col = isMobile
    ? usable - 32
    : Math.min(maxCol, Math.max(MIN_COL, colW));
  const left = isMobile ? 16 : clean ? Math.floor((usable - col) / 2) : lane;
  const right = usable - left - col;
  const marginPx = isMobile ? 28 : Math.max(0, right - 12);

  React.useLayoutEffect(() => {
    const sync = () => setStageW(stageRef.current?.clientWidth || 960);
    sync();
    return observeResize(stageRef.current, sync);
  }, []);

  React.useEffect(() => {
    let tries = 12;
    const paint = () => {
      tries -= 1;
      const settled = M.paintSeedMarks(editor) || tries === 0;
      if (!settled) raf = requestAnimationFrame(paint);
    };
    let raf = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(raf);
  }, [clean, col, editor, isMobile, preset]);

  React.useLayoutEffect(() => {
    const stacks = stageRef.current?.querySelectorAll<HTMLElement>(
      '[data-slot="spaceink-margin-stack"]'
    );
    if (!stacks) return undefined;
    return observeResize(stacks, () => alignMarginStacks(stacks, type.nudge));
  }, [cards, clean, col, marginPx, pockets, type]);

  const seenCards = React.useRef<readonly string[]>([]);
  React.useEffect(() => {
    const keys = cards.map(M.programCardKey);
    const added = keys.find((key) => !seenCards.current.includes(key));
    seenCards.current = keys;
    if (added) reveal(`[data-program-key="${added}"]`, 'nearest');
  }, [cards]);

  const insertPocket = (layout: M.PocketLayout) => {
    const { height = 0, top = 0 } =
      stageRef.current?.getBoundingClientRect() ?? {};
    const near = M.proseBlockNearest(editor, top + height / 2);
    const id = M.insertSpaceInkPocket(editor, layout, near);
    inkSetTool(editor, null);
    setClean(false);
    setFreshId(id);
    reveal(`[data-pocket-id="${id}"]`, 'center');
    setTimeout(() => setFreshId((now) => (now === id ? null : now)), 2400);
  };

  return (
    <SpaceInkContext
      value={{ cards, clean, freshId, marginPx, pockets, setClean }}
    >
      <div
        className="flex h-full min-h-0 flex-col bg-(--paper) text-stone-900 [--ink-highlight-blend:multiply] [--note-lift:0%] [--paper:#FCFBF8] [--quiet:var(--color-stone-600)] dark:text-zinc-100 dark:[--ink-highlight-blend:screen] dark:[--note-lift:45%] dark:[--paper:var(--color-zinc-900)] dark:[--quiet:var(--color-zinc-400)]"
        data-slot="spaceink-demo"
      >
        <header className="flex h-11 shrink-0 items-center justify-between gap-1.5 border-b px-2.5 sm:px-4">
          <div className="inline-flex rounded-lg bg-muted/80 p-0.5">
            {(['compact', 'editorial', 'reader'] as const).map((k) => (
              <Btn
                aria-pressed={preset === k}
                className="rounded-md px-2 py-1 text-xs font-medium text-(--quiet) capitalize aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-2xs sm:px-2.5"
                data-typography={k}
                key={k}
                onClick={() => {
                  setPreset(k);
                  setColW(M.TYPOGRAPHY_PRESETS[k].col);
                }}
              >
                {k}
              </Btn>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <Btn
              aria-pressed={clean}
              className="group/clean inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-xs font-medium whitespace-nowrap not-aria-pressed:hover:bg-muted aria-pressed:border-transparent aria-pressed:bg-foreground aria-pressed:text-background"
              data-slot="spaceink-clean-toggle"
              onClick={() => {
                if (kind) inkSetTool(editor, null);
                setClean(!clean);
              }}
            >
              <PanelRightOpenIcon className="size-3.5 shrink-0 group-aria-pressed/clean:rotate-180" />
              <span>
                Clean<span className="max-[420px]:hidden"> reading</span>
              </span>
            </Btn>
            <Btn
              aria-label="Undo"
              className={ICON}
              disabled={!canUndo}
              onClick={undo}
            >
              <Undo2Icon className="size-3.5" />
            </Btn>
            <Btn aria-label="Reset draft" className={ICON} onClick={onReset}>
              <RotateCcwIcon className="size-3.5" />
            </Btn>
          </div>
        </header>
        <div
          className="group/stage flex min-h-0 flex-1 overflow-hidden"
          data-rail={clean ? (isMobile ? 'below' : 'side') : undefined}
          ref={stageRef}
        >
          <EditorFrame className="flex-1">
            <EditorContainer>
              <div className="relative mx-auto" style={{ width: usable }}>
                <Editor
                  aria-label="Editable SpaceInk essay"
                  className="pt-8 pb-28 outline-none group-data-[rail=below]/stage:pb-10 sm:pt-10 [&_.editor-paragraph]:mb-4 [&_h2]:mt-0 [&_h2]:mb-1.5 [&_h2]:text-[1.55em] [&_h2]:leading-tight [&_h2]:font-semibold [&>div:nth-child(2)]:mb-6 [&>div:nth-child(2)]:font-sans [&>div:nth-child(2)]:text-xs [&>div:nth-child(2)]:text-(--quiet)"
                  style={{
                    font: type.font,
                    paddingInline: `${left}px ${right}px`,
                  }}
                  variant="none"
                />
                {kind && <ProgramTargets key={`${left}:${col}`} kind={kind} />}
                {!isMobile && !clean && (
                  <WidthHandle
                    col={col}
                    left={left}
                    maxCol={maxCol}
                    onChange={setColW}
                  />
                )}
              </div>
              {clean && isMobile && <MarginRail />}
            </EditorContainer>
            <SpaceInkDock onInsert={insertPocket} />
          </EditorFrame>
          {clean && !isMobile && <MarginRail />}
        </div>
      </div>
    </SpaceInkContext>
  );
}
