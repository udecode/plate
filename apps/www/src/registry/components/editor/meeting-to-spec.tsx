'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  FileTextIcon,
  Loader2Icon,
  MessageSquareTextIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  XIcon,
} from 'lucide-react';
import {
  BaseBoldPlugin,
  BaseCodePlugin,
  BaseHeadingPlugin,
  BaseItalicPlugin,
  BaseLinkPlugin,
  BaseListPlugin,
  BaseParagraphPlugin,
  ElementApi,
  type EditorDocumentValue,
  NodeApi,
} from 'platejs';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { createMarkdownBridgeCodec, MarkdownPlugin } from 'platejs/markdown';
import { createEditor, EditorRoot } from 'platejs/react';
import { BaseReferencePlugin } from 'platejs/reference';
import { memoryStorageAdapter } from 'platejs/sync/local';
import {
  createPlateDocProjection,
  createWorkspace,
  memoryFileSystemAdapter,
  openWorkspaceFilesystemBridge,
  parseDocId,
} from 'platejs/workspace';
import * as React from 'react';
import remarkGfm from 'remark-gfm';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import {
  applyMeetingEnhance,
  decideMeetingEnhance,
  fetchMeetingExpansions,
  type MeetingEnhanceResult,
  readAnchorRange,
  readGroundedAnchors,
  readMeetingBullets,
  readMeetingChange,
  readMeetingLinks,
} from '@/registry/components/editor/meeting-to-spec-engine';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  BacklinksPanel,
  createReferenceWorkspaceStore,
  ReferenceCombobox,
  ReferenceElement,
  ReferencePlugin,
  ReferenceWorkspaceProvider,
} from '@/registry/components/editor/reference';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  MEETING_DOC_ID,
  MEETING_LENSES,
  MEETING_TRANSCRIPT,
  MEETING_VAULT_NOTES,
  type MeetingAnchorId,
  type MeetingLensId,
  type MeetingVaultRef,
} from '@/registry/examples/values/meeting-to-spec-value';

/** Emerald inserts, rose strikethrough deletes and ringed wikilink pills for Enhance. */
export const MeetingToSpecKit = [
  AuthoredReactPlugin.configure(() => ({
    render: {
      contentAttributes: {
        // Tailwind only sees literal class strings, so each selector is spelled out.
        className: [
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/12',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:line-through',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-500/70',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-400/16',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-300',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-xs',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:px-0.5',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-500/14',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-800',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:shadow-[inset_0_-2px_0_var(--color-emerald-500)]',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-400/16',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-200',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:shadow-[inset_0_-2px_0_var(--color-emerald-400)]',
          '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:rounded-md',
          '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:ring-2',
          '[&_[data-editor-node=element][data-editor-inline][data-editor-authored-kind~=insert]]:ring-emerald-500/60',
          '[&_[data-editor-inline]_[data-editor-node=text]]:bg-transparent',
          '[&_[data-editor-inline]_[data-editor-node=text]]:px-0',
          '[&_[data-editor-inline]_[data-editor-node=text]]:shadow-none',
          'dark:[&_[data-editor-inline]_[data-editor-node=text]]:bg-transparent',
          'dark:[&_[data-editor-inline]_[data-editor-node=text]]:shadow-none',
        ].join(' '),
      },
    },
  })),
];

// The bridge codec needs plugins no live editor owns; the visible editor uses the React kits.
const CODEC_PLUGINS = [
  MarkdownPlugin.configure({ initialState: { remarkPlugins: [remarkGfm] } }),
  BaseParagraphPlugin,
  BaseHeadingPlugin,
  BaseBoldPlugin,
  BaseItalicPlugin,
  BaseCodePlugin,
  BaseLinkPlugin,
  BaseListPlugin,
  BaseReferencePlugin.configure({
    initialState: { markdownFormat: 'wikilink' },
  }),
];

const EDITOR_PLUGINS = [
  MarkdownPlugin.configure({ initialState: { remarkPlugins: [remarkGfm] } }),
  ...BasicNodesKit,
  ...ListKit,
  ...LinkKit,
  ReferencePlugin.configure({
    component: ReferenceElement,
    initialState: { markdownFormat: 'wikilink' },
    slots: { afterEditable: ReferenceCombobox },
  }),
  ...MeetingToSpecKit,
];

const SHEET_CLASS =
  'mx-auto max-w-2xl px-5 pt-8 pb-28 text-[15px] leading-[1.8] sm:px-12 sm:pt-12 [&_h1]:mb-5 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-8 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold [&_strong]:font-semibold [&_strong]:text-foreground';

