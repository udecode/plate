'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  EraserIcon,
  MousePointer2Icon,
  PenToolIcon,
  PlayIcon,
  RotateCcwIcon,
  ScissorsIcon,
  Table2Icon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { getPluginStore, provide, slotFacet } from 'platejs';
import { type InkTool, inkMarks, inkRemove } from 'platejs/ink';
import {
  InkContent,
  InkPlugin,
  inkAddAnchoredMark,
  inkMeasureAnchor,
  inkSetDigitizedMode,
  inkSetFingerDraws,
  inkSetTool,
} from 'platejs/ink/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { UndoToolbarButton } from '@/registry/components/editor/history-toolbar-button';
import { ListKit } from '@/registry/components/editor/list';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { TableKit } from '@/registry/components/editor/table';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';

import * as M from './magic-ink-model';

type DockMode = 'edit' | 'erase' | 'ink' | 'magic';
type MeasuredBox = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;
type OverlayState = Readonly<{
  actions: readonly M.MagicAction[];
  onClear: (markIds: readonly string[]) => void;
  onReplace: (key: string, val: string) => void;
  onRun: () => void;
  onStructure: (blockId: string, target: M.StructureTarget) => void;
}>;

const DOCK_MODES = [
  ['edit', 'Edit', MousePointer2Icon, 'max-[360px]:hidden'],
  ['ink', 'Pen', PenToolIcon, undefined],
  ['magic', 'Magic', PlateAiIcon, undefined],
] as const;

const TOOLS: Record<Exclude<DockMode, 'edit'>, InkTool> = {
  erase: { size: 18, type: 'erase' },
  ink: { brush: M.PASSIVE_INK_BRUSH, type: 'draw' },
  magic: { brush: M.MAGIC_INK_BRUSH, type: 'draw' },
};

const DARK_PILL = 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950';
const IDLE_PILL = 'text-foreground/80 hover:bg-muted';
const DOT_BG: React.CSSProperties = {
  backgroundImage:
    'radial-gradient(circle, rgba(120,113,108,0.14) 1px, transparent 1px)',
  backgroundSize: '20px 20px',
};

const modeOfTool = (t: InkTool | null): DockMode =>
  !t || (t.type !== 'erase' && t.type !== 'draw')
    ? 'edit'
    : t.type === 'erase'
      ? 'erase'
      : t.brush.color.toLowerCase() === M.MAGIC_INK_COLOR
        ? 'magic'
        : 'ink';

const OverlayCtx = React.createContext<OverlayState>({
  actions: [],
  onClear: () => undefined,
  onReplace: () => undefined,
  onRun: () => undefined,
  onStructure: () => undefined,
});

const TAG_TONES = {
  rose: {
    clear: 'text-rose-500/80 hover:bg-rose-100 dark:hover:bg-rose-950',
    tag: 'border-rose-300/80 text-rose-700 dark:border-rose-700/80 dark:text-rose-300',
  },
  violet: {
    clear: 'text-violet-500/80 hover:bg-violet-100 dark:hover:bg-violet-950',
    tag: 'border-violet-300/80 text-violet-700 dark:border-violet-700/80 dark:text-violet-300',
  },
} as const;

const actionKeyOf = (action: M.MagicAction) =>
  action.kind === 'rewrite-word'
    ? `rw:${action.key}`
    : action.kind === 'split-block'
      ? `${action.kind}:${action.blockId}:${action.offset}`
      : `${action.kind}:${action.blockId}`;

function MagicTag({
  children,
  className,
  clearLabel,
  slot,
  style,
  tone,
  onClear,
}: {
  children: React.ReactNode;
  className?: string;
  clearLabel: string;
  slot: string;
  style: React.CSSProperties;
  tone: keyof typeof TAG_TONES;
  onClear: () => void;
}) {
  return (
    <div
      className={cn(
        'pointer-events-auto absolute inline-flex h-6 items-center gap-1 rounded-full border bg-white/95 ps-2 pe-1 text-xs font-medium shadow-xs backdrop-blur-sm dark:bg-zinc-900/95 [&>svg]:size-3 [&>svg]:shrink-0',
        TAG_TONES[tone].tag,
        className
      )}
      data-ink-passthrough=""
      data-slot={slot}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {children}
      <button
        aria-label={clearLabel}
        className={cn(
          'grid size-4 cursor-pointer place-items-center rounded-full',
          TAG_TONES[tone].clear
        )}
        data-ink-passthrough=""
        type="button"
        onClick={onClear}
      >
        <XIcon className="size-2.5" />
      </button>
    </div>
  );
}

