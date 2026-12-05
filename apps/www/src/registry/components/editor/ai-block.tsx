'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  LockIcon,
  PencilIcon,
  RefreshCwIcon,
  SparklesIcon,
} from 'lucide-react';
import {
  createEditorView,
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  type Node,
  NodeApi,
  PLUGINS,
} from 'platejs';
import { type AuthoredChange, AuthoredPlugin } from 'platejs/authored';
import {
  type EditorElementProps,
  EditorElement,
  toReactPlugin,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  AI_BLOCK_DEFAULT_AUTHOR_ID,
  AI_BLOCK_MAX_PROMPT_CHARS,
  type AiBlockContextScope,
  type AiBlockContextSection,
  compileAiBlockRefreshPayload,
  computeAiBlockPromptDigestSha256,
  INLINE_TAB_ITEM_TYPE,
  inspectAiBlockCloudSafe,
} from '@/registry/lib/ai-block-engine';

import { AI_BLOCK_TYPE, BaseAiBlockPlugin } from './ai-block-plugin';

export const AiBlockPlugin = toReactPlugin(BaseAiBlockPlugin);

export type AiBlockRefreshRequest = Readonly<{
  blockId: string;
  includedSectionIds: readonly string[];
  signal?: AbortSignal;
  spotlitContext: string;
  spotlitPrompt: string;
  systemPreamble: string;
}>;

/** Returns the new body: Markdown-ish text (blank lines split paragraphs) or one string per paragraph. */
export type AiBlockRefreshHandler = (
  request: AiBlockRefreshRequest
) => Promise<string | readonly string[]> | string | readonly string[];

export type AiBlockRefreshOptions = Readonly<{
  /**
   * The server's approval digest for this block's prompt and scope. When set,
   * a prompt or scope edit since approval refuses the refresh. Without it the
   * person clicking Refresh is the approver, as in a local-only editor.
   */
  approvedApprovalDigestSha256?: string | null;
  docMeta?: Readonly<Record<string, unknown>> | null;
  frontmatter?: string | null;
  now?: () => number;
  pageId?: string;
  signal?: AbortSignal;
  spaceId?: string;
  onRefresh?: AiBlockRefreshHandler;
}>;

export type AiBlockRefreshOutcome =
  | Readonly<{ changeId: string; refreshedAt: number; status: 'proposed' }>
  | Readonly<{ reason: string; status: 'refused' }>;

const isAiBlock = (node: unknown): node is Element =>
  ElementApi.isElementType(node, AI_BLOCK_TYPE);

const findAiBlock = (editor: Editor, blockId: string) =>
  editor.read.nodes
    .toArray({
      at: [],
      match: (node: Node) => isAiBlock(node) && node.blockId === blockId,
    })
    .at(0) as readonly [Element, number[]] | undefined;

const textOf = (node: Node): string => {
  if (isAiBlock(node)) return '';

  return ElementApi.isElement(node) &&
    node.children.length > 0 &&
    node.children.every((child) => ElementApi.isElement(child))
    ? node.children.map(textOf).filter(Boolean).join('\n')
    : NodeApi.string(node);
};

const isHeading = (node: Node) =>
  ElementApi.isElement(node) &&
  (node.type === PLUGINS.heading || typeof node.level === 'number');

/**
 * Splits the page into heading-led sections for the refresh context. The AI
 * block's own body never feeds back into its next refresh.
 */
export const collectAiBlockSections = (
  editor: Editor,
  blockId: string,
  scope: AiBlockContextScope
): AiBlockContextSection[] => {
  const entry = findAiBlock(editor, blockId);

  if (!entry) return [];

  const [, blockPath] = entry;

  if (scope === 'tab') {
    for (let depth = blockPath.length - 1; depth > 0; depth -= 1) {
      const ancestor = editor.read.nodes.get(blockPath.slice(0, depth));

      if (
        ancestor &&
        ElementApi.isElementType(ancestor[0], INLINE_TAB_ITEM_TYPE)
      ) {
        const tab = ancestor[0];

        return [
          {
            markdown: tab.children
              .filter((child) => !isAiBlock(child))
              .map(textOf)
              .join('\n')
              .trim(),
            scope,
            sectionId: `tab-${depth}-${blockPath[depth - 1]}`,
            title: typeof tab.title === 'string' ? tab.title : undefined,
          },
        ];
      }
    }
  }

  const topLevel = editor.read.value().children as Node[];
  const sections: Array<{
    hasBlock: boolean;
    markdown: string;
    sectionId: string;
    title?: string;
  }> = [];

  topLevel.forEach((node, index) => {
    let current = sections.at(-1);

    if (!current || isHeading(node)) {
      current = {
        hasBlock: false,
        markdown: '',
        sectionId: `section-${index}`,
        title: isHeading(node) ? NodeApi.string(node) : undefined,
      };
      sections.push(current);
      if (isHeading(node)) return;
    }

    if (index === blockPath[0]) current.hasBlock = true;
    if (isAiBlock(node)) return;
    current.markdown = `${current.markdown}\n${textOf(node)}`.trim();
  });

  return sections
    .filter((section) => scope === 'page' || section.hasBlock)
    .filter((section) => section.markdown.length > 0)
    .map(({ hasBlock: _hasBlock, ...section }) => ({ ...section, scope }));
};

