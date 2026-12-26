'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronUpIcon,
  FileTextIcon,
  GitBranchIcon,
  MicIcon,
  RotateCcwIcon,
} from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { scrollEditorIntoView, valueGet } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { useActiveAuthored } from 'platejs/authored/react';
import { BoardPlugin, useBoardActions } from 'platejs/labs/board/react';
import {
  type DocId,
  type WorkspaceBranch,
  createWorkspace,
  createWorkspaceBranch,
  parseDocId,
} from 'platejs/labs/workspace';
import {
  type Editor,
  type EditorElementProps,
  EditorRoot,
  createEditor,
  useEditor,
  useEditorSelector,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BoardElement, BoardKit } from '@/registry/components/editor/board';
import { CommentKit } from '@/registry/components/editor/comment';
import {
  Editor as PlateEditor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { createSuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { ToolbarGroup } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import { firstSuggestionGroupRange } from '@/registry/lib/suggestion-review';

import {
  type VoiceRecorderState,
  useVoiceRecorder,
} from './use-voice-recorder';
import {
  MergedVoiceBranchCard,
  VoiceBranchCard,
  VoiceMergeReceipt,
  VoiceNoteCard,
  VoiceRecorderDock,
} from './voice-suggestions-card';
import {
  BOARD_NOTE,
  type VoiceNoteRecord,
  type VoiceSampleTake,
  buildWordTimings,
  canApplyVoicePlan,
  generateSpeechWaveform,
  mergeVoiceBranch,
  planCrossDocVoiceEdits,
  proposeVoiceEdits,
  readVoiceTargets,
  stageVoiceBranch,
  targetKeyOf,
} from './voice-suggestions-engine';

// The board is part of the page here, so its toolbar waits for hover or focus
// and leaves the small-screen board to the shapes. A proposed note already has
// a dashed outline, and the change bar beside it would cross its neighbor.
const BOARD_CLASS =
  '[&_[data-editor-node=element]]:after:content-none! max-sm:[&>[data-board-toolbar]]:hidden sm:[&>[data-board-toolbar]]:transition-opacity sm:[&>[data-board-toolbar]]:duration-150 sm:[&:not(:hover,:focus-within)>[data-board-toolbar]]:opacity-0';
const BOARD_FRAME = {
  height: BOARD_NOTE.height + 2 * BOARD_NOTE.inset,
  width: 3 * BOARD_NOTE.width + 2 * BOARD_NOTE.gap + 2 * BOARD_NOTE.inset,
  x: 62,
  y: 36,
};

/** Zoom out when the page is narrower than the frame. */
function FitNarrowBoard() {
  const { fit } = useBoardActions();
  const ref = React.useRef<HTMLSpanElement>(null);

  React.useEffect(() => {
    const board = ref.current?.closest<HTMLElement>('[data-board]');
    if (!board) return undefined;
    const observer = new ResizeObserver(() => {
      if (board.clientWidth < BOARD_FRAME.width + BOARD_FRAME.x) fit();
    });
    observer.observe(board);
    return () => observer.disconnect();
  }, [fit]);

  return <span hidden ref={ref} />;
}

function VaultBoardElement(props: EditorElementProps<typeof BoardPlugin>) {
  return (
    <BoardElement
      {...props}
      className={BOARD_CLASS}
      extraToolbar={<FitNarrowBoard />}
      height="min(216px, 46vw)"
    />
  );
}

const createVaultEditor = (initialValue?: EditorDocumentValue) =>
  createEditor({
    initialValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...BoardKit,
      BoardPlugin,
      nodeView({
        component: VaultBoardElement,
        hydrate: 'eager',
        type: BoardPlugin.key,
      }),
      AuthoredPlugin.configure({ authorId: 'alice' }),
      // `SuggestionReviewBar` owns every decision: hovering a change offers
      // none, and comments skip the discussion popover that repeats them.
      ...createSuggestionKit({ hoverActions: false }),
      ...CommentKit,
    ],
    userId: 'alice',
  });

const LAUNCH_SPEC = parseDocId('launch-spec') as DocId;
const Q4_PRICING = parseDocId('q4-pricing') as DocId;
const VAULT_FILES = [
  {
    hint: 'Bold guided onboarding',
    id: LAUNCH_SPEC,
    name: 'launch-spec.md',
  },
  { hint: 'Bold audit logs', id: Q4_PRICING, name: 'q4-pricing.md' },
] as const;

const h2 = (id: string, text: string) => ({
  children: [{ text }],
  id,
  level: 2,
  type: 'heading',
});
const p = (id: string, text: string) => ({
  children: [{ text }],
  id,
  type: 'paragraph',
});
const sticky = (
  shapeId: string,
  text: string,
  fill: string,
  column: number,
  zIndex: string
) => ({
  children: [{ children: [{ text }], type: 'paragraph' }],
  fill,
  place: {
    frame: 'frame-launch',
    frameOrigin: { x: BOARD_FRAME.x, y: BOARD_FRAME.y },
    x: BOARD_NOTE.inset + column * (BOARD_NOTE.width + BOARD_NOTE.gap),
    y: BOARD_NOTE.inset,
  },
  shapeId,
  size: { height: BOARD_NOTE.height, width: BOARD_NOTE.width },
  type: 'boardNote',
  zIndex,
});
const DOCS: Record<DocId, EditorDocumentValue> = {
  [LAUNCH_SPEC]: {
    children: [
      h2('voice-h1', 'Q2 Launch Brief'),
      p(
        'voice-p1',
        'We plan to ship the onboarding flow next month with a completely manual setup wizard for every new team.'
      ),
      p(
        'launch-sla',
        'Every Business team gets guided onboarding within 48 hours, backed by a 99.9% uptime SLA and a named success manager.'
      ),
      {
        childRoots: { shapes: 'board:voice-launch' },
        children: [{ text: '' }],
        id: 'voice-board',
        type: 'board',
      },
      p(
        'voice-p2',
        'Pricing moves to the Q4 model in q4-pricing.md, with annual billing surfaced on the first screen for Pro and Business teams.'
      ),
    ],
    roots: {
      'board:voice-launch': [
        {
          children: [{ text: '' }],
          name: 'Launch Board',
          place: {
            origin: { x: BOARD_FRAME.x, y: BOARD_FRAME.y },
            x: BOARD_FRAME.x,
            y: BOARD_FRAME.y,
          },
          shapeId: 'frame-launch',
          size: { height: BOARD_FRAME.height, width: BOARD_FRAME.width },
          type: 'boardFrame',
          zIndex: 'a0',
        },
        sticky('note-onboarding', 'Manual setup wizard', 'yellow', 0, 'a1'),
        sticky('note-pricing', 'Show annual pricing', 'blue', 1, 'a2'),
      ],
    },
  },
  [Q4_PRICING]: {
    children: [
      h2('pricing-h1', 'Q4 Pricing Model'),
      p(
        'pricing-tiers',
        'Pro is $12 per editor per month and Business is $24 per editor per month, with unlimited documents on both tiers.'
      ),
      p(
        'pricing-annual',
        'Annual billing applies a 20% annual discount to both tiers, and teams can switch plans at renewal without losing history.'
      ),
      p(
        'pricing-seats',
        'Business adds SSO, audit logs, and priority support. Seat changes prorate to the day.'
      ),
    ],
  },
};

const PRELOADED_TAKE = {
  durationMs: 3800,
  targetKey: 'block:voice-p1',
  transcript: 'Cut completely manual and change next month to this Friday.',
} as const;

const CROSS_DOC_TAKE: VoiceSampleTake = {
  durationMs: 4600,
  id: 'cross-doc-sla-discount',
  label: 'Cross-doc: SLA & discount',
  target: null,
  transcript:
    'Tighten the SLA in launch-spec to 99.95% and flag the 20% annual discount in q4-pricing.',
};

const BOARD_TAKE: VoiceSampleTake = {
  durationMs: 3400,
  id: 'board-clip-note',
  label: 'Pin note to frame',
  target: { docId: LAUNCH_SPEC, key: 'frame:voice-board:frame-launch' },
  transcript: 'Add a green note saying Record 30s iPhone clip.',
};

/** In the order a take without speech falls back to them. */
const SAMPLE_TAKES = [CROSS_DOC_TAKE, BOARD_TAKE];

const fileName = (docId: DocId) =>
  VAULT_FILES.find((file) => file.id === docId)?.name ?? docId;

/** The launch brief with a finished take, so review can start on load. */
const createPreloadedBrief = () => {
  const { durationMs, targetKey, transcript } = PRELOADED_TAKE;
  const editor = createVaultEditor(DOCS[LAUNCH_SPEC]);
  const words = buildWordTimings(transcript, durationMs);
  const notes = readVoiceTargets(editor)
    .filter((target) => targetKeyOf(target) === targetKey)
    .map((target): VoiceNoteRecord => ({
      badge: 'Sample',
      docId: LAUNCH_SPEC,
      durationMs,
      id: 'voice-0',
      suggestions: proposeVoiceEdits(
        editor,
        target,
        transcript,
        words,
        'voice-0'
      ),
      target,
      waveform: generateSpeechWaveform(transcript),
      words,
    }));
  return { notes, value: valueGet(editor) };
};

const createVault = () => {
  const { notes, value } = createPreloadedBrief();
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) => createVaultEditor(initialValue),
  });
  workspace.create({ id: LAUNCH_SPEC, initialValue: value });
  workspace.create({ id: Q4_PRICING, initialValue: DOCS[Q4_PRICING] });
  return { notes, workspace };
};

