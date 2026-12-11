'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  PlayIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import Image from 'next/image';
import Link from 'next/link';
import * as React from 'react';

import { LabelPill } from '@/components/label-pill';
import { TemplateEmbedModal } from '@/components/template-embed-modal';
import { Button } from '@/components/ui/button';
import { TEMPLATE_DEMOS, type TemplateAppId } from '@/lib/template-demos';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

const COPY = {
  cn: {
    agent: {
      actions: [
        { href: TEMPLATE_DEMOS.agent.demoHref, label: '在线演示' },
        { href: '/cn/pricing', label: 'Pro 定价' },
      ],
      features: [
        'PromptEditor 富文本输入',
        '实时文档、白板、手写与表格产物',
        'Live Blocks 实时区块',
        '沙箱化 MCP Apps',
      ],
      status: '在线演示',
      subtitle:
        '基于 Next.js 16 与 AI SDK 的智能体工作区，含 PromptEditor、实时产物、Live Blocks 与沙箱化 MCP Apps',
    },
    paper: {
      actions: [
        { href: TEMPLATE_DEMOS.paper.demoHref, label: '在线演示' },
        { href: '/cn/pricing', label: 'Pro 定价' },
      ],
      features: [
        '原生 DOM 分页（PaginationPlugin）',
        '标尺与页边距',
        '多作者修订建议与评论',
        'DOCX 往返与 PDF 导出',
      ],
      status: '在线演示',
      subtitle: '原生 DOM 分页的文档编辑器，支持多作者修订建议与 DOCX/PDF 导出',
    },
    space: {
      actions: [
        { href: TEMPLATE_DEMOS.space.demoHref, label: '在线演示' },
        { href: '/cn/pricing', label: 'Pro 定价' },
      ],
      features: [
        '嵌套页面与侧边栏树',
        '关系型数据库视图',
        'AI 草稿与斜杠命令',
        'Cloudflare DO + D1 部署技能',
      ],
      status: '在线演示',
      subtitle:
        '模块化的 AI 文档工作区，支持嵌套页面、关系型数据库与自托管 Cloudflare DO 同步',
    },
    tryLive: '实时体验',
  },
  en: {
    agent: {
      actions: [
        { href: TEMPLATE_DEMOS.agent.demoHref, label: 'Open demo' },
        { href: '/pricing', label: 'Pro pricing' },
      ],
      features: [
        'Rich PromptEditor input',
        'Live Doc, Board, Ink & Table artifacts',
        'Live Blocks',
        'Sandboxed MCP Apps',
      ],
      status: 'Live demo',
      subtitle:
        'Next.js 16 + AI SDK agent workspace with PromptEditor, live artifacts, Live Blocks, and sandboxed MCP Apps',
    },
    paper: {
      actions: [
        { href: TEMPLATE_DEMOS.paper.demoHref, label: 'Open demo' },
        { href: '/pricing', label: 'Pro pricing' },
      ],
      features: [
        'Native DOM pagination (PaginationPlugin)',
        'Ruler & page margins',
        'Multi-author suggestions & comments',
        'DOCX round-trip & PDF export',
      ],
      status: 'Live demo',
      subtitle:
        'Paginated document editor with native DOM pages, multi-author suggestions, and DOCX/PDF export',
    },
    space: {
      actions: [
        { href: TEMPLATE_DEMOS.space.demoHref, label: 'Open demo' },
        { href: '/pricing', label: 'Pro pricing' },
      ],
      features: [
        'Nested pages & sidebar tree',
        'Relational database views',
        'AI drafts & slash commands',
        'Cloudflare DO + D1 deploy skill',
      ],
      status: 'Live demo',
      subtitle:
        'Block-based AI workspace with nested pages, relational databases, and self-hosted Cloudflare DO sync',
    },
    tryLive: 'Try live',
  },
} as const;

const ABSOLUTE_HREF_REGEX = /^https?:\/\//;

type TemplateActions = ReadonlyArray<{ href: string; label: string }>;

const ALL_TEMPLATES: readonly TemplateAppId[] = ['space', 'paper', 'agent'];