const USERS = { 'meeting-enhance': { id: 'meeting-enhance', name: 'Enhance' } };

const slugOf = (path: string) =>
  path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');

const boot = async () => {
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue, plugins: EDITOR_PLUGINS }),
    projection: createPlateDocProjection(),
  });
  // Slug doc ids let `[[q4-pricing]]` resolve straight to its note.
  const opened = await openWorkspaceFilesystemBridge({
    codec: createMarkdownBridgeCodec({ plugins: CODEC_PLUGINS }),
    fs: memoryFileSystemAdapter(
      Object.fromEntries(
        MEETING_VAULT_NOTES.map((note) => [note.path, note.source])
      )
    ),
    pathToDocId: (path) => {
      const id = parseDocId(slugOf(path));
      if (!id) throw new RangeError(`No doc id for "${path}".`);
      return id;
    },
    storage: memoryStorageAdapter(),
    workspace,
  });
  if (!opened.ok) throw new Error(`Vault locked: ${opened.conflict.kind}`);
  await opened.bridge.reconcileAll();
  const references = createReferenceWorkspaceStore([]);
  const notes = await Promise.all(
    workspace.list().map(async (summary) => {
      const [handle, document] = await Promise.all([
        workspace.open(summary.id),
        workspace.readDocument(summary.id),
      ]);
      if (document) {
        references.setDocument({
          document,
          id: summary.id,
          title: summary.title,
        });
      }
      return {
        editor: handle.editor(),
        id: String(summary.id),
        title: summary.title,
      };
    })
  );
  return { bridge: opened.bridge, notes, references, workspace };
};

type Runtime = Awaited<ReturnType<typeof boot>>;
type MeetingEditor = NonNullable<Runtime['notes'][number]['editor']>;

const refsIn = (document: EditorDocumentValue) => {
  const refs = new Set<string>();
  for (const block of document.children) {
    if (!ElementApi.isElement(block)) continue;
    for (const [node] of NodeApi.elements(block)) {
      if (node.type === 'reference' && typeof node.ref === 'string') {
        refs.add(node.ref);
      }
    }
  }
  return refs;
};

const readState = (editor: MeetingEditor) => ({
  grounded: readGroundedAnchors(editor),
  links: readMeetingLinks(editor).length,
  pending: Boolean(readMeetingChange(editor)),
});

