import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  readBlocksCatalogSources,
  REGISTRY_EXAMPLES_FILE,
  REPO_ROOT,
} from './check-demo-craft-catalog.mjs';

const BLOCK_PREVIEW_FRAME_FILE =
  'apps/www/src/app/(app)/blocks/block-preview-frame.tsx';
const BLOCK_FRAME_HEIGHT_FILE = 'apps/www/src/lib/block-frame-height.ts';
const BLOCK_VIEWER_FILE = 'apps/www/src/components/block-viewer.tsx';
const COMPONENT_PREVIEW_FILE = 'apps/www/src/components/component-preview.tsx';
const EXAMPLE_RUNTIME_FILE = 'apps/www/src/components/example-runtime.tsx';

const DEFAULT_TIER_DESKTOP_PX = {
  compact: 560,
  default: 760,
  tall: 880,
};

const COMPACT_IFRAME_MAX_PX = 580;
const TALL_IFRAME_MIN_PX = 800;

const tierForIframeHeight = (iframeHeight) => {
  if (typeof iframeHeight !== 'number' || !Number.isFinite(iframeHeight)) {
    return 'default';
  }
  if (iframeHeight <= COMPACT_IFRAME_MAX_PX) return 'compact';
  if (iframeHeight >= TALL_IFRAME_MIN_PX) return 'tall';

  return 'default';
};

const parseTierDesktopHeights = (root) => {
  const fullPath = path.join(root, BLOCK_FRAME_HEIGHT_FILE);
  if (!existsSync(fullPath)) return { ...DEFAULT_TIER_DESKTOP_PX };

  const source = readFileSync(fullPath, 'utf-8');
  const heights = { ...DEFAULT_TIER_DESKTOP_PX };
  for (const tier of ['compact', 'default', 'tall']) {
    const match = source.match(
      new RegExp(`${tier}:\\s*\\{\\s*desktop:\\s*(\\d+)`, 'u')
    );
    if (match) heights[tier] = Number(match[1]);
  }
  return heights;
};

const parseCatalogBlockTiers = (source) => {
  const tiers = new Map();
  const lines = source.split(/\r?\n/u);

  // Match object entries in SLICE_BLOCK_COPY (`'slug-demo': { ... }`) and array items (`slug: 'slug-demo'`).
  let currentKey = null;
  let currentTier;
  let braceDepth = 0;
  const commit = () => {
    if (currentKey) {
      tiers.set(currentKey, currentTier ?? null);
    }
    currentKey = null;
    currentTier = undefined;
  };

  for (const line of lines) {
    const keyedStart = line.match(/^\s*'([a-z0-9-]+-demo)':\s*\{/u);
    if (keyedStart) {
      commit();
      currentKey = keyedStart[1];
      braceDepth = 1;
      continue;
    }

    if (currentKey) {
      const ph = line.match(/previewHeight:\s*'(compact|default|tall)'/u);
      if (ph) currentTier = ph[1];
      for (const ch of line) {
        if (ch === '{') braceDepth += 1;
        else if (ch === '}') braceDepth -= 1;
      }
      if (braceDepth <= 0) commit();
      continue;
    }

    const ph = line.match(/previewHeight:\s*'(compact|default|tall)'/u);
    if (ph) currentTier = ph[1];
    const slugMatch = line.match(/slug:\s*'([a-z0-9-]+-demo)'/u);
    if (slugMatch) {
      tiers.set(slugMatch[1], currentTier ?? null);
      currentTier = undefined;
    }
    if (line.includes('},')) {
      currentTier = undefined;
    }
  }
  commit();
  return tiers;
};

const parseRegistryIframeHeights = (source) => {
  const heights = new Map();
  let itemDepth = 0;
  let itemStart = -1;
  let inString = null;
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === '{') {
      if (itemDepth === 0) itemStart = index;
      itemDepth += 1;
    } else if (ch === '}') {
      itemDepth -= 1;
      if (itemDepth === 0 && itemStart !== -1) {
        const chunk = source.slice(itemStart, index + 1);
        const heightMatch = chunk.match(/\biframeHeight:\s*(\d+)/u);
        const nameMatch = chunk.match(/\bname:\s*'([a-z0-9-]+-demo)'/u);
        if (heightMatch && nameMatch) {
          heights.set(nameMatch[1], Number(heightMatch[1]));
        }
        itemStart = -1;
      }
    }
  }

  return heights;
};

