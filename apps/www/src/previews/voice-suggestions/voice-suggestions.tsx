'use client';

import { cn } from 'cn';
import { CheckIcon, FileTextIcon, GitBranchIcon, XIcon } from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { useActiveAuthored, useAuthoredGroups } from 'platejs/authored/react';
import {
  type Editor,
  EditorRoot,
  useEditor,
  useEditorScrollElement,
  useEditorSelector,
} from 'platejs/react';
import type { DocId, Workspace } from 'platejs/workspace';
import {
  createWorkspaceBranch,
  type WorkspaceBranch,
} from 'platejs/workspace/history';
import * as React from 'react';

import { Button } from '@/components/ui/button';

import { useVoiceRecorder } from './use-voice-recorder';
import { VoiceRecorderDock } from './voice-suggestions-dock';
import {
  decideVoiceSuggestion,
  hasPendingVoiceChanges,
  mergeVoiceBranch,
  planCrossDocVoiceEdits,
  readVoiceTargets,
  stageVoiceBranch,
  type VoiceBranchDoc,
  type VoiceCrossDocTake,
  type VoiceDemoTake,
  type VoiceLinkedSuggestion,
  type VoiceNoteRecord,
  type VoiceSuggestionStatus,
  type VoiceVaultFile,
} from './voice-suggestions-engine';
import { VoiceNoteCard } from './voice-suggestions-note-card';
import { VoicePinLayer } from './voice-suggestions-pins';
import {
  type VoiceCrossDocOptions,
  sameTarget,
  targetKeyOf,
  VoiceMicIcon,
} from './voice-suggestions-shared';

const EMPTY_DEMO_TAKES: readonly VoiceDemoTake[] = [];

/**
 * Interactive Voice-to-Suggestions workspace: pins voice recordings to any
 * document block or embedded board frame, streams live transcripts, lowers
 * spoken instructions into native Plate tracked suggestions, and syncs audio
 * playback word-by-word with inline Accept/Reject controls.
 */
