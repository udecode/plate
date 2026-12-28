'use client';

import { cn } from 'cn';
import { RotateCcwIcon } from 'lucide-react';
import { getPluginStore, provide, slotFacet } from 'platejs';
import { inkMarks, inkRemove, type InkTool } from 'platejs/labs/ink';
import {
  inkAddAnchoredMark,
  InkContent,
  inkMeasureAnchor,
  InkPlugin,
  inkSetDigitizedMode,
  inkSetFingerDraws,
  inkSetTool,
} from 'platejs/labs/ink/react';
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

import {
  BaseMagicHighlightPlugin,
  createInitialMagicInkValue,
  INITIAL_MAGIC_INK_SEEDS,
  MAGIC_INK_BRUSH,
  MAGIC_INK_COLOR,
  PASSIVE_INK_BRUSH,
  type StructureTarget,
} from './magic-ink-data';
import { type DockMode, MagicInkDock } from './magic-ink-dock';
import {
  classifyMagicMarks,
  executeMagicActions,
  isActionRunnable,
  sameActions,
} from './magic-ink-model';
import { MagicPaperOverlay, OverlayCtx } from './magic-ink-overlay';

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
    component: InkContent,
    name: 'wrapContent',
    pluginKey: InkPlugin.key,
  }),
  BaseMagicHighlightPlugin,
];

const TOOLS: Record<DockMode, InkTool | null> = {
  edit: null,
  erase: { size: 18, type: 'erase' },
  ink: { brush: PASSIVE_INK_BRUSH, type: 'draw' },
  magic: { brush: MAGIC_INK_BRUSH, type: 'draw' },
};

const modeOfTool = (tool: InkTool | null): DockMode => {
  if (tool?.type === 'erase') return 'erase';
  if (tool?.type !== 'draw') return 'edit';
  return tool.brush.color === MAGIC_INK_COLOR ? 'magic' : 'ink';
};

const useMagicInk = () => {
  const editor = useEditor();
  const [replacements, setReplacements] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [structures, setStructures] = React.useState<
    Readonly<Record<string, StructureTarget>>
  >({});
  const [status, setStatus] = React.useState<string | null>(null);
  const [running, setRunning] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const timers = React.useRef<number[]>([]);

  const clearTimers = () => {
    for (const id of timers.current.splice(0)) window.clearTimeout(id);
  };
  const later = (run: () => void, ms: number) => {
    timers.current.push(window.setTimeout(run, ms));
  };
  React.useEffect(() => clearTimers, []);

  React.useEffect(() => {
    inkSetTool(editor, TOOLS.magic);
    inkSetFingerDraws(editor, true);
    inkSetDigitizedMode(editor, 'hide');

    let raf = 0;
    // The strokes need laid-out text to anchor to, so wait up to 20 frames.
    const seed = (attempt: number) => {
      if (inkMarks(editor).length > 0) return;
      const ready = INITIAL_MAGIC_INK_SEEDS.every(({ target }) => {
        const box = inkMeasureAnchor(editor, target)?.box;
        return box && box.width >= 20 && box.height >= 12;
      });
      if (!ready) {
        if (attempt < 20) {
          raf = window.requestAnimationFrame(() => seed(attempt + 1));
        }
        return;
      }
      const now = Date.now();
      for (const [i, stroke] of INITIAL_MAGIC_INK_SEEDS.entries()) {
        inkAddAnchoredMark(editor, {
          ...stroke,
          at: now + i * 20,
          history: 'skip',
        });
      }
    };
    raf = window.requestAnimationFrame(() => seed(0));
    return () => window.cancelAnimationFrame(raf);
  }, [editor]);

  const actions = useEditorSelector(
    editor,
    (current) => classifyMagicMarks(current, { replacements, structures }),
    { equalityFn: sameActions }
  );
  const ready = actions.filter(isActionRunnable).length;

  React.useEffect(() => {
    const highlight = getPluginStore(editor, BaseMagicHighlightPlugin);
    highlight.set(
      'pending',
      actions.flatMap((action) =>
        action.kind === 'rewrite-word' ? action.fromWord : []
      )
    );
    if (actions.length > 0 && highlight.get('applied').length > 0) {
      clearTimers();
      highlight.set('applied', []);
    }
  }, [actions, editor]);

  const runMagic = () => {
    if (running || ready === 0) return;
    clearTimers();
    setRunning(true);
    later(() => {
      const highlight = getPluginStore(editor, BaseMagicHighlightPlugin);
      const { rewrittenWords, summary } = executeMagicActions(editor, actions);
      setStatus(summary);
      setRunning(false);
      setDone(true);
      highlight.set('applied', rewrittenWords);
      later(() => setStatus(null), 1600);
      later(() => highlight.set('applied', []), 2400);
    }, 240);
  };

  return {
    actions,
    done,
    onClear: (markIds: readonly string[]) =>
      editor.update((tx) => inkRemove(tx, markIds)),
    onReplace: (markIds: readonly string[], value: string) =>
      setReplacements((current) => ({
        ...current,
        ...Object.fromEntries(markIds.map((id) => [id, value])),
      })),
    onRun: runMagic,
    onStructure: (markIds: readonly string[], target: StructureTarget) =>
      setStructures((current) => ({
        ...current,
        ...Object.fromEntries(markIds.map((id) => [id, target])),
      })),
    ready,
    running,
    status: actions.length > 0 ? null : status,
  };
};