/** Granola-style meeting notes: Enhance expands bold shorthand into a tracked, wikilinked spec. */
export function MeetingToSpecWorkspace() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <MeetingWorkspace
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function MeetingWorkspace({ onReset }: { onReset: () => void }) {
  const [runtime, setRuntime] = React.useState<Runtime>();
  const [activeId, setActiveId] = React.useState(MEETING_DOC_ID);
  const [state, setState] = React.useState<ReturnType<typeof readState>>();
  const [result, setResult] = React.useState<MeetingEnhanceResult>();
  const [lens, setLens] = React.useState<MeetingLensId>('prd');
  const [byok, setByok] = React.useState({
    apiKey: '',
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
  });
  const [busy, setBusy] = React.useState(false);
  const [modelError, setModelError] = React.useState<string>();
  const [drawerOpen, setDrawerOpen] = React.useState<boolean>();
  const [tab, setTab] = React.useState<'transcript' | 'vault'>('transcript');
  const [activeTurn, setActiveTurn] = React.useState<string>();
  // Set when a transcript turn switches back to the meeting; consumed once it mounts.
  const focusAfterSwitch = React.useRef<MeetingAnchorId>(undefined);
  const [noteMenuOpen, setNoteMenuOpen] = React.useState(false);

  React.useEffect(() => {
    let live = true;
    const ready = boot();
    void ready.then((next) => {
      if (!live) return;
      const editor = next.notes.find(
        (note) => note.id === MEETING_DOC_ID
      )?.editor;
      setRuntime(next);
      if (editor) setState(readState(editor));
    });
    return () => {
      live = false;
      void ready.then(async ({ bridge, workspace }) => {
        await bridge.destroy();
        workspace.destroy();
      });
    };
  }, []);

  const meeting = runtime?.notes.find((note) => note.id === MEETING_DOC_ID);

  // Publishes the live meeting doc to the reference store so backlinks track every edit.
  const refresh = React.useCallback(() => {
    if (!runtime || !meeting?.editor) return;
    runtime.references.setDocument({
      document: meeting.editor.read.value(),
      id: meeting.id,
      title: meeting.title,
    });
    setState(readState(meeting.editor));
  }, [meeting, runtime]);

  const focusAnchor = React.useCallback(
    (anchor: MeetingAnchorId) => {
      const editor = meeting?.editor;
      const range = editor && readAnchorRange(editor, anchor);
      if (!editor || !range) return;
      editor.update((tx) => tx.selection.set(range));
      editor.api.dom.scrollIntoView(range, { scrollMode: 'if-needed' });
      if (window.matchMedia('(min-width: 1024px)').matches) {
        editor.api.dom.focus();
      }
    },
    [meeting]
  );

  React.useEffect(() => {
    const anchor = focusAfterSwitch.current;
    if (!anchor || activeId !== MEETING_DOC_ID) return;
    focusAfterSwitch.current = undefined;
    focusAnchor(anchor);
  }, [activeId, focusAnchor]);

  const active = runtime?.notes.find((note) => note.id === activeId);

  if (!runtime || !meeting?.editor || !active?.editor || !state) return null;

  const meetingEditor = meeting.editor;
  const vaultNotes = runtime.notes.filter((note) => note.id !== MEETING_DOC_ID);
  const backlinksOf = (id: string) =>
    runtime.references
      .listDocuments()
      .filter((doc) => doc.id !== id && refsIn(doc.document).has(id)).length;
  const groundedTurns = MEETING_TRANSCRIPT.filter((turn) =>
    state.grounded.has(turn.anchor)
  ).length;

  const openNote = (id: string) => {
    if (!runtime.notes.some((note) => note.id === id)) return;
    setActiveId(id);
    if (id !== MEETING_DOC_ID) setTab('vault');
  };

  const enhance = async () => {
    setModelError(undefined);
    setActiveId(MEETING_DOC_ID);
    let overrides = {};
    if (byok.apiKey.trim()) {
      setBusy(true);
      try {
        overrides = await fetchMeetingExpansions({
          ...byok,
          bullets: readMeetingBullets(meetingEditor),
          labels: Object.fromEntries(
            vaultNotes.map((note) => [note.id, note.title])
          ) as Record<MeetingVaultRef, string>,
          lens,
          transcript: MEETING_TRANSCRIPT,
        });
      } catch (error) {
        setModelError(
          `${error instanceof Error ? error.message : 'Model failed'} · used the built-in lens`
        );
      } finally {
        setBusy(false);
      }
    }
    setResult(applyMeetingEnhance(meetingEditor, lens, overrides));
    refresh();
  };

  const decide = (action: 'accept' | 'reject') => {
    if (decideMeetingEnhance(meetingEditor, action)) refresh();
  };

  const toggleDrawer = () =>
    setDrawerOpen(
      !(drawerOpen ?? window.matchMedia('(min-width: 1024px)').matches)
    );

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <ReferenceWorkspaceProvider
        currentDocumentId={activeId}
        onNavigate={openNote}
        store={runtime.references}
      >
        <div
          className="flex h-full min-h-[620px] flex-col bg-background"
          data-slot="meeting-to-spec"
          data-state={state.pending ? 'pending' : 'idle'}
        >
          <div className="flex h-11 shrink-0 items-center gap-1 border-b px-2 sm:px-3">
            <Popover onOpenChange={setNoteMenuOpen} open={noteMenuOpen}>
              <PopoverTrigger asChild>
                <Button
                  className="min-w-0 shrink gap-1.5 overflow-hidden px-2"
                  data-slot="meeting-note-switcher"
                  size="sm"
                  variant="ghost"
                >
                  <FileTextIcon className="shrink-0 text-muted-foreground" />
                  <span className="truncate font-medium">{active.title}</span>
                  <ChevronDownIcon className="shrink-0 text-muted-foreground" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-72 p-1">
                {runtime.notes.map((note) => (
                  <button
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                    data-meeting-note={note.id}
                    key={note.id}
                    onClick={() => {
                      setNoteMenuOpen(false);
                      openNote(note.id);
                    }}
                    type="button"
                  >
                    <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      {note.title}
                    </span>
                    {note.id !== MEETING_DOC_ID && (
                      <span className="rounded-full bg-muted px-1.5 font-mono text-xs text-muted-foreground tabular-nums">
                        {backlinksOf(note.id)}
                      </span>
                    )}
                    {note.id === activeId && (
                      <CheckIcon className="size-4 shrink-0" />
                    )}
                  </button>
                ))}
              </PopoverContent>
            </Popover>

            <div className="ms-auto flex shrink-0 items-center gap-1">
              {state.pending ? (
                <>
                  {result && (
                    <span
                      className="hidden px-1 font-mono text-xs tabular-nums sm:inline"
                      data-slot="meeting-diff-count"
                    >
                      <span className="text-rose-600 dark:text-rose-400">
                        −{result.removedWords}
                      </span>{' '}
                      <span className="text-emerald-600 dark:text-emerald-400">
                        +{result.addedWords}
                      </span>
                    </span>
                  )}
                  <Button
                    aria-label="Reject all"
                    className="sm:w-auto sm:px-2.5"
                    data-meeting-action="reject"
                    onClick={() => decide('reject')}
                    size="icon-sm"
                    variant="outline"
                  >
                    <XIcon />
                    <span className="hidden sm:inline">Reject</span>
                  </Button>
                  <Button
                    aria-label="Accept all"
                    className="bg-emerald-600 px-2 text-white hover:bg-emerald-600/90 sm:px-2.5 dark:bg-emerald-500 dark:text-emerald-950 dark:hover:bg-emerald-500/90"
                    data-meeting-action="accept"
                    onClick={() => decide('accept')}
                    size="sm"
                  >
                    <CheckIcon />
                    <span>
                      Accept<span className="hidden sm:inline"> all</span>
                    </span>
                  </Button>
                </>
              ) : (
                <Button
                  data-meeting-action="enhance"
                  disabled={busy}
                  onClick={() => void enhance()}
                  size="sm"
                >
                  {busy ? (
                    <Loader2Icon className="animate-spin" />
                  ) : (
                    <PlateAiIcon />
                  )}
                  Enhance
                </Button>
              )}
              <Button
                aria-label="Transcript"
                aria-pressed={drawerOpen ?? undefined}
                className="lg:w-auto lg:px-2.5"
                data-meeting-action="transcript"
                onClick={toggleDrawer}
                size="icon-sm"
                variant="ghost"
              >
                <MessageSquareTextIcon />
                <span className="hidden lg:inline">Transcript</span>
              </Button>
              <Popover>
                <PopoverTrigger asChild>
                  <Button aria-label="Settings" size="icon-sm" variant="ghost">
                    <SlidersHorizontalIcon />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  className="flex w-72 flex-col gap-3 p-3 text-xs"
                  data-slot="meeting-settings"
                >
                  <div className="flex flex-col gap-1.5">
                    <span className="font-medium">Enhance lens</span>
                    <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-0.5">
                      {MEETING_LENSES.map((option) => (
                        <button
                          className={cn(
                            'rounded-md py-1 font-medium text-muted-foreground transition-colors',
                            lens === option.id &&
                              'bg-background text-foreground shadow-xs'
                          )}
                          data-state={
                            lens === option.id ? 'active' : 'inactive'
                          }
                          key={option.id}
                          onClick={() => {
                            setLens(option.id);
                            if (state.pending) {
                              setResult(
                                applyMeetingEnhance(meetingEditor, option.id)
                              );
                              refresh();
                            }
                          }}
                          type="button"
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5 border-t pt-3">
                    <span className="font-medium">Your model (optional)</span>
                    <span className="text-muted-foreground">
                      Calls an OpenAI-compatible endpoint from this tab. Without
                      a key, Enhance runs locally.
                    </span>
                    <Input
                      aria-label="API key"
                      autoComplete="off"
                      className="h-8 text-xs"
                      onChange={(event) =>
                        setByok({ ...byok, apiKey: event.target.value })
                      }
                      placeholder="API key"
                      type="password"
                      value={byok.apiKey}
                    />
                    <div className="grid grid-cols-[1fr_7rem] gap-1.5">
                      <Input
                        aria-label="Endpoint"
                        className="h-8 text-xs"
                        onChange={(event) =>
                          setByok({ ...byok, endpoint: event.target.value })
                        }
                        value={byok.endpoint}
                      />
                      <Input
                        aria-label="Model"
                        className="h-8 text-xs"
                        onChange={(event) =>
                          setByok({ ...byok, model: event.target.value })
                        }
                        value={byok.model}
                      />
                    </div>
                    {modelError && (
                      <span className="text-rose-600 dark:text-rose-400">
                        {modelError}
                      </span>
                    )}
                  </div>
                  <Button
                    className="justify-start border-t pt-3"
                    onClick={onReset}
                    size="sm"
                    variant="ghost"
                  >
                    <RotateCcwIcon />
                    Reset draft
                  </Button>
                </PopoverContent>
              </Popover>
            </div>
          </div>

          <div className="relative flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
              <EditorRoot
                editor={active.editor}
                key={active.id}
                onValueChange={
                  active.id === MEETING_DOC_ID ? refresh : undefined
                }
              >
                <EditorContainer className="min-h-0 flex-1">
                  <Editor
                    aria-label={active.title}
                    className={SHEET_CLASS}
                    variant="none"
                  />
                </EditorContainer>
                {active.id === MEETING_DOC_ID && state.pending && (
                  <SuggestionReviewBar
                    className="shrink-0 border-t"
                    showViewToggle={false}
                  />
                )}
              </EditorRoot>
            </div>

            <aside
              className={cn(
                'absolute inset-y-0 end-0 z-20 w-[min(300px,88%)] flex-col border-s bg-background shadow-xl lg:static lg:w-[288px] lg:shadow-none',
                drawerOpen === undefined
                  ? 'hidden lg:flex'
                  : drawerOpen
                    ? 'flex'
                    : 'hidden'
              )}
              data-slot="meeting-drawer"
            >
              <div
                className="flex h-10 shrink-0 items-center gap-1 border-b px-2"
                role="tablist"
              >
                {(
                  [
                    ['transcript', 'Transcript'],
                    ['vault', `Vault (${state.links})`],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    aria-selected={tab === id}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground',
                      tab === id && 'bg-muted text-foreground'
                    )}
                    data-meeting-tab={id}
                    key={id}
                    onClick={() => setTab(id)}
                    role="tab"
                    type="button"
                  >
                    {label}
                  </button>
                ))}
                {tab === 'transcript' && groundedTurns > 0 && (
                  <span className="ms-auto text-xs text-emerald-600 tabular-nums dark:text-emerald-400">
                    {groundedTurns}/{MEETING_TRANSCRIPT.length} cited
                  </span>
                )}
              </div>

              {tab === 'transcript' ? (
                <ol
                  className="min-h-0 flex-1 overflow-y-auto p-2"
                  role="tabpanel"
                >
                  {MEETING_TRANSCRIPT.map((turn) => {
                    const grounded = state.grounded.has(turn.anchor);
                    return (
                      <li key={turn.id}>
                        <button
                          className={cn(
                            'flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted/60',
                            activeTurn === turn.id && 'bg-muted'
                          )}
                          data-grounded={grounded || undefined}
                          data-meeting-turn={turn.at}
                          onClick={() => {
                            setActiveTurn(turn.id);
                            if (activeId === MEETING_DOC_ID) {
                              focusAnchor(turn.anchor);
                            } else {
                              focusAfterSwitch.current = turn.anchor;
                              setActiveId(MEETING_DOC_ID);
                            }
                          }}
                          type="button"
                        >
                          <span className="flex items-center gap-2 text-xs">
                            <span className="font-mono text-muted-foreground tabular-nums">
                              {turn.at}
                            </span>
                            <span className="font-medium">{turn.speaker}</span>
                            {grounded && (
                              <span className="ms-auto inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                                <span className="size-1.5 rounded-full bg-emerald-500" />
                                cited
                              </span>
                            )}
                          </span>
                          <span className="text-[13px] leading-snug text-muted-foreground">
                            {turn.text}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <div className="min-h-0 flex-1 overflow-y-auto" role="tabpanel">
                  <ul className="p-2">
                    {vaultNotes.map((note) => {
                      const count = backlinksOf(note.id);
                      return (
                        <li key={note.id}>
                          <button
                            className={cn(
                              'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-muted/60',
                              note.id === activeId && 'bg-muted'
                            )}
                            data-vault-note={note.id}
                            onClick={() => openNote(note.id)}
                            type="button"
                          >
                            <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate">
                              {note.title}
                            </span>
                            <span
                              className={cn(
                                'rounded-full px-1.5 font-mono text-xs tabular-nums',
                                count > 0
                                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-muted text-muted-foreground'
                              )}
                            >
                              {count}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {activeId !== MEETING_DOC_ID && (
                    <BacklinksPanel
                      className="border-t px-3 py-3"
                      documentId={activeId}
                      onNavigate={openNote}
                    />
                  )}
                </div>
              )}
            </aside>
          </div>
        </div>
      </ReferenceWorkspaceProvider>
    </UserDirectoryProvider>
  );
}
