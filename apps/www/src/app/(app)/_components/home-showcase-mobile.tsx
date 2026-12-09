import {
  ArrowRightIcon,
  BoldIcon,
  CheckIcon,
  HighlighterIcon,
  ItalicIcon,
  ListIcon,
  UnderlineIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import { HOME_STARTERS, type HomeStarterId } from './home-starters-showcase';

const COPY = {
  cn: {
    accept: '接受',
    aiPrompt: '让 AI 精简本节',
    askAi: '问 AI',
    create: '在 /create 中自定义',
    docBody: {
      after: '，无需自定义 CSS。',
      bold: '无头插件',
      highlight: 'token 驱动的 UI',
      lead: '组合',
      sep: '、',
      tail: ' 与 ',
    },
    docTitle: 'Plate 架构',
    highlights: [
      {
        description: '嵌入文档的无限白板，以及锚定文本的手写批注。',
        id: 'canvas',
        title: 'Board 与 Ink',
      },
      {
        description: '带类型列、状态标签与双向同步区块的数据库表格。',
        id: 'tables',
        title: '关系型表格',
      },
      {
        description: '智能体起草与编辑，并嵌入沙箱化的实时区块。',
        id: 'agents',
        title: 'AI 智能体与 Live Blocks',
      },
    ],
    owner: '负责人',
    publish: '发布',
    spec: 'Q4 发布规范',
    startersDescription: '6 个免费 MIT 起步编辑器，点按即可实时编辑。',
    startersTitle: '免费起步编辑器',
    target: '目标 11 月 27 日',
    tasks: [
      '交付 ui-sdk、Base UI 与 Radix 编辑器套件',
      '检查浅色、深色与 RTL 对比度',
    ],
  },
  en: {
    accept: 'Accept',
    aiPrompt: 'Tighten this section',
    askAi: 'Ask AI',
    create: 'Customize in /create',
    docBody: {
      after: ' without custom CSS.',
      bold: 'headless plugins',
      highlight: 'token-driven UI',
      lead: 'Compose ',
      sep: ', ',
      tail: ', and ',
    },
    docTitle: 'Plate architecture',
    highlights: [
      {
        description:
          'An infinite whiteboard inside the doc, plus pen markup anchored to text.',
        id: 'canvas',
        title: 'Board & Ink',
      },
      {
        description: 'Typed columns, status pills, and two-way synced blocks.',
        id: 'tables',
        title: 'Relational Tables',
      },
      {
        description: 'Agents draft, edit, and embed sandboxed live blocks.',
        id: 'agents',
        title: 'AI Agents & Live Blocks',
      },
    ],
    owner: 'Owner',
    publish: 'Publish',
    spec: 'Q4 Release Spec',
    startersDescription: 'Six free MIT editors. Tap one to edit it live.',
    startersTitle: 'Free starters',
    target: 'Target Nov 27',
    tasks: [
      'Ship ui-sdk, Base UI, and Radix editor kits',
      'Verify light, dark, and RTL contrast',
    ],
  },
} as const;

type HighlightId = (typeof COPY)['en']['highlights'][number]['id'];

const TOOLBAR_ITEMS = [
  { Icon: BoldIcon, id: 'bold' },
  { Icon: ItalicIcon, id: 'italic' },
  { Icon: UnderlineIcon, id: 'underline' },
  { Icon: HighlighterIcon, id: 'highlight' },
  { Icon: ListIcon, id: 'list' },
];

export function HomeShowcaseMobile({
  locale,
  onOpenStarter,
}: {
  locale: 'cn' | 'en';
  onOpenStarter: (id: HomeStarterId) => void;
}) {
  const copy = COPY[locale];

  return (
    <div className="flex flex-col gap-3" data-slot="home-showcase-mobile">
      <section
        className="flex flex-col gap-3 rounded-xl border bg-card p-3 text-card-foreground shadow-xs"
        data-slot="home-showcase-mobile-starters"
      >
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold tracking-tight">
            {copy.startersTitle}
          </h3>
          <p className="text-xs text-pretty text-muted-foreground">
            {copy.startersDescription}
          </p>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {HOME_STARTERS.map((starter) => (
            <button
              key={starter.id}
              className="flex h-10 cursor-pointer items-center justify-center rounded-lg border bg-background px-2 text-xs font-medium transition-colors hover:bg-muted active:bg-muted motion-reduce:transition-none"
              type="button"
              onClick={() => onOpenStarter(starter.id)}
            >
              {starter.label[locale]}
            </button>
          ))}
        </div>
        <Link
          className="inline-flex min-h-10 items-center gap-1 self-start text-xs font-medium text-foreground underline-offset-4 hover:underline"
          href={hrefWithLocale('/create', locale)}
        >
          {copy.create}
          <ArrowRightIcon className="size-3" />
        </Link>
      </section>

      <article className="overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex shrink-0 -space-x-1.5">
              <span className="flex size-6 items-center justify-center rounded-full border-2 border-card bg-sky-700 text-xs font-medium text-white">
                A
              </span>
              <span className="flex size-6 items-center justify-center rounded-full border-2 border-card bg-violet-700 text-xs font-medium text-white">
                B
              </span>
            </div>
            <span className="truncate text-xs font-medium text-muted-foreground">
              {copy.spec}
            </span>
          </div>
          <span className="inline-flex h-6 shrink-0 items-center rounded-md bg-primary px-2 text-xs font-medium text-primary-foreground">
            {copy.publish}
          </span>
        </div>

        <div className="flex items-center gap-0.5 border-b px-2 py-1 text-muted-foreground">
          {TOOLBAR_ITEMS.map(({ Icon, id }) => (
            <span
              key={id}
              className={cn(
                'flex size-7 items-center justify-center rounded-md',
                id === 'bold' && 'bg-muted text-foreground'
              )}
            >
              <Icon className="size-3.5" />
            </span>
          ))}
          <span className="ml-auto inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-foreground">
            <PlateAiIcon className="size-3.5" />
            {copy.askAi}
          </span>
        </div>

        <div className="flex flex-col gap-3 px-4 pt-4 pb-3">
          <h3 className="text-lg font-semibold tracking-tight">
            {copy.docTitle}
          </h3>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>{copy.owner}</span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-medium text-foreground">
              @Alice Chen
            </span>
            <span aria-hidden>·</span>
            <span className="rounded-md border px-1.5 py-0.5">
              {copy.target}
            </span>
          </div>
          <p className="text-sm leading-relaxed">
            {copy.docBody.lead}
            <strong className="font-semibold">{copy.docBody.bold}</strong>
            {copy.docBody.sep}
            <mark className="rounded-sm bg-amber-200/80 px-0.5 text-foreground dark:bg-amber-400/30">
              {copy.docBody.highlight}
            </mark>
            {copy.docBody.tail}
            <code className="rounded bg-muted px-1 py-px font-mono text-[0.85em]">
              createEditor()
            </code>
            {copy.docBody.after}
          </p>
          <ul className="flex flex-col gap-2 text-sm">
            {copy.tasks.map((task, index) => {
              const done = index === 0;

              return (
                <li key={task} className="flex items-start gap-2">
                  <span
                    className={cn(
                      'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border',
                      done &&
                        'border-primary bg-primary text-primary-foreground'
                    )}
                  >
                    {done && <CheckIcon className="size-3" />}
                  </span>
                  <span
                    className={cn(
                      'min-w-0',
                      done && 'text-muted-foreground line-through'
                    )}
                  >
                    {task}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center gap-2 rounded-lg border bg-background px-2.5 py-2 text-xs shadow-xs">
            <PlateAiIcon className="size-3.5 shrink-0 text-foreground" />
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {copy.aiPrompt}
            </span>
            <span className="shrink-0 rounded-md bg-foreground px-2 py-0.5 font-medium text-background">
              {copy.accept}
            </span>
          </div>
        </div>
      </article>

      {copy.highlights.map((item) => (
        <article
          key={item.id}
          className="flex items-center gap-3 rounded-xl border bg-card p-3 text-card-foreground shadow-xs"
          data-slot="home-showcase-mobile-highlight"
        >
          <div
            aria-hidden
            className="relative h-14 w-16 shrink-0 overflow-hidden rounded-lg border bg-muted/60"
          >
            <HighlightVisual id={item.id} />
          </div>
          <div className="flex min-w-0 flex-col gap-0.5">
            <h3 className="text-sm font-semibold tracking-tight">
              {item.title}
            </h3>
            <p className="text-xs text-pretty text-muted-foreground">
              {item.description}
            </p>
          </div>
        </article>
      ))}
    </div>
  );
}

function HighlightVisual({ id }: { id: HighlightId }) {
  if (id === 'canvas') {
    return (
      <div
        className="absolute inset-0 bg-background"
        style={{
          backgroundImage:
            'radial-gradient(var(--border) 1px, transparent 1px)',
          backgroundSize: '8px 8px',
        }}
      >
        <span className="absolute top-2 left-2 h-5 w-7 rounded-sm border border-amber-500/40 bg-amber-200 dark:bg-amber-400/40" />
        <span className="absolute right-2 bottom-2 size-5 rounded-full border-2 border-foreground/50" />
        <svg
          className="absolute inset-0 size-full text-sky-600 dark:text-sky-400"
          fill="none"
          viewBox="0 0 64 56"
        >
          <path
            d="M10 40 C 20 30, 30 46, 44 34"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="2"
          />
        </svg>
      </div>
    );
  }

  if (id === 'tables') {
    return (
      <div className="absolute inset-1.5 flex flex-col gap-1 rounded-md bg-background p-1.5">
        {['bg-emerald-500/80', 'bg-amber-500/80', 'bg-muted-foreground/40'].map(
          (tone) => (
            <div key={tone} className="flex items-center gap-1">
              <span className="h-1.5 flex-1 rounded-full bg-foreground/20" />
              <span className={cn('h-2 w-4 rounded-full', tone)} />
            </div>
          )
        )}
      </div>
    );
  }

  return (
    <div className="absolute inset-1.5 flex flex-col justify-between rounded-md bg-background p-1.5">
      <div className="flex items-center gap-1">
        <span className="size-1.5 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" />
        <span className="h-1.5 flex-1 rounded-full bg-foreground/20" />
      </div>
      <div className="flex h-5 items-end gap-0.5">
        {['h-2', 'h-3', 'h-2.5', 'h-4', 'h-5'].map((height) => (
          <span
            key={height}
            className={cn('flex-1 rounded-sm bg-foreground/70', height)}
          />
        ))}
      </div>
    </div>
  );
}
