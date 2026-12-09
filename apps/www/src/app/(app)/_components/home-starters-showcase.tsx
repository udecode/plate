'use client';

import {
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  FileTextIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import type { Value } from 'platejs';
import * as React from 'react';

import { copyToClipboardWithMeta } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { CommentSubmitPayload } from '@/registry/blocks/editor-comment/components/editor/comment-editor';
import type { PromptChatMessage } from '@/registry/blocks/editor-prompt/components/editor/prompt-composer';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

type Locale = 'cn' | 'en';

export const HOME_STARTERS = [
  {
    id: 'markdown',
    label: { cn: 'Markdown', en: 'Markdown' },
    registry: 'editor-markdown',
    value: {
      cn: '无损富文本与 Markdown 源码',
      en: 'Lossless rich text and Markdown source',
    },
  },
  {
    id: 'prompt',
    label: { cn: 'Prompt', en: 'Prompt' },
    registry: 'editor-prompt',
    value: {
      cn: 'AI 输入框，支持 @ 上下文与 / 命令',
      en: 'AI composer with @ context and / commands',
    },
  },
  {
    id: 'comment',
    label: { cn: '评论', en: 'Comment' },
    registry: 'editor-comment',
    value: {
      cn: '支持 @提及 的评论线程',
      en: 'Threaded replies with @mentions',
    },
  },
  {
    id: 'basic',
    label: { cn: '基础', en: 'Basic' },
    registry: 'editor-basic',
    value: { cn: '轻量格式工具栏', en: 'Lightweight formatting toolbar' },
  },
  {
    id: 'paged',
    label: { cn: '分页', en: 'Paged' },
    registry: 'editor-paged',
    value: {
      cn: 'A4 / Letter 分页画布与标尺',
      en: 'A4 / Letter canvas with ruler',
    },
  },
  {
    id: 'ai',
    label: { cn: '完整 AI', en: 'Full AI' },
    registry: 'editor-ai',
    value: {
      cn: '区块、评论与 AI 助手',
      en: 'Blocks, comments, and Ask AI',
    },
  },
] as const;

export type HomeStarterId = (typeof HOME_STARTERS)[number]['id'];

const COPY = {
  cn: {
    blocked: '剪贴板被阻止',
    business: 'Business：安全内核与 plate verify CI',
    copied: '已复制',
    copyCommand: '复制安装命令',
    customize: '在 /create 中自定义',
    free: '免费 MIT，复制即拥有。',
    pro: 'Plate Pro：Space、Paper 与 Agent',
  },
  en: {
    blocked: 'Clipboard blocked',
    business: 'Business: Security Kernel & plate verify CI',
    copied: 'Copied',
    copyCommand: 'Copy install command',
    customize: 'Customize in /create',
    free: 'Free and MIT. Copy it, own it.',
    pro: 'Plate Pro: Space, Paper & Agent',
  },
} as const;

function EditorSkeleton() {
  return (
    <div
      aria-hidden
      className="size-full animate-pulse bg-muted/40 motion-reduce:animate-none"
    />
  );
}

const LazyMarkdownEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-markdown/components/editor/markdown-editor').then(
      (mod) => mod.MarkdownEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

const LazyPromptComposer = dynamic(
  () =>
    import('@/registry/blocks/editor-prompt/components/editor/prompt-composer').then(
      (mod) => mod.PromptComposer
    ),
  { loading: EditorSkeleton, ssr: false }
);

const LazyCommentEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-comment/components/editor/comment-editor').then(
      (mod) => mod.CommentEditor
    ),
  {
    loading: () => (
      <div
        aria-hidden
        className="h-[122px] animate-pulse rounded-xl border bg-muted/40 motion-reduce:animate-none"
      />
    ),
    ssr: false,
  }
);

const LazyBasicEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-basic/components/editor/rich-text-editor').then(
      (mod) => mod.RichTextEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

const LazyPagedEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-paged/components/editor/paged-editor').then(
      (mod) => mod.PagedEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

const LazyAiEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-ai/components/editor/rich-text-editor').then(
      (mod) => mod.RichTextEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

const MARKDOWN_DOC = `# Q3 Launch Notes

Ship the **billing migration** behind a flag, then roll it out by region. Track blockers in [#launch](https://platejs.org) and keep \`main\` green.

## Checklist

- [x] Freeze the pricing schema
- [x] Dry-run the invoice backfill on staging
- [ ] Flip \`billing.v2\` for EU workspaces
- [ ] Email admins 48 hours before cutover

> Type \`# \`, \`- [ ] \`, or \`> \` to format as you write. Switch to **Source** to edit the raw Markdown.

| Region | Owner | Status |
| --- | --- | --- |
| EU | Maya | Ready |
| US | Devon | In review |
| APAC | Priya | Blocked |

\`\`\`ts
export async function cutover(region: string) {
  await flags.enable('billing.v2', { region });
}
\`\`\`
`;

