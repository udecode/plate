'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  GlobeIcon,
  MonitorIcon,
  PlayIcon,
  SmartphoneIcon,
  ZoomInIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { LabelPill } from '@/components/label-pill';
import { TemplateEmbedModal } from '@/components/template-embed-modal';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { TEMPLATE_DEMOS, type TemplateAppId } from '@/lib/template-demos';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

import { HomeAppMark } from './home-apps';
import { TemplateScreenshot } from './template-screenshot';

const COPY = {
  cn: {
    agent: {
      actions: [
        { href: TEMPLATE_DEMOS.agent.demoHref, label: '在线演示' },
        { href: '/cn/pricing', label: 'Pro 定价' },
      ],
      features: [
        'PromptEditor 富文本输入',
        '实时文档、白板、手写与表格',
        'Live Blocks 实时区块',
        '沙箱化 MCP Apps',
      ],
      subtitle:
        '基于 Next.js 16 和 AI SDK 的 Web 工作区。与智能体对话，直接编辑它生成的内容。',
    },
    inspectPhone: '查看 iPhone',
    paper: {
      actions: [
        { href: TEMPLATE_DEMOS.paper.demoHref, label: '在线演示' },
        { href: '/cn/pricing', label: 'Pro 定价' },
      ],
      features: [
        '原生 DOM 分页',
        '标尺与页边距',
        '多作者修订与评论',
        'DOCX 往返与 PDF 导出',
      ],
      subtitle:
        '在浏览器中起草、审阅和导出文档。编辑时就能看到每一页的打印效果。',
    },
    space: {
      actions: [
        { href: TEMPLATE_DEMOS.space.demoHref, label: '在线演示' },
        { href: '/cn/pricing', label: 'Pro 定价' },
      ],
      platforms: [
        {
          detail:
            'TanStack Start 运行在 Cloudflare Workers 上，使用 D1 存储，借助 Durable Objects 实时同步。',
          icon: GlobeIcon,
          name: '网页端',
        },
        {
          detail:
            '基于 Electron 45，支持 macOS、Windows 和 Linux，提供原生菜单和经过安全加固的二进制文件。',
          icon: MonitorIcon,
          name: '桌面端',
        },
        {
          detail:
            '基于 Expo SDK 58，支持 iOS 和 Android，内置原生标签导航、SQLite 和 Plate WebView 编辑器。',
          icon: SmartphoneIcon,
          name: '移动端',
        },
      ],
      preview: '放大查看 Plate Space 的 iPhone 编辑器',
      subtitle:
        '在 AI 工作区中协作编辑嵌套页面、管理数据库。手机离线时也能编辑，联网后自动同步。',
    },
    tryLive: '在线体验',
    tryWeb: '体验网页版',
  },
  en: {
    agent: {
      actions: [
        { href: TEMPLATE_DEMOS.agent.demoHref, label: 'Open demo' },
        { href: '/pricing', label: 'Pro pricing' },
      ],
      features: [
        'Rich PromptEditor input',
        'Live docs, boards, ink & tables',
        'Live Blocks',
        'Sandboxed MCP Apps',
      ],
      subtitle:
        'Chat with an agent and edit its work side by side in a web app built with Next.js 16 and AI SDK.',
    },
    inspectPhone: 'Inspect',
    paper: {
      actions: [
        { href: TEMPLATE_DEMOS.paper.demoHref, label: 'Open demo' },
        { href: '/pricing', label: 'Pro pricing' },
      ],
      features: [
        'Native DOM pagination',
        'Ruler & page margins',
        'Suggestions & comments',
        'DOCX round-trip & PDF export',
      ],
      subtitle:
        'Draft, review, and export documents in the browser. See how each page will print as you write.',
    },
    space: {
      actions: [
        { href: TEMPLATE_DEMOS.space.demoHref, label: 'Open demo' },
        { href: '/pricing', label: 'Pro pricing' },
      ],
      platforms: [
        {
          detail:
            'TanStack Start on Cloudflare Workers, with D1 storage and real-time sync via Durable Objects.',
          icon: GlobeIcon,
          name: 'Web',
        },
        {
          detail:
            'Electron 45 with native menus and hardened binaries for macOS, Windows, and Linux.',
          icon: MonitorIcon,
          name: 'Desktop',
        },
        {
          detail:
            'Expo SDK 58 for iOS and Android, with native tabs, SQLite, and a bundled Plate WebView editor.',
          icon: SmartphoneIcon,
          name: 'Mobile',
        },
      ],
      preview: 'Enlarge the Plate Space iPhone editor',
      subtitle:
        'An AI workspace for nested pages and databases. Edit offline on your phone and sync when you reconnect.',
    },
    tryLive: 'Try live',
    tryWeb: 'Try web app',
  },
} as const;

