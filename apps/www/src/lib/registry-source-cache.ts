import { LRUCache } from 'lru-cache';
import type { RegistryItemFile } from 'shadcn/schema';

import { highlightFiles } from '@/lib/highlight-code';
import { getRegistryMetadata } from '@/lib/registry-metadata';
import { getRegistryItem } from '@/lib/rehype-utils';
import { getAllAppPreviewNames, isAppPreview } from '@/previews/manifest';
import { readAppPreviewFiles } from '@/previews/source';

export type HighlightedRegistryFile = RegistryItemFile & {
  highlightedContent: string;
};

const registry = getRegistryMetadata();
const validRegistryNames = new Set(registry.items.map(({ name }) => name));

const rawFilesCache = new LRUCache<string, RegistryItemFile[]>({
  max: 256,
  ttl: 1000 * 60 * 60,
});

const fullHighlightedCache = new LRUCache<string, HighlightedRegistryFile[]>({
  max: 128,
  ttl: 1000 * 60 * 60,
});

const singleFileHighlightedCache = new LRUCache<
  string,
  HighlightedRegistryFile
>({
  max: 256,
  ttl: 1000 * 60 * 60,
});

export function getAllRegistrySourceNames(): string[] {
  return [
    ...registry.items.map(({ name }) => name),
    ...getAllAppPreviewNames(),
  ];
}

export function hasRegistrySource(name: string): boolean {
  return validRegistryNames.has(name) || isAppPreview(name);
}

export async function getRegistrySourceFiles(
  name: string
): Promise<RegistryItemFile[] | null> {
  const cached = rawFilesCache.get(name);

  if (cached) return cached;

  const item = validRegistryNames.has(name)
    ? await getRegistryItem(name)
    : null;
  const files = validRegistryNames.has(name)
    ? (item?.files ?? null)
    : await readAppPreviewFiles(name);

  if (files) {
    rawFilesCache.set(name, files);
  }

  return files;
}

export async function getFullHighlightedRegistryFiles(
  name: string,
  files: RegistryItemFile[]
): Promise<HighlightedRegistryFile[]> {
  const cached = fullHighlightedCache.get(name);

  if (cached) return cached;

  const highlightedFiles = (await highlightFiles(files)) ?? [];

  fullHighlightedCache.set(name, highlightedFiles);

  return highlightedFiles;
}

export async function getSingleHighlightedRegistryFile(
  cacheKey: string,
  file: RegistryItemFile
): Promise<HighlightedRegistryFile | null> {
  const cached = singleFileHighlightedCache.get(cacheKey);
  if (cached) return cached;

  const highlightedList = await highlightFiles([file]);
  const highlighted = highlightedList?.[0] ?? null;

  if (highlighted) {
    singleFileHighlightedCache.set(cacheKey, highlighted);
  }

  return highlighted;
}
