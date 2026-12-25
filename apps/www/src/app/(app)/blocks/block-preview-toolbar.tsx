'use client';

import {
  Check,
  Copy,
  Fullscreen,
  Monitor,
  RotateCw,
  Smartphone,
  Tablet,
  Terminal,
} from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import { cn } from '@/lib/utils';

const COPY = {
  cn: {
    code: '代码',
    copied: '已复制',
    copyDemoInstall: '复制演示安装命令',
    copyInstall: '复制安装命令',
    desktop: '桌面',
    install: '安装',
    installDemo: '安装演示',
    mobile: '手机',
    open: '在新标签页打开',
    preview: '预览',
    refresh: '刷新预览',
    tablet: '平板',
    viewport: '预览宽度',
  },
  en: {
    code: 'Code',
    copied: 'Copied',
    copyDemoInstall: 'Copy demo install command',
    copyInstall: 'Copy install command',
    desktop: 'Desktop',
    install: 'Install',
    installDemo: 'Install demo',
    mobile: 'Mobile',
    open: 'Open in new tab',
    preview: 'Preview',
    refresh: 'Refresh preview',
    tablet: 'Tablet',
    viewport: 'Preview width',
  },
} as const;

const VIEWPORTS = [
  { icon: Monitor, value: 'desktop' },
  { icon: Tablet, value: 'tablet' },
  { icon: Smartphone, value: 'mobile' },
] as const;

export type BlockViewport = (typeof VIEWPORTS)[number]['value'];

export type BlockView = 'code' | 'preview';

// Radix focuses the tab from its own mousedown handler, and browsers treat
// script focus as keyboard focus, so a click would leave a focus ring behind.
function focusWithoutRing(event: React.MouseEvent<HTMLButtonElement>) {
  if (event.button !== 0 || event.ctrlKey) return;

  event.currentTarget.focus({ focusVisible: false });
}

export function BlockPreviewToolbar({
  canInstall,
  isProDemo,
  locale,
  slug,
  view,
  viewport,
  onRefresh,
  onViewChange,
  onViewportChange,
}: {
  canInstall: boolean;
  isProDemo?: boolean;
  locale: 'cn' | 'en';
  slug: string;
  view: BlockView;
  viewport: BlockViewport;
  onRefresh: () => void;
  onViewChange: (view: BlockView) => void;
  onViewportChange: (viewport: BlockViewport) => void;
}) {
  const copy = COPY[locale];
  const isCode = view === 'code';
  const openLink = (
    <Button
      asChild
      className={cn(
        'extend-touch-target text-muted-foreground hover:text-foreground',
        isCode
          ? 'size-8 rounded-lg shadow-none pointer-coarse:size-10'
          : 'size-6 rounded-sm p-0 pointer-coarse:size-8'
      )}
      size="icon"
      title={copy.open}
      variant={isCode ? 'outline' : 'ghost'}
    >
      <Link
        href={{ pathname: `/blocks/${slug}` }}
        prefetch={false}
        target="_blank"
      >
        <Fullscreen />
        <span className="sr-only">{copy.open}</span>
      </Link>
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Tabs
        value={view}
        onValueChange={(value) =>
          onViewChange(value === 'code' ? 'code' : 'preview')
        }
      >
        <TabsList className="grid h-8! grid-cols-2 p-1 pointer-coarse:h-10!">
          {(['preview', 'code'] as const).map((value) => (
            <TabsTrigger
              key={value}
              className="h-6 rounded-sm px-2.5 text-xs text-foreground/75 focus-visible:border-transparent focus-visible:outline-none pointer-coarse:h-8"
              value={value}
              onMouseDown={focusWithoutRing}
            >
              {copy[value]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="ml-auto flex min-w-0 items-center gap-2">
        {isCode ? (
          openLink
        ) : (
          <div className="flex h-8 shrink-0 items-center gap-1 rounded-lg border p-[3px] pointer-coarse:h-10">
            <ToggleGroup
              aria-label={copy.viewport}
              className="hidden lg:flex"
              spacing={1}
              type="single"
              value={viewport}
              onValueChange={(value) => {
                const next = VIEWPORTS.find((item) => item.value === value);

                if (next) onViewportChange(next.value);
              }}
            >
              {VIEWPORTS.map(({ icon: Icon, value }) => (
                <ToggleGroupItem
                  key={value}
                  aria-label={copy[value]}
                  className="extend-touch-target size-6 rounded-sm p-0 text-muted-foreground hover:text-foreground data-[state=on]:bg-muted data-[state=on]:text-foreground pointer-coarse:size-8"
                  title={copy[value]}
                  value={value}
                >
                  <Icon />
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Separator
              className="mx-0.5 hidden h-4! lg:block"
              orientation="vertical"
            />
            {openLink}
            <Button
              className="extend-touch-target size-6 rounded-sm p-0 text-muted-foreground hover:text-foreground pointer-coarse:size-8"
              size="icon"
              title={copy.refresh}
              type="button"
              variant="ghost"
              onClick={onRefresh}
            >
              <RotateCw />
              <span className="sr-only">{copy.refresh}</span>
            </Button>
          </div>
        )}

        {canInstall && (
          <InstallCommandButton
            isProDemo={isProDemo}
            locale={locale}
            slug={slug}
          />
        )}
      </div>
    </div>
  );
}

function InstallCommandButton({
  isProDemo,
  locale,
  slug,
}: {
  isProDemo?: boolean;
  locale: 'cn' | 'en';
  slug: string;
}) {
  const copy = COPY[locale];
  const command = getRegistryInstallCommand(slug);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const mobileLabel = isProDemo ? copy.installDemo : copy.install;

  return (
    <>
      <Button
        className="extend-touch-target min-w-0 shrink rounded-lg text-xs shadow-none pointer-coarse:h-10"
        data-state={isCopied ? 'copied' : 'idle'}
        size="sm"
        title={command}
        type="button"
        variant="outline"
        onClick={() =>
          copyToClipboard(getRegistryClipboardInstallCommand(slug))
        }
      >
        <span className="sr-only">
          {isProDemo ? copy.copyDemoInstall : copy.copyInstall}
        </span>
        {isCopied ? (
          <Check className="size-3.5 md:order-last" />
        ) : (
          <Copy className="order-last size-3.5 text-muted-foreground max-md:hidden" />
        )}
        <Terminal
          className={cn(
            'size-3.5 text-muted-foreground',
            isCopied && 'max-md:hidden'
          )}
        />
        <span className="min-w-0 truncate font-mono font-normal max-md:hidden">
          {command}
        </span>
        <span className="inline-grid items-center justify-items-center md:hidden">
          <span
            aria-hidden={isCopied || undefined}
            className={cn('col-start-1 row-start-1', isCopied && 'invisible')}
          >
            {mobileLabel}
          </span>
          <span
            aria-hidden={!isCopied || undefined}
            className={cn('col-start-1 row-start-1', !isCopied && 'invisible')}
          >
            {copy.copied}
          </span>
        </span>
      </Button>
      <span className="sr-only" role="status">
        {isCopied ? copy.copied : ''}
      </span>
    </>
  );
}
