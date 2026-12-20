'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  FileTextIcon,
  GitBranchIcon,
  MicIcon,
  RotateCcwIcon,
  XIcon,
} from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import {
  type Editor,
  EditorRoot,
  createEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import {
  type DocId,
  type WorkspaceBranch,
  createWorkspace,
  createWorkspaceBranch,
  parseDocId,
} from 'platejs/workspace';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BoardKit } from '@/registry/components/editor/board';
import { DiscussionKit } from '@/registry/components/editor/discussion';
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
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { useVoiceRecorder } from './use-voice-recorder';
import { VoiceNoteCard, VoiceRecorderDock } from './voice-suggestions-card';
import {
  type VoiceDemoTake,
  type VoiceNoteRecord,
  type VoiceSuggestionStatus,
  mergeVoiceBranch,
  planCrossDocVoiceEdits,
  readVoiceTargets,
  stageVoiceBranch,
  targetKeyOf,
} from './voice-suggestions-engine';

const createVaultEditor = (initialValue?: EditorDocumentValue) =>
  createEditor({
    initialValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...BoardKit,
      ...SuggestionKit,
      ...DiscussionKit,
    ],
    userId: 'alice',
  });

const LAUNCH_SPEC = parseDocId('launch-spec') as DocId;
const Q4_PRICING = parseDocId('q4-pricing') as DocId;
const VAULT_FILES = [
  { id: LAUNCH_SPEC, name: 'launch-spec.md' },
  { id: Q4_PRICING, name: 'q4-pricing.md' },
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
  x: number,
  zIndex: string
) => ({
  children: [{ children: [{ text }], type: 'paragraph' }],
  fill,
  place: { frame: 'frame-launch', frameOrigin: { x: 16, y: 20 }, x, y: 32 },
  shapeId,
  size: { height: 76, width: 162 },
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
        height: 196,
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
          place: { origin: { x: 16, y: 20 }, x: 16, y: 20 },
          shapeId: 'frame-launch',
          size: { height: 132, width: 548 },
          type: 'boardFrame',
          zIndex: 'a0',
        },
        sticky('note-onboarding', 'Manual setup wizard', 'yellow', 16, 'a1'),
        sticky('note-pricing', 'Hide annual pricing', 'blue', 192, 'a2'),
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

const DEMO_TAKES: readonly VoiceDemoTake[] = [
  {
    durationMs: 3800,
    id: 'ship-friday',
    label: 'Cut & ship Friday',
    targetKey: 'block:voice-p1',
    transcript: 'Cut completely manual and change next month to this Friday.',
  },
  {
    durationMs: 3400,
    id: 'board-clip-note',
    label: 'Pin note to frame',
    targetKey: 'frame:voice-board:frame-launch',
    transcript: 'Add a green note saying Record 30s iPhone clip.',
  },
];

const CROSS_DOC_TAKE = {
  durationMs: 4600,
  id: 'cross-doc-sla-discount',
  label: 'Cross-doc: SLA & discount',
  transcript:
    'Tighten the SLA in launch-spec to 99.95% and flag the 20% annual discount in q4-pricing.',
} as const;

const createVault = () => {
  const ws = createWorkspace({
    createEditor: ({ initialValue }) => createVaultEditor(initialValue),
  });
  for (const f of VAULT_FILES) {
    ws.create({ id: f.id, initialValue: DOCS[f.id] });
  }
  return ws;
};

type BranchSession = Readonly<{
  branch: WorkspaceBranch;
  docs: ReadonlyArray<
    ReturnType<typeof stageVoiceBranch>[number] & Readonly<{ review: Editor }>
  >;
  id: number;
  transcript: string;
}>;

const EDITOR_SURFACE = (
  <>
    <SuggestionReviewBar />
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

const useVault = () => {
  const [workspace, setWorkspace] = React.useState(createVault);
  const [activeId, setActiveId] = React.useState<DocId>(LAUNCH_SPEC);
  const [notes, setNotes] = React.useState<readonly VoiceNoteRecord[]>([]);
  const [decisions, setDecisions] = React.useState<
    Readonly<Record<string, VoiceSuggestionStatus>>
  >({});
  const [session, setSession] = React.useState<BranchSession | null>(null);
  const [receipt, setReceipt] = React.useState<Readonly<{
    ok: boolean;
    text: string;
  }> | null>(null);
  const seq = React.useRef({ branch: 0, note: 0 });
  const closeBranch = (nextReceipt: typeof receipt) => {
    session?.branch.destroy();
    setSession(null);
    setReceipt(nextReceipt);
  };

  const stage = (transcript: string) => {
    const plans = planCrossDocVoiceEdits(transcript, VAULT_FILES);
    if (plans.length < 2) return false;
    session?.branch.destroy();
    const branch = createWorkspaceBranch(workspace);
    const docs = stageVoiceBranch(branch, plans).map((doc) => ({
      ...doc,
      review: createVaultEditor(branch.doc(doc.docId).read.value()),
    }));
    if (docs.length < 2) {
      branch.destroy();
      setSession(null);
      return false;
    }
    seq.current.branch += 1;
    setSession({ branch, docs, id: seq.current.branch, transcript });
    setReceipt(null);
    return true;
  };

  const merge = () => {
    if (!session) return;
    const res = mergeVoiceBranch(session.branch, session.docs);
    if (res.status !== 'merged') {
      setReceipt({
        ok: false,
        text:
          res.status === 'blocked'
            ? res.message
            : 'Branch conflicts with live edits',
      });
      return;
    }
    closeBranch({
      ok: true,
      text: `Merged ${res.modified.length} docs atomically`,
    });
  };

  const reset = () => {
    session?.branch.destroy();
    workspace.destroy();
    seq.current.note = 0;
    setWorkspace(createVault());
    setActiveId(LAUNCH_SPEC);
    setNotes([]);
    setDecisions({});
    setSession(null);
    setReceipt(null);
  };

  return {
    activeId,
    closeBranch,
    decisions,
    live: workspace.doc(activeId).editor(),
    merge,
    nextNoteId: () => {
      seq.current.note += 1;
      return `voice-${seq.current.note}`;
    },
    notes,
    onAddNote: (n: VoiceNoteRecord) => setNotes((cur) => [n, ...cur]),
    onDecide: (id: string, status: 'accepted' | 'rejected') =>
      setDecisions((cur) => ({ ...cur, [id]: status })),
    receipt,
    reset,
    selectDoc: setActiveId,
    session,
    stage,
  };
};

function VoiceVaultBody({
  vault,
}: Readonly<{ vault: ReturnType<typeof useVault> }>) {
  const { activeId, receipt, session } = vault;
  const docNotes = vault.notes.filter((n) => n.docId === activeId);
  const editor = useEditor();
  const targets = useEditorSelector((cur) => readVoiceTargets(cur), {
    dependsOn: 'document',
  });
  const [selectedTargetKey, setSelectedTargetKey] = React.useState<
    string | null
  >(null);

  const activeTarget =
    targets.find((t) => targetKeyOf(t) === selectedTargetKey) ??
    targets[1] ??
    targets[0] ??
    null;

  const recorder = useVoiceRecorder({
    activeTarget,
    branchOpen: session !== null,
    crossDocTake: CROSS_DOC_TAKE,
    docId: activeId,
    editor,
    nextNoteId: vault.nextNoteId,
    onAddNote: vault.onAddNote,
    onSelectTargetKey: setSelectedTargetKey,
    onStageCrossDoc: vault.stage,
    targets,
  });

  const review = session?.docs.find((d) => d.docId === activeId)?.review;
  const recording = recorder.phase.kind === 'recording';

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-slot="voice-suggestions-workspace"
    >
      <div
        className="flex min-w-0 flex-wrap items-center gap-x-1 border-b bg-background px-2 sm:flex-nowrap"
        data-slot="voice-vault-bar"
      >
        <div
          aria-label="Vault files"
          className="flex min-w-0 items-center gap-0.5 py-1"
          role="tablist"
        >
          {VAULT_FILES.map((tab) => {
            const staged = session?.docs.find((d) => d.docId === tab.id);
            return (
              <button
                aria-selected={tab.id === activeId}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50 aria-selected:bg-muted aria-selected:text-foreground"
                data-state={staged ? 'staged' : undefined}
                data-voice-file={tab.id}
                disabled={recording}
                key={tab.id}
                onClick={() => vault.selectDoc(tab.id)}
                role="tab"
                type="button"
              >
                <FileTextIcon className="size-3.5 shrink-0" />
                <span>{tab.name}</span>
                {staged && (
                  <span className="rounded-full bg-amber-500/15 px-1.5 font-semibold text-amber-700 tabular-nums dark:text-amber-300">
                    {staged.labels.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="ms-auto flex shrink-0 items-center">
          <FixedToolbar
            aria-label="Vault toolbar"
            className="w-auto gap-0.5 rounded-none border-b-0 bg-transparent p-0"
          >
            <ToolbarGroup>
              <UndoToolbarButton aria-label="Undo" />
              <RedoToolbarButton aria-label="Redo" />
            </ToolbarGroup>
            <ModeToolbarButton />
            <ToolbarButton
              aria-label="Reset vault"
              onClick={vault.reset}
              tooltip="Reset vault"
            >
              <RotateCcwIcon className="size-3.5" />
            </ToolbarButton>
          </FixedToolbar>
        </div>
      </div>

      <VoiceRecorderDock
        activeTarget={activeTarget}
        branchOpen={session !== null}
        crossDocTake={CROSS_DOC_TAKE}
        onCycleTarget={() => {
          const list = targets.slice(1);
          const idx = activeTarget ? list.indexOf(activeTarget) : -1;
          const next = list[(idx + 1) % list.length];
          if (next) setSelectedTargetKey(targetKeyOf(next));
        }}
        recorder={recorder}
        takes={DEMO_TAKES.filter((take) =>
          targets.some((t) => targetKeyOf(t) === take.targetKey)
        )}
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
              {EDITOR_SURFACE}
            </EditorRoot>
          ) : (
            EDITOR_SURFACE
          )}
        </div>

        <aside
          aria-label="Voice notes and synced transcripts"
          className="flex max-h-[38%] shrink-0 flex-col border-t bg-muted/20 lg:max-h-none lg:w-80 lg:border-s lg:border-t-0"
          data-slot="voice-notes-rail"
        >
          <div className="flex items-center justify-between border-b px-3 py-2 text-xs">
            <span className="flex items-center gap-1.5 font-semibold text-foreground">
              <MicIcon className="size-3.5 text-red-500" />
              Voice Notes ({docNotes.length})
            </span>
            <span className="text-muted-foreground">Synced transcripts</span>
          </div>

          <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
            {session && (
              <section
                aria-label="Voice branch review"
                className="space-y-2 rounded-xl border border-amber-500/35 bg-card p-3 text-xs shadow-xs"
                data-slot="voice-branch-card"
              >
                <div className="flex items-center gap-1.5 font-semibold text-foreground">
                  <GitBranchIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
                  Voice branch ({session.docs.length} docs)
                </div>
                <p className="leading-relaxed text-muted-foreground">{`"${session.transcript}"`}</p>
                {session.docs.map((doc) => (
                  <button
                    aria-current={doc.docId === activeId ? 'page' : undefined}
                    className="flex w-full flex-col gap-0.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-start hover:border-amber-500/50 aria-[current=page]:border-amber-500/60 aria-[current=page]:bg-amber-500/5"
                    data-voice-branch-doc={doc.docId}
                    key={doc.docId}
                    onClick={() => vault.selectDoc(doc.docId)}
                    type="button"
                  >
                    <span className="font-medium text-foreground">
                      {VAULT_FILES.find((f) => f.id === doc.docId)?.name ??
                        doc.docId}
                    </span>
                    <span className="truncate text-muted-foreground">
                      {doc.labels.join(' · ')}
                    </span>
                  </button>
                ))}
                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    className="h-7 rounded-md px-2 font-medium text-muted-foreground hover:bg-muted"
                    data-slot="voice-branch-discard"
                    onClick={() => vault.closeBranch(null)}
                    type="button"
                  >
                    Discard
                  </button>
                  <button
                    className="ms-auto inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 font-medium text-primary-foreground hover:bg-primary/90"
                    data-slot="voice-branch-merge"
                    onClick={vault.merge}
                    type="button"
                  >
                    <GitBranchIcon className="size-3.5" />
                    Merge branch
                  </button>
                </div>
              </section>
            )}

            {receipt && (
              <p
                className={cn(
                  'flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium',
                  receipt.ok
                    ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300'
                    : 'border-destructive/30 bg-destructive/5 text-destructive'
                )}
                data-slot="voice-merge-receipt"
              >
                {receipt.ok ? (
                  <CheckIcon className="size-3.5" />
                ) : (
                  <XIcon className="size-3.5" />
                )}
                {receipt.text}
              </p>
            )}

            {docNotes.length === 0 ? (
              session || receipt ? null : (
                <p
                  className="rounded-xl border border-dashed border-border/80 bg-background/60 p-3 text-xs leading-relaxed text-muted-foreground"
                  data-slot="voice-notes-empty"
                >
                  Tap <strong className="text-foreground">Record</strong>, hold
                  Space, or pick a take above to turn spoken feedback into
                  tracked suggestions with karaoke playback.
                </p>
              )
            ) : (
              docNotes.map((note) => (
                <VoiceNoteCard
                  active={recorder.activeNoteId === note.id}
                  decisions={vault.decisions}
                  key={note.id}
                  note={note}
                  onDecide={vault.onDecide}
                  onFocus={() => {
                    recorder.setActiveNoteId(note.id);
                    setSelectedTargetKey(targetKeyOf(note.target));
                  }}
                  onStatus={recorder.setStatusMessage}
                />
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

export function VoiceVaultWorkspace() {
  const vault = useVault();
  if (!vault.live) return null;

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="voice-suggestions-demo"
    >
      <UserDirectoryProvider
        initialUsers={{ alice: { id: 'alice', name: 'Alice' } }}
      >
        <EditorRoot authored={{ intent: 'propose' }} editor={vault.live}>
          <VoiceVaultBody vault={vault} />
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
