import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import * as React from 'react';

import { BlockPreviewClient } from '@/components/block-preview-client';
import { hasDemoHost } from '@/components/demo-hosts/names';
import {
  BlockPreviewShell,
  getBlockPreviewMetadata,
  isEmbeddedPreviewSearchParams,
} from '@/lib/block-preview-shell';
import { getAllBlocks } from '@/lib/blocks';
import { getRegistryDefinition } from '@/lib/rehype-utils';
import {
  getRetiredDemoAlias,
  getRetiredDemoRedirectHref,
} from '@/lib/retired-demo-aliases';
import { getAppPreviewMetadata } from '@/previews/manifest';

export { isEmbeddedPreviewSearchParams };

const PREVIEW_TYPES = new Set(['registry:block', 'registry:example']);

// Standalone static routes isolate heavy demos from the catch-all [name] chunk graph.
const DEDICATED_BLOCK_ROUTES = new Set(['book-demo']);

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

export async function generateBlockPreviewMetadata({
  params,
}: {
  params: Promise<{ name: string }>;
}): Promise<Metadata> {
  const { name } = await params;

  return getBlockPreviewMetadata(name);
}

export function generateBlockPreviewStaticParams() {
  if (
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    process.env.PLATE_WWW_BROWSER_PROD === '1'
  ) {
    return [{ name: 'editor-basic' }];
  }

  return getAllBlocks()
    .filter(({ name }) => !DEDICATED_BLOCK_ROUTES.has(name))
    .map(({ name }) => ({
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

  return (
    <BlockPreviewShell
      containerClassName={containerClassName}
      name={name}
      searchParams={searchParams}
      showSiteHeader={showSiteHeader}
    >
      <BlockPreviewRenderer
        id={name.replace('-demo', '')}
        name={name}
        searchParams={searchParams}
      />
    </BlockPreviewShell>
  );
}