function MagicPaperOverlay() {
  const editor = useEditor();
  const { actions, onClear, onReplace, onRun, onStructure } =
    React.useContext(OverlayCtx);
  const [boxes, setBoxes] = React.useState<
    Readonly<Record<string, MeasuredBox>>
  >({});
  const [layerWidth, setLayerWidth] = React.useState(640);
  const focusedKeys = React.useRef(new Set<string>());
  const hostRef = React.useRef<HTMLDivElement | null>(null);

  const measure = React.useCallback(() => {
    const next: Record<string, MeasuredBox> = {};
    for (const action of actions) {
      if (action.kind === 'rewrite-word') {
        const hit =
          inkMeasureAnchor(editor, {
            blockId: action.blockId,
            end: action.end,
            kind: 'range',
            start: action.start,
          }) ??
          inkMeasureAnchor(editor, {
            blockId: action.blockId,
            kind: 'text',
            text: action.fromWord,
          });
        if (hit) next[actionKeyOf(action)] = hit.box;
      } else if (action.kind === 'split-block') {
        const hit = inkMeasureAnchor(editor, {
          blockId: action.blockId,
          end: action.offset + 1,
          kind: 'range',
          start: action.offset,
        });
        if (hit) {
          next[actionKeyOf(action)] = {
            ...hit.blockBox,
            left: hit.box.left,
            width: 0,
          };
        }
      } else {
        const hit = inkMeasureAnchor(editor, {
          blockId: action.blockId,
          kind: 'block',
        });
        if (hit) next[actionKeyOf(action)] = hit.blockBox;
      }
    }
    setBoxes(next);
    if (hostRef.current) setLayerWidth(hostRef.current.clientWidth || 640);
  }, [actions, editor]);

  React.useEffect(() => {
    const raf = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(raf);
  }, [measure]);

  React.useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  React.useEffect(() => {
    const active = new Set(
      actions.filter((a) => a.kind === 'rewrite-word').map((a) => a.key)
    );
    for (const k of [...focusedKeys.current]) {
      if (!active.has(k)) focusedKeys.current.delete(k);
    }
  }, [actions]);

  return (
    <div
      className="pointer-events-none absolute inset-0 z-[60]"
      data-slot={actions.length > 0 ? 'magic-paper-overlay' : undefined}
      ref={hostRef}
    >
      {actions.map((action) => {
        const key = actionKeyOf(action);
        const box = boxes[key];
        if (!box) return null;

        if (action.kind === 'rewrite-word') {
          const left = Math.max(8, Math.min(layerWidth - 140, box.left - 2));
          const top = Math.max(2, box.top - 26);
          return (
            <div
              className="pointer-events-auto absolute inline-flex items-baseline gap-1 rounded px-0.5"
              data-ink-passthrough=""
              data-rewrite-word={action.key}
              data-slot="magic-rewrite-inline"
              key={key}
              style={{ left, top }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <input
                aria-label={`Replace ${action.fromWord} with`}
                className="h-6 border-b border-violet-400/75 bg-[#FAF9F6]/85 px-0.5 text-[18px] leading-none font-medium text-violet-700 outline-none placeholder:text-violet-400/70 dark:bg-zinc-950/85 dark:text-violet-300"
                data-ink-passthrough=""
                data-slot="magic-rewrite-input"
                placeholder="replace…"
                ref={(el) => {
                  if (el && !focusedKeys.current.has(action.key)) {
                    focusedKeys.current.add(action.key);
                    el.focus();
                  }
                }}
                style={{
                  fontFamily: M.HANDWRITING_FONT,
                  width: `${Math.max(6.5, action.toWord.length + 1.4)}ch`,
                }}
                value={action.toWord}
                onChange={(e) => onReplace(action.key, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onRun();
                  } else if (e.key === 'Escape') {
                    e.currentTarget.blur();
                  }
                }}
              />
              <span className="rounded-full bg-violet-100/90 px-1.5 py-0.5 font-mono text-xs font-medium text-violet-700 tabular-nums dark:bg-violet-950/80 dark:text-violet-300">
                {action.count}×
              </span>
              <button
                aria-label={`Clear ${action.fromWord} rewrite`}
                className="grid size-4 cursor-pointer place-items-center rounded-full text-violet-500/80 transition-colors hover:bg-violet-100 hover:text-violet-800 dark:hover:bg-violet-950"
                data-ink-passthrough=""
                type="button"
                onClick={() => onClear(action.markIds)}
              >
                <XIcon className="size-2.5" />
              </button>
            </div>
          );
        }

        const tagTop = Math.max(2, box.top - 16);
        const tagRight = Math.max(8, layerWidth - (box.left + box.width));

        if (action.kind === 'to-table') {
          return (
            <React.Fragment key={key}>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute rounded-lg border border-dashed border-violet-400/65 bg-violet-500/[0.04]"
                style={{
                  height: box.height + 8,
                  left: box.left - 6,
                  top: box.top - 4,
                  width: box.width + 12,
                }}
              />
              <MagicTag
                clearLabel="Clear table sketch"
                slot="magic-tag-table"
                style={{ right: tagRight, top: tagTop }}
                tone="violet"
                onClear={() => onClear(action.markIds)}
              >
                <Table2Icon />
                <span>Table · {action.rowCount} rows</span>
              </MagicTag>
            </React.Fragment>
          );
        }

        if (action.kind === 'delete-block') {
          return (
            <React.Fragment key={key}>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute rounded-lg bg-rose-500/[0.07] ring-1 ring-rose-400/40"
                style={{
                  height: box.height + 6,
                  left: box.left - 5,
                  top: box.top - 3,
                  width: box.width + 10,
                }}
              />
              <MagicTag
                clearLabel="Clear delete scribble"
                slot="magic-tag-delete"
                style={{ right: tagRight, top: tagTop }}
                tone="rose"
                onClear={() => onClear(action.markIds)}
              >
                <Trash2Icon />
                <span>Delete</span>
              </MagicTag>
            </React.Fragment>
          );
        }

        if (action.kind === 'split-block') {
          return (
            <MagicTag
              className="-translate-x-1/2"
              clearLabel="Clear split slice"
              key={key}
              slot="magic-tag-split"
              style={{
                left: Math.max(42, Math.min(layerWidth - 42, box.left)),
                top: tagTop,
              }}
              tone="violet"
              onClear={() => onClear(action.markIds)}
            >
              <ScissorsIcon />
              <span>Split</span>
            </MagicTag>
          );
        }

        return (
          <div
            className="pointer-events-auto absolute inline-flex h-6 items-center gap-0.5 rounded-full border border-violet-300/80 bg-white/95 p-0.5 text-xs font-medium shadow-xs backdrop-blur-sm dark:border-violet-700/80 dark:bg-zinc-900/95"
            data-ink-passthrough=""
            data-slot="magic-tag-structure"
            data-structure-target={action.target}
            key={key}
            style={{ right: tagRight, top: tagTop }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {(['bullets', 'callout'] as const).map((opt) => (
              <button
                aria-pressed={action.target === opt}
                className={cn(
                  'h-5 cursor-pointer rounded-full px-2 capitalize transition-colors',
                  action.target === opt
                    ? 'bg-violet-600 text-white'
                    : 'text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-950/60'
                )}
                data-ink-passthrough=""
                data-slot={`magic-structure-${opt}`}
                key={opt}
                type="button"
                onClick={() => onStructure(action.blockId, opt)}
              >
                {opt}
              </button>
            ))}
            <button
              aria-label="Clear structure loop"
              className="grid size-4 cursor-pointer place-items-center rounded-full text-violet-500/80 hover:bg-violet-100 dark:hover:bg-violet-950"
              data-ink-passthrough=""
              type="button"
              onClick={() => onClear(action.markIds)}
            >
              <XIcon className="size-2.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

const PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...CalloutKit,
  ...TableKit,
  InkPlugin,
  provide(slotFacet, {
    component: MagicPaperOverlay,
    name: 'afterEditable',
    pluginKey: InkPlugin.key,
  }),
  provide(slotFacet, {
    component: (p: React.ComponentProps<typeof InkContent>) => (
      <InkContent {...p} />
    ),
    name: 'wrapContent',
    pluginKey: InkPlugin.key,
  }),
  M.BaseMagicHighlightPlugin,
];

function MagicInkSurface({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const mode = modeOfTool(useViewStore(InkPlugin, (s) => s.tool));

  const [replacements, setReplacements] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [structures, setStructures] = React.useState<
    Readonly<Record<string, M.StructureTarget>>
  >({});
  const [statusPill, setStatusPill] = React.useState<string | null>(null);
  const [running, setRunning] = React.useState(false);
  const [hasRun, setHasRun] = React.useState(false);
  const seededRef = React.useRef(false);
  const timers = React.useRef<number[]>([]);

  React.useEffect(
    () => () => {
      for (const id of timers.current) window.clearTimeout(id);
    },
    []
  );

  React.useEffect(() => {
    inkSetTool(editor, TOOLS.magic);
    inkSetFingerDraws(editor, true);
    inkSetDigitizedMode(editor, 'hide');

    if (seededRef.current || inkMarks(editor).length > 0) return undefined;

    let raf = 0;
    let attempts = 0;
    const trySeed = () => {
      if (seededRef.current || inkMarks(editor).length > 0) return;
      const ready = M.INITIAL_MAGIC_INK_SEEDS.every((seed) => {
        const hit = inkMeasureAnchor(editor, seed.target);
        return Boolean(hit && hit.box.width >= 20 && hit.box.height >= 12);
      });
      if (!ready) {
        if (attempts < 20) {
          attempts += 1;
          raf = window.requestAnimationFrame(trySeed);
        }
        return;
      }
      seededRef.current = true;
      const now = Date.now();
      for (const [idx, seed] of M.INITIAL_MAGIC_INK_SEEDS.entries()) {
        const base = {
          at: now + idx * 20,
          brush: seed.brush,
          history: 'skip' as const,
          samples: seed.samples,
        };
        if (seed.target.kind === 'block') {
          inkAddAnchoredMark(editor, { ...base, target: seed.target });
        } else {
          inkAddAnchoredMark(editor, { ...base, target: seed.target });
        }
      }
    };

    raf = window.requestAnimationFrame(trySeed);
    return () => window.cancelAnimationFrame(raf);
  }, [editor]);

  const actions = useEditorSelector(
    editor,
    (ed) => M.classifyMagicMarks(ed, { replacements, structures }),
    {
      equalityFn: (a, b) =>
        a.length === b.length &&
        a.every((x, i) => {
          const y = b[i];
          if (
            x.kind !== y.kind ||
            x.blockId !== y.blockId ||
            x.markIds.join(',') !== y.markIds.join(',')
          ) {
            return false;
          }
          if (x.kind === 'rewrite-word' && y.kind === 'rewrite-word') {
            return x.toWord === y.toWord && x.count === y.count;
          }
          if (x.kind === 'structure-block' && y.kind === 'structure-block') {
            return x.target === y.target;
          }
          if (x.kind === 'split-block' && y.kind === 'split-block') {
            return x.offset === y.offset;
          }
          return true;
        }),
    }
  );

  const pendingWords = React.useMemo(
    () =>
      actions
        .filter(
          (a): a is Extract<M.MagicAction, { kind: 'rewrite-word' }> =>
            a.kind === 'rewrite-word'
        )
        .map((a) => a.fromWord),
    [actions]
  );

  React.useEffect(() => {
    getPluginStore(editor, M.BaseMagicHighlightPlugin).set(
      'pendingWords',
      pendingWords
    );
  }, [editor, pendingWords]);

  const runnableCount = actions.filter(M.isActionRunnable).length;

  const setMode = (next: DockMode) => {
    if (next === 'edit') {
      inkSetTool(editor, null);
      return;
    }
    inkSetFingerDraws(editor, true);
    inkSetTool(editor, TOOLS[next]);
  };

  const runMagic = React.useCallback(() => {
    if (running || runnableCount === 0) return;
    for (const id of timers.current) window.clearTimeout(id);
    setRunning(true);
    const snap = actions;
    timers.current = [
      window.setTimeout(() => {
        const out = M.executeMagicActions(editor, snap);
        setStatusPill(out.summary);
        setRunning(false);
        setHasRun(true);
        setReplacements({});
        setStructures({});
        getPluginStore(editor, M.BaseMagicHighlightPlugin).set(
          'appliedWords',
          out.rewrittenWords
        );
        timers.current.push(
          window.setTimeout(() => setStatusPill(null), 1600),
          window.setTimeout(
            () =>
              getPluginStore(editor, M.BaseMagicHighlightPlugin).set(
                'appliedWords',
                []
              ),
            2400
          )
        );
      }, 240),
    ];
  }, [actions, editor, runnableCount, running]);

  const overlayState = React.useMemo<OverlayState>(
    () => ({
      actions,
      onClear: (markIds) => editor.update((tx) => inkRemove(tx, markIds)),
      onReplace: (key, val) => setReplacements((p) => ({ ...p, [key]: val })),
      onRun: runMagic,
      onStructure: (blockId, target) =>
        setStructures((p) => ({ ...p, [blockId]: target })),
    }),
    [actions, editor, runMagic]
  );

  return (
    <OverlayCtx.Provider value={overlayState}>
      <div
        className="flex h-full min-h-0 flex-col bg-[#FAF9F6] text-stone-900 dark:bg-zinc-950 dark:text-zinc-100"
        data-magic-mode={mode}
        data-slot="magic-ink-demo"
      >
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-white/90 px-3 backdrop-blur-sm sm:px-4 dark:bg-zinc-900/90">
          <div className="flex min-w-0 items-center gap-2">
            <PlateAiIcon className="size-4 shrink-0 text-violet-600 dark:text-violet-400" />
            <span className="truncate text-sm font-semibold tracking-tight">
              Magic Ink
            </span>
          </div>
          <Toolbar className="gap-1">
            <UndoToolbarButton
              aria-label="Undo"
              className="extend-touch-target size-8 rounded-lg px-0 text-muted-foreground"
            />
            <ToolbarButton
              aria-label="Reset spec"
              className="extend-touch-target size-8 rounded-lg px-0 text-muted-foreground"
              tooltip="Reset spec"
              onClick={onReset}
            >
              <RotateCcwIcon className="size-3.5" />
            </ToolbarButton>
          </Toolbar>
        </header>

        <div
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          style={DOT_BG}
        >
          {running && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-30 animate-pulse bg-[radial-gradient(circle_at_50%_42%,rgba(124,58,237,0.22),rgba(139,92,246,0.08)_46%,transparent_74%)]"
              data-slot="magic-aura"
            />
          )}

          <EditorFrame className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-transparent">
            <EditorContainer className="bg-transparent">
              <Editor
                aria-label="Magic Ink document"
                className={cn(
                  'mx-auto max-w-2xl px-5 pt-4 pb-24 text-[15px] leading-[1.68] outline-none sm:px-9 sm:pt-7 sm:pb-32 sm:text-[16px] sm:leading-[1.82] [&_.editor-paragraph]:mb-3 sm:[&_.editor-paragraph]:mb-4 [&_[role="listitem"]]:mb-1.5 [&_h2]:mt-0.5 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:mt-1 sm:[&_h2]:mb-4 sm:[&_h2]:text-2xl [&_table]:my-3 [&_td_.editor-paragraph]:mb-0 [&_th_.editor-paragraph]:mb-0 [&_tr:first-child>*]:bg-stone-100/75 dark:[&_tr:first-child>*]:bg-zinc-800/70',
                  mode !== 'edit' && 'select-none'
                )}
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>

          <div
            className="pointer-events-none absolute inset-x-0 bottom-4 z-40 flex flex-col items-center gap-2 px-3"
            data-ink-ui=""
          >
            {statusPill && (
              <div
                aria-live="polite"
                className="pointer-events-auto flex h-7 max-w-[min(360px,calc(100vw-24px))] items-center gap-1.5 rounded-full border border-violet-200 bg-white/95 px-3 text-xs font-medium text-foreground shadow-xs backdrop-blur-md dark:border-violet-800 dark:bg-zinc-900/95"
                data-slot="magic-status-pill"
              >
                <PlateAiIcon className="size-3 shrink-0 text-violet-600 dark:text-violet-400" />
                <span className="truncate">{statusPill}</span>
              </div>
            )}

            {!statusPill && (
              <p
                className="rounded-full bg-[#FAF9F6]/95 px-2.5 py-0.5 text-center text-xs text-balance text-stone-600 select-none dark:bg-zinc-950/95 dark:text-zinc-400"
                data-slot="magic-whisper"
              >
                Strike a word to rewrite · # for table · circle for bullets ·
                slice to split · scribble to delete
              </p>
            )}

            <div
              aria-label="Magic Ink tools"
              className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full border border-stone-200/90 bg-white/95 p-1.5 shadow-lg backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/95"
              data-slot="magic-ink-dock"
              role="toolbar"
            >
              {DOCK_MODES.map(([id, label, Icon, hide]) => (
                <button
                  aria-pressed={mode === id}
                  className={cn(
                    'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors',
                    id === 'magic'
                      ? mode === 'magic'
                        ? 'bg-violet-100/90 text-violet-700 dark:bg-violet-950/75 dark:text-violet-300'
                        : 'text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-950/50'
                      : mode === id
                        ? DARK_PILL
                        : IDLE_PILL
                  )}
                  data-slot={`magic-mode-${id}`}
                  key={id}
                  type="button"
                  onClick={() => setMode(id)}
                >
                  <Icon className="size-3.5" />
                  <span className={hide}>{label}</span>
                </button>
              ))}
              <button
                aria-label="Erase"
                aria-pressed={mode === 'erase'}
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors max-sm:size-8 max-sm:px-0',
                  mode === 'erase' ? DARK_PILL : IDLE_PILL
                )}
                data-slot="magic-mode-erase"
                title="Erase"
                type="button"
                onClick={() => setMode(mode === 'erase' ? 'magic' : 'erase')}
              >
                <EraserIcon className="size-3.5" />
                <span className="hidden sm:inline">Erase</span>
              </button>
              <span className="mx-0.5 h-5 w-px bg-border" />
              <button
                aria-label="Run Magic Ink"
                className={cn(
                  'inline-flex h-8 min-w-[78px] items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors',
                  runnableCount > 0
                    ? 'cursor-pointer bg-violet-600 text-white shadow-sm hover:bg-violet-700'
                    : 'cursor-default bg-muted text-muted-foreground',
                  running && 'opacity-65'
                )}
                data-slot="magic-play-button"
                disabled={running || runnableCount === 0}
                type="button"
                onClick={runMagic}
              >
                <PlayIcon className="size-3 shrink-0 fill-current" />
                <span>Play</span>
                <span
                  className={cn(
                    'inline-flex size-4 shrink-0 items-center justify-center rounded-full text-xs tabular-nums',
                    runnableCount > 0
                      ? 'bg-white/25 text-white'
                      : hasRun
                        ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                        : 'bg-foreground/10 text-muted-foreground'
                  )}
                >
                  {runnableCount > 0 ? (
                    runnableCount
                  ) : hasRun ? (
                    <CheckIcon className="size-2.5 stroke-[2.5]" />
                  ) : (
                    0
                  )}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </OverlayCtx.Provider>
  );
}

export default function MagicInkDemo() {
  const [key, setKey] = React.useState(0);
  return <MagicInkSession key={key} onReset={() => setKey((n) => n + 1)} />;
}

function MagicInkSession({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: M.createInitialMagicInkValue(),
    plugins: PLUGINS,
    userId: 'creator',
  });
  return (
    <EditorRoot editor={editor}>
      <MagicInkSurface onReset={onReset} />
    </EditorRoot>
  );
}
