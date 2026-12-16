import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import * as React from 'react';

import { BLOCKS } from '@/app/(app)/blocks/blocks-catalog';
import { BlockPreviewConversionPill } from '@/components/block-preview-conversion-pill';
import { getDemoHost } from '@/components/demo-hosts';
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
  const blocks = getAllBlocks();

  return blocks.map(({ name }) => ({
    name,
  }));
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
  const rawTab = resolved?.tab;
  const rawMode = resolved?.mode;
  const tab = Array.isArray(rawTab) ? rawTab[0] : rawTab;
  const mode = Array.isArray(rawMode) ? rawMode[0] : rawMode;
  const props: Record<string, unknown> = { id };

  if (tab) props.defaultTab = tab;
  if (mode) props.defaultMode = mode;

  return React.createElement(Component, props);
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

export function resolveBlockConversionMeta(name: string) {
  const item = getRegistryDefinition(name);
  const preview = item ? undefined : getAppPreview(name);
  const catalogEntry = BLOCKS.find((block) => block.slug === name);
  const canInstall = Boolean(item) && !preview && catalogEntry?.tier !== 'Demo';
  const docHref = catalogEntry?.docHref ?? '/docs';
  const sourceHref =
    catalogEntry?.category === 'demos'
      ? `/blocks?tab=demos#${name}`
      : `/blocks#${name}`;

  return { canInstall, docHref, sourceHref };
}

async function BlockPreviewConversionBarSlot({
  canInstall,
  docHref,
  name,
  searchParams,
  sourceHref,
}: {
  canInstall: boolean;
  docHref: string;
  name: string;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
  sourceHref: string;
}) {
  const resolved = searchParams ? await searchParams : undefined;

  if (isEmbeddedPreviewSearchParams(resolved)) {
    return null;
  }

  return (
    <BlockPreviewConversionPill
      canInstall={canInstall}
      docHref={docHref}
      name={name}
      sourceHref={sourceHref}
    />
  );
}

export async function BlockPreviewPage({
  params,
  searchParams,
  showConversionBar = false,
}: {
  params: Promise<{ name: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
  showConversionBar?: boolean;
}) {
  const { name } = await params;
  const alias = getRetiredDemoAlias(name);

  if (alias) {
    permanentRedirect(getRetiredDemoRedirectHref(alias));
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

  if (!showConversionBar) {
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

  const { canInstall, docHref, sourceHref } = resolveBlockConversionMeta(name);
  const standaloneContainerClassName = containerClassName
    ? containerClassName.replace(/\bh-dvh\b/gu, 'h-full')
    : 'h-full w-full [&>div]:h-full!';

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-background">
      <React.Suspense fallback={null}>
        <BlockPreviewConversionBarSlot
          canInstall={canInstall}
          docHref={docHref}
          name={name}
          searchParams={searchParams}
          sourceHref={sourceHref}
        />
      </React.Suspense>
      <div
        data-block-preview=""
        className={cn(
          'themes-wrapper min-h-0 flex-1 overflow-y-auto bg-background **:data-block-hide:hidden',
          standaloneContainerClassName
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
    </div>
  );
}