const toParagraphs = (output: string | readonly string[]): Descendant[] => {
  const lines = (typeof output === 'string' ? output.split(/\n{2,}/) : output)
    .map((line) => line.replace(/^\s*[-*]\s+/, '').trim())
    .filter(Boolean);

  return (lines.length > 0 ? lines : ['']).map((text) => ({
    children: [{ text }],
    type: PLUGINS.paragraph,
  }));
};

const firstSentence = (text: string) =>
  (text.split(/(?<=[.!?])\s/)[0] ?? text).slice(0, 180).trim();

/** Offline fallback: a short digest of the included sections, no model call. */
const synthesizeLocally = (sections: readonly AiBlockContextSection[]) =>
  sections
    .slice(0, 4)
    .map((section) =>
      section.title
        ? `${section.title}: ${firstSentence(section.markdown)}`
        : firstSentence(section.markdown)
    );

/** Pending refresh proposals this block's agent authored. */
export const getAiBlockRefreshChanges = (
  editor: Editor,
  blockId: string
): AuthoredChange[] => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return [];

  return authored.read
    .changes()
    .items.filter(
      (change) =>
        change.authorId === AI_BLOCK_DEFAULT_AUTHOR_ID &&
        change.data?.blockId === blockId
    );
};

/**
 * Writes a refreshed body as one tracked proposal by `agent:ai-block`: it
 * re-finds the block inside the transaction, withdraws the block's previous
 * pending refresh so proposals never stack, then replaces the body.
 */
export const applyAiBlockRefresh = (
  editor: Editor,
  blockId: string,
  body: readonly Descendant[],
  refreshedAt: number = Date.now()
): string | null => {
  if (!editor.plugin(AuthoredPlugin).installed) return null;

  const prior = getAiBlockRefreshChanges(editor, blockId);
  const changeId = `${blockId}:${crypto.randomUUID()}`;
  let proposed = false;

  createEditorView(editor, { authorId: AI_BLOCK_DEFAULT_AUTHOR_ID }).update(
    (tx) => {
      tx.history.newBatch();

      const entry = tx.nodes
        .toArray({
          at: [],
          match: (node: Node) => isAiBlock(node) && node.blockId === blockId,
        })
        .at(0);

      if (!entry) return;

      const authored = tx.plugin(AuthoredPlugin);

      if (prior.length > 0) authored.withdraw(prior);
      authored.propose({
        changeId,
        data: { blockId, kind: 'ai-block-refresh', refreshedAt },
      });

      const current = tx.nodes.get(entry[1]);

      if (!current || !isAiBlock(current[0])) return;

      tx.nodes.replaceChildren(body, { at: current[1] });
      proposed = true;
    }
  );

  return proposed ? changeId : null;
};

/**
 * Compiles the block's prompt and allowed context, asks `onRefresh` (or a
 * local digest when none is given), and proposes the result. CloudSafe pages,
 * secret-tainted context and invalid prompts are refused before any call.
 */
