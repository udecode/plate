import { ArrowRightIcon, CheckIcon, SparklesIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { cn } from '@/lib/utils';

type Locale = 'cn' | 'en';

type CapabilityId =
  | 'ai'
  | 'collaboration'
  | 'export'
  | 'guardrails'
  | 'ink'
  | 'synced';

const COPY = {
  cn: {
    demo: '在线演示',
    description: '六项生产级能力，可直接打开、查看并复制到你的代码库。',
    docs: '文档',
    eyebrow: 'Plate v2 能力',
    heading: '为真实的文档应用而构建',
  },
  en: {
    demo: 'Live demo',
    description:
      'Six production capabilities you can open, inspect, and copy directly into your codebase.',
    docs: 'Docs',
    eyebrow: 'Plate v2 capabilities',
    heading: 'Built for real document apps',
  },
} as const;

const CAPABILITIES: ReadonlyArray<{
  demo?: string;
  description: Record<Locale, string>;
  docs: { label?: string; path: string };
  id: CapabilityId;
  more?: { label: string; path: string };
  title: Record<Locale, string>;
}> = [
  {
    description: {
      cn: '可自托管的原生同步、在线光标、离线重放与 Cloudflare DO 房间。',
      en: 'Self-hostable native sync, presence cursors, offline replay, and Cloudflare DO rooms.',
    },
    docs: { path: '/docs/examples/collaboration-example' },
    id: 'collaboration',
    title: { cn: '实时协作', en: 'Real-time Collaboration' },
  },
  {
    description: {
      cn: '锚定在文本上的手写批注，以及嵌入文档的无限白板。',
      en: 'Freehand pen markup anchored to text plus an inline infinite whiteboard inside your document.',
    },
    docs: { label: 'Board', path: '/docs/board' },
    id: 'ink',
    more: { label: 'Ink', path: '/docs/ink' },
    title: { cn: 'Ink 与白板', en: 'Ink & Whiteboard' },
  },
  {
    demo: '/blocks/synced-block-demo',
    description: {
      cn: '双向同步的区块、投票表格与状态追踪，基于多根 Plite 文档。',
      en: 'Two-way synced portals, voting tables, and status trackers backed by multi-root Plite documents.',
    },
    docs: { path: '/docs/roots' },
    id: 'synced',
    title: { cn: '同步区块', en: 'Synced Blocks' },
  },
  {
    demo: '/blocks/guardrails-demo',
    description: {
      cn: '抗规避的违规用语检查、带校验和的 DLP 检测器与一键内联修复。',
      en: 'Evasion-resistant banned-claim linting, checksummed DLP detectors, and one-click inline fixes.',
    },
    docs: { path: '/docs/lint' },
    id: 'guardrails',
    title: { cn: '合规护栏', en: 'Compliance Guardrails' },
  },
  {
    demo: '/blocks/emailpress-demo',
    description: {
      cn: '一次编写，输出 Outlook/Gmail 表格 HTML、DOCX、Markdown 与可验证的合规 PDF。',
      en: 'Single-source authoring to Outlook/Gmail table HTML, DOCX, Markdown, and attested compliance PDFs.',
    },
    docs: { path: '/docs/examples/export' },
    id: 'export',
    title: { cn: 'EmailPress 与导出', en: 'EmailPress & Export' },
  },
  {
    description: {
      cn: '流式内联编辑、可追踪的 AI 建议、BYOK 模型，以及面向编码智能体的 WebMCP 钩子。',
      en: 'Streaming inline edits, tracked AI suggestions, BYOK models, and WebMCP hooks for coding agents.',
    },
    docs: { path: '/docs/ai' },
    id: 'ai',
    title: { cn: 'AI 协同写作与智能体', en: 'AI Co-Authoring & Agents' },
  },
];

export function HomeCapabilities({ locale }: { locale: Locale }) {
  const copy = COPY[locale];
  const prefix = locale === 'cn' ? '/cn' : '';

  return (
    <section
      className="container-wrapper border-t border-border/60 bg-background"
      data-slot="home-capabilities"
    >
      <div className="container max-w-screen-xl px-4 py-14 md:px-6 md:py-20">
        <div className="mb-8 flex max-w-2xl flex-col gap-2 md:mb-10">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {copy.eyebrow}
          </span>
          <h2 className="text-2xl font-semibold tracking-tight text-balance md:text-3xl">
            {copy.heading}
          </h2>
          <p className="text-sm text-pretty text-muted-foreground md:text-base">
            {copy.description}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {CAPABILITIES.map((item) => (
            <article
              key={item.id}
              className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground"
              data-slot="capability-card"
            >
              <div
                aria-hidden
                className="relative h-36 overflow-hidden border-b bg-muted/50"
              >
                <Specimen id={item.id} />
              </div>
              <div className="flex flex-1 flex-col gap-1.5 p-5">
                <h3 className="font-semibold tracking-tight">
                  {item.title[locale]}
                </h3>
                <p className="text-sm text-pretty text-muted-foreground">
                  {item.description[locale]}
                </p>
                <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 pt-3 text-sm">
                  <CardLink
                    href={`${prefix}${item.docs.path}`}
                    label={item.docs.label ?? copy.docs}
                  />
                  {item.more && (
                    <CardLink
                      href={`${prefix}${item.more.path}`}
                      label={item.more.label}
                    />
                  )}
                  {item.demo && (
                    <Link
                      className="ml-auto inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      href={{ pathname: item.demo }}
                      prefetch={false}
                    >
                      <span className="size-1.5 rounded-full bg-emerald-500" />
                      {copy.demo}
                    </Link>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

function CardLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      className="inline-flex h-6 items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
      href={{ pathname: href }}
    >
      {label}
      <ArrowRightIcon className="size-3.5" />
    </Link>
  );
}

function Bar({ className }: { className?: string }) {
  return (
    <div className={cn('h-1.5 rounded-full bg-foreground/10', className)} />
  );
}

function Paper({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'absolute rounded-md border bg-background p-3 shadow-xs',
        className
      )}
    >
      {children}
    </div>
  );
}

function Specimen({ id }: { id: CapabilityId }) {
  switch (id) {
    case 'collaboration': {
      return (
        <Paper className="inset-x-6 top-5 bottom-0 rounded-b-none border-b-0">
          <div className="mb-5 flex items-center justify-between">
            <div className="flex -space-x-1.5">
              {['bg-sky-500/70', 'bg-violet-500/70', 'bg-foreground/30'].map(
                (tone) => (
                  <span
                    key={tone}
                    className={cn(
                      'size-5 rounded-full border-2 border-background',
                      tone
                    )}
                  />
                )
              )}
            </div>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <span className="size-1.5 rounded-full bg-emerald-500" />
              Synced
            </span>
          </div>
          <div className="flex flex-col gap-5">
            <div className="flex items-center gap-1">
              <Bar className="w-2/5" />
              <Cursor color="bg-sky-500" name="Felix" />
              <Bar className="w-1/4" />
            </div>
            <div className="flex items-center gap-1">
              <Bar className="w-3/5" />
              <Cursor color="bg-violet-500" name="Mia" />
            </div>
            <Bar className="w-4/5" />
          </div>
        </Paper>
      );
    }
    case 'ink': {
      return (
        <>
          <Paper className="top-5 bottom-0 left-6 w-[46%] rounded-b-none border-b-0">
            <div className="flex flex-col gap-2.5">
              <Bar className="w-full" />
              <Bar className="w-4/5" />
              <Bar className="w-11/12" />
            </div>
            <svg
              className="absolute inset-0 size-full text-foreground/70"
              fill="none"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
            >
              <path
                d="M10 30 C 30 22, 55 36, 88 26"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
              <path
                d="M70 48 C 84 40, 94 54, 82 62 C 70 70, 62 56, 74 50"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </Paper>
          <div
            className="absolute top-5 right-6 bottom-0 w-[38%] rounded-t-md border border-b-0 bg-background"
            style={{
              backgroundImage:
                'radial-gradient(var(--border) 1px, transparent 1px)',
              backgroundSize: '10px 10px',
            }}
          >
            <span className="absolute top-4 left-3 h-7 w-10 rounded-sm border bg-amber-200/70 dark:bg-amber-400/25" />
            <span className="absolute top-10 right-3 h-6 w-8 rounded-full border-2 border-foreground/40" />
            <span className="absolute top-[30px] left-[52px] h-px w-6 rotate-12 bg-foreground/40" />
          </div>
        </>
      );
    }
    case 'synced': {
      return (
        <>
          {['left-6', 'right-6'].map((side) => (
            <Paper
              key={side}
              className={cn(
                'top-5 bottom-0 w-[40%] rounded-b-none border-b-0',
                side
              )}
            >
              <Bar className="mb-2.5 w-2/3 bg-foreground/20" />
              <div className="rounded border border-dashed border-foreground/25 p-1.5">
                <div className="mb-1.5 flex items-center gap-1 text-xs text-muted-foreground">
                  <span className="size-1.5 rounded-full bg-sky-500" />
                  Status
                </div>
                <div className="flex gap-1">
                  <span className="h-3 flex-1 rounded-sm bg-emerald-500/20" />
                  <span className="h-3 flex-1 rounded-sm bg-foreground/10" />
                </div>
              </div>
            </Paper>
          ))}
          <svg
            className="absolute top-1/2 left-1/2 h-4 w-12 -translate-x-1/2 text-muted-foreground"
            fill="none"
            viewBox="0 0 48 16"
          >
            <path
              d="M2 8 H46 M40 3 L46 8 L40 13 M8 3 L2 8 L8 13"
              stroke="currentColor"
              strokeDasharray="3 3"
              strokeLinecap="round"
              strokeWidth="1.5"
            />
          </svg>
        </>
      );
    }
    case 'guardrails': {
      return (
        <Paper className="inset-x-6 top-5 bottom-0 rounded-b-none border-b-0">
          <p className="text-xs leading-relaxed text-muted-foreground">
            Our fund offers{' '}
            <span className="text-foreground underline decoration-red-500 decoration-wavy underline-offset-2">
              guaranteed returns
            </span>{' '}
            for every investor.
          </p>
          <div className="absolute top-12 left-10 w-48 rounded-md border bg-popover p-2 text-xs shadow-md">
            <div className="mb-1 font-medium text-red-600 dark:text-red-400">
              Banned claim
            </div>
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
              <span className="truncate">
                Use &quot;historical returns&quot;
              </span>
              <span className="rounded bg-foreground px-1.5 py-px text-background">
                Fix
              </span>
            </div>
          </div>
        </Paper>
      );
    }
    case 'export': {
      return (
        <div className="absolute inset-0 flex items-center gap-3 px-6">
          <div className="h-24 w-20 shrink-0 rounded-md border bg-background p-2.5 shadow-xs">
            <div className="flex flex-col gap-1.5">
              <Bar className="w-2/3 bg-foreground/20" />
              <Bar className="w-full" />
              <Bar className="w-4/5" />
              <Bar className="w-full" />
            </div>
          </div>
          <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" />
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
            {['HTML', 'DOCX', 'MD', 'PDF'].map((format) => (
              <span
                key={format}
                className="flex items-center justify-between gap-1 rounded-md border bg-background px-2 py-1.5 font-mono text-xs shadow-xs"
              >
                {format}
                <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
              </span>
            ))}
          </div>
        </div>
      );
    }
    default: {
      return (
        <Paper className="inset-x-6 top-5 bottom-0 rounded-b-none border-b-0">
          <div className="flex flex-col gap-2">
            <Bar className="w-11/12" />
            <p className="text-xs leading-relaxed">
              <span className="text-muted-foreground line-through decoration-red-500/70">
                manual DOM edits
              </span>{' '}
              <span className="rounded-sm bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                typed schema transactions
              </span>
              <span className="ml-0.5 inline-block h-3 w-px animate-pulse bg-foreground align-middle" />
            </p>
          </div>
          <div className="absolute inset-x-3 bottom-3 flex items-center gap-1.5 rounded-md border bg-background px-2 py-1.5 text-xs text-muted-foreground shadow-xs">
            <SparklesIcon className="size-3 text-foreground" />
            <span className="flex-1 truncate">AI suggestion</span>
            <span className="rounded bg-foreground px-1.5 py-px text-background">
              Accept
            </span>
          </div>
        </Paper>
      );
    }
  }
}

function Cursor({ color, name }: { color: string; name: string }) {
  return (
    <span className={cn('relative h-3 w-px shrink-0', color)}>
      <span
        className={cn(
          'absolute -top-4 left-0 rounded-sm px-1 text-xs leading-4 font-medium text-white',
          color
        )}
      >
        {name}
      </span>
    </span>
  );
}
