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
      '6 个免费 MIT 编辑器起步模板，复制即拥有的 shadcn UI，支持 ui-sdk、Base UI 与 Radix，零锁定。',
    getStarted: '开始使用',
    prefix: '/cn',
    proof: [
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
      'Six free MIT editor starters with copy-owned shadcn\u00A0UI for ui-sdk, Base UI, and Radix. Zero lock-in.',
    getStarted: 'Get Started',
    prefix: '',
    proof: [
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
    <PageHeader className="**:[.container]:gap-2.5 **:[.container]:px-4 **:[.container]:pt-6 **:[.container]:pb-4 sm:**:[.container]:px-6 md:**:[.container]:gap-2 md:**:[.container]:pt-8 md:**:[.container]:pb-5">
      <AnnouncementButton href="/create" label={copy.announcement} />

      <PageHeaderHeading className="max-w-4xl font-semibold text-balance text-foreground xl:text-5xl">
        {copy.title}
      </PageHeaderHeading>
      <PageHeaderDescription className="max-w-3xl text-base font-normal text-balance text-muted-foreground sm:text-lg">
        {copy.description}
      </PageHeaderDescription>
      <PageActions className="flex-wrap justify-center gap-1.5 pt-1 **:data-[slot=button]:shadow-none sm:gap-2 sm:pt-2">
        <Button
          asChild
          className="h-8 rounded-lg px-3 text-xs pointer-coarse:h-10 sm:pointer-coarse:px-4"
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
          className="h-8 rounded-lg px-3 text-xs pointer-coarse:h-10 sm:pointer-coarse:px-4 max-sm:[&_svg]:hidden"
        />
        <Button
          asChild
          className="h-8 rounded-lg px-3 text-xs text-muted-foreground hover:text-foreground pointer-coarse:h-10 sm:pointer-coarse:px-4"
          size="sm"
          variant="ghost"
        >
          <Link href={{ pathname: `${copy.prefix}/docs/comparison` }}>
            {copy.compare}
          </Link>
        </Button>
      </PageActions>
      <ul
        className="flex max-w-3xl flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
        data-slot="home-hero-proof"
      >
        {copy.proof.map((item, index) => (
          <li
            key={item}
            className="group flex items-center gap-2 last:max-sm:basis-full last:max-sm:justify-center"
          >
            {index > 0 && (
              <span
                aria-hidden
                className="text-muted-foreground/60 group-last:max-sm:hidden"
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