export const refreshAiBlock = async (
  editor: Editor,
  blockId: string,
  options: AiBlockRefreshOptions = {}
): Promise<AiBlockRefreshOutcome> => {
  const entry = findAiBlock(editor, blockId);

  if (!entry) return { reason: 'block-not-found', status: 'refused' };

  const block = entry[0];
  const scope = (block.contextScope as AiBlockContextScope) ?? 'page';
  const sections = collectAiBlockSections(editor, blockId, scope);
  const payload = await compileAiBlockRefreshPayload({
    approvedApprovalDigestSha256: options.approvedApprovalDigestSha256,
    blockId,
    canReadSection: () => true,
    contextScope: scope,
    contextTargetId: block.contextTargetId as string | undefined,
    docMeta: options.docMeta,
    frontmatter: options.frontmatter,
    nonce: crypto.randomUUID().replaceAll('-', ''),
    pageId: options.pageId ?? 'page',
    prompt: typeof block.prompt === 'string' ? block.prompt : '',
    requireApprovedDigest: !!options.approvedApprovalDigestSha256,
    sections,
    spaceId: options.spaceId ?? 'local',
  });

  if (!payload.allowed) return { reason: payload.code, status: 'refused' };

  const included = sections.filter((section) =>
    payload.includedSectionIds.includes(section.sectionId)
  );
  const output = options.onRefresh
    ? await options.onRefresh({
        blockId,
        includedSectionIds: payload.includedSectionIds,
        signal: options.signal,
        spotlitContext: payload.spotlitContext,
        spotlitPrompt: payload.spotlitPrompt,
        systemPreamble: payload.systemPreamble,
      })
    : synthesizeLocally(included);

  if (options.signal?.aborted) return { reason: 'aborted', status: 'refused' };

  const refreshedAt = options.now?.() ?? Date.now();
  const changeId = applyAiBlockRefresh(
    editor,
    blockId,
    toParagraphs(output),
    refreshedAt
  );

  return changeId
    ? { changeId, refreshedAt, status: 'proposed' }
    : { reason: 'proposal-refused', status: 'refused' };
};

type AiBlockRefreshContextValue = Omit<AiBlockRefreshOptions, 'signal'>;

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

const SCOPE_LABELS: Record<AiBlockContextScope, string> = {
  page: 'Whole page',
  section: 'This section',
  tab: 'This tab',
};

const REFUSAL_COPY: Record<string, string> = {
  'cloudsafe-blocked': 'This page is CloudSafe-private, so AI is off.',
  'invalid-prompt': 'Write a prompt first.',
  'prompt-drift-requires-approval':
    'The prompt changed since it was approved. Ask an owner to approve it.',
  'secret-taint-blocked': 'The context holds a secret, so nothing was sent.',
};