type BranchSession = Readonly<{
  badge: string | null;
  branch: WorkspaceBranch;
  docs: ReadonlyArray<
    ReturnType<typeof stageVoiceBranch>[number] & Readonly<{ review: Editor }>
  >;
  id: number;
  transcript: string;
}>;

type MergedBranchNote = Readonly<{
  badge: string | null;
  docs: ReadonlyArray<
    Readonly<{ docId: DocId; labels: readonly string[]; name: string }>
  >;
  durationMs: number;
  id: string;
  transcript: string;
  waveform: readonly number[];
  words: ReturnType<typeof buildWordTimings>;
}>;

type Reveal = Readonly<{ changeId: string }>;

const stagedReveal = (
  docs: BranchSession['docs'],
  docId: DocId
): Reveal | null => {
  const changeId = docs.find((doc) => doc.docId === docId)?.changeIds[0];
  return changeId ? { changeId } : null;
};

const useVault = () => {
  const [{ notes: initialNotes, workspace }] = React.useState(createVault);
  const [activeId, setActiveId] = React.useState<DocId>(LAUNCH_SPEC);
  const [notes, setNotes] = React.useState(initialNotes);
  const [mergedBranches, setMergedBranches] = React.useState<
    readonly MergedBranchNote[]
  >([]);
  const [session, setSession] = React.useState<BranchSession | null>(null);
  const [receipt, setReceipt] = React.useState<Readonly<{
    detail: string;
    ok: boolean;
    title: string;
  }> | null>(null);
  const [reveal, setReveal] = React.useState<Reveal | null>(null);
  const seq = React.useRef({ branch: 0, note: 0 });

  const closeBranch = () => {
    session?.branch.destroy();
    setSession(null);
    setReveal(null);
  };

  return {
    activeId,
    /** Whether a sample still has something to change. */
    canPlay: ({ target, transcript }: VoiceSampleTake) => {
      if (target) {
        const editor = workspace.doc(target.docId).editor();
        return (
          editor !== null &&
          readVoiceTargets(editor).some((t) => targetKeyOf(t) === target.key)
        );
      }
      const plans = planCrossDocVoiceEdits(transcript, VAULT_FILES);
      return (
        plans.filter((plan) => {
          const editor = workspace.doc(plan.docId).editor();
          return editor !== null && canApplyVoicePlan(editor, plan);
        }).length > 1
      );
    },
    destroy: () => {
      session?.branch.destroy();
      workspace.destroy();
    },
    discard: closeBranch,
    editorOf: (docId: DocId) => workspace.doc(docId).editor(),
    live: workspace.doc(activeId).editor(),
    merge: () => {
      if (!session) return;
      const result = mergeVoiceBranch(session.branch, session.docs);
      if (result.status !== 'merged') {
        setReceipt({
          detail:
            result.status === 'blocked'
              ? result.message
              : 'The branch has no changes.',
          ok: false,
          title: 'Not merged',
        });
        return;
      }
      const edits = session.docs.flatMap((doc) => doc.changeIds).length;
      const { durationMs } = CROSS_DOC_TAKE;
      setMergedBranches((current) => [
        {
          badge: session.badge,
          docs: session.docs.map(({ docId, labels }) => ({
            docId,
            labels,
            name: fileName(docId),
          })),
          durationMs,
          id: `branch-${session.id}`,
          transcript: session.transcript,
          waveform: generateSpeechWaveform(session.transcript),
          words: buildWordTimings(session.transcript, durationMs),
        },
        ...current,
      ]);
      setReceipt({
        detail: result.modified.map(fileName).join(' and '),
        ok: true,
        title: `Merged ${edits} ${edits === 1 ? 'edit' : 'edits'}`,
      });
      closeBranch();
    },
    mergedBranches,
    nextNoteId: () => {
      seq.current.note += 1;
      return `voice-${seq.current.note}`;
    },
    notes,
    onAddNote: (note: VoiceNoteRecord) => {
      setNotes((current) => [note, ...current]);
      const changeId = note.suggestions[0]?.changeIds[0];
      if (changeId) setReveal({ changeId });
    },
    receipt,
    reveal,
    selectDoc: (docId: DocId) => {
      setActiveId(docId);
      setReveal(session ? stagedReveal(session.docs, docId) : null);
    },
    session,
    setReceipt,
    setReveal,
    stage: (transcript: string, badge: string | null) => {
      const plans = planCrossDocVoiceEdits(transcript, VAULT_FILES);
      if (session || plans.length < 2) return false;
      const branch = createWorkspaceBranch(workspace);
      const staged = stageVoiceBranch(branch, plans);
      if (staged.length < 2) {
        branch.destroy();
        return false;
      }
      const docs = staged.map((doc) => ({
        ...doc,
        review: createVaultEditor(valueGet(branch.doc(doc.docId))),
      }));
      seq.current.branch += 1;
      setSession({ badge, branch, docs, id: seq.current.branch, transcript });
      setReveal(stagedReveal(docs, activeId));
      return true;
    },
  };
};

