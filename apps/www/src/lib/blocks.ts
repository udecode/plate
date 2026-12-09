import registry from 'registry';
import { registryItemSchema } from 'shadcn/schema';

import { getRegistryDefinition } from '@/lib/rehype-utils';

const REGISTRY_BLOCK_TYPES = new Set(['registry:block']);

export function getAllBlocks() {
  // Parse and validate the registry items
  const items = registryItemSchema.array().parse(registry.items);

  return items.filter(
    (block) =>
      REGISTRY_BLOCK_TYPES.has(block.type) &&
      block.categories?.includes('Editors')
  );
}

export function getBlockIframeHeights(
  slugs: readonly string[]
): Record<string, number> {
  const heights: Record<string, number> = {};

  for (const slug of slugs) {
    const iframeHeight = getRegistryDefinition(slug)?.meta?.iframeHeight;

    if (typeof iframeHeight === 'number' && Number.isFinite(iframeHeight)) {
      heights[slug] = iframeHeight;
    }
  }

  return heights;
}