const formatTime = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function AiBlockElement(
  props: EditorElementProps<typeof AiBlockPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const refreshContext = React.use(AiBlockRefreshContext);
  const blockId = typeof element.blockId === 'string' ? element.blockId : '';
  const prompt = typeof element.prompt === 'string' ? element.prompt : '';
  const scope = (element.contextScope ?? 'page') as AiBlockContextScope;
  const readOnly = useEditorSelector(
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const pendingAt = useEditorSelector(
    (current) => {
      const change = getAiBlockRefreshChanges(current, blockId).at(-1);
      const at = change?.data?.refreshedAt;

      return typeof at === 'number' ? at : null;
    },
    { dependsOn: 'authored' }
  );
  const [lastRefresh, setLastRefresh] = React.useState<{
    changeId: string;
    refreshedAt: number;
  } | null>(null);
  const lastOutcome = useEditorSelector(
    (current) =>
      lastRefresh
        ? current.plugin(AuthoredPlugin).read.outcome(lastRefresh.changeId)
        : null,
    { dependsOn: 'authored' }
  );
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [reviewedPrompt, setReviewedPrompt] = React.useState(prompt);
  const [promptEdited, setPromptEdited] = React.useState(false);
  const cloudSafe = inspectAiBlockCloudSafe({
    docMeta: refreshContext.docMeta,
    frontmatter: refreshContext.frontmatter,
  });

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

  const refresh = async () => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await refreshAiBlock(editor, blockId, refreshContext);

      if (outcome.status === 'proposed') {
        setLastRefresh(outcome);
        setReviewedPrompt(prompt);
      } else {
        setError(REFUSAL_COPY[outcome.reason] ?? 'Refresh was refused.');
      }
    } catch {
      setError('Refresh failed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const status =
    pendingAt !== null
      ? `Refreshed ${formatTime(pendingAt)} · review below`
      : lastRefresh && lastOutcome === 'accepted'
        ? `Updated ${formatTime(lastRefresh.refreshedAt)}`
        : lastRefresh && lastOutcome === 'rejected'
          ? 'Last refresh rejected'
          : null;

  return (
    <EditorElement
      {...props}
      className="group/ai-block my-2 rounded-lg border border-violet-500/20 bg-violet-500/[0.03] dark:border-violet-400/20"
      data-slot="ai-block"
    >
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-violet-500/15 px-3 py-1.5 text-sm"
        contentEditable={false}
        data-slot="ai-block-header"
      >
        <SparklesIcon className="size-4 shrink-0 text-violet-600 dark:text-violet-400" />
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            prompt ? 'text-foreground/90' : 'text-muted-foreground italic'
          )}
          title={prompt}
        >
          {prompt || 'Ask AI to write and keep this block up to date…'}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {SCOPE_LABELS[scope]}
        </span>
        {readOnly ? null : (
          <AiBlockPromptEditor
            prompt={prompt}
            scope={scope}
            onSave={(next) => {
              editor.update((tx) => {
                tx.plugin(BaseAiBlockPlugin).setConfig(blockId, next);
              });
            }}
          />
        )}
        {readOnly ? null : (
          <Button
            className="h-7 gap-1.5 px-2 text-xs"
            data-ai-block-action="refresh"
            disabled={busy || !cloudSafe.allowed || !prompt.trim()}
            size="sm"
            title={
              cloudSafe.allowed
                ? 'Refresh as a tracked suggestion'
                : 'CloudSafe blocks AI on this page'
            }
            type="button"
            variant="ghost"
            onClick={() => void refresh()}
            onMouseDown={(event) => event.preventDefault()}
          >
            {cloudSafe.allowed ? (
              busy ? (
                <RefreshCwIcon className="animate-spin" />
              ) : (
                <RefreshCwIcon />
              )
            ) : (
              <LockIcon />
            )}
            Refresh
          </Button>
        )}
      </div>
      {!cloudSafe.allowed || promptEdited || status || error ? (
        <div
          aria-live="polite"
          className="flex flex-wrap gap-x-3 px-3 pt-1.5 text-xs text-muted-foreground"
          contentEditable={false}
          data-slot="ai-block-status"
        >
          {cloudSafe.allowed ? null : (
            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
              <LockIcon className="size-3" />
              CloudSafe: AI refresh is off for this page
            </span>
          )}
          {promptEdited ? (
            <span className="text-amber-700 dark:text-amber-400">
              Prompt edited — review before refreshing
            </span>
          ) : null}
          {status ? <span>{status}</span> : null}
          {error ? <span className="text-destructive">{error}</span> : null}
        </div>
      ) : null}
      <div className="px-3 py-1.5">{props.children}</div>
    </EditorElement>
  );
}

function AiBlockPromptEditor({
  onSave,
  prompt,
  scope,
}: {
  prompt: string;
  scope: AiBlockContextScope;
  onSave: (next: { contextScope: AiBlockContextScope; prompt: string }) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState(prompt);
  const [draftScope, setDraftScope] = React.useState(scope);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setDraft(prompt);
          setDraftScope(scope);
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          aria-label="Edit AI prompt"
          className="size-7 text-muted-foreground"
          size="icon"
          type="button"
          variant="ghost"
          onMouseDown={(event) => event.preventDefault()}
        >
          <PencilIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onSave({ contextScope: draftScope, prompt: draft });
            setOpen(false);
          }}
        >
          <Textarea
            aria-label="Prompt"
            className="min-h-24 text-sm [@media(pointer:coarse)]:text-base"
            maxLength={AI_BLOCK_MAX_PROMPT_CHARS}
            placeholder="Summarize the open rollout risks in 3 bullets."
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex items-center gap-2">
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger>
                <button
                  aria-label="Context"
                  className="flex h-8 min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 text-sm shadow-xs outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50"
                  data-value={draftScope}
                  type="button"
                >
                  <span className="truncate">{SCOPE_LABELS[draftScope]}</span>
                  <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-40">
                <DropdownMenuRadioGroup
                  value={draftScope}
                  onValueChange={(next) =>
                    setDraftScope(next as AiBlockContextScope)
                  }
                >
                  {Object.entries(SCOPE_LABELS).map(([key, label]) => (
                    <DropdownMenuRadioItem key={key} value={key}>
                      {label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button size="sm" type="submit">
              Save
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export const AIBlockKit = [
  AiBlockPlugin.configure({ component: AiBlockElement }),
] as const;
