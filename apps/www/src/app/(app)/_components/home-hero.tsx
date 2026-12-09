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
    announcement: '全新：6 个免费 MIT 编辑器起步模板',
    compare: '编辑器对比',
    copyPrompt: 'Copy Prompt',
    description:
      '从 6 个免费 MIT 编辑器起步：Markdown、Prompt、评论、基础、分页与完整 AI。复制即拥有的 shadcn UI，支持 ui-sdk、Base UI 与 Radix，零锁定。',
    getStarted: '开始使用',
    prefix: '/cn',
    proof: [
      'MIT 核心与 UI',
      'ui-sdk、Base UI 与 Radix',
      '自托管协作',
      'Live Blocks 与 MCP Apps',
      '原生适配 Claude Code、Codex 与 Cursor',
    ],
    title: '完全由你掌控的开源 React 编辑器',
  },
  en: {
    announcement: 'New: 6 free MIT editor starters',
    compare: 'Compare editors',
    copyPrompt: 'Copy Prompt',
    description:
      'Start from six free MIT editors: Markdown, Prompt, Comment, Basic, Paged, and Full AI. Copy-owned shadcn UI on ui-sdk, Base UI, or Radix. Zero lock-in.',
    getStarted: 'Get Started',
    prefix: '',
    proof: [
      'MIT core & UI',
      'ui-sdk, Base UI & Radix',
      'Self-hosted sync',
      'Live Blocks & MCP Apps',
      'Built for Claude Code, Codex & Cursor',
    ],
    title: 'The React editor you copy, own, and scale',
  },
} as const;

export function HomeHero({ locale }: { locale: 'cn' | 'en' }) {
  const copy = HOME_HERO_COPY[locale];

  return (
    <PageHeader className="**:[.container]:gap-3 md:**:[.container]:gap-2 md:**:[.container]:pt-10 md:**:[.container]:pb-6">
      <AnnouncementButton href="/create" label={copy.announcement} />

      <PageHeaderHeading className="max-w-4xl font-semibold text-balance text-foreground xl:text-5xl">
        {copy.title}
      </PageHeaderHeading>
      <PageHeaderDescription className="max-w-3xl text-base font-normal text-pretty text-muted-foreground sm:text-lg">
        {copy.description}
      </PageHeaderDescription>
      <PageActions className="flex-wrap justify-center **:data-[slot=button]:shadow-none">
        <Button
          asChild
          className="h-8 rounded-lg px-3 text-xs pointer-coarse:h-10 pointer-coarse:px-4"
          size="sm"
        >
          <Link href={{ pathname: `${copy.prefix}/docs` }}>
            {copy.getStarted}
            <ArrowRightIcon className="size-3.5" />
          </Link>
        </Button>
        <CopyPromptDialog
          label={copy.copyPrompt}
          variant="outline"
          className="h-8 rounded-lg px-3 text-xs pointer-coarse:h-10 pointer-coarse:px-4"
        />
        <Button
          asChild
          className="h-8 rounded-lg px-3 text-xs text-muted-foreground hover:text-foreground pointer-coarse:h-10 pointer-coarse:px-4"
          size="sm"
          variant="ghost"
        >
          <Link href={{ pathname: `${copy.prefix}/docs/comparison` }}>
            {copy.compare}
          </Link>
        </Button>
      </PageActions>
      <ul
        className="flex max-w-3xl flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-1 text-xs text-muted-foreground sm:gap-x-2 md:pt-0.5"
        data-slot="home-hero-proof"
      >
        {copy.proof.map((item, index) => (
          <li key={item} className="flex items-center gap-2">
            {index > 0 && (
              <span
                aria-hidden
                className="hidden text-muted-foreground/50 sm:inline"
              >
                ·
              </span>
            )}
            {item}
          </li>
        ))}
      </ul>
    </PageHeader>
  );
}
