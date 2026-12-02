import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import * as React from 'react';

import { getAllBlocks } from '@/lib/blocks';
import { getRegistryComponent } from '@/lib/registry-component';
import { getRegistryInstallCommand } from '@/lib/registry-install';
import { getRegistryItem } from '@/lib/rehype-utils';
import { cn } from '@/lib/utils';

const getCachedRegistryItem = React.cache(
  async (name: string) => await getRegistryItem(name, true)
);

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

  const item = await getCachedRegistryItem(name);

  if (!item) {
    return {};
  }

  const title = item.title?.trim() || formatBlockTitle(item.name);
  const description =
    item.description?.trim() || getRegistryInstallCommand(item.name);
  const ogImageUrl = `/og?title=${encodeURIComponent(title)}&description=${encodeURIComponent(description)}`;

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

export function BlockPreviewPage(props: { params: Promise<{ name: string }> }) {
  return (
    <React.Suspense fallback={null}>
      <BlockPreviewPageContent {...props} />
    </React.Suspense>
  );
}

async function BlockPreviewPageContent({
  params,
}: {
  params: Promise<{ name: string }>;
}) {
  const { name } = await params;
  const item = await getCachedRegistryItem(name);
  const Component = getRegistryComponent(name);

  if (!item || !Component) {
    return notFound();
  }

  return (
    <div
      data-block-preview=""
      className={cn(
        'themes-wrapper bg-background **:data-block-hide:hidden',
        item.meta?.containerClassName ?? 'h-dvh w-full [&>div]:h-full!'
      )}
    >
      {React.createElement(Component, { id: name.replace('-demo', '') })}
    </div>
  );
}
