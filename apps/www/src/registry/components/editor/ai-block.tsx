'use client';

import { cn } from 'cn';
import { LockIcon, PencilIcon, RefreshCwIcon, SquareIcon } from 'lucide-react';
import {
  elementOf,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  openSpeculativeLane,
  PLUGINS,
  span,
  type SpeculativeLane,
} from 'platejs';
import {
  type AiBlockContextScope,
  type AiBlockHeadingSection,
  type AiBlockRefreshHandler,
  type AiBlockRefreshOptions,
  type AiBlockRefreshOutcome,
  type AiBlockRefreshRequest,
  applyAiBlockRefresh,
  clearAiBlockSourceRecords,
  collectAiBlockSections,
  computeAiBlockPromptDigestSha256,
  computeAiBlockSourceHash,
  findAiBlockSectionTitle,
  getAiBlockRefreshChanges,
  inspectAiBlockCloudSafe,
  listAiBlockHeadingSections,
  readAiBlockSourceRecord,
  refreshAiBlock,
  setAiBlockSourceStorage,
  subscribeAiBlockSourceRecords,
} from 'platejs/ai';
import {
  AuthoredPlugin,
  authoredAccept,
  authoredOutcome,
  authoredReject,
  authoredReviewOf,
  authoredSetView,
} from 'platejs/authored';
import { useAuthoredView } from 'platejs/authored/react';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
  useEditor,
  useEditorSelector,
  useForeignSurface,
  useSpeculativeLane,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { aiVisibilityLens } from '@/registry/components/editor/ai-lens';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  AI_BLOCK_TYPE,
  BaseAiBlockPlugin,
  setAiBlockConfig,
} from './ai-block-plugin';
import {
  AI_BLOCK_SCOPE_LABELS,
  type AiBlockPromptConfig,
  AiBlockPromptForm,
} from './ai-block-prompt-form';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export {
  type AiBlockHeadingSection,
  type AiBlockRefreshHandler,
  type AiBlockRefreshOptions,
  type AiBlockRefreshOutcome,
  type AiBlockRefreshRequest,
  applyAiBlockRefresh,
  clearAiBlockSourceRecords,
  collectAiBlockSections,
  computeAiBlockSourceHash,
  getAiBlockRefreshChanges,
  listAiBlockHeadingSections,
  readAiBlockSourceRecord,
  refreshAiBlock,
};

export const AiBlockPlugin = BaseAiBlockPlugin;

setAiBlockSourceStorage(() => globalThis.localStorage ?? null);

type AiBlockRefreshContextValue = Omit<
  AiBlockRefreshOptions,
  'lens' | 'onStreamChunk' | 'signal'
> &
  Readonly<{
    initialStatusByBlockId?: Readonly<Record<string, string>>;
    lens?: AiBlockRefreshOptions['lens'];
  }>;

const AiBlockRefreshContext = React.createContext<AiBlockRefreshContextValue>(
  {}
);

/** Supplies the page's CloudSafe metadata and model call to every AI block below it. */
export function AiBlockRefreshProvider({
  children,
  ...value
}: AiBlockRefreshContextValue & { children: React.ReactNode }) {
  return (
    <AiBlockRefreshContext value={value}>{children}</AiBlockRefreshContext>
  );
}

const REFUSAL_COPY: Record<string, string> = {
  'cloudsafe-blocked': 'AI is blocked on this page.',
  'invalid-prompt': 'Write a prompt first.',
  'prompt-drift-requires-approval':
    'The prompt changed since it was approved. Ask an owner to approve it.',
  'secret-taint-blocked': 'The context holds a secret, so nothing was sent.',
};