const PROMPT_MESSAGES: readonly PromptChatMessage[] = [
  {
    id: 'p-1',
    role: 'user',
    text: 'Add rate limiting to <mention ref="file:src/lib/auth.ts">src/lib/auth.ts</mention> so failed logins back off per IP.',
  },
  {
    id: 'p-2',
    role: 'assistant',
    text: 'Added a sliding-window limiter: 5 failed attempts per IP per minute, then a 429 with Retry-After. Want a test for the lockout path?',
  },
  {
    id: 'p-3',
    role: 'user',
    text: 'Yes. Store the counters with <mention ref="file:src/lib/db.ts">src/lib/db.ts</mention> and reset them on a successful login.',
  },
  {
    id: 'p-4',
    role: 'assistant',
    text: 'Done. Counters live in a login_attempts table with a 60s TTL, and a successful login clears the row. The new test covers lockout, reset, and two IPs sharing one account.',
  },
];

const COMMENT_THREAD: ReadonlyArray<{
  attachments: readonly string[];
  author: string;
  id: string;
  initials: string;
  text: string;
  timestamp: string;
}> = [
  {
    attachments: [],
    author: 'Maya Lin',
    id: 'c-1',
    initials: 'ML',
    text: 'Shipped the rate-limit middleware fix. Ready for a quick pass before we cut the release tag.',
    timestamp: '12m ago',
  },
  {
    attachments: ['latency-profile.json'],
    author: 'Devon Brooks',
    id: 'c-2',
    initials: 'DB',
    text: 'p99 dropped from 84ms to 19ms on the staging replay. Attached the trace snapshot.',
    timestamp: '4m ago',
  },
  {
    attachments: [],
    author: 'Priya Shah',
    id: 'c-3',
    initials: 'PS',
    text: '@Devon nice. Can we keep the old limiter behind a flag for one release in case EU traffic spikes?',
    timestamp: '2m ago',
  },
  {
    attachments: [],
    author: 'Maya Lin',
    id: 'c-4',
    initials: 'ML',
    text: 'Flag is in. Merging once CI is green.',
    timestamp: '1m ago',
  },
];

const BASIC_VALUE: Value = [
  {
    children: [{ text: 'Trailhead 45L Pack' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: 'A ' },
      { bold: true, text: 'weatherproof' },
      { text: ' pack for long weekends. Fits a ' },
      { italic: true, text: '16-inch laptop' },
      { text: ' and three days of gear. See the ' },
      {
        children: [{ text: 'size guide' }],
        type: 'link',
        url: 'https://platejs.org',
      },
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Recycled ripstop shell with sealed zippers' }],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Padded hip belt with two zip pockets' }],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [{ text: 'Lifetime repairs. Send it back, we fix it.' }],
        type: 'paragraph',
      },
    ],
    type: 'blockquote',
  },
];

function MarkdownStarter() {
  const [markdown, setMarkdown] = React.useState(MARKDOWN_DOC);

  return (
    <LazyMarkdownEditor
      className="h-full min-h-0 rounded-none border-0 shadow-none [&_[data-editor=true]]:px-[max(1.5rem,calc(50%-24rem))] [&_textarea]:px-[max(1.5rem,calc(50%-24rem))]"
      value={markdown}
      onChange={setMarkdown}
    />
  );
}

