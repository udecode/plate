import {
  ArrowRightIcon,
  CheckIcon,
  Link2Icon,
  LockIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { HomeCopyButton } from './home-copy-button';

type Locale = 'cn' | 'en';

type CapabilityId =
  | 'ai'
  | 'canvas'
  | 'collaboration'
  | 'export'
  | 'guardrails'
  | 'tables';

const COPY = {
  cn: {
    bases: {
      browseBlocks: '浏览区块',
      copy: '复制',
      description:
        '复制即拥有的 shadcn UI，默认基于 ui-sdk，也支持 Base UI 与 Radix。',
      openBuilder: '打开构建器',
      title: '注册表与基座',
    },
    closing: {
      compare: '编辑器架构对比',
      lead: '免费 MIT 起步。Pro 与 Business 均可自托管，零 Plate 托管、零客户 PII。',
      pricing: '定价',
    },
    demo: '在线演示',
    description: '六项生产级能力，可直接打开、查看并复制到你的代码库。',
    docs: '文档',
    eyebrow: 'Plate 能力',
    heading: '为真实的文档应用而构建',
  },
  en: {
    bases: {
      browseBlocks: 'Browse blocks',
      copy: 'Copy',
      description:
        'Copy-owned shadcn UI on ui-sdk (default), Base UI, or Radix.',
      openBuilder: 'Open builder',
      title: 'Registry & Bases',
    },
    closing: {
      compare: 'Compare editor architectures',
      lead: 'Start free on MIT. Pro and Business run on your own servers with zero Plate hosting and zero customer PII.',
      pricing: 'Pricing',
    },
    demo: 'Live demo',
    description:
      'Production capabilities you can open, inspect, and copy directly into your codebase.',
    docs: 'Docs',
    eyebrow: 'Plate capabilities',
    heading: 'Built for real document apps',
  },
} as const;

/** Column spans on the six-column bento, in reading order. */
const SPANS: Record<CapabilityId, string> = {
  ai: 'lg:col-span-3',
  canvas: 'lg:col-span-2',
  collaboration: 'lg:col-span-3',
  export: 'lg:col-span-2',
  guardrails: 'lg:col-span-2',
  tables: 'lg:col-span-3',
};

const CAPABILITIES: ReadonlyArray<{
  demo: string;
  description: Record<Locale, string>;
  docs: ReadonlyArray<{ label?: string; path: string }>;
  id: CapabilityId;
  title: Record<Locale, string>;
}> = [
  {
    demo: '/blocks/agent-starter-demo',
    description: {
      cn: '流式 AI 编辑以可追踪建议落地，智能体还能在文档中嵌入 Live Blocks 与沙箱化 MCP Apps。',
      en: 'Streaming AI edits land as tracked suggestions, and agents embed Live Blocks and sandboxed MCP Apps.',
    },
    docs: [
      { path: '/docs/ai' },
      { label: 'Live Blocks', path: '/docs/live-block' },
    ],
    id: 'ai',
    title: {
      cn: 'AI 智能体、Live Blocks 与 MCP Apps',
      en: 'AI Agents, Live Blocks & MCP Apps',
    },
  },
  {
    demo: '/blocks/collaboration-demo',
    description: {
      cn: 'MIT 原生同步、在线光标与离线重放，另含 Pro Cloudflare DO 房间与端到端加密中继。',
      en: 'MIT native sync, presence cursors, offline replay, plus Pro Cloudflare DO rooms and E2EE relays.',
    },
    docs: [
      { path: '/docs/sync' },
      { label: 'Local sync', path: '/docs/local-sync' },
    ],
    id: 'collaboration',
    title: { cn: '实时协作与 E2EE', en: 'Real-time Sync & E2EE' },
  },
  {
    demo: '/blocks/guardrails-demo',
    description: {
      cn: '抗规避的违规用语检查、带校验和的 DLP 检测器与一键内联修复。',
      en: 'Evasion-resistant banned-claim linting, checksummed DLP detectors, and one-click inline fixes.',
    },
    docs: [{ path: '/docs/lint' }],
    id: 'guardrails',
    title: { cn: '合规护栏', en: 'Compliance Guardrails' },
  },
  {
    demo: '/blocks/emailpress-demo',
    description: {
      cn: '一次编写，输出 Outlook/Gmail 邮件 HTML、DOCX、Markdown 与 Business 合规 PDF。',
      en: 'Write once and export to Outlook/Gmail HTML, DOCX, Markdown, and Business compliance PDFs.',
    },
    docs: [
      { path: '/docs/serializing' },
      { label: 'Compliance PDF', path: '/docs/business/compliance-pdf' },
    ],
    id: 'export',
    title: {
      cn: 'EmailPress 与多格式导出',
      en: 'EmailPress & Multi-Format Export',
    },
  },
  {
    demo: '/blocks/board-demo',
    description: {
      cn: '嵌入文档的无限白板，以及始终锚定文本的手写批注。',
      en: 'An infinite whiteboard inside the document, plus pen markup that stays anchored to text.',
    },
    docs: [
      { label: 'Board', path: '/docs/board' },
      { label: 'Ink', path: '/docs/ink' },
    ],
    id: 'canvas',
    title: { cn: 'Board 白板与 Ink 手写', en: 'Board & Ink Canvas' },
  },
  {
    demo: '/blocks/vault-bridge-workbench-demo',
    description: {
      cn: '本地优先的多文档工作区，含类型化表格、同步区块，以及与真实 .md 文件双向同步的 Markdown 库。',
      en: 'Local-first multi-doc workspaces with typed tables, synced blocks, and a vault that two-way syncs real .md files.',
    },
    docs: [
      { label: 'Workspace', path: '/docs/workspace' },
      { label: 'Markdown', path: '/docs/markdown' },
    ],
    id: 'tables',
    title: {
      cn: '工作区、表格与 Markdown 库',
      en: 'Workspace, Tables & Markdown Vault',
    },
  },
];

export function HomeCapabilities({ locale }: { locale: Locale }) {
  const copy = COPY[locale];

  return (
    <section
      className="container-wrapper border-t border-border/60 bg-background"
      data-slot="home-capabilities"
    >
      <div className="mx-auto w-full max-w-[1400px] px-2 pt-10 pb-14 md:px-4 md:pt-14 md:pb-20">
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

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-6">
          {CAPABILITIES.map((item) => (
            <article
              key={item.id}
              className={cn(
                'flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground',
                SPANS[item.id]
              )}
              data-slot="capability-card"
            >
              <div
                aria-hidden
                className="relative h-40 overflow-hidden border-b bg-muted/60 dark:bg-muted/30"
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
                <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 pt-3 text-sm sm:gap-x-4">
                  {item.docs.map((doc) => (
                    <CardLink
                      key={doc.path}
                      href={hrefWithLocale(doc.path, locale)}
                      label={doc.label ?? copy.docs}
                    />
                  ))}
                  <Link
                    className="group/demo extend-touch-target ml-auto inline-flex h-6 items-center gap-1.5 rounded-full border bg-background px-2.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-foreground/25 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
                    href={hrefWithLocale(item.demo, locale)}
                    prefetch={false}
                  >
                    <span className="size-1.5 rounded-full bg-emerald-500" />
                    {copy.demo}
                    <ArrowRightIcon className="size-3 text-muted-foreground transition-[color,transform] duration-150 group-hover/demo:translate-x-0.5 group-hover/demo:text-foreground motion-reduce:transition-none motion-reduce:group-hover/demo:translate-x-0" />
                  </Link>
                </div>
              </div>
            </article>
          ))}

          <article
            className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground md:col-span-2 md:grid md:grid-cols-2 lg:col-span-3 lg:flex lg:flex-col"
            data-slot="home-capabilities-bases"
          >
            <div className="relative h-40 overflow-hidden border-b bg-muted/60 md:h-auto md:border-r md:border-b-0 lg:h-40 lg:border-r-0 lg:border-b dark:bg-muted/30">
              <Sheet className="inset-x-5 top-5 bottom-0 flex flex-col justify-center gap-1.5 rounded-b-none border-b-0 font-mono text-xs">
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 leading-4">
                    <span
                      aria-hidden
                      className="text-muted-foreground select-none"
                    >
                      ${' '}
                    </span>
                    npx shadcn@latest add{' '}
                    <span className="whitespace-nowrap">@plate/editor-kit</span>
                  </p>
                  <HomeCopyButton
                    className="font-sans sm:min-w-[5.25rem]"
                    command="npx shadcn@latest add @plate/editor-kit"
                    label={copy.bases.copy}
                    locale={locale}
                    slot="bases-install"
                  />
                </div>
                {['ui-sdk', 'Base UI', 'Radix'].map((base, index) => (
                  <p
                    key={base}
                    className="flex items-center gap-2 text-muted-foreground"
                  >
                    <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
                    {base}
                    {index === 0 && (
                      <span className="rounded border px-1 font-sans text-xs/4">
                        default
                      </span>
                    )}
                  </p>
                ))}
              </Sheet>
            </div>
            <div className="flex flex-1 flex-col gap-1.5 p-5">
              <h3 className="font-semibold tracking-tight">
                {copy.bases.title}
              </h3>
              <p className="text-sm text-pretty text-muted-foreground">
                {copy.bases.description}
              </p>
              <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 pt-3 text-sm">
                <CardLink
                  href={hrefWithLocale('/create', locale)}
                  label={copy.bases.openBuilder}
                />
                <CardLink
                  href={hrefWithLocale('/blocks', locale)}
                  label={copy.bases.browseBlocks}
                />
              </div>
            </div>
          </article>
        </div>

        <div
          className="mt-3 flex flex-col gap-3 rounded-xl border bg-card px-5 py-4 text-sm md:flex-row md:items-center md:justify-between"
          data-slot="home-closing"
        >
          <p className="text-pretty text-muted-foreground">
            {copy.closing.lead}
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 font-medium">
            <Link
              className="inline-flex items-center gap-1 text-foreground underline-offset-4 hover:underline"
              href={hrefWithLocale('/docs/comparison', locale)}
            >
              {copy.closing.compare}
              <ArrowRightIcon className="size-3.5" />
            </Link>
            <Link
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs text-primary-foreground transition-colors hover:bg-primary/90 pointer-coarse:h-10"
              href={hrefWithLocale('/pricing', locale)}
            >
              {copy.closing.pricing}
              <ArrowRightIcon className="size-3.5" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

function CardLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      className="extend-touch-target inline-flex h-6 items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
      href={{ pathname: href }}
    >
      {label}
      <ArrowRightIcon className="size-3.5" />
    </Link>
  );
}

function Bar({ className }: { className?: string }) {
  return (
    <div className={cn('h-1.5 rounded-full bg-foreground/15', className)} />
  );
}

function Sheet({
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

const TABLE_ROWS = [
  {
    owner: 'bg-sky-700',
    status: 'Done',
    task: 'Pricing page',
    tone: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  },
  {
    owner: 'bg-violet-700',
    status: 'Review',
    task: 'Launch email',
    tone: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  },
  {
    owner: 'bg-foreground/40',
    status: 'Todo',
    task: 'Changelog',
    tone: 'bg-muted text-foreground/80',
  },
];

function Specimen({ id }: { id: CapabilityId }) {
  switch (id) {
    case 'ai': {
      return (
        <Sheet className="inset-x-5 top-5 bottom-0 flex flex-col gap-3 rounded-b-none border-b-0 *:shrink-0">
          <p className="truncate text-xs">
            Ship on{' '}
            <span className="text-muted-foreground line-through decoration-red-500/70">
              Friday
            </span>{' '}
            <span className="rounded-sm bg-emerald-500/15 px-0.5 text-emerald-700 dark:text-emerald-300">
              Thursday
            </span>{' '}
            with live metrics
            <span className="ml-0.5 inline-block h-3 w-px animate-pulse bg-foreground align-middle motion-reduce:animate-none" />
          </p>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1.5 rounded-md border bg-card p-2">
              <div className="flex items-center gap-1 text-xs font-medium">
                <span className="size-1.5 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" />
                Live block
              </div>
              <div className="flex h-6 items-end gap-0.5">
                {['h-2', 'h-3.5', 'h-2.5', 'h-5', 'h-6'].map((height) => (
                  <span
                    key={height}
                    className={cn('flex-1 rounded-sm bg-foreground/70', height)}
                  />
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1.5 rounded-md border bg-card p-2">
              <div className="flex items-center gap-1 text-xs font-medium">
                <ShieldCheckIcon className="size-3 text-sky-600 dark:text-sky-400" />
                MCP App
              </div>
              <div className="flex items-center justify-between gap-1">
                <Bar className="flex-1" />
                <span className="rounded bg-foreground px-1.5 py-px text-xs font-medium text-background">
                  Approve
                </span>
              </div>
            </div>
          </div>
        </Sheet>
      );
    }
    case 'canvas': {
      return (
        <>
          <Sheet className="top-5 bottom-0 left-5 w-[46%] rounded-b-none border-b-0">
            <div className="flex flex-col gap-2.5">
              <Bar className="w-full" />
              <Bar className="w-4/5" />
              <Bar className="w-11/12" />
              <Bar className="w-3/5" />
            </div>
            <svg
              className="absolute inset-0 size-full text-sky-600 dark:text-sky-400"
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
                d="M70 52 C 84 44, 94 58, 82 66 C 70 74, 62 60, 74 54"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </Sheet>
          <div
            className="absolute top-5 right-5 bottom-0 w-[40%] rounded-t-md border border-b-0 bg-background"
            style={{
              backgroundImage:
                'radial-gradient(var(--border) 1px, transparent 1px)',
              backgroundSize: '10px 10px',
            }}
          >
            <svg
              className="absolute inset-0 size-full"
              fill="none"
              preserveAspectRatio="xMidYMid meet"
              viewBox="0 0 160 116"
            >
              <rect
                className="fill-amber-200 stroke-amber-500/40 dark:fill-amber-400/40"
                height="32"
                rx="4"
                strokeWidth="1.25"
                width="44"
                x="14"
                y="18"
              />
              <path
                className="stroke-foreground/60"
                d="M58 34 C 82 34, 82 68, 105 68"
                strokeLinecap="round"
                strokeWidth="1.5"
              />
              <path
                className="stroke-foreground/60"
                d="M100 64 L106 68 L100 72"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.5"
              />
              <rect
                className="stroke-foreground/50"
                height="28"
                rx="14"
                strokeWidth="2"
                width="38"
                x="108"
                y="54"
              />
            </svg>
          </div>
        </>
      );
    }
    case 'tables': {
      return (
        <Sheet className="inset-x-5 top-5 bottom-0 rounded-b-none border-b-0 p-0">
          <div className="flex items-center justify-between gap-2 border-b px-2.5 py-1.5 text-xs">
            <span className="truncate font-mono font-medium">
              launch-tracker.md
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-1.5 text-sky-700 dark:text-sky-300">
              <Link2Icon className="size-3" />
              Synced · 2 docs
            </span>
          </div>
          <div className="text-xs">
            <div className="grid grid-cols-[1fr_4.5rem] gap-2 border-b bg-muted/50 px-2.5 py-1 font-medium text-muted-foreground">
              <span>Task</span>
              <span>Status</span>
            </div>
            {TABLE_ROWS.map((row) => (
              <div
                key={row.task}
                className="grid grid-cols-[1fr_4.5rem] items-center gap-2 border-b px-2.5 py-1 last:border-b-0"
              >
                <span className="truncate">{row.task}</span>
                <span
                  className={cn(
                    'w-fit rounded-full px-1.5 font-medium',
                    row.tone
                  )}
                >
                  {row.status}
                </span>
              </div>
            ))}
          </div>
        </Sheet>
      );
    }
    case 'collaboration': {
      return (
        <Sheet className="inset-x-5 top-5 bottom-0 rounded-b-none border-b-0">
          <div className="mb-5 flex items-center justify-between">
            <div className="flex -space-x-1.5">
              {[
                'bg-sky-700',
                'bg-violet-700',
                'bg-neutral-400 dark:bg-neutral-500',
              ].map((tone) => (
                <span
                  key={tone}
                  className={cn(
                    'size-5 rounded-full border-2 border-background',
                    tone
                  )}
                />
              ))}
            </div>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <LockIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
              E2EE · Synced
            </span>
          </div>
          <div className="flex flex-col gap-5">
            <div className="flex items-center gap-1">
              <Bar className="w-2/5" />
              <Cursor color="bg-sky-700" name="Felix" />
              <Bar className="w-1/4" />
            </div>
            <div className="flex items-center gap-1">
              <Bar className="w-3/5" />
              <Cursor color="bg-violet-700" name="Mia" />
            </div>
            <Bar className="w-4/5" />
          </div>
        </Sheet>
      );
    }
    case 'guardrails': {
      return (
        <Sheet className="inset-x-5 top-5 bottom-0 flex flex-col justify-center gap-2 rounded-b-none border-b-0">
          <p className="text-xs leading-relaxed text-muted-foreground">
            Our fund offers{' '}
            <span className="text-foreground underline decoration-red-500 decoration-wavy underline-offset-2">
              guaranteed returns
            </span>{' '}
            for every investor.
          </p>
          <div className="rounded-md border bg-popover p-2 text-xs shadow-sm">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="font-medium text-red-600 dark:text-red-400">
                Banned claim · FINRA 2210
              </span>
              <span className="rounded bg-foreground px-1.5 py-px font-medium text-background">
                Fix
              </span>
            </div>
            <p className="truncate text-muted-foreground">
              Replace with &quot;historical returns&quot;
            </p>
          </div>
        </Sheet>
      );
    }
    default: {
      return (
        <Sheet className="inset-x-5 top-5 bottom-0 flex items-center gap-3 rounded-b-none border-b-0">
          <div className="h-20 w-16 shrink-0 rounded-md border bg-muted/30 p-2">
            <div className="flex flex-col gap-1.5">
              <Bar className="w-2/3 bg-foreground/30" />
              <Bar className="w-full" />
              <Bar className="w-4/5" />
              <Bar className="w-full" />
            </div>
          </div>
          <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" />
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
            {['Email', 'DOCX', 'MD', 'PDF'].map((format) => (
              <span
                key={format}
                className="flex items-center justify-between gap-1 rounded-md border bg-card px-2 py-1.5 font-mono text-xs"
              >
                {format}
                <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
              </span>
            ))}
          </div>
        </Sheet>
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
