'use client';

import {
  ArrowRightIcon,
  CheckIcon,
  ChevronRightIcon,
  FileTextIcon,
  GripVerticalIcon,
  MessageSquareIcon,
  SparklesIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

const COPY = {
  cn: {
    paper: {
      actions: [
        { href: '/cn/pricing', label: '加入 Pro 抢先体验' },
        { href: '/cn/docs/examples/export', label: '导出与 DOCX 文档' },
      ],
      status: '抢先体验',
      features: [
        '原生 DOM 分页（PaginationPlugin）',
        '标尺与页边距',
        '多作者修订建议与评论',
        'DOCX 往返与合规 PDF',
      ],
      subtitle: '原生 DOM 分页、修订审阅与合规导出的分页文档编辑器',
      views: [
        { id: 'paginated', label: '分页' },
        { id: 'suggestions', label: '修订' },
        { id: 'export', label: '导出' },
      ],
    },
    potion: {
      actions: [
        { href: '/cn/pricing', label: '查看 Pro 定价' },
        { href: '/create', label: '在 Create 中自定义' },
      ],
      status: '现已可用',
      features: [
        '嵌套页面与侧边栏树',
        '实时多人在线状态',
        '斜杠命令与拖拽手柄',
        'Cloudflare DO + D1 部署技能',
      ],
      subtitle:
        '基于 Plate beta 的 Notion 风格 AI 工作区，Cloudflare SSR 与 Durable Object 实时同步',
      views: [
        { id: 'workspace', label: '工作区' },
        { id: 'ai', label: 'AI 草稿' },
        { id: 'database', label: '数据库' },
      ],
    },
  },
  en: {
    paper: {
      actions: [
        { href: '/pricing', label: 'Join Pro early access' },
        { href: '/docs/examples/export', label: 'Export & DOCX docs' },
      ],
      status: 'Early access',
      features: [
        'Native DOM pagination (PaginationPlugin)',
        'Ruler & page margins',
        'Multi-author suggestions & comments',
        'DOCX round-trip & compliance PDF',
      ],
      subtitle:
        'Paginated document editor with native DOM pages, tracked review, and compliance export',
      views: [
        { id: 'paginated', label: 'Paginated' },
        { id: 'suggestions', label: 'Suggestions' },
        { id: 'export', label: 'Export' },
      ],
    },
    potion: {
      actions: [
        { href: '/pricing', label: 'See Pro pricing' },
        { href: '/create', label: 'Customize in Create' },
      ],
      status: 'Available now',
      features: [
        'Nested pages & sidebar tree',
        'Live multiplayer presence',
        'Slash commands & drag handles',
        'Cloudflare DO + D1 deploy skill',
      ],
      subtitle:
        'Notion-style AI workspace on Plate beta + Cloudflare SSR & Durable Object real-time sync',
      views: [
        { id: 'workspace', label: 'Workspace' },
        { id: 'ai', label: 'AI Draft' },
        { id: 'database', label: 'Database' },
      ],
    },
  },
} as const;

const ABSOLUTE_HREF_REGEX = /^https?:\/\//;

type PotionView = 'ai' | 'database' | 'workspace';
type PaperView = 'export' | 'paginated' | 'suggestions';

export function HomeTemplatesPreview({
  actions,
  locale,
}: {
  locale: 'cn' | 'en';
  actions?: Record<
    'paper' | 'potion',
    ReadonlyArray<{ href: string; label: string }>
  >;
}) {
  const copy = COPY[locale];
  const [potionView, setPotionView] = React.useState<PotionView>('workspace');
  const [paperView, setPaperView] = React.useState<PaperView>('paginated');

  return (
    <div className="grid gap-4 lg:grid-cols-2 lg:gap-6">
      <TemplateCard
        actions={actions?.potion ?? copy.potion.actions}
        canvas={<PotionCanvas view={potionView} />}
        features={copy.potion.features}
        name="Potion"
        status={copy.potion.status}
        subtitle={copy.potion.subtitle}
        switcher={
          <PillSwitch
            options={copy.potion.views}
            value={potionView}
            onChange={setPotionView}
          />
        }
        windowTitle="potion / Product roadmap"
      />
      <TemplateCard
        actions={actions?.paper ?? copy.paper.actions}
        canvas={<PaperCanvas view={paperView} />}
        features={copy.paper.features}
        name="Paper"
        status={copy.paper.status}
        subtitle={copy.paper.subtitle}
        switcher={
          <PillSwitch
            options={copy.paper.views}
            value={paperView}
            onChange={setPaperView}
          />
        }
        windowTitle="paper / Master services agreement.docx"
      />
    </div>
  );
}

function TemplateCard({
  actions,
  canvas,
  features,
  name,
  status,
  subtitle,
  switcher,
  windowTitle,
}: {
  actions: ReadonlyArray<{ href: string; label: string }>;
  canvas: React.ReactNode;
  features: readonly string[];
  name: string;
  status: string;
  subtitle: string;
  switcher: React.ReactNode;
  windowTitle: string;
}) {
  return (
    <article
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground"
      data-slot="template-card"
    >
      <div className="border-b bg-muted/50 p-3 sm:p-4">
        <div className="overflow-hidden rounded-lg border bg-background shadow-xs">
          <div className="flex h-9 items-center gap-3 border-b px-3">
            <div className="flex gap-1.5" aria-hidden>
              <span className="size-2 rounded-full bg-foreground/15" />
              <span className="size-2 rounded-full bg-foreground/15" />
              <span className="size-2 rounded-full bg-foreground/15" />
            </div>
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
              {windowTitle}
            </span>
            <div className="hidden sm:block">{switcher}</div>
          </div>
          <div className="border-b px-3 py-2 sm:hidden">{switcher}</div>
          <div className="relative h-72 overflow-hidden">{canvas}</div>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 p-5 sm:p-6">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold tracking-tight">{name}</h3>
            <LabelPill label="Pro" />
            <span className="text-xs text-muted-foreground">{status}</span>
          </div>
          <p className="text-sm text-pretty text-muted-foreground">
            {subtitle}
          </p>
        </div>

        <ul className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          {features.map((feature) => (
            <li key={feature} className="flex items-start gap-2">
              <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span>{feature}</span>
            </li>
          ))}
        </ul>

        <div className="mt-auto flex flex-wrap gap-2 pt-1">
          {actions.map((action, index) => {
            const external = ABSOLUTE_HREF_REGEX.test(action.href);

            return (
              <Button
                key={action.href}
                asChild
                className="rounded-lg shadow-none"
                size="sm"
                variant={index === 0 ? 'default' : 'outline'}
              >
                <Link
                  href={toLinkHref(action.href)}
                  rel={external ? 'noreferrer' : undefined}
                  target={external ? '_blank' : undefined}
                >
                  {action.label}
                  {index === 0 ? <ArrowRightIcon className="size-3.5" /> : null}
                </Link>
              </Button>
            );
          })}
        </div>
      </div>
    </article>
  );
}

function PillSwitch<T extends string>({
  onChange,
  options,
  value,
}: {
  onChange: (value: T) => void;
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T;
}) {
  return (
    <div
      className="inline-flex items-center gap-0.5 rounded-full bg-muted p-0.5"
      role="group"
    >
      {options.map((option) => {
        const active = option.id === value;

        return (
          <button
            key={option.id}
            aria-pressed={active}
            className={cn(
              'h-6 cursor-pointer rounded-full px-2.5 text-xs font-medium whitespace-nowrap transition-colors',
              active
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            data-state={active ? 'active' : 'inactive'}
            onClick={() => onChange(option.id)}
            type="button"
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function Line({ className }: { className?: string }) {
  return (
    <div className={cn('h-1.5 rounded-full bg-foreground/10', className)} />
  );
}

function PotionCanvas({ view }: { view: PotionView }) {
  return (
    <div className="flex h-full">
      <aside className="hidden w-36 shrink-0 flex-col gap-0.5 border-r bg-muted/40 p-2 text-xs sm:flex">
        <div className="mb-1.5 flex items-center gap-1.5 px-1.5 font-medium">
          <span className="size-4 rounded bg-foreground" />
          Acme
        </div>
        {[
          { depth: 0, label: 'Product roadmap', open: true },
          { depth: 1, label: 'Q1 launch' },
          { depth: 1, label: 'Sync engine', active: true },
          { depth: 0, label: 'Meeting notes' },
          { depth: 0, label: 'Tasks' },
        ].map((page) => (
          <div
            key={page.label}
            className={cn(
              'flex items-center gap-1 rounded px-1.5 py-1 text-muted-foreground',
              page.active && 'bg-foreground/5 text-foreground'
            )}
            style={{ paddingLeft: 6 + page.depth * 12 }}
          >
            <ChevronRightIcon
              className={cn('size-3 shrink-0', page.open && 'rotate-90')}
            />
            <span className="truncate">{page.label}</span>
          </div>
        ))}
      </aside>

      <div
        key={view}
        className="relative min-w-0 flex-1 animate-in p-4 fade-in-0 sm:p-5"
      >
        {view === 'workspace' && <PotionWorkspace />}
        {view === 'ai' && <PotionAiDraft />}
        {view === 'database' && <PotionDatabase />}
      </div>
    </div>
  );
}

function PotionWorkspace() {
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="text-base font-semibold tracking-tight">
          Sync engine
        </div>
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
      </div>
      <div className="mt-4 flex flex-col gap-3.5">
        <div className="group/row relative flex items-center gap-1.5">
          <GripVerticalIcon className="-ml-1 size-3 text-muted-foreground/60" />
          <Line className="w-4/5" />
        </div>
        <div className="flex items-center gap-1.5 pl-3.5">
          <Line className="w-3/5" />
          <span className="relative h-3 w-px bg-sky-500">
            <span className="absolute -top-4 left-0 rounded-sm bg-sky-500 px-1 text-xs leading-4 font-medium text-white">
              Felix
            </span>
          </span>
        </div>
        <div className="flex items-center gap-1.5 pl-3.5">
          <span className="font-mono text-xs text-foreground">/</span>
          <span className="text-xs text-muted-foreground">tab</span>
          <span className="h-3 w-px animate-pulse bg-foreground" />
        </div>
      </div>
      <div className="absolute top-[134px] left-8 w-40 rounded-md border bg-popover p-1 text-xs shadow-md">
        {['Toggle list', 'Table', 'Database', 'AI Draft'].map((item, index) => (
          <div
            key={item}
            className={cn(
              'rounded px-2 py-1 text-muted-foreground',
              index === 0 && 'bg-muted text-foreground'
            )}
          >
            {item}
          </div>
        ))}
      </div>
    </>
  );
}

function PotionAiDraft() {
  return (
    <>
      <div className="text-base font-semibold tracking-tight">Launch brief</div>
      <div className="mt-3 flex flex-col gap-2.5">
        <Line className="w-11/12" />
        <Line className="w-3/4" />
        <p className="rounded-md bg-muted px-2 py-1.5 text-xs leading-relaxed">
          Plate ships with self-hosted sync, so teams keep their data and their
          code
          <span className="ml-0.5 inline-block h-3 w-px animate-pulse bg-foreground align-middle" />
        </p>
      </div>
      <div className="absolute inset-x-4 bottom-4 rounded-lg border bg-background p-2 shadow-sm sm:inset-x-5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <SparklesIcon className="size-3.5 text-foreground" />
          <span className="flex-1 truncate">
            Make it shorter and more direct
          </span>
          <span className="rounded-md bg-foreground px-2 py-0.5 font-medium text-background">
            Accept
          </span>
          <span className="rounded-md border px-2 py-0.5 font-medium">
            Discard
          </span>
        </div>
      </div>
    </>
  );
}

const ROADMAP_ROWS = [
  { owner: 'bg-sky-500/70', status: 'Shipped', task: 'Plate core' },
  { owner: 'bg-violet-500/70', status: 'In review', task: 'DO sync rooms' },
  { owner: 'bg-foreground/30', status: 'Building', task: 'D1 snapshots' },
  { owner: 'bg-sky-500/70', status: 'Planned', task: 'Mobile editor' },
];

function PotionDatabase() {
  return (
    <>
      <div className="text-base font-semibold tracking-tight">Roadmap</div>
      <div className="mt-3 overflow-hidden rounded-md border text-xs">
        <div className="grid grid-cols-[1fr_auto_auto] gap-3 border-b bg-muted/50 px-2.5 py-1.5 font-medium text-muted-foreground">
          <span>Task</span>
          <span className="w-20">Status</span>
          <span className="w-6">Owner</span>
        </div>
        {ROADMAP_ROWS.map((row) => (
          <div
            key={row.task}
            className="grid grid-cols-[1fr_auto_auto] items-center gap-3 border-b px-2.5 py-1.5 last:border-b-0"
          >
            <span className="truncate">{row.task}</span>
            <span className="w-20">
              <span className="rounded-full border px-1.5 py-px text-xs text-muted-foreground">
                {row.status}
              </span>
            </span>
            <span className={cn('size-5 rounded-full', row.owner)} />
          </div>
        ))}
      </div>
    </>
  );
}

function PaperCanvas({ view }: { view: PaperView }) {
  return (
    <div className="flex h-full flex-col bg-muted/60">
      <Ruler />
      <div
        key={view}
        className="relative min-h-0 flex-1 animate-in overflow-hidden fade-in-0"
      >
        {view === 'paginated' && <PaperPaginated />}
        {view === 'suggestions' && <PaperSuggestions />}
        {view === 'export' && <PaperExport />}
      </div>
    </div>
  );
}

function Ruler() {
  return (
    <div className="flex h-5 shrink-0 justify-center border-b bg-background">
      <div className="relative h-full w-full max-w-64 border-x border-foreground/20">
        <div className="absolute inset-x-5 inset-y-0 bg-muted/60" />
        <div
          className="absolute inset-0"
          style={{
            backgroundImage:
              'repeating-linear-gradient(to right, var(--border) 0 1px, transparent 1px 8px)',
            backgroundPosition: '0 100%',
            backgroundRepeat: 'repeat-x',
            backgroundSize: '100% 5px',
          }}
        />
        <span className="absolute top-0 left-5 size-0 border-x-4 border-t-4 border-x-transparent border-t-foreground/60" />
        <span className="absolute top-0 right-5 size-0 border-x-4 border-t-4 border-x-transparent border-t-foreground/60" />
      </div>
    </div>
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
        'relative mx-auto w-full max-w-64 rounded-[3px] border bg-background px-5 pt-5 pb-6 shadow-sm',
        className
      )}
    >
      <div className="pointer-events-none absolute inset-x-5 inset-y-5 border border-dashed border-foreground/10" />
      {children}
    </div>
  );
}

function PaperPaginated() {
  return (
    <div className="flex flex-col gap-3 px-4 pt-3">
      <Sheet>
        <div className="mb-2 text-xs font-semibold tracking-tight">
          Master Services Agreement
        </div>
        <div className="flex flex-col gap-1.5">
          <Line className="w-full" />
          <Line className="w-11/12" />
          <Line className="w-full" />
          <Line className="w-4/5" />
          <Line className="w-full" />
          <Line className="w-2/3" />
        </div>
      </Sheet>
      <Sheet>
        <div className="flex flex-col gap-1.5">
          <Line className="w-full" />
          <Line className="w-5/6" />
          <Line className="w-full" />
        </div>
      </Sheet>
    </div>
  );
}

function PaperSuggestions() {
  return (
    <div className="flex flex-col gap-3 px-4 pt-3 sm:flex-row">
      <Sheet className="sm:flex-1">
        <div className="mb-2 text-xs font-semibold tracking-tight">
          4. Limitation of liability
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Liability is capped at{' '}
          <del className="rounded-sm bg-red-500/10 text-red-600 decoration-red-500/70 dark:text-red-400">
            6 months
          </del>{' '}
          <ins className="rounded-sm bg-emerald-500/10 text-emerald-700 no-underline dark:text-emerald-400">
            12 months
          </ins>{' '}
          of fees paid.
        </p>
        <div className="mt-2 flex flex-col gap-1.5">
          <Line className="w-full" />
          <Line className="w-3/4" />
        </div>
      </Sheet>
      <div className="mx-auto flex w-full max-w-64 shrink-0 flex-col gap-2 sm:mx-0 sm:w-40">
        <div className="rounded-md border bg-background p-2 text-xs shadow-xs">
          <div className="mb-1 flex items-center gap-1.5 font-medium">
            <span className="size-4 rounded-full bg-violet-500/70" />
            Legal
          </div>
          <p className="text-muted-foreground">
            Cap raised from 6 to 12 months.
          </p>
          <div className="mt-1.5 flex gap-1">
            <span className="rounded bg-foreground px-1.5 py-px text-background">
              Accept
            </span>
            <span className="rounded border px-1.5 py-px">Reject</span>
          </div>
        </div>
        <div className="hidden items-start gap-1.5 rounded-md border bg-background p-2 text-xs text-muted-foreground shadow-xs sm:flex">
          <MessageSquareIcon className="mt-px size-3 shrink-0" />
          Finance signs off on the cap.
        </div>
      </div>
    </div>
  );
}

const EXPORT_FORMATS = [
  { detail: 'Round-trip, styles kept', label: 'DOCX' },
  { detail: 'Attested · sha256 9f2c…e41a', label: 'Compliance PDF' },
  { detail: 'Lossless blocks', label: 'Markdown' },
];

function PaperExport() {
  return (
    <div className="flex gap-3 px-4 pt-3">
      <Sheet className="mx-0 hidden w-40 shrink-0 sm:block">
        <div className="flex flex-col gap-1.5">
          <Line className="w-2/3 bg-foreground/20" />
          <Line className="w-full" />
          <Line className="w-5/6" />
          <Line className="w-full" />
          <Line className="w-3/4" />
        </div>
      </Sheet>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="mb-0.5 text-xs font-medium">Export · 12 pages</div>
        {EXPORT_FORMATS.map((format) => (
          <div
            key={format.label}
            className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-2 text-xs shadow-xs"
          >
            <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{format.label}</div>
              <div className="truncate text-xs text-muted-foreground">
                {format.detail}
              </div>
            </div>
            <CheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          </div>
        ))}
      </div>
    </div>
  );
}
