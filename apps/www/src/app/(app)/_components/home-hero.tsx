import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { CopyPromptDialog } from '@/components/copy-prompt-dialog';
import {
  PageActions,
  PageHeader,
  PageHeaderDescription,
  PageHeaderHeading,
} from '@/components/page-header';
import { Button } from '@/components/ui/button';

import { AnnouncementButton } from './announcement-button';

export const HOME_HERO_COPY = {
  cn: {
    announcement: 'Plate v2 · Plite 引擎、实时协作与 AI',
    compare: '编辑器对比',
    copyPrompt: 'Copy Prompt',
    description:
      '基于 Plite 引擎，提供 MIT 开源插件、复制即用的 shadcn UI、实时协作、AI 协同写作、手写 Ink 与白板 Board，零供应商锁定。',
    getStarted: '开始使用',
    prefix: '/cn',
    proof:
      'MIT 核心与 UI · 自托管协作 · BYOK AI 与 WebMCP · 原生适配 Claude Code、Codex 与 Cursor',
    title: '完全由你掌控的开源 React 编辑器',
  },
  en: {
    announcement: 'Plate v2 · Plite engine, real-time sync & AI',
    compare: 'Compare editors',
    copyPrompt: 'Copy Prompt',
    description:
      'Open-source MIT React + Plite editor with copy-owned shadcn UI, real-time sync, AI co-authoring, Ink, and Board. Zero vendor lock-in.',
    getStarted: 'Get Started',
    prefix: '',
    proof:
      'MIT core & UI · Self-hosted sync · BYOK AI & WebMCP · Built for Claude Code, Codex & Cursor',
    title: 'The React editor you copy, own, and scale',
  },
} as const;

export function HomeHero({ locale }: { locale: 'cn' | 'en' }) {
  const copy = HOME_HERO_COPY[locale];

  return (
    <PageHeader className="**:[.container]:gap-3 md:**:[.container]:pt-14 md:**:[.container]:pb-8 xl:**:[.container]:gap-4">
      <AnnouncementButton
        href={`${copy.prefix}/docs`}
        label={copy.announcement}
      />

      <PageHeaderHeading className="max-w-4xl font-semibold text-balance text-primary xl:text-5xl">
        {copy.title}
      </PageHeaderHeading>
      <PageHeaderDescription className="max-w-2xl text-base font-normal text-muted-foreground sm:text-lg">
        {copy.description}
      </PageHeaderDescription>
      <PageActions className="flex-wrap justify-center **:data-[slot=button]:shadow-none">
        <Button asChild className="h-[31px] rounded-lg text-xs" size="sm">
          <Link href={{ pathname: `${copy.prefix}/docs` }}>
            {copy.getStarted}
            <ArrowRightIcon className="size-3.5" />
          </Link>
        </Button>
        <CopyPromptDialog
          label={copy.copyPrompt}
          variant="outline"
          className="h-[31px] rounded-lg text-xs"
        />
        <Button
          asChild
          className="h-[31px] rounded-lg text-xs text-muted-foreground hover:text-foreground"
          size="sm"
          variant="ghost"
        >
          <Link href={{ pathname: `${copy.prefix}/docs/comparison` }}>
            {copy.compare}
          </Link>
        </Button>
      </PageActions>
      <p className="max-w-2xl pt-1 text-xs text-balance text-muted-foreground/80">
        {copy.proof}
      </p>
    </PageHeader>
  );
}
