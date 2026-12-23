import type { Metadata } from 'next';
import * as React from 'react';

import { SiteHeader } from '@/components/site-header';
import { createOgImageUrl } from '@/lib/og-signature';
import { getRegistryInstallCommand } from '@/lib/registry-install';
import { getRegistryDefinition } from '@/lib/rehype-utils';
import { getRetiredDemoAlias } from '@/lib/retired-demo-aliases';
import { cn } from '@/lib/utils';
import { getAppPreviewMetadata } from '@/previews/manifest';

const BLOCK_TITLE_TOKENS: Record<string, string> = {
  ai: 'AI',
  api: 'API',
  codemirror: 'CodeMirror',
  csv: 'CSV',
  dnd: 'DnD',
  docx: 'DOCX',
  gpt: 'GPT',
  html: 'HTML',
  mdx: 'MDX',
  pdf: 'PDF',
  pengpt: 'PenGPT',
  rtl: 'RTL',
  svg: 'SVG',
  ui: 'UI',
  url: 'URL',
};

function formatBlockTitle(name: string): string {
  const baseName =
    name.endsWith('-demo') && name !== 'demo'
      ? name.slice(0, -'-demo'.length)
      : name;

  return baseName
    .split('-')
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();

      return (
        BLOCK_TITLE_TOKENS[lower] ??
        `${lower[0].toUpperCase()}${lower.slice(1)}`
      );
    })
    .join(' ');
}

export function getBlockPreviewMetadata(name: string): Metadata {
  const resolvedName = getRetiredDemoAlias(name)?.target ?? name;
  const item = getRegistryDefinition(resolvedName);
  const preview = item ? undefined : getAppPreviewMetadata(resolvedName);

  if (!item && !preview) {
    return {};
  }

  const title =
    (item?.title ?? preview?.title)?.trim() ||
    formatBlockTitle(item?.name ?? preview?.name ?? resolvedName);
  const description =
    (item?.description ?? preview?.description)?.trim() ||
    getRegistryInstallCommand(item?.name ?? resolvedName);
  const ogImageUrl = createOgImageUrl(title, description);

  return {
    description,
    openGraph: {
      description,
      images: [
        {
          alt: title,
          height: 628,
          url: ogImageUrl,
          width: 1200,
        },
      ],
      title,
      type: 'website',
    },
    title,
    twitter: {
      card: 'summary_large_image',
      description,
      images: [ogImageUrl],
      title,
    },
  };
}

export function isEmbeddedPreviewSearchParams(
  resolved?: Record<string, string | string[] | undefined>
): boolean {
  const rawEmbed = resolved?.embed;
  const rawIframe = resolved?.iframe;
  const embed = Array.isArray(rawEmbed) ? rawEmbed[0] : rawEmbed;
  const iframe = Array.isArray(rawIframe) ? rawIframe[0] : rawIframe;

  return (
    embed === '1' || embed === 'true' || iframe === 'true' || iframe === '1'
  );
}

async function StandaloneShellContent({
  children,
  containerClassName,
  searchParams,
}: {
  children: React.ReactNode;
  containerClassName: string;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolved = searchParams ? await searchParams : undefined;

  return (
    <>
      {!isEmbeddedPreviewSearchParams(resolved) && (
        <div
          className="shrink-0 border-b border-border/50 print:hidden"
          data-slot="block-preview-header"
        >
          <SiteHeader />
        </div>
      )}
      <div
        data-block-preview=""
        className={cn(
          'themes-wrapper min-h-0 flex-1 overflow-y-auto bg-background **:data-block-hide:hidden',
          containerClassName
        )}
      >
        {children}
      </div>
    </>
  );
}

export function BlockPreviewShell({
  children,
  containerClassName,
  searchParams,
  showSiteHeader = false,
}: {
  children: React.ReactNode;
  containerClassName?: string;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
  showSiteHeader?: boolean;
}) {
  if (!showSiteHeader) {
    return (
      <div
        data-block-preview=""
        className={cn(
          'themes-wrapper bg-background **:data-block-hide:hidden',
          containerClassName ?? 'h-dvh w-full [&>div]:h-full!'
        )}
      >
        <React.Suspense fallback={null}>{children}</React.Suspense>
      </div>
    );
  }

  const standaloneContainerClassName = containerClassName
    ? containerClassName.replace(/\bh-dvh\b/gu, 'h-full')
    : 'h-full w-full [&>div]:h-full!';

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-background [--block-preview-height:100dvh] has-[[data-slot=block-preview-header]]:[--block-preview-height:calc(100dvh_-_var(--header-height)_-_1px)]">
      <React.Suspense fallback={null}>
        <StandaloneShellContent
          containerClassName={standaloneContainerClassName}
          searchParams={searchParams}
        >
          {children}
        </StandaloneShellContent>
      </React.Suspense>
    </div>
  );
}
