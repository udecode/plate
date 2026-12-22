'use client';

import { ArrowRightIcon, ArrowUpRightIcon } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { TEMPLATE_DEMOS, type TemplateAppId } from '@/lib/template-demos';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  getHomeApp,
  type HomeAppId,
  HomeAppMark,
  type HomeLocale,
} from './home-apps';

export const PRO_ACTION_COPY = {
  cn: { newTab: '新标签页打开', pricing: 'Pro 定价' },
  en: { newTab: 'Open in new tab', pricing: 'Pro pricing' },
} as const;

type ProBridge = Readonly<{
  copy: Record<
    HomeLocale,
    Readonly<{ cta: string; prompt: string; shortPrompt: string }>
  >;
  target: TemplateAppId;
}>;

export const PRO_BRIDGES: Partial<Record<HomeAppId, ProBridge>> = {
  docs: {
    copy: {
      cn: {
        cta: '体验 Space',
        prompt: '需要嵌套页面、数据库与实时同步？',
        shortPrompt: '嵌套页面、数据库与同步？',
      },
      en: {
        cta: 'Try Space',
        prompt: 'Need nested pages, databases, and live sync?',
        shortPrompt: 'Nested pages, databases & sync?',
      },
    },
    target: 'space',
  },
  paged: {
    copy: {
      cn: {
        cta: '体验 Paper',
        prompt: '需要多作者修订、卷宗与 DOCX 往返？',
        shortPrompt: '多作者修订与 DOCX 往返？',
      },
      en: {
        cta: 'Try Paper',
        prompt: 'Need multi-author redlines, dossiers, and DOCX round-trip?',
        shortPrompt: 'Redlines & DOCX round-trip?',
      },
    },
    target: 'paper',
  },
  prompt: {
    copy: {
      cn: {
        cta: '体验 Agent',
        prompt: '需要持久会话、Live Blocks 与 MCP Apps？',
        shortPrompt: '持久会话、Live Blocks 与 MCP？',
      },
      en: {
        cta: 'Try Agent',
        prompt: 'Need persistent threads, Live Blocks, and MCP Apps?',
        shortPrompt: 'Threads, Live Blocks & MCP?',
      },
    },
    target: 'agent',
  },
};

export const proPricingHref = (app: TemplateAppId, locale: HomeLocale) =>
  hrefWithLocale(`/pricing?from=${app}#pro-deliverables`, locale);

export function ProBridgeBar({
  bridge,
  locale,
  onOpen,
}: {
  bridge: ProBridge;
  locale: HomeLocale;
  onOpen: (id: TemplateAppId) => void;
}) {
  const copy = bridge.copy[locale];

  return (
    <div
      className="flex h-9 items-center justify-between gap-2 border-t bg-muted/30 px-2.5 sm:px-3"
      data-pro-target={bridge.target}
      data-slot="home-pro-bridge"
    >
      <p className="min-w-0 truncate text-xs text-muted-foreground">
        <span className="sm:hidden">{copy.shortPrompt}</span>
        <span className="hidden sm:inline">{copy.prompt}</span>
      </p>
      <button
        className="extend-touch-target inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
        type="button"
        onClick={() => onOpen(bridge.target)}
      >
        <HomeAppMark className="size-3.5" id={bridge.target} />
        {copy.cta}
        <ArrowRightIcon className="size-3 text-muted-foreground" />
      </button>
    </div>
  );
}

export function ProMobilePreview({
  app,
  locale,
}: {
  app: TemplateAppId;
  locale: HomeLocale;
}) {
  const template = TEMPLATE_DEMOS[app];
  const meta = getHomeApp(app);
  const copy = PRO_ACTION_COPY[locale];

  return (
    <div className="flex flex-col gap-4 bg-background p-4">
      <div className="overflow-hidden rounded-xl border bg-muted/30 shadow-xs">
        <Image
          alt={template.name}
          className="aspect-[16/10] w-full object-cover object-left-top dark:hidden"
          height={760}
          src={template.lightImage}
          width={1200}
        />
        <Image
          alt={template.name}
          className="hidden aspect-[16/10] w-full object-cover object-left-top dark:block"
          height={760}
          src={template.darkImage}
          width={1200}
        />
      </div>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-pretty text-muted-foreground">
          {meta.value[locale]}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm">
            <a href={template.demoHref} rel="noreferrer" target="_blank">
              {copy.newTab}
              <ArrowUpRightIcon className="size-3.5" />
            </a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href={proPricingHref(app, locale)}>{copy.pricing}</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