export const scanBlockFrameContracts = (root = REPO_ROOT) => {
  const findings = [];
  const resolvedHeights = new Map();

  const framePath = path.join(root, BLOCK_PREVIEW_FRAME_FILE);
  const registryPath = path.join(root, REGISTRY_EXAMPLES_FILE);

  const catalogSources = readBlocksCatalogSources(root);
  if (catalogSources.length === 0) {
    return { findings, resolvedHeights };
  }

  const tierPx = parseTierDesktopHeights(root);
  const catalogTiers = catalogSources.flatMap(({ file, source }) =>
    [...parseCatalogBlockTiers(source)].map(([slug, explicitTier]) => ({
      explicitTier,
      file,
      slug,
      source,
    }))
  );
  const registryHeights = existsSync(registryPath)
    ? parseRegistryIframeHeights(readFileSync(registryPath, 'utf-8'))
    : new Map();

  if (existsSync(framePath)) {
    const frameSource = readFileSync(framePath, 'utf-8');
    if (!frameSource.includes('resolveBlockPreviewHeightTier')) {
      findings.push({
        file: BLOCK_PREVIEW_FRAME_FILE,
        identity: 'missing-resolveBlockPreviewHeightTier',
        line: 1,
        rule: 'demo-ignored-iframe-height',
      });
    }
  }

  for (const { explicitTier, file, slug, source } of catalogTiers) {
    const registryHeight = registryHeights.get(slug);
    const registryTier = tierForIframeHeight(registryHeight);
    const resolvedTier = explicitTier ?? registryTier;
    const resolvedPx = tierPx[resolvedTier];

    resolvedHeights.set(slug, { desktopPx: resolvedPx, tier: resolvedTier });

    if (
      explicitTier &&
      typeof registryHeight === 'number' &&
      tierPx[explicitTier] < tierPx[registryTier]
    ) {
      const slugLine =
        source.split(/\r?\n/u).findIndex((line) => line.includes(`'${slug}'`)) +
        1;
      findings.push({
        file,
        identity: `ignored-iframe-height:${slug}`,
        line: Math.max(1, slugLine),
        rule: 'demo-ignored-iframe-height',
      });
    }
  }

  return { findings, resolvedHeights };
};

export const scanInlinePreviewContracts = (root = REPO_ROOT) => {
  const findings = [];
  const blockViewerPath = path.join(root, BLOCK_VIEWER_FILE);
  const previewPath = path.join(root, COMPONENT_PREVIEW_FILE);
  const runtimePath = path.join(root, EXAMPLE_RUNTIME_FILE);

  if (existsSync(blockViewerPath)) {
    const source = readFileSync(blockViewerPath, 'utf-8');
    const inlineAnchor = source.indexOf('data-inline-preview');
    const inlineSection =
      inlineAnchor === -1
        ? source
        : source.slice(Math.max(0, inlineAnchor - 500), inlineAnchor + 120);

    if (
      !inlineSection.includes('flex-col') ||
      !/\bflex\b/u.test(inlineSection)
    ) {
      findings.push({
        file: BLOCK_VIEWER_FILE,
        identity: 'inline-preview-not-flex-col',
        line:
          inlineAnchor === -1
            ? 1
            : source.slice(0, inlineAnchor).split(/\r?\n/u).length,
        rule: 'demo-inline-preview-containment',
      });
    }
  }

  if (existsSync(previewPath)) {
    const source = readFileSync(previewPath, 'utf-8');
    if (
      /align\s*===\s*'start'\s*&&\s*height\s*&&\s*'grid-rows-\[minmax\(0,1fr\)\]'/u.test(
        source
      ) ||
      !source.includes('grid-rows-[minmax(0,1fr)]')
    ) {
      const line =
        source
          .split(/\r?\n/u)
          .findIndex((text) => text.includes('grid-rows-[minmax(0,1fr)]')) + 1;
      findings.push({
        file: COMPONENT_PREVIEW_FILE,
        identity: 'preview-surface-unbounded-height',
        line: Math.max(1, line),
        rule: 'demo-inline-preview-containment',
      });
    }
  }

  if (existsSync(runtimePath)) {
    const source = readFileSync(runtimePath, 'utf-8');
    const gateAnchor = source.indexOf('export function ExampleViewportGate');
    const gateSection =
      gateAnchor === -1 ? source : source.slice(gateAnchor, gateAnchor + 1400);

    if (!gateSection.includes('min-h-0') || !gateSection.includes('flex-col')) {
      findings.push({
        file: EXAMPLE_RUNTIME_FILE,
        identity: 'viewport-gate-breaks-flex-chain',
        line:
          gateAnchor === -1
            ? 1
            : source.slice(0, gateAnchor).split(/\r?\n/u).length,
        rule: 'demo-inline-preview-containment',
      });
    }
  }

  return findings;
};