export function VoiceSuggestionsWorkspace({
  active = true,
  branchOpen = false,
  children,
  crossDoc,
  demoTakes = EMPTY_DEMO_TAKES,
  railHeader,
}: {
  /** Whether this workspace is the visible one and owns the Hold Space shortcut. */
  active?: boolean;
  /** Locks single-doc takes while a cross-doc voice branch waits for review. */
  branchOpen?: boolean;
  children: React.ReactNode;
  crossDoc?: VoiceCrossDocOptions;
  demoTakes?: readonly VoiceDemoTake[];
  railHeader?: React.ReactNode;
}) {
  const editor = useEditor();
  const scrollElement = useEditorScrollElement(editor);
  const { setActiveId: setActiveAuthoredId } = useActiveAuthored();
  const authoredGroups = useAuthoredGroups();

  const targets = useEditorSelector((current) => readVoiceTargets(current), {
    dependsOn: 'document',
  });

  const [selectedTargetKey, setSelectedTargetKey] = React.useState<
    string | null
  >(null);
  const [resolvedStatusOverrides, setResolvedStatusOverrides] = React.useState<
    Readonly<Record<string, VoiceSuggestionStatus>>
  >({});

  const notesListRef = React.useRef<HTMLDivElement | null>(null);

  const activeTarget = React.useMemo(() => {
    if (targets.length === 0) return null;

    if (selectedTargetKey) {
      const matched = targets.find(
        (target) => targetKeyOf(target) === selectedTargetKey
      );

      if (matched) return matched;
    }

    return (
      targets.find((target) => target.label === 'Paragraph 1') ?? targets[0]
    );
  }, [selectedTargetKey, targets]);

  const handleNoteCommitted = React.useCallback(() => {
    notesListRef.current?.scrollTo({ top: 0 });
  }, []);

  const {
    activeNoteId,
    cancelRecording,
    handleManualSubmit,
    manualComposerOpen,
    manualTranscript,
    notes,
    phase,
    runCrossDocTake,
    runDemoTake,
    setActiveNoteId,
    setManualComposerOpen,
    setManualTranscript,
    setStatusMessage,
    startLiveRecording,
    statusMessage,
    stopLiveRecording,
  } = useVoiceRecorder({
    active,
    activeTarget,
    branchOpen,
    crossDoc,
    editor,
    onNoteCommitted: handleNoteCommitted,
    onSelectTargetKey: setSelectedTargetKey,
    targets,
  });

  const handleDecide = React.useCallback(
    (suggestion: VoiceLinkedSuggestion, action: 'accept' | 'reject') => {
      const applied = decideVoiceSuggestion(
        editor,
        suggestion.changeIds,
        action
      );

      if (applied) {
        setResolvedStatusOverrides((current) => ({
          ...current,
          [suggestion.id]: action === 'accept' ? 'accepted' : 'rejected',
        }));
        setStatusMessage(
          action === 'accept'
            ? `Accepted: ${suggestion.label}`
            : `Rejected: ${suggestion.label}`
        );
      }
    },
    [editor, setStatusMessage]
  );

  const resolveStatus = React.useCallback(
    (suggestion: VoiceLinkedSuggestion): VoiceSuggestionStatus => {
      const override = resolvedStatusOverrides[suggestion.id];

      if (override) return override;
      if (
        authoredGroups.length > 0 &&
        hasPendingVoiceChanges(editor, suggestion.changeIds)
      ) {
        return 'pending';
      }

      return 'accepted';
    },
    [authoredGroups.length, editor, resolvedStatusOverrides]
  );

  const selectableTargets = targets.filter(
    (target) => target.label !== 'Title'
  );
  const takes = demoTakes.filter((take) =>
    targets.some((target) => sameTarget(target, take.target))
  );

  const notesByTarget = React.useMemo(() => {
    const grouped = new Map<string, VoiceNoteRecord[]>();

    for (const note of notes) {
      const key = targetKeyOf(note.target);
      const bucket = grouped.get(key);

      if (bucket) bucket.push(note);
      else grouped.set(key, [note]);
    }

    return grouped;
  }, [notes]);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-slot="voice-suggestions-workspace"
    >
      <VoiceRecorderDock
        activeTarget={activeTarget}
        branchOpen={branchOpen}
        crossDoc={crossDoc}
        manualComposerOpen={manualComposerOpen}
        manualTranscript={manualTranscript}
        onCancel={cancelRecording}
        onManualSubmit={(event) => void handleManualSubmit(event)}
        onManualTranscriptChange={setManualTranscript}
        onRunCrossDocTake={() => runCrossDocTake('tap')}
        onRunDemoTake={runDemoTake}
        onSelectTargetKey={setSelectedTargetKey}
        onStartRecording={() => void startLiveRecording()}
        onStopRecording={() => void stopLiveRecording()}
        onToggleManualComposer={() =>
          setManualComposerOpen((current) => !current)
        }
        phase={phase}
        selectableTargets={selectableTargets}
        statusMessage={statusMessage}
        takes={takes}
      />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {children}

          <VoicePinLayer
            activeTarget={activeTarget}
            authoredGroups={authoredGroups}
            editor={editor}
            notesByTarget={notesByTarget}
            notesCount={notes.length}
            onPinSelect={(target, latestNoteId) => {
              setSelectedTargetKey(targetKeyOf(target));
              if (latestNoteId) {
                setActiveNoteId(latestNoteId);
              } else {
                void startLiveRecording(target);
              }
            }}
            scrollElement={scrollElement}
            targets={targets}
          />
        </div>

        <aside
          aria-label="Voice notes and synced transcripts"
          className="flex max-h-[38%] shrink-0 flex-col border-t bg-muted/20 lg:max-h-none lg:w-80 lg:border-s lg:border-t-0"
          data-slot="voice-notes-rail"
        >
          <div className="flex items-center justify-between border-b px-3 py-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <VoiceMicIcon className="size-3.5 text-red-500" />
              <span>Voice Notes</span>
              <span className="rounded-full bg-muted px-1.5 py-0.25 text-xs font-medium text-muted-foreground">
                {notes.length}
              </span>
            </div>
            <span className="text-xs text-muted-foreground">
              Synced transcripts
            </span>
          </div>

          <div
            className="flex-1 space-y-2.5 overflow-y-auto p-2.5 sm:p-3"
            ref={notesListRef}
          >
            {railHeader}
            {notes.length === 0 && railHeader ? null : notes.length === 0 ? (
              <div
                className="rounded-xl border border-dashed border-border/80 bg-background/60 p-3 text-xs text-muted-foreground"
                data-slot="voice-notes-empty"
              >
                <p className="font-medium text-foreground">
                  Speak feedback onto any block or board frame.
                </p>
                <p className="mt-1 leading-relaxed">
                  Tap{' '}
                  <span className="font-medium text-foreground">Record</span>
                  {crossDoc ? ', hold Space,' : ''} or try a take above to turn
                  spoken instructions into tracked suggestions with karaoke
                  playback.
                </p>
              </div>
            ) : (
              notes.map((note) => (
                <VoiceNoteCard
                  active={activeNoteId === note.id}
                  key={note.id}
                  note={note}
                  onDecide={handleDecide}
                  onFocus={() => {
                    setActiveNoteId(note.id);
                    setSelectedTargetKey(targetKeyOf(note.target));
                  }}
                  onHoverSuggestion={(changeId) => {
                    if (changeId) {
                      setActiveAuthoredId(changeId);
                    }
                  }}
                  resolveStatus={resolveStatus}
                />
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

/** Vault editor with `AuthoredPlugin` installed, so views can open in propose mode. */
type VoiceVaultEditor = Editor & Readonly<{ read: { authored: unknown } }>;

type VoiceBranchSession = Readonly<{
  branch: WorkspaceBranch<VoiceVaultEditor>;
  docs: ReadonlyArray<VoiceBranchDoc & Readonly<{ review: VoiceVaultEditor }>>;
  id: number;
  transcript: string;
}>;

type VoiceMergeOutcome = Readonly<{
  docIds: readonly DocId[];
  message: string;
  ok: boolean;
}>;

/**
 * Multi-document voice vault: one live Plate editor per workspace file, plus a
 * cross-doc take that stages tracked edits in every named file inside one
 * `createWorkspaceBranch(workspace)` and lands them with a single atomic `branch.merge()`.
 */
export function VoiceVaultWorkspace({
  children,
  createEditor,
  crossDocTake,
  demoTakes,
  files,
  toolbar,
  workspace,
}: {
  children: React.ReactNode;
  /** Builds the read-only review editor that shows one staged branch doc. */
  createEditor: (initialValue: EditorDocumentValue) => VoiceVaultEditor;
  crossDocTake: VoiceCrossDocTake;
  demoTakes: readonly VoiceDemoTake[];
  files: readonly VoiceVaultFile[];
  toolbar?: React.ReactNode;
  workspace: Workspace<VoiceVaultEditor>;
}) {
  const [activeId, setActiveId] = React.useState(files[0]?.id ?? null);
  const [session, setSession] = React.useState<VoiceBranchSession | null>(null);
  const [outcome, setOutcome] = React.useState<VoiceMergeOutcome | null>(null);
  const sessionSeqRef = React.useRef(0);

  const stage = (transcript: string) => {
    const plans = planCrossDocVoiceEdits(transcript, files);

    if (plans.length < 2) return false;

    session?.branch.destroy();

    const branch = createWorkspaceBranch(workspace);
    const docs = stageVoiceBranch(branch, plans).map((doc) => ({
      ...doc,
      review: createEditor(branch.doc(doc.docId).read.value()),
    }));

    if (docs.length < 2) {
      branch.destroy();
      setSession(null);
      return false;
    }

    sessionSeqRef.current += 1;
    setSession({ branch, docs, id: sessionSeqRef.current, transcript });
    setOutcome(null);
    return true;
  };

  const merge = () => {
    if (!session) return;

    const result = mergeVoiceBranch(
      session.branch,
      session.docs.map((doc) => doc.docId)
    );

    if (result.status !== 'merged') {
      setOutcome({
        docIds: [],
        message:
          result.status === 'blocked'
            ? result.message
            : 'Branch conflicts with live edits',
        ok: false,
      });
      return;
    }

    session.branch.destroy();
    setSession(null);
    setOutcome({
      docIds: result.modified,
      message: `Merged ${result.modified.length} docs atomically`,
      ok: true,
    });
  };

  const discard = () => {
    session?.branch.destroy();
    setSession(null);
    setOutcome(null);
  };

  const crossDoc: VoiceCrossDocOptions = {
    onStage: stage,
    scope: files.map((file) => file.name).join(' + '),
    take: crossDocTake,
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-slot="voice-vault"
    >
      {files.map((file) => {
        const live = workspace.doc(file.id).editor();

        if (!live) return null;

        const active = file.id === activeId;
        const review = session?.docs.find(
          (doc) => doc.docId === file.id
        )?.review;

        return (
          <div
            className={cn(
              'min-h-0 flex-1 flex-col',
              active ? 'flex' : 'hidden'
            )}
            data-slot="voice-vault-panel"
            key={file.id}
          >
            <EditorRoot authored={{ intent: 'propose' }} editor={live}>
              <div
                className="flex min-w-0 flex-wrap items-center gap-x-1 border-b bg-background px-1.5 sm:flex-nowrap sm:px-2"
                data-slot="voice-vault-bar"
              >
                <div
                  aria-label="Vault files"
                  className="flex min-w-0 items-center gap-0.5 py-1 max-sm:w-full"
                  role="tablist"
                >
                  {files.map((tab) => {
                    const staged = session?.docs.find(
                      (doc) => doc.docId === tab.id
                    );
                    const merged =
                      outcome?.ok === true && outcome.docIds.includes(tab.id);

                    return (
                      <button
                        aria-selected={tab.id === activeId}
                        className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-selected:bg-muted aria-selected:text-foreground max-sm:min-w-0 max-sm:flex-1 sm:px-2.5"
                        data-state={
                          staged ? 'staged' : merged ? 'merged' : undefined
                        }
                        data-voice-file={tab.id}
                        key={tab.id}
                        onClick={() => setActiveId(tab.id)}
                        role="tab"
                        type="button"
                      >
                        <FileTextIcon className="size-3.5 shrink-0" />
                        <span className="truncate">{tab.name}</span>
                        {staged && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 text-xs font-semibold text-amber-700 tabular-nums dark:text-amber-300">
                            <span className="size-1.5 rounded-full bg-amber-500" />
                            {staged.labels.length}
                          </span>
                        )}
                        {merged && (
                          <span
                            aria-label="Merged"
                            className="size-1.5 rounded-full bg-emerald-500"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                {outcome && (
                  <span
                    aria-live="polite"
                    className={cn(
                      'inline-flex min-w-0 items-center gap-1 truncate rounded-full px-2 py-0.5 text-xs font-medium max-sm:mb-1',
                      outcome.ok
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'bg-destructive/10 text-destructive'
                    )}
                    data-slot="voice-merge-outcome"
                  >
                    {outcome.ok ? (
                      <GitBranchIcon className="size-3.5" />
                    ) : (
                      <XIcon className="size-3.5" />
                    )}
                    {outcome.message}
                  </span>
                )}

                <div className="ms-auto flex shrink-0 items-center">
                  {toolbar}
                </div>
              </div>

              <VoiceSuggestionsWorkspace
                active={active}
                branchOpen={session !== null}
                crossDoc={crossDoc}
                demoTakes={demoTakes}
                railHeader={
                  session ? (
                    <VoiceBranchCard
                      activeId={activeId}
                      files={files}
                      onDiscard={discard}
                      onMerge={merge}
                      onOpen={setActiveId}
                      session={session}
                    />
                  ) : outcome ? (
                    <p
                      className={cn(
                        'flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium',
                        outcome.ok
                          ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300'
                          : 'border-destructive/30 bg-destructive/5 text-destructive'
                      )}
                      data-slot="voice-merge-receipt"
                    >
                      {outcome.ok ? (
                        <CheckIcon className="size-3.5" />
                      ) : (
                        <XIcon className="size-3.5" />
                      )}
                      {outcome.message}
                    </p>
                  ) : null
                }
              >
                {review && session ? (
                  <EditorRoot
                    authored={{ intent: 'propose' }}
                    editor={review}
                    key={`${session.id}:${file.id}`}
                    readOnly
                  >
                    {children}
                  </EditorRoot>
                ) : (
                  children
                )}
              </VoiceSuggestionsWorkspace>
            </EditorRoot>
          </div>
        );
      })}
    </div>
  );
}

function VoiceBranchCard({
  activeId,
  files,
  onDiscard,
  onMerge,
  onOpen,
  session,
}: {
  activeId: DocId | null;
  files: readonly VoiceVaultFile[];
  onDiscard: () => void;
  onMerge: () => void;
  onOpen: (docId: DocId) => void;
  session: VoiceBranchSession;
}) {
  const editCount = session.docs.reduce(
    (total, doc) => total + doc.labels.length,
    0
  );

  return (
    <section
      aria-label="Voice branch review"
      className="rounded-xl border border-amber-500/35 bg-card p-3 text-xs shadow-xs"
      data-slot="voice-branch-card"
    >
      <header className="flex items-center gap-1.5">
        <GitBranchIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
        <span className="font-semibold text-foreground">Voice branch</span>
        <span className="ms-auto text-muted-foreground tabular-nums">
          {session.docs.length} docs · {editCount}{' '}
          {editCount === 1 ? 'edit' : 'edits'}
        </span>
      </header>

      <p className="mt-1.5 leading-relaxed text-muted-foreground">
        {`"${session.transcript}"`}
      </p>

      <ul className="mt-2.5 space-y-1.5">
        {session.docs.map((doc) => {
          const name =
            files.find((file) => file.id === doc.docId)?.name ?? doc.docId;

          return (
            <li key={doc.docId}>
              <button
                aria-current={doc.docId === activeId ? 'page' : undefined}
                className="flex w-full flex-col gap-1 rounded-lg border border-border bg-background px-2.5 py-2 text-start transition-colors hover:border-amber-500/50 aria-[current=page]:border-amber-500/60 aria-[current=page]:bg-amber-500/5"
                data-voice-branch-doc={doc.docId}
                onClick={() => onOpen(doc.docId)}
                type="button"
              >
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  <span className="size-1.5 rounded-full bg-amber-500" />
                  {name}
                  <span className="ms-auto text-muted-foreground tabular-nums">
                    {doc.labels.length}{' '}
                    {doc.labels.length === 1 ? 'edit' : 'edits'}
                  </span>
                </span>
                {doc.labels.map((label) => (
                  <span
                    className="truncate ps-3 text-muted-foreground"
                    key={label}
                  >
                    {label}
                  </span>
                ))}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="mt-3 flex items-center gap-1.5">
        <Button
          className="h-8 text-xs text-muted-foreground"
          data-slot="voice-branch-discard"
          onClick={onDiscard}
          size="sm"
          type="button"
          variant="ghost"
        >
          Discard
        </Button>
        <Button
          className="ms-auto h-8 gap-1.5 text-xs"
          data-slot="voice-branch-merge"
          onClick={onMerge}
          size="sm"
          type="button"
        >
          <GitBranchIcon className="size-3.5" />
          Merge branch
        </Button>
      </div>
    </section>
  );
}