function VaultDocument({
  children,
  reveal,
}: Readonly<{ children: React.ReactNode; reveal: Reveal | null }>) {
  const editor = useEditor();
  const { setActiveId } = useActiveAuthored();

  React.useEffect(() => {
    if (!reveal) return undefined;
    setActiveId(reveal.changeId);
    const range = firstSuggestionGroupRange(editor, reveal.changeId);
    return range
      ? scrollEditorIntoView(editor, range, {
          block: 'nearest',
          scrollMargin: 72,
          scrollMode: 'if-needed',
        })
      : undefined;
  }, [editor, reveal, setActiveId]);

  return (
    <>
      {children}
      <EditorFrame className="min-h-0 min-w-0 flex-1">
        <EditorContainer className="bg-background">
          <PlateEditor
            aria-label="Voice vault document"
            className="mx-auto max-w-2xl px-5 pt-4 pb-24 text-[17px] leading-[1.65] sm:px-10 sm:pt-8 sm:leading-[1.8] [&_[data-board-note-paper]_*]:text-base [&_h2]:mb-2 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-3"
            variant="none"
          />
        </EditorContainer>
      </EditorFrame>
    </>
  );
}

function VoiceVaultBody({
  onRailOpenChange: setRailOpen,
  onReset,
  railOpen,
  recorder,
  vault,
}: Readonly<{
  onRailOpenChange: (open: boolean) => void;
  onReset: () => void;
  railOpen: boolean;
  recorder: VoiceRecorderState;
  vault: ReturnType<typeof useVault>;
}>) {
  const { activeId, receipt, reveal, session } = vault;
  const playable = useEditorSelector(() => SAMPLE_TAKES.map(vault.canPlay), {
    dependsOn: 'document',
    equalityFn: (left, right) => left.join(',') === right.join(','),
  });
  const recording = recorder.phase.kind === 'recording';
  const review = session?.docs.find((doc) => doc.docId === activeId)?.review;
  const docNotes = vault.notes.filter((note) => note.docId === activeId);
  const docMerged = vault.mergedBranches.filter((branch) =>
    branch.docs.some((doc) => doc.docId === activeId)
  );
  const noteCount = docNotes.length + docMerged.length + (session ? 1 : 0);
  const railSummary = session
    ? {
        detail: railOpen ? `${session.docs.length} files` : 'Review and merge',
        icon: (
          <GitBranchIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        ),
        title: 'Voice branch',
      }
    : !railOpen && receipt?.ok
      ? {
          detail: receipt.detail,
          icon: (
            <CheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          ),
          title: receipt.title,
        }
      : {
          detail: 'Synced transcripts',
          icon: <MicIcon className="size-3.5 shrink-0 text-red-500" />,
          title: `Voice Notes (${noteCount})`,
        };
  const revealFromRail = (changeId: string) => {
    vault.setReveal({ changeId });
    setRailOpen(false);
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-slot="voice-suggestions-workspace"
    >
      <div
        className="flex h-11 shrink-0 items-center gap-1 border-b bg-background px-1.5 sm:px-2"
        data-slot="voice-vault-bar"
      >
        <div
          aria-label="Vault files"
          className="flex min-w-0 items-center gap-0.5"
          role="tablist"
        >
          {VAULT_FILES.map((tab) => {
            const staged = session?.docs.find((doc) => doc.docId === tab.id);
            return (
              <button
                aria-selected={tab.id === activeId}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none aria-selected:bg-muted aria-selected:text-foreground sm:px-2.5"
                data-state={staged ? 'staged' : undefined}
                data-voice-file={tab.id}
                disabled={recording}
                key={tab.id}
                onClick={() => vault.selectDoc(tab.id)}
                role="tab"
                type="button"
              >
                <FileTextIcon className="size-3.5 shrink-0 max-sm:hidden" />
                {tab.name}
                {staged && (
                  <span className="rounded-full bg-amber-500/15 px-1.5 text-amber-800 tabular-nums dark:text-amber-300">
                    {staged.changeIds.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="ms-auto flex shrink-0 items-center">
          {!session && (
            <FixedToolbar
              aria-label="Vault toolbar"
              className="w-auto gap-0.5 rounded-none border-b-0 bg-transparent p-0"
            >
              <ToolbarGroup>
                <UndoToolbarButton aria-label="Undo" />
                <RedoToolbarButton aria-label="Redo" />
              </ToolbarGroup>
              <ModeToolbarButton />
            </FixedToolbar>
          )}
          <Button
            aria-label="Reset"
            className="extend-touch-target"
            data-slot="voice-reset"
            onClick={onReset}
            size="icon-sm"
            title="Reset"
            type="button"
            variant="ghost"
          >
            <RotateCcwIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      <VoiceRecorderDock
        branchOpen={session !== null}
        hint={
          VAULT_FILES.find((file) => file.id === activeId)?.hint ??
          VAULT_FILES[0].hint
        }
        recorder={recorder}
        samples={SAMPLE_TAKES.map((take, i) => ({
          enabled: playable[i] ?? false,
          take,
        }))}
      />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {review && session ? (
            <EditorRoot
              authored={{ intent: 'propose' }}
              editor={review}
              key={`${session.id}:${activeId}`}
              readOnly
            >
              <VaultDocument reveal={reveal}>
                <div
                  className="flex min-h-10 shrink-0 items-center gap-2 border-b bg-amber-500/8 px-3 text-xs pointer-coarse:min-h-[53px]"
                  data-slot="voice-branch-preview-bar"
                >
                  <GitBranchIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span className="font-medium">Branch preview</span>
                  <span className="text-muted-foreground">
                    · {session.docs.length} files
                  </span>
                  <span className="ms-auto truncate text-muted-foreground max-sm:hidden">
                    Read-only until you merge or discard
                  </span>
                </div>
              </VaultDocument>
            </EditorRoot>
          ) : (
            <VaultDocument reveal={reveal}>
              <SuggestionReviewBar showWhenProposing />
            </VaultDocument>
          )}
        </div>

        <aside
          aria-label="Voice notes and synced transcripts"
          className="relative z-20 flex shrink-0 flex-col border-t bg-background lg:w-72 lg:border-s lg:border-t-0 lg:bg-muted/20"
          data-slot="voice-notes-rail"
        >
          <button
            aria-controls="voice-notes-panel"
            aria-expanded={railOpen}
            className="flex h-11 items-center gap-1.5 px-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset lg:hidden"
            data-slot="voice-notes-toggle"
            onClick={() => setRailOpen(!railOpen)}
            type="button"
          >
            {railSummary.icon}
            <span className="shrink-0 font-medium text-foreground">
              {railSummary.title}
            </span>
            <span aria-hidden className="shrink-0 text-muted-foreground">
              ·
            </span>
            <span className="min-w-0 truncate text-muted-foreground">
              {railSummary.detail}
            </span>
            <ChevronUpIcon
              className={cn(
                'ms-auto size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none',
                railOpen && 'rotate-180'
              )}
            />
          </button>
          <div className="hidden h-10 shrink-0 items-center justify-between border-b px-3 text-xs lg:flex">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              <MicIcon className="size-3.5 text-red-500" />
              Voice Notes ({noteCount})
            </span>
            <span className="text-muted-foreground">Synced transcripts</span>
          </div>

          <div
            className={cn(
              'space-y-2.5 overflow-y-auto overscroll-contain p-3 lg:min-h-0 lg:flex-1',
              'max-lg:absolute max-lg:inset-x-0 max-lg:bottom-full max-lg:rounded-t-xl max-lg:border max-lg:bg-background max-lg:shadow-[0_-8px_24px_rgba(0,0,0,0.12)]',
              session
                ? 'max-lg:max-h-[46svh] max-lg:p-2.5'
                : 'max-lg:max-h-[60svh]',
              railOpen
                ? 'max-lg:animate-in max-lg:duration-200 max-lg:fade-in-0 max-lg:slide-in-from-bottom-4 motion-reduce:animate-none'
                : 'max-lg:hidden'
            )}
            id="voice-notes-panel"
          >
            {session && (
              <VoiceBranchCard
                activeId={activeId}
                badge={session.badge}
                docs={session.docs.map(({ docId, labels }) => ({
                  docId,
                  labels,
                  name: fileName(docId),
                }))}
                onDiscard={() => {
                  vault.discard();
                  setRailOpen(false);
                }}
                onMerge={() => {
                  vault.merge();
                  setRailOpen(false);
                }}
                onSelectDoc={(docId) => {
                  vault.selectDoc(docId);
                }}
                transcript={session.transcript}
              />
            )}
            {receipt && !receipt.ok && (
              <VoiceMergeReceipt
                detail={receipt.detail}
                ok={receipt.ok}
                onDismiss={() => vault.setReceipt(null)}
                title={receipt.title}
              />
            )}
            <div className={cn('space-y-2.5', session && 'max-lg:hidden')}>
              {docMerged.map((branch) => (
                <MergedVoiceBranchCard
                  activeId={activeId}
                  badge={branch.badge}
                  docs={branch.docs}
                  durationMs={branch.durationMs}
                  key={branch.id}
                  onSelectDoc={(docId) => {
                    vault.selectDoc(docId);
                    setRailOpen(false);
                  }}
                  waveform={branch.waveform}
                  words={branch.words}
                />
              ))}
              {docNotes.map((note) => (
                <VoiceNoteCard
                  highlightCurrent={!session}
                  key={note.id}
                  note={note}
                  onReveal={revealFromRail}
                />
              ))}
            </div>
            {noteCount === 0 && !receipt && (
              <p
                className="px-1 text-xs text-muted-foreground"
                data-slot="voice-notes-empty"
              >
                No voice notes on {fileName(activeId)} yet.
              </p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

function VoiceVault({ onReset }: Readonly<{ onReset: () => void }>) {
  const vault = useVault();
  const [railOpen, setRailOpen] = React.useState(false);
  // `EditorRoot` remounts its children when the document changes, and a take
  // can switch documents, so the recorder lives above it.
  const recorder = useVoiceRecorder({
    docId: vault.activeId,
    editorOf: vault.editorOf,
    nextNoteId: vault.nextNoteId,
    onAddNote: vault.onAddNote,
    onSelectDoc: vault.selectDoc,
    onStage: (transcript, badge) => {
      const staged = vault.stage(transcript, badge);
      if (staged) setRailOpen(true);
      return staged;
    },
    onStart: () => {
      vault.setReceipt(null);
      setRailOpen(false);
    },
    pickSample: () => SAMPLE_TAKES.find(vault.canPlay) ?? null,
  });
  if (!vault.live) return null;

  return (
    <EditorRoot authored={{ intent: 'propose' }} editor={vault.live}>
      <VoiceVaultBody
        onRailOpenChange={setRailOpen}
        onReset={() => {
          vault.destroy();
          onReset();
        }}
        railOpen={railOpen}
        recorder={recorder}
        vault={vault}
      />
    </EditorRoot>
  );
}

export function VoiceVaultWorkspace() {
  const [epoch, setEpoch] = React.useState(0);

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="voice-suggestions-demo"
    >
      <UserDirectoryProvider
        initialUsers={{ alice: { id: 'alice', name: 'Alice' } }}
      >
        <VoiceVault key={epoch} onReset={() => setEpoch((n) => n + 1)} />
      </UserDirectoryProvider>
    </div>
  );
}
