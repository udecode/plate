'use client';

import { cn } from 'cn';
import {
  ArrowDownToLineIcon,
  CheckIcon,
  FileTextIcon,
  LayoutDashboardIcon,
  RotateCcwIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { undo } from 'platejs';
import type { LiveBlockPatch } from 'platejs/labs/explainer';
import {
  EditorRoot,
  useCreateEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LiveBlockSurface } from '@/registry/components/editor/live-block';
import { liveBlockDocStateSet } from '@/registry/components/editor/live-block-schema';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import * as fold from './doc-canvas-morph-fold';
import * as model from './doc-canvas-morph-model';
import { MORPH_PLUGINS, MorphContext, Pill } from './doc-canvas-morph-nodes';
import * as wire from './doc-canvas-morph-wire';

const DEMO_USERS = {
  [fold.MORPH_AGENT_ID]: { id: fold.MORPH_AGENT_ID, name: 'Board + Quote' },
  you: { id: 'you', name: 'You' },
};

function DocCanvasMorphSession({ onStartOver }: { onStartOver: () => void }) {
  const [initialValue] = React.useState(model.createSeededDocCanvasMorphValue);
  const editor = useCreateEditor({
    initialValue,
    plugins: MORPH_PLUGINS,
    userId: 'you',
  });
  const { canUndo } = useEditorHistory({ editor });
  const [mode, setMode] = React.useState<'board' | 'doc'>('doc');
  const [baseline, setBaseline] = React.useState(() =>
    model.captureBaseline(editor)
  );
  const [replay, setReplay] = React.useState(wire.EMPTY_AG_UI_REPLAY);
  const [quoteOpen, setQuoteOpen] = React.useState(false);
  const { quote } = replay.state;

  const patchQuote = (delta: readonly LiveBlockPatch[]) =>
    setReplay((current) =>
      wire.reduceAgUiEvent(current, { delta, type: 'STATE_DELTA' })
    );

  React.useEffect(() => {
    let prevPending = fold.countTrackedDiffs(editor);
    let prevQuote = model.readDocQuote(editor);
    return editor.subscribe(() => {
      const pending = fold.countTrackedDiffs(editor);
      if (prevPending > 0 && pending === 0) {
        setBaseline(model.baselineFromDoc(editor));
      }
      prevPending = pending;
      const docQuote = model.readDocQuote(editor);
      const delta = wire.quoteDeltaBetween(prevQuote, docQuote);
      if (delta.length > 0) patchQuote(delta);
      prevQuote = docQuote;
    });
  }, [editor]);

  const snap = useEditorSelector(
    editor,
    (current) => fold.readMorphSnapshot(current, baseline, quote),
    {
      dependsOn: [
        'document',
        'authored',
        { id: model.MORPH_LIVE_BLOCK_ID, recordSet: liveBlockDocStateSet.name },
      ],
      equalityFn: fold.isSameData,
    }
  );
  const morph = React.useMemo(() => ({ mode, snap }), [mode, snap]);
  const { docHasLiveBlock, pendingCount, summary } = snap;
  const foldCount =
    summary.totalCount + (replay.spec && !docHasLiveBlock ? 1 : 0);
  const quoteInDoc = mode === 'doc' && docHasLiveBlock;
  const quoteSpec = quoteOpen && !quoteInDoc ? replay.spec : null;

  const toggleQuote = () => {
    setQuoteOpen(!quoteSpec);
    // Closing an untouched quote withdraws it; a tuned one stays ready to fold.
    if (quoteSpec && summary.quoteChanged) return;
    const idle = { ...wire.EMPTY_AG_UI_REPLAY, state: replay.state };
    const stream = wire.createLaunchReadinessAgUiStream(replay.state);
    setReplay(quoteSpec ? idle : wire.replayAgUiStream(stream, idle));
  };
  const showBoard = () => {
    if (pendingCount === 0 && summary.boardCount === 0) {
      setBaseline(model.projectDocToBoard(editor));
    }
    setMode('board');
  };
  const foldToDoc = () => {
    fold.foldSpatialEditsIntoDoc(editor, summary, replay.spec);
    setBaseline(model.captureBaseline(editor));
    setMode('doc');
    requestAnimationFrame(() =>
      document
        .querySelector('[data-editor-authored-kind]')
        ?.scrollIntoView({ behavior: 'instant', block: 'end' })
    );
  };

  return (
    <MorphContext.Provider value={morph}>
      <EditorRoot editor={editor}>
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:px-4">
          {mode === 'board' ? (
            <button
              aria-label="Return to Doc"
              className="extend-touch-target inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
              type="button"
              onClick={() => setMode('doc')}
            >
              <FileTextIcon className="size-4 shrink-0" />
              <span className="hidden truncate sm:inline">
                Checkout v2 Launch Spec
              </span>
            </button>
          ) : (
            <div aria-hidden="true" className="hidden sm:block" />
          )}
          {mode === 'doc' ? (
            <Pill
              className="min-w-36"
              icon={LayoutDashboardIcon}
              variant={pendingCount > 0 ? 'outline' : 'default'}
              onClick={showBoard}
            >
              Morph to Board
            </Pill>
          ) : (
            <Pill
              className={cn(
                'min-w-36',
                foldCount > 0 &&
                  'bg-emerald-600 text-white hover:bg-emerald-600/90'
              )}
              icon={foldCount > 0 ? ArrowDownToLineIcon : FileTextIcon}
              variant={foldCount > 0 ? 'default' : 'outline'}
              onClick={foldToDoc}
            >
              {foldCount > 0 ? 'Fold to Doc' : 'Back to Doc'}
              {foldCount > 0 && (
                <span className="rounded-full bg-amber-400/95 px-1.5 font-semibold text-amber-950 tabular-nums">
                  {foldCount}
                </span>
              )}
            </Pill>
          )}
          <div className="flex shrink-0 items-center justify-end gap-1">
            <Pill
              aria-pressed={quoteSpec !== null}
              className={cn(quoteSpec && 'bg-accent')}
              disabled={quoteInDoc}
              icon={PlateAiIcon}
              variant="outline"
              onClick={toggleQuote}
            >
              Live quote
            </Pill>
            <Pill
              aria-label="Start over"
              className="text-muted-foreground"
              icon={RotateCcwIcon}
              variant="ghost"
              onClick={onStartOver}
            />
          </div>
        </header>
        {mode === 'doc' && pendingCount === 0 && (
          <div
            className="shrink-0 border-b bg-muted/25 px-3 py-1.5 text-center text-xs text-muted-foreground"
            data-slot="morph-cue"
          >
            Click{' '}
            <span className="font-medium text-foreground">Morph to Board</span>{' '}
            → drag a card →{' '}
            <span className="font-medium text-foreground">Fold to Doc</span> to
            review tracked diffs.
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <EditorFrame className="flex min-h-0 flex-1 flex-col">
            <EditorContainer
              className={cn(
                'min-h-0 flex-1 bg-background',
                mode === 'doc' ? 'overflow-y-auto' : 'overflow-hidden'
              )}
            >
              <Editor
                aria-label="Checkout v2 Launch Spec"
                className={
                  mode === 'doc'
                    ? 'mx-auto max-w-3xl px-5 pt-7 pb-8 text-base sm:px-10 [&_[data-editor-node=element][data-editor-authored-kind~=delete]_[data-editor-node=text][data-editor-authored-kind~=delete]]:me-0 [&_[data-editor-node=text][data-editor-authored-kind~=delete]:has(+[data-editor-node=text][data-editor-authored-kind~=delete])]:me-0 [&_[data-slot=live-block][data-state=pending]]:opacity-100 [&_h1]:mt-0 [&_h1]:text-2xl [&_h1]:tracking-tight sm:[&_h1]:text-3xl [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:tracking-tight'
                    : 'h-full p-2 sm:p-3 [&_[data-editor-node=element]:not([data-morph-board],[data-morph-board]_*)]:hidden'
                }
                variant="none"
              />
            </EditorContainer>
            {mode === 'doc' && pendingCount > 0 && (
              <div
                className="flex shrink-0 flex-wrap items-center justify-center gap-1.5 border-t bg-background/95 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
                data-slot="morph-review-bar"
              >
                <span className="me-1 text-xs font-medium">Tracked diffs</span>
                <Pill
                  icon={CheckIcon}
                  onClick={() => fold.decideTrackedDiffs(editor, 'accept')}
                >
                  Accept all
                </Pill>
                <Pill
                  icon={XIcon}
                  variant="outline"
                  onClick={() => fold.decideTrackedDiffs(editor, 'reject')}
                >
                  Reject all
                </Pill>
                <Pill
                  aria-label="Undo"
                  disabled={!canUndo}
                  icon={Undo2Icon}
                  variant="ghost"
                  onClick={() => undo(editor)}
                />
              </div>
            )}
          </EditorFrame>
          {quoteSpec && (
            <aside
              aria-label="Live quote"
              className="flex max-h-1/2 shrink-0 flex-col border-t bg-background md:max-h-none md:w-76 md:border-t-0 md:border-l"
              data-slot="morph-surface-panel"
            >
              <div className="flex h-10 shrink-0 items-center gap-2 px-3 text-sm font-semibold md:border-b">
                <span className="truncate">{quoteSpec.title}</span>
                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  Live
                </span>
                <Pill
                  aria-label="Hide quote"
                  className="ms-auto text-muted-foreground"
                  icon={XIcon}
                  variant="ghost"
                  onClick={toggleQuote}
                />
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pt-3">
                <LiveBlockSurface
                  spec={quoteSpec}
                  state={replay.state}
                  onPatches={patchQuote}
                />
              </div>
            </aside>
          )}
        </div>
      </EditorRoot>
    </MorphContext.Provider>
  );
}

/** Doc-to-board morph over one Plate document, with an AG-UI streamed A2UI quote surface. */
export function DocCanvasMorphWorkbench() {
  const [session, setSession] = React.useState(0);
  return (
    <div
      // The agent author hashes to suggestion slot 4, retinted here so its
      // insertions read green and the bar beside a removed block reads red.
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background [--editor-suggestion-4:var(--editor-suggestion-1)] [&_[data-editor-authored-kind~=delete]]:[--editor-suggestion-4:var(--color-rose-700)] dark:[&_[data-editor-authored-kind~=delete]]:[--editor-suggestion-4:var(--color-rose-300)]"
      data-slot="doc-canvas-morph"
    >
      <UserDirectoryProvider initialUsers={DEMO_USERS}>
        <DocCanvasMorphSession
          key={session}
          onStartOver={() => setSession((current) => current + 1)}
        />
      </UserDirectoryProvider>
    </div>
  );
}
