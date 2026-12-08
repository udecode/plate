import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import * as React from 'react';

import { getAllBlocks } from '@/lib/blocks';
import { createOgImageUrl } from '@/lib/og-signature';
import { getRegistryComponent } from '@/lib/registry-component';
import { getRegistryInstallCommand } from '@/lib/registry-install';
import { getRegistryDefinition } from '@/lib/rehype-utils';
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

  const item = getRegistryDefinition(name);
  const preview = item ? undefined : getAppPreview(name);

  if (!item && !preview) {
    return {};
  }

  const title =
    (item?.title ?? preview?.title)?.trim() ||
    formatBlockTitle(item?.name ?? preview?.name ?? name);
  const description =
    (item?.description ?? preview?.description)?.trim() ||
    getRegistryInstallCommand(item?.name ?? name);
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

export async function BlockPreviewPage({
  params,
}: {
  params: Promise<{ name: string }>;
}) {
  const { name } = await params;
  const item = getRegistryDefinition(name);
  const preview = item ? undefined : getAppPreview(name);
  const Component = item ? getRegistryComponent(name) : preview?.component;

  if ((!item && !preview) || !Component) {
    notFound();
  }

  const containerClassName =
    item?.meta?.containerClassName ?? preview?.containerClassName;

  return (
    <div
      data-block-preview=""
      className={cn(
        'themes-wrapper bg-background **:data-block-hide:hidden',
        containerClassName ?? 'h-dvh w-full [&>div]:h-full!'
      )}
    >
      <React.Suspense fallback={null}>
        {React.createElement(Component, { id: name.replace('-demo', '') })}
      </React.Suspense>
    </div>
  );
}
