import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import * as React from 'react';

import { getDemoHost } from '@/components/demo-hosts';
import { SiteHeader } from '@/components/site-header';
import { getAllBlocks } from '@/lib/blocks';
import { createOgImageUrl } from '@/lib/og-signature';
import { getRegistryComponent } from '@/lib/registry-component';
import { getRegistryInstallCommand } from '@/lib/registry-install';
import { getRegistryDefinition } from '@/lib/rehype-utils';
import {
  getRetiredDemoAlias,
  getRetiredDemoRedirectHref,
} from '@/lib/retired-demo-aliases';
import { cn } from '@/lib/utils';
import { getAppPreview } from '@/previews';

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

export async function generateBlockPreviewMetadata({
  params,
}: {
  params: Promise<{ name: string }>;
}): Promise<Metadata> {
  const { name } = await params;
  const resolvedName = getRetiredDemoAlias(name)?.target ?? name;

  const item = getRegistryDefinition(resolvedName);
  const preview = item ? undefined : getAppPreview(resolvedName);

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

export function generateBlockPreviewStaticParams() {
  if (
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    process.env.PLATE_WWW_BROWSER_PROD === '1'
  ) {
    return [{ name: 'editor-basic' }];
  }

  const blocks = getAllBlocks();

  return blocks.map(({ name }) => ({
    name,
  }));
}

function createBlockPreviewElement(
  Component: React.ElementType,
  id: string,
  resolved?: Record<string, string | string[] | undefined>
) {
  const rawTab = resolved?.tab;
  const rawMode = resolved?.mode;
  const tab = Array.isArray(rawTab) ? rawTab[0] : rawTab;
  const mode = Array.isArray(rawMode) ? rawMode[0] : rawMode;
  const props: Record<string, unknown> = { id };

  if (tab) props.defaultTab = tab;
  if (mode) props.defaultMode = mode;

  return React.createElement(Component, props);
}

async function BlockPreviewRenderer({
  Component,
  id,
  searchParams,
}: {
  Component: React.ElementType;
  id: string;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolved = searchParams ? await searchParams : undefined;

  return createBlockPreviewElement(Component, id, resolved);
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

async function StandaloneBlockPreviewContent({
  Component,
  containerClassName,
  id,
  searchParams,
}: {
  Component: React.ElementType;
  containerClassName: string;
  id: string;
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
        {createBlockPreviewElement(Component, id, resolved)}
      </div>
    </>
  );
}

export async function BlockPreviewPage({
  params,
  searchParams,
  showSiteHeader = false,
}: {
  params: Promise<{ name: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
  showSiteHeader?: boolean;
}) {
  const { name } = await params;
  const alias = getRetiredDemoAlias(name);

  if (alias) {
    permanentRedirect(
      getRetiredDemoRedirectHref(alias, showSiteHeader ? '/blocks' : '/view')
    );
  }

  const item = getRegistryDefinition(name);
  const preview = item ? undefined : getAppPreview(name);
  const Component =
    getDemoHost(name) ??
    (item ? getRegistryComponent(name) : preview?.component);

  if ((!item && !preview) || !Component) {
    notFound();
  }

  const containerClassName =
    item?.meta?.containerClassName ?? preview?.containerClassName;

  if (!showSiteHeader) {
    return (
      <div
        data-block-preview=""
        className={cn(
          'themes-wrapper bg-background **:data-block-hide:hidden',
          containerClassName ?? 'h-dvh w-full [&>div]:h-full!'
        )}
      >
        <React.Suspense fallback={null}>
          <BlockPreviewRenderer
            Component={Component}
            id={name.replace('-demo', '')}
            searchParams={searchParams}
          />
        </React.Suspense>
      </div>
    );
  }

  const standaloneContainerClassName = containerClassName
    ? containerClassName.replace(/\bh-dvh\b/gu, 'h-full')
    : 'h-full w-full [&>div]:h-full!';

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-background [--block-preview-height:100dvh] has-[[data-slot=block-preview-header]]:[--block-preview-height:calc(100dvh_-_var(--header-height)_-_1px)]">
      <React.Suspense fallback={null}>
        <StandaloneBlockPreviewContent
          Component={Component}
          containerClassName={standaloneContainerClassName}
          id={name.replace('-demo', '')}
          searchParams={searchParams}
        />
      </React.Suspense>
    </div>
  );
}