const formatTime = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// Initial AI blocks hold a schema-required empty placeholder paragraph; when
// the first refresh replaces it as a tracked proposal, collapse that empty
// deleted placeholder so it does not leave a blank line above the new body.
const COLLAPSE_EMPTY_DELETED_PLACEHOLDER =
  '[&_[data-editor-node=element][data-suggestion-kind~=delete]:first-of-type]:m-0 [&_[data-editor-node=element][data-suggestion-kind~=delete]:first-of-type]:h-0 [&_[data-editor-node=element][data-suggestion-kind~=delete]:first-of-type]:overflow-hidden [&_[data-editor-node=element][data-suggestion-kind~=delete]:first-of-type]:p-0 [&_[data-editor-node=element][data-suggestion-kind~=delete]:first-of-type]:after:content-none';

export function AiBlockElement(props: EditorElementProps) {
  const { element } = props;
  const editor = useEditor();
  const refreshContext = React.use(AiBlockRefreshContext);
  const lens = refreshContext.lens ?? aiVisibilityLens;
  const blockId = typeof element.blockId === 'string' ? element.blockId : '';
  const prompt = typeof element.prompt === 'string' ? element.prompt : '';
  const scope = (element.contextScope ?? 'page') as AiBlockContextScope;
  const targetId =
    scope === 'section' &&
    typeof element.contextTargetId === 'string' &&
    element.contextTargetId
      ? element.contextTargetId
      : undefined;
  const readOnly = useEditorSelector((current) => current.readOnly, {
    dependsOn: 'configuration',
  });
  const targetTitle = useEditorSelector((current) =>
    targetId ? findAiBlockSectionTitle(current, targetId) : null
  );
  const pendingAt = useEditorSelector((current) => {
    const change = getAiBlockRefreshChanges(current, blockId).at(-1);
    const at = change?.refreshedAt;

    return typeof at === 'number' ? at : null;
  }, {});
  const pendingSourceHash = useEditorSelector((current) => {
    const change = getAiBlockRefreshChanges(current, blockId).at(-1);
    const hash = change?.sourceHash;

    return typeof hash === 'string' ? hash : null;
  }, {});
  const storedSource = React.useSyncExternalStore(
    subscribeAiBlockSourceRecords,
    () => readAiBlockSourceRecord(refreshContext.pageId, blockId),
    () => null
  );
  const revision = useEditorSelector((current) => current.state.version, {
    dependsOn: 'document',
  });
  const authoredView = useAuthoredView();
  const lastIntentRef = React.useRef<'edit' | 'propose'>('propose');
  const viewIntent =
    authoredView && 'intent' in authoredView ? authoredView.intent : null;
  const showingChanges =
    !authoredView ||
    (authoredView.mode !== 'accepted' && authoredView.mode !== 'original');
  const hasEmptyDeletedPlaceholder = useEditorSelector((current) => {
    const blk = elementOf(current, props.nodeKey);
    if (!blk) return false;
    const first = blk.node.children[0];

    if (
      !first ||
      !isElementNode(first) ||
      first.type !== PLUGINS.paragraph ||
      nodeText(first).trim() !== ''
    ) {
      return false;
    }

    if (!hasPlugin(current, AuthoredPlugin)) return false;

    let firstKey: typeof props.nodeKey | null = null;
    for (const [key, , node] of current.state.doc.nodes(
      span(blk.start, blk.end, blk.root)
    )) {
      if (isElementNode(node) && node.type === PLUGINS.paragraph) {
        firstKey = key;
        break;
      }
    }
    if (!firstKey) return false;

    return authoredReviewOf(current, firstKey).some((change) =>
      change.parts.some(
        (part) => part.kind === 'delete' && part.node === firstKey
      )
    );
  }, {});
  const collapseEmptyDeletedPlaceholder =
    pendingAt !== null && showingChanges && hasEmptyDeletedPlaceholder;
  const [lastRefresh, setLastRefresh] = React.useState<{
    changeId: string;
    refreshedAt: number;
    sourceHash: string;
  } | null>(null);
  const lastOutcome = useEditorSelector(
    (current) =>
      lastRefresh ? authoredOutcome(current, lastRefresh.changeId) : null,
    {}
  );
  const [busy, setBusy] = React.useState(false);
  // Streamed Markdown lives in a speculative lane so it never reaches undo
  // history or the sync outbox before the refresh proposes it.
  const laneId = `ai-block:${blockId}`;
  const laneRef = React.useRef<SpeculativeLane<string, object> | null>(null);
  const laneSnapshot = useSpeculativeLane(laneId, editor);
  const [fallbackMarkdown, setFallbackMarkdown] = React.useState('');
  const streamingMarkdown =
    laneSnapshot?.status === 'active' && typeof laneSnapshot.tail === 'string'
      ? laneSnapshot.tail
      : fallbackMarkdown;
  const [failure, setFailure] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState(false);
  const [reviewedPrompt, setReviewedPrompt] = React.useState(prompt);
  const [promptEdited, setPromptEdited] = React.useState(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const cloudSafe = inspectAiBlockCloudSafe({
    docMeta: refreshContext.docMeta,
    frontmatter: refreshContext.frontmatter,
  });
  const isPreview =
    authoredView !== null &&
    (authoredView.mode === 'accepted' || authoredView.mode === 'original');
  const effectiveReadOnly = readOnly || isPreview;
  const hasPrompt = prompt.trim().length > 0;
  const hasBodyContent = nodeText(element).trim().length > 0;
  const showForm = !effectiveReadOnly && (editing || !hasPrompt);
  const hideEmptyBody =
    !hasBodyContent && !busy && (showForm || effectiveReadOnly);
  const {
    attach: attachChromeSurface,
    exit: exitChromeSurface,
    surfaceProps: chromeSurfaceProps,
  } = useForeignSurface({
    exitOnEscape: effectiveReadOnly ? false : 'block',
    onExit: () => {
      if (editing && hasPrompt) {
        setEditing(false);
      }
      return false;
    },
    undo: effectiveReadOnly ? undefined : 'host',
  });
  const { attach: attachStatusSurface, surfaceProps: statusSurfaceProps } =
    useForeignSurface({
      exitOnEscape: effectiveReadOnly ? false : 'block',
      undo: effectiveReadOnly ? undefined : 'host',
    });
  const lastSourceHash =
    lastRefresh?.sourceHash ?? pendingSourceHash ?? storedSource?.sourceHash;
  const [currentSourceHash, setCurrentSourceHash] = React.useState<
    string | null
  >(null);
  const isStale =
    !busy && currentSourceHash !== null && currentSourceHash !== lastSourceHash;

  // Hashing reads the whole scope, so it waits for a pause in the edits and
  // never runs for a block that was not refreshed yet.
  React.useEffect(() => {
    const timer = setTimeout(() => {
      if (!lastSourceHash) return;

      setCurrentSourceHash(
        computeAiBlockSourceHash(
          collectAiBlockSections(editor, blockId, { lens })
        )
      );
    }, 250);

    return () => clearTimeout(timer);
  }, [blockId, editor, lastSourceHash, lens, revision, scope, targetId]);

  React.useEffect(() => {
    let live = true;

    void Promise.all([
      computeAiBlockPromptDigestSha256(reviewedPrompt.trim()),
      computeAiBlockPromptDigestSha256(prompt.trim()),
    ]).then(([reviewed, current]) => {
      if (live) setPromptEdited(reviewed !== current);
    });

    return () => {
      live = false;
    };
  }, [prompt, reviewedPrompt]);

  const closeLane = React.useCallback(() => {
    try {
      laneRef.current?.abort();
    } catch {
      // The lane already closed.
    }
    laneRef.current = null;
  }, []);

  React.useEffect(
    () => () => {
      abortRef.current?.abort();
      closeLane();
    },
    [closeLane]
  );

  React.useEffect(() => {
    if (viewIntent) lastIntentRef.current = viewIntent;
  }, [viewIntent]);

  const refresh = async (nextPrompt = prompt) => {
    const controller = new AbortController();

    abortRef.current = controller;
    setBusy(true);
    setFailure(null);
    setFallbackMarkdown('');
    closeLane();

    const blk = elementOf(editor, props.nodeKey);

    try {
      if (blk) {
        laneRef.current = openSpeculativeLane<string>(editor, {
          at: span(blk.start, blk.end, blk.root),
          id: laneId,
          onEdit: 'move',
          tail: '',
        });
      }
    } catch {
      laneRef.current = null;
    }

    const onStreamChunk = (markdown: string) => {
      const lane = laneRef.current;

      if (!lane) {
        setFallbackMarkdown(markdown);
        return;
      }
      try {
        lane.revise({ tail: markdown });
      } catch {
        closeLane();
        setFallbackMarkdown(markdown);
      }
    };

    try {
      const outcome = await refreshAiBlock(editor, blockId, {
        ...refreshContext,
        lens,
        signal: controller.signal,
        onStreamChunk,
      });

      if (outcome.status === 'proposed') {
        setLastRefresh(outcome);
        setReviewedPrompt(nextPrompt);
      } else if (outcome.reason !== 'aborted') {
        setFailure(REFUSAL_COPY[outcome.reason] ?? 'Refresh was refused.');
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setFailure(
          error instanceof Error && error.message
            ? error.message
            : 'Refresh failed. Try again.'
        );
      }
    } finally {
      closeLane();
      setBusy(false);
      setFallbackMarkdown('');
    }
  };

  const saveConfig = (next: AiBlockPromptConfig) => {
    setEditing(false);

    if (
      next.prompt === prompt &&
      next.contextScope === scope &&
      next.contextTargetId === targetId
    ) {
      return;
    }

    editor.update((tx) => {
      setAiBlockConfig(tx, blockId, next);
    });
    setReviewedPrompt(next.prompt);
    void refresh(next.prompt);
  };

  const toggleChanges = () => {
    authoredSetView(
      editor,
      showingChanges
        ? { mode: 'accepted' }
        : { intent: lastIntentRef.current, mode: 'all' }
    );
  };

  const decide = (action: 'accept' | 'reject') => {
    const changes = getAiBlockRefreshChanges(editor, blockId);

    if (changes.length === 0) return;
    // A preview view takes no writes, so deciding returns to inline changes.
    if (!showingChanges) {
      authoredSetView(editor, { intent: lastIntentRef.current, mode: 'all' });
    }

    const ids = changes.map((change) => change.id);
    if (action === 'accept') {
      authoredAccept(editor, ids);
    } else {
      authoredReject(editor, ids);
    }
  };

  const scopeLabel = targetId
    ? targetTitle
      ? `Section · ${targetTitle}`
      : 'Section not found'
    : AI_BLOCK_SCOPE_LABELS[scope];
  const initialStatus = hasBodyContent
    ? (refreshContext.initialStatusByBlockId?.[blockId] ?? null)
    : null;
  const status = busy
    ? null
    : pendingAt !== null
      ? `Refreshed ${formatTime(pendingAt)} · Proposed update`
      : lastRefresh && lastOutcome === 'accepted'
        ? `Updated ${formatTime(lastRefresh.refreshedAt)}`
        : lastRefresh && lastOutcome === 'rejected'
          ? 'Last refresh rejected'
          : initialStatus;
  const canReview = pendingAt !== null && (!readOnly || isPreview) && !busy;

  return (
    <EditorElement
      {...props}
      className="group/ai-block my-2 overflow-hidden rounded-lg border border-border bg-card shadow-2xs"
      data-slot="ai-block"
    >
      <div
        {...chromeSurfaceProps}
        ref={attachChromeSurface}
        data-slot="ai-block-chrome"
      >
        {showForm ? (
          <AiBlockPromptForm
            blockId={blockId}
            editing={editing}
            hasBody={!hideEmptyBody}
            prompt={prompt}
            scope={scope}
            targetId={targetId}
            onCancel={hasPrompt ? () => setEditing(false) : undefined}
            onExitSurface={() => {
              exitChromeSurface('block');
              return true;
            }}
            onSubmit={saveConfig}
          />
        ) : (
          <div
            className={cn(
              'flex flex-col gap-1.5 bg-muted/30 px-4 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2',
              !hideEmptyBody && 'border-b border-border/80'
            )}
            data-slot="ai-block-header"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2 sm:grow-999 sm:basis-40 sm:items-center">
              <PlateAiIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground sm:mt-0" />
              <span
                className={cn(
                  'line-clamp-2 min-w-0 flex-1 text-sm sm:line-clamp-1',
                  hasPrompt
                    ? 'font-medium text-foreground/90'
                    : 'text-muted-foreground'
                )}
                title={prompt}
              >
                {hasPrompt ? prompt : 'AI block without a prompt'}
              </span>
            </div>
            <div
              className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-2.5 sm:grow md:gap-y-1 pointer-coarse:gap-y-2.5"
              data-slot="ai-block-actions"
            >
              {isStale && (
                <span
                  className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-amber-500/25 bg-amber-500/12 px-2 text-xs font-medium text-amber-800 dark:text-amber-300"
                  data-slot="ai-block-stale"
                  data-testid="ai-block-stale-badge"
                  role="status"
                  title="The content this block reads changed since its last refresh"
                >
                  <span className="size-1.5 rounded-full bg-amber-500" />
                  Source changed
                </span>
              )}
              {effectiveReadOnly ? (
                <span
                  className="inline-flex h-6 max-w-full items-center rounded-md border border-border/80 bg-background px-2 text-xs text-muted-foreground sm:max-w-56"
                  data-slot="ai-block-scope"
                >
                  <span className="truncate">{scopeLabel}</span>
                </span>
              ) : (
                <button
                  aria-label={`Scope: ${scopeLabel}`}
                  className="extend-touch-target inline-flex h-6 max-w-full items-center rounded-md border border-border/80 bg-background px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 max-md:after:-inset-y-2.5 sm:max-w-56 pointer-coarse:after:-inset-y-2.5"
                  data-slot="ai-block-scope"
                  disabled={busy}
                  title="Edit scope and prompt"
                  type="button"
                  onClick={() => setEditing(true)}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  <span className="truncate">{scopeLabel}</span>
                </button>
              )}
              {effectiveReadOnly ? null : (
                <div className="ms-auto flex shrink-0 items-center gap-2 md:gap-0.5 pointer-coarse:gap-2">
                  <Button
                    aria-label="Edit AI prompt"
                    className="size-10 min-h-10 min-w-10 touch-manipulation rounded-md border border-border/80 bg-background text-muted-foreground md:size-7 md:min-h-0 md:min-w-0 md:border-transparent md:bg-transparent pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:border-border/80 pointer-coarse:bg-background"
                    disabled={busy}
                    size="icon"
                    type="button"
                    variant="ghost"
                    onClick={() => setEditing(true)}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <PencilIcon />
                  </Button>
                  {busy ? (
                    <Button
                      className="h-10 min-h-10 touch-manipulation gap-1.5 rounded-md border border-border/80 bg-background px-3 text-xs md:h-7 md:min-h-0 md:gap-1 md:border-transparent md:bg-transparent md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:gap-1.5 pointer-coarse:border-border/80 pointer-coarse:bg-background pointer-coarse:px-3"
                      data-ai-block-action="stop"
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => abortRef.current?.abort()}
                      onMouseDown={(event) => event.preventDefault()}
                    >
                      <SquareIcon className="fill-current" />
                      Stop
                    </Button>
                  ) : (
                    <Button
                      className={cn(
                        'h-10 min-h-10 touch-manipulation gap-1.5 rounded-md border px-3 text-xs md:h-7 md:min-h-0 md:gap-1 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:gap-1.5 pointer-coarse:px-3',
                        isStale && cloudSafe.allowed
                          ? 'border-amber-500/30 bg-amber-500/12 text-amber-800 hover:bg-amber-500/20 hover:text-amber-900 dark:text-amber-300 dark:hover:bg-amber-500/20 dark:hover:text-amber-200'
                          : 'border-border bg-background text-foreground shadow-2xs hover:bg-accent hover:text-accent-foreground'
                      )}
                      data-ai-block-action="refresh"
                      data-stale={isStale || undefined}
                      disabled={!cloudSafe.allowed}
                      size="sm"
                      title={
                        cloudSafe.allowed
                          ? 'Refresh as a tracked suggestion'
                          : 'AI is blocked on this page'
                      }
                      type="button"
                      variant="ghost"
                      onClick={() => void refresh()}
                      onMouseDown={(event) => event.preventDefault()}
                    >
                      {cloudSafe.allowed ? <RefreshCwIcon /> : <LockIcon />}
                      Refresh
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {busy ? (
          <div
            className="border-b border-border/70 px-4 py-2"
            data-slot="ai-block-stream"
          >
            <div
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
              role="status"
            >
              <PlateAiIcon
                className="size-3"
                state={streamingMarkdown ? 'writing' : 'thinking'}
              />
              Generating…
            </div>
            {streamingMarkdown ? (
              <div className="mt-1.5 text-sm/6 whitespace-pre-wrap text-foreground/90">
                {streamingMarkdown}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <div
        className={cn(
          hideEmptyBody
            ? 'h-0 overflow-hidden'
            : [
                'px-4 py-2',
                collapseEmptyDeletedPlaceholder &&
                  COLLAPSE_EMPTY_DELETED_PLACEHOLDER,
              ],
          busy && 'pointer-events-none opacity-40'
        )}
        data-slot="ai-block-body"
      >
        {props.children}
      </div>
      <div {...statusSurfaceProps} ref={attachStatusSurface}>
        {!cloudSafe.allowed || promptEdited || status || failure ? (
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/70 bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
            data-slot="ai-block-status"
          >
            <div
              aria-live="polite"
              className="flex min-w-0 flex-1 items-center gap-x-2.5 gap-y-1"
            >
              {cloudSafe.allowed ? null : (
                <span
                  className="inline-flex shrink-0 items-center gap-1 text-amber-700 dark:text-amber-400"
                  title="AI refresh is blocked on this page"
                >
                  <LockIcon className="size-3" />
                  AI blocked
                </span>
              )}
              {promptEdited ? (
                <span className="truncate text-amber-700 dark:text-amber-400">
                  Prompt edited. Review it before refreshing.
                </span>
              ) : null}
              {status ? <span className="truncate">{status}</span> : null}
              {failure ? (
                <span className="truncate text-destructive">{failure}</span>
              ) : null}
            </div>
            {canReview ? (
              <div className="ms-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                {authoredView && (
                  <Button
                    aria-pressed={showingChanges}
                    className="extend-touch-target h-10 min-h-10 px-3 text-xs text-muted-foreground md:h-7 md:min-h-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
                    data-ai-block-action="show-changes"
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={toggleChanges}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    {showingChanges ? 'Hide changes' : 'Show changes'}
                  </Button>
                )}
                <Button
                  className="extend-touch-target h-10 min-h-10 px-3 text-xs md:h-7 md:min-h-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
                  data-ai-block-action="reject"
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => decide('reject')}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  Reject
                </Button>
                <Button
                  className="extend-touch-target h-10 min-h-10 px-3 text-xs md:h-7 md:min-h-0 md:px-2.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
                  data-ai-block-action="accept"
                  size="sm"
                  type="button"
                  variant={showForm ? 'outline' : 'default'}
                  onClick={() => decide('accept')}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  Accept
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </EditorElement>
  );
}

export const AIBlockKit = [
  AiBlockPlugin,
  nodeView({
    component: AiBlockElement,
    type: AI_BLOCK_TYPE,
  }),
] as const;