const ABSOLUTE_HREF_REGEX = /^https?:\/\//;
const ALL_TEMPLATES: readonly TemplateAppId[] = ['space', 'paper', 'agent'];

type TemplateActions = ReadonlyArray<{ href: string; label: string }>;

function PhonePreview({
  hintLabel,
  label,
}: {
  hintLabel: string;
  label: string;
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          aria-label={label}
          className="group/phone absolute right-0 bottom-0 w-[26.5%] cursor-zoom-in rounded-[20.5%/9.6%] bg-neutral-950 p-[1.1%] shadow-[0_18px_40px_-18px_rgb(0_0_0/0.38),0_2px_8px_-2px_rgb(0_0_0/0.14)] ring-1 ring-black/15 transition-transform duration-200 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring motion-safe:hover:-translate-y-0.5 dark:bg-neutral-900 dark:ring-white/20"
          data-slot="space-phone-preview"
          title={label}
          type="button"
        >
          <span className="relative block overflow-hidden rounded-[18.2%/8.4%] bg-background">
            <TemplateScreenshot
              app="iphone"
              sizes="(min-width: 1024px) 220px, 32vw"
            />
            <span
              aria-hidden
              className="absolute top-[2%] left-1/2 aspect-[4/1] w-[28%] -translate-x-1/2 rounded-full bg-black"
            />
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/10 opacity-0 transition-opacity duration-200 group-hover/phone:opacity-100 group-focus-visible/phone:opacity-100 motion-reduce:transition-none"
            >
              <span className="inline-flex items-center gap-1 rounded-full border bg-background/95 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-sm">
                <ZoomInIcon className="size-3" />
                {hintLabel}
              </span>
            </span>
          </span>
        </button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] w-[clamp(16rem,calc((100dvh-5rem)*402/874),402px)] gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-none"
      >
        <DialogTitle className="flex h-12 shrink-0 items-center border-b px-4 text-sm">
          Plate Space · iPhone
        </DialogTitle>
        <div className="overflow-y-auto">
          <TemplateScreenshot app="iphone" sizes="402px" />
        </div>
      </DialogContent>
    </Dialog>
  );
}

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
      <div className="grid gap-4 md:grid-cols-2 lg:gap-5">
        {templates.map((app) => {
          const meta = TEMPLATE_DEMOS[app];
          const space = app === 'space';
          const demoLabel = space ? copy.tryWeb : copy.tryLive;
          const appActions = actions?.[app] ?? copy[app].actions;

          return (
            <article
              key={app}
              className={cn(
                'flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground',
                space
                  ? 'md:col-span-2 lg:grid lg:grid-cols-[3fr_2fr]'
                  : 'md:row-span-4 md:grid md:grid-rows-subgrid md:gap-0'
              )}
              data-featured={space ? '' : undefined}
              data-slot="template-card"
            >
              <div
                className={cn(
                  'grid min-w-0 place-items-center border-b bg-muted/50 p-4 sm:p-6',
                  space && 'lg:row-span-3 lg:border-r lg:border-b-0 lg:p-8'
                )}
              >
                <div
                  className={cn(
                    'relative w-full',
                    space && 'max-w-2xl pb-[1.5%]'
                  )}
                  data-slot={space ? 'template-devices' : undefined}
                >
                  <button
                    aria-label={`${meta.name} · ${demoLabel}`}
                    className={cn(
                      'group/window block w-full cursor-pointer overflow-hidden rounded-lg border bg-background shadow-sm transition-shadow duration-200 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring',
                      space && 'w-[84%] shadow-md hover:shadow-lg'
                    )}
                    onClick={() => launchLive(app)}
                    type="button"
                  >
                    <span className="relative flex h-7 items-center justify-center gap-1.5 border-b bg-muted/40 text-xs text-muted-foreground sm:h-8">
                      <span className="absolute left-3 flex gap-1" aria-hidden>
                        <span className="size-1.5 rounded-full bg-foreground/20" />
                        <span className="size-1.5 rounded-full bg-foreground/20" />
                        <span className="size-1.5 rounded-full bg-foreground/20" />
                      </span>
                      {space ? meta.name : meta.windowTitle}
                    </span>
                    <span className="relative block overflow-hidden bg-muted/30">
                      <TemplateScreenshot
                        app={app}
                        className="transition-transform duration-300 group-hover/window:scale-[1.015] motion-reduce:transition-none motion-reduce:group-hover/window:scale-100"
                        sizes={
                          space
                            ? '(min-width: 1024px) 540px, 80vw'
                            : '(min-width: 768px) 560px, 100vw'
                        }
                      />
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/10 opacity-0 transition-opacity duration-200 group-hover/window:opacity-100 motion-reduce:transition-none"
                      >
                        <span className="inline-flex items-center gap-1.5 rounded-full border bg-background/95 px-3.5 py-1.5 text-xs font-medium text-foreground shadow-sm">
                          <PlayIcon className="size-3 fill-current" />
                          {demoLabel}
                        </span>
                      </span>
                    </span>
                  </button>
                  {space && (
                    <PhonePreview
                      hintLabel={copy.inspectPhone}
                      label={copy.space.preview}
                    />
                  )}
                </div>
              </div>

              <div
                className={cn(
                  'min-w-0 px-5 pt-5 sm:px-6 sm:pt-6',
                  space && 'lg:col-start-2 lg:row-start-1 lg:self-start'
                )}
              >
                <div className="flex items-center gap-2">
                  <HomeAppMark className="size-6" id={app} />
                  <h3 className="text-lg font-semibold tracking-tight">
                    {meta.name}
                  </h3>
                  <LabelPill label="Pro" />
                </div>
                <p className="mt-2 text-sm text-pretty text-muted-foreground">
                  {copy[app].subtitle}
                </p>
              </div>

              {app === 'space' ? (
                <dl className="grid gap-4 px-5 pt-5 sm:px-6">
                  {copy.space.platforms.map(({ detail, icon: Icon, name }) => (
                    <div
                      key={name}
                      className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm"
                    >
                      <dt className="col-span-2 grid grid-cols-subgrid items-center font-medium">
                        <Icon
                          aria-hidden
                          className="size-4 text-muted-foreground"
                        />
                        {name}
                      </dt>
                      <dd className="col-start-2 text-pretty text-muted-foreground">
                        {detail}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <ul className="grid min-w-0 content-start gap-x-3 gap-y-2 px-5 pt-4 text-sm sm:grid-cols-2 sm:px-6 md:grid-cols-1 lg:grid-cols-2">
                  {copy[app].features.map((feature) => (
                    <li key={feature} className="flex items-start gap-2">
                      <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="mt-auto flex min-w-0 flex-wrap gap-2 px-5 pt-5 pb-5 sm:px-6 sm:pb-6">
                <Button
                  className="rounded-lg shadow-none pointer-coarse:h-10 pointer-coarse:px-4"
                  onClick={() => launchLive(app)}
                  size="sm"
                  type="button"
                >
                  <PlayIcon className="size-3 fill-current" />
                  {demoLabel}
                </Button>
                {appActions.map((action) => {
                  const external = ABSOLUTE_HREF_REGEX.test(action.href);
                  const Icon = external ? ArrowUpRightIcon : ArrowRightIcon;

                  return (
                    <Button
                      key={action.href}
                      asChild
                      className={cn(
                        'rounded-lg shadow-none pointer-coarse:h-10 pointer-coarse:px-4',
                        external && 'max-[540px]:hidden'
                      )}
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
            </article>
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