function MagicInkSurface({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const magic = useMagicInk();
  const mode = useViewStore(InkPlugin, (state) => modeOfTool(state.tool));

  return (
    <OverlayCtx.Provider value={magic}>
      <div
        className="flex h-full min-h-0 flex-col bg-[#FAF9F6] text-stone-900 dark:bg-zinc-950 dark:text-zinc-100"
        data-magic-mode={mode}
        data-slot="magic-ink-demo"
      >
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-3 sm:px-4">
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

        <div className="relative flex min-h-0 flex-1 flex-col justify-center overflow-hidden bg-[radial-gradient(circle,rgba(120,113,108,0.14)_1px,transparent_1px)] bg-size-[20px_20px] py-3 sm:py-6">
          {magic.running && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-30 animate-pulse bg-[radial-gradient(circle_at_50%_42%,rgba(124,58,237,0.22),rgba(139,92,246,0.08)_46%,transparent_74%)]"
              data-slot="magic-aura"
            />
          )}
          <div className="flex max-h-full min-h-0 w-full flex-col">
            <EditorFrame className="h-auto min-h-0 flex-initial bg-transparent">
              <EditorContainer className="flex-initial bg-transparent">
                <Editor
                  aria-label="Magic Ink document"
                  className={cn(
                    'mx-auto max-w-2xl px-5 pt-4 pb-8 text-[15px] leading-[1.68] outline-none sm:px-9 sm:pt-6 sm:pb-10 sm:text-[16px] sm:leading-[1.82] [&_.editor-paragraph]:mb-7 [&_.editor-paragraph:has(+[role="listitem"])]:mb-1.5 [&_h2]:mt-0.5 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:mt-1 sm:[&_h2]:mb-4 sm:[&_h2]:text-2xl [&_table]:my-0 [&_td_.editor-paragraph]:mb-0 [&_th_.editor-paragraph]:mb-0 [&_tr:first-child>*]:bg-stone-100/75 dark:[&_tr:first-child>*]:bg-zinc-800/70',
                    mode !== 'edit' && 'select-none'
                  )}
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
            <MagicInkDock
              done={magic.done}
              mode={mode}
              ready={magic.ready}
              running={magic.running}
              status={magic.status}
              onModeChange={(next) => inkSetTool(editor, TOOLS[next])}
              onRun={magic.onRun}
            />
          </div>
        </div>
      </div>
    </OverlayCtx.Provider>
  );
}

function MagicInkSession({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialMagicInkValue(),
    plugins: PLUGINS,
    userId: 'creator',
  });
  return (
    <EditorRoot editor={editor}>
      <MagicInkSurface onReset={onReset} />
    </EditorRoot>
  );
}

export default function MagicInkDemo() {
  const [session, setSession] = React.useState(0);
  return (
    <MagicInkSession key={session} onReset={() => setSession((n) => n + 1)} />
  );
}