export function HomeTemplatesPreview({
  actions,
  locale,
  templates = ALL_TEMPLATES,
}: {
  locale: 'cn' | 'en';
  actions?: Partial<Record<TemplateAppId, TemplateActions>>;
  templates?: readonly TemplateAppId[];
}) {
  const copy = COPY[locale];
  const { resolvedTheme } = useTheme();
  const activeTheme =
    resolvedTheme === 'dark' || resolvedTheme === 'light'
      ? resolvedTheme
      : undefined;
  const [activeApp, setActiveApp] = React.useState<TemplateAppId | null>(null);

  const launchLive = (app: TemplateAppId) => {
    if (typeof window !== 'undefined' && window.innerWidth < 540) {
      window.open(
        TEMPLATE_DEMOS[app].demoHref,
        '_blank',
        'noopener,noreferrer'
      );
      return;
    }
    setActiveApp(app);
  };

  return (
    <>
      <div
        className={cn(
          'grid gap-4 lg:gap-6',
          templates.length === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-2'
        )}
      >
        {templates.map((app) => {
          const meta = TEMPLATE_DEMOS[app];
          const appCopy = copy[app];

          return (
            <TemplateCard
              key={app}
              actions={actions?.[app] ?? appCopy.actions}
              activeTheme={activeTheme}
              darkImage={meta.darkImage}
              features={appCopy.features}
              lightImage={meta.lightImage}
              name={meta.name}
              onTryLive={() => launchLive(app)}
              status={appCopy.status}
              subtitle={appCopy.subtitle}
              tryLiveLabel={copy.tryLive}
              windowTitle={meta.windowTitle}
            />
          );
        })}
      </div>

      {activeApp && (
        <TemplateEmbedModal
          app={activeApp}
          onOpenChange={(open) => {
            if (!open) setActiveApp(null);
          }}
          open
        />
      )}
    </>
  );
}

function TemplateCard({
  actions,
  activeTheme,
  darkImage,
  features,
  lightImage,
  name,
  onTryLive,
  status,
  subtitle,
  tryLiveLabel,
  windowTitle,
}: {
  actions: ReadonlyArray<{ href: string; label: string }>;
  activeTheme?: 'dark' | 'light';
  darkImage: string;
  features: readonly string[];
  lightImage: string;
  name: string;
  onTryLive: () => void;
  status: string;
  subtitle: string;
  tryLiveLabel: string;
  windowTitle: string;
}) {
  return (
    <article
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground"
      data-slot="template-card"
    >
      <div className="border-b bg-muted/50 p-3 sm:p-4">
        <div className="overflow-hidden rounded-lg border bg-background shadow-xs">
          <div className="flex h-9 items-center gap-2.5 border-b px-3">
            <div className="flex gap-1.5" aria-hidden>
              <span className="size-2 rounded-full bg-foreground/15" />
              <span className="size-2 rounded-full bg-foreground/15" />
              <span className="size-2 rounded-full bg-foreground/15" />
            </div>
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
              {windowTitle}
            </span>
          </div>

          <button
            aria-label={`${tryLiveLabel} ${name}`}
            className="group relative block aspect-[16/10] w-full cursor-pointer overflow-hidden bg-muted/30 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
            onClick={onTryLive}
            type="button"
          >
            <Image
              alt={`${name} live application preview`}
              className="size-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.015] motion-reduce:transition-none motion-reduce:group-hover:scale-100 dark:hidden"
              height={760}
              loading={activeTheme === 'light' ? 'eager' : 'lazy'}
              src={lightImage}
              width={1200}
            />
            <Image
              alt={`${name} live application preview`}
              className="hidden size-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.015] motion-reduce:transition-none motion-reduce:group-hover:scale-100 dark:block"
              height={760}
              loading={activeTheme === 'dark' ? 'eager' : 'lazy'}
              src={darkImage}
              width={1200}
            />
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/10 opacity-0 transition-opacity duration-200 group-hover:opacity-100 motion-reduce:transition-none">
              <span className="inline-flex items-center gap-1.5 rounded-full border bg-background/95 px-3.5 py-1.5 text-xs font-medium text-foreground shadow-sm">
                <PlayIcon className="size-3 fill-current" />
                {tryLiveLabel}
              </span>
            </span>
          </button>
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

        <ul className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-1 2xl:grid-cols-2">
          {features.map((feature) => (
            <li key={feature} className="flex items-start gap-2">
              <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span>{feature}</span>
            </li>
          ))}
        </ul>

        <div className="mt-auto flex flex-wrap gap-2 pt-1">
          <Button
            className="rounded-lg shadow-none pointer-coarse:h-10 pointer-coarse:px-4"
            onClick={onTryLive}
            size="sm"
            type="button"
          >
            <PlayIcon className="size-3 fill-current" />
            {tryLiveLabel}
          </Button>
          {actions.map((action) => {
            const external = ABSOLUTE_HREF_REGEX.test(action.href);
            const Icon = external ? ArrowUpRightIcon : ArrowRightIcon;

            return (
              <Button
                key={action.href}
                asChild
                className="rounded-lg shadow-none pointer-coarse:h-10 pointer-coarse:px-4"
                size="sm"
                variant="outline"
              >
                <Link
                  href={toLinkHref(action.href)}
                  rel={external ? 'noreferrer' : undefined}
                  target={external ? '_blank' : undefined}
                >
                  {action.label}
                  {external ? <Icon className="size-3.5" /> : null}
                </Link>
              </Button>
            );
          })}
        </div>
      </div>
    </article>
  );
}