function CommentStarter() {
  const [comments, setComments] = React.useState(COMMENT_THREAD);

  const handleSubmit = (payload: CommentSubmitPayload) => {
    setComments((current) => [
      ...current,
      {
        attachments: payload.attachments.map((file) => file.name),
        author: 'You',
        id: `c-${Date.now()}`,
        initials: 'YO',
        text: payload.text,
        timestamp: 'Just now',
      },
    ]);
  };

  return (
    <div className="flex h-full flex-col-reverse overflow-y-auto overscroll-contain bg-muted/30 px-4 py-6 sm:px-8 dark:bg-background">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
        <ol className="flex flex-col gap-3">
          {comments.map((comment) => (
            <li
              key={comment.id}
              className="flex items-start gap-3 rounded-xl border bg-card p-3.5 text-sm shadow-2xs"
            >
              <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
                {comment.initials}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-card-foreground">
                    {comment.author}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {comment.timestamp}
                  </span>
                </div>
                {comment.text ? (
                  <p className="mt-1 whitespace-pre-wrap text-foreground">
                    {comment.text}
                  </p>
                ) : null}
                {comment.attachments.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {comment.attachments.map((name, index) => (
                      <span
                        // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Posted comment attachment lists are immutable.
                        key={`${name}-${index}`}
                        className="inline-flex max-w-52 items-center gap-1 rounded-md border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                      >
                        <FileTextIcon className="size-3 shrink-0" />
                        <MiddleTruncate>{name}</MiddleTruncate>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
        <LazyCommentEditor onSubmit={handleSubmit} />
      </div>
    </div>
  );
}

function StarterCanvas({ id }: { id: HomeStarterId }) {
  switch (id) {
    case 'ai': {
      return <LazyAiEditor showSettings={false} />;
    }
    case 'basic': {
      return (
        <div className="h-full bg-muted/30 p-4 sm:p-8 dark:bg-background">
          <LazyBasicEditor
            className="mx-auto h-full min-h-0 max-w-3xl"
            initialValue={BASIC_VALUE}
          />
        </div>
      );
    }
    case 'comment': {
      return <CommentStarter />;
    }
    case 'markdown': {
      return <MarkdownStarter />;
    }
    case 'paged': {
      return <LazyPagedEditor className="h-full" />;
    }
    default: {
      return (
        <div className="flex h-full flex-col overflow-y-auto overscroll-contain bg-muted/30 px-4 py-6 sm:px-8 dark:bg-background">
          <div className="my-auto w-full">
            <LazyPromptComposer initialMessages={PROMPT_MESSAGES} />
          </div>
        </div>
      );
    }
  }
}

function InstallCommandButton({
  command,
  locale,
  registry,
}: {
  command: string;
  locale: Locale;
  registry: string;
}) {
  const copy = COPY[locale];
  const [status, setStatus] = React.useState<'blocked' | 'copied' | 'idle'>(
    'idle'
  );

  React.useEffect(() => {
    if (status === 'idle') return undefined;

    const timeout = window.setTimeout(() => setStatus('idle'), 2000);

    return () => window.clearTimeout(timeout);
  }, [status]);

  return (
    <button
      aria-label={copy.copyCommand}
      className="group inline-flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md border bg-muted/40 px-2.5 text-xs transition-colors hover:bg-muted motion-reduce:transition-none pointer-coarse:h-10"
      data-slot="starter-install"
      type="button"
      onClick={async () => {
        setStatus(
          (await copyToClipboardWithMeta(command)) ? 'copied' : 'blocked'
        );
      }}
    >
      <code className="min-w-0 truncate font-mono text-foreground">
        <span className="hidden sm:inline">{command}</span>
        <span className="sm:hidden">{`add @plate/${registry}`}</span>
      </code>
      <span
        aria-live="polite"
        className={cn(
          'inline-flex shrink-0 items-center gap-1 font-medium',
          status === 'blocked' ? 'text-destructive' : 'text-muted-foreground'
        )}
        role="status"
      >
        {status === 'copied' ? (
          <>
            <CheckIcon className="size-3.5" />
            {copy.copied}
          </>
        ) : status === 'blocked' ? (
          copy.blocked
        ) : (
          <CopyIcon className="size-3.5 group-hover:text-foreground" />
        )}
      </span>
    </button>
  );
}

export function HomeStartersShowcase({
  locale,
  onShowTemplates,
  starterId,
}: {
  locale: Locale;
  onShowTemplates: () => void;
  starterId: HomeStarterId;
}) {
  const copy = COPY[locale];
  const starter =
    HOME_STARTERS.find((item) => item.id === starterId) ?? HOME_STARTERS[0];

  return (
    <section
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-background text-foreground shadow-xs"
      data-slot="home-starter-frame"
      data-starter={starter.id}
    >
      <header className="flex flex-col gap-2 border-b px-3 py-2 sm:min-h-12 sm:flex-row sm:items-center sm:gap-4 sm:px-4">
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h2 className="shrink-0 text-sm font-semibold tracking-tight">
            {starter.label[locale]}
          </h2>
          <p className="min-w-0 truncate text-sm text-muted-foreground">
            {starter.value[locale]}
          </p>
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          <InstallCommandButton
            command={`npx shadcn@latest add @plate/${starter.registry}`}
            locale={locale}
            registry={starter.registry}
          />
          <Button
            asChild
            className="h-8 shrink-0 rounded-md px-2.5 text-xs shadow-none pointer-coarse:h-10"
            size="sm"
            variant="outline"
          >
            <Link
              href={hrefWithLocale(
                `/create?editor=${starter.registry}`,
                locale
              )}
            >
              <span className="hidden sm:inline">{copy.customize}</span>
              <span className="sm:hidden">/create</span>
              <ArrowRightIcon className="size-3.5" />
            </Link>
          </Button>
        </div>
      </header>

      <div
        className="h-[520px] min-h-0 sm:h-[580px] lg:h-[620px]"
        data-slot="home-starter-canvas"
      >
        <StarterCanvas key={starter.id} id={starter.id} />
      </div>

      <footer className="flex flex-col gap-1.5 border-t bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-4 dark:bg-muted/20">
        <p>{copy.free}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-medium">
          <button
            className="inline-flex cursor-pointer items-center gap-1 text-foreground underline-offset-4 hover:underline pointer-coarse:min-h-10"
            type="button"
            onClick={onShowTemplates}
          >
            {copy.pro}
            <ArrowRightIcon className="size-3" />
          </button>
          <Link
            className="inline-flex items-center gap-1 text-foreground underline-offset-4 hover:underline pointer-coarse:min-h-10"
            href={hrefWithLocale('/pricing#business-deliverables', locale)}
          >
            {copy.business}
            <ArrowRightIcon className="size-3" />
          </Link>
        </div>
      </footer>
    </section>
  );
}
