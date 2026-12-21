import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import * as React from 'react';

import { BlockPreviewClient } from '@/components/block-preview-client';
import { hasDemoHost } from '@/components/demo-hosts/names';
import { SiteHeader } from '@/components/site-header';
import { getAllBlocks } from '@/lib/blocks';
import { createOgImageUrl } from '@/lib/og-signature';
import { getRegistryInstallCommand } from '@/lib/registry-install';
import { getRegistryDefinition } from '@/lib/rehype-utils';
import {
  getRetiredDemoAlias,
  getRetiredDemoRedirectHref,
} from '@/lib/retired-demo-aliases';
import { cn } from '@/lib/utils';
import { getAppPreviewMetadata } from '@/previews/manifest';

const PREVIEW_TYPES = new Set(['registry:block', 'registry:example']);

const HtmlExportPage = React.lazy(
  () => import('@/registry/blocks/html-export/page')
);

export function hasRegistryPreviewComponent(
  item: ReturnType<typeof getRegistryDefinition>
): boolean {
  if (!item) return false;
  if (item.name === 'html-export') return true;
  if (item.meta?.rsc || !PREVIEW_TYPES.has(item.type)) return false;

  return Boolean(item.files?.[0]);
}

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

function resolvePreviewOptions(
  resolved?: Record<string, string | string[] | undefined>
) {
  const rawTab = resolved?.tab;
  const rawMode = resolved?.mode;

  return {
    defaultMode: Array.isArray(rawMode) ? rawMode[0] : rawMode,
    defaultTab: Array.isArray(rawTab) ? rawTab[0] : rawTab,
  };
}

function renderBlockPreview({
  defaultMode,
  defaultTab,
  id,
  name,
}: {
  defaultMode?: string;
  defaultTab?: string;
  id: string;
  name: string;
}) {
  if (name === 'html-export') {
    return <HtmlExportPage />;
  }

  return (
    <BlockPreviewClient
      defaultMode={defaultMode}
      defaultTab={defaultTab}
      id={id}
      name={name}
    />
  );
}

async function BlockPreviewRenderer({
  id,
  name,
  searchParams,
}: {
  id: string;
  name: string;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolved = searchParams ? await searchParams : undefined;
  const { defaultMode, defaultTab } = resolvePreviewOptions(resolved);

  return renderBlockPreview({ defaultMode, defaultTab, id, name });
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
  containerClassName,
  id,
  name,
  searchParams,
}: {
  containerClassName: string;
  id: string;
  name: string;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolved = searchParams ? await searchParams : undefined;
  const { defaultMode, defaultTab } = resolvePreviewOptions(resolved);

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
        {renderBlockPreview({ defaultMode, defaultTab, id, name })}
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
  const preview = item ? undefined : getAppPreviewMetadata(name);
  const hasComponent =
    hasDemoHost(name) ||
    (item ? hasRegistryPreviewComponent(item) : Boolean(preview));

  if ((!item && !preview) || !hasComponent) {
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
            id={name.replace('-demo', '')}
            name={name}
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
          containerClassName={standaloneContainerClassName}
          id={name.replace('-demo', '')}
          name={name}
          searchParams={searchParams}
        />
      </React.Suspense>
    </div>
  );
}
