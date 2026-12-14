#!/usr/bin/env node
// Deterministic demo-craft gate over apps/www/src/registry/examples/*-demo.tsx
// and apps/www/src/previews/*/*-demo.tsx, plus /blocks frame height contracts.
// Catches QA-harness controls, architecture/synthetic copy,
// visible JSON dumps, ignored registry iframeHeight metadata, and hardcoded
// shell heights exceeding the block's desktop /blocks frame height.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  enforceBaseline,
  groupFindings,
  lineIdentity,
} from './finding-baseline.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const EXAMPLES_DIR = 'apps/www/src/registry/examples';
const PREVIEWS_DIR = 'apps/www/src/previews';
const ACCOUNT_CATALOG_FILE =
  'apps/www/src/app/(app)/account/account-catalog-pro.ts';
export const BLOCKS_CATALOG_FILE =
  'apps/www/src/app/(app)/blocks/blocks-catalog.ts';
const CONTENT_DOCS_DIR = 'content/docs';
const BLOCK_PREVIEW_FRAME_FILE =
  'apps/www/src/app/(app)/blocks/block-preview-frame.tsx';
const BLOCK_FRAME_HEIGHT_FILE = 'apps/www/src/lib/block-frame-height.ts';
const BLOCK_VIEWER_FILE = 'apps/www/src/components/block-viewer.tsx';
const COMPONENT_PREVIEW_FILE = 'apps/www/src/components/component-preview.tsx';
const EXAMPLE_RUNTIME_FILE = 'apps/www/src/components/example-runtime.tsx';
const PREVIEWS_MANIFEST_FILE = 'apps/www/src/previews/manifest.ts';
const REGISTRY_BLOCKS_FILE = 'apps/www/src/registry/registry-blocks.ts';
const REGISTRY_EXAMPLES_FILE = 'apps/www/src/registry/registry-examples.ts';
export const BASELINE = 'tooling/scripts/check-demo-craft-baseline.json';

const DEMO_CRAFT_RULES = [
  'demo-blocks-not-installable',
  'demo-frame-overflow',
  'demo-harness-control',
  'demo-ignored-iframe-height',
  'demo-inline-preview-containment',
  'demo-orphan',
  'demo-slice-duplicate',
  'demo-synthetic-copy',
  'demo-visible-json',
];

const RULE_FIX_HELP = {
  'demo-blocks-not-installable':
    "Promote this /blocks slug into `registry-examples.ts` or `registry-blocks.ts` so `npx shadcn add @plate/<slug>` resolves, or mark concept previews in `APP_PREVIEW_MANIFEST` with `category: 'demos'`.",
  'demo-orphan':
    'Delete orphan `*-demo.tsx` or embed it in a doc page or `/blocks`.',
  'demo-slice-duplicate':
    "Keep at most 1 `/blocks` card per Pro slice; fold secondary views into the canonical demo's showcase host under `apps/www/src/components/demo-hosts/`.",
};

const DEFAULT_TIER_DESKTOP_PX = {
  compact: 560,
  default: 760,
  tall: 880,
};

const COMPACT_IFRAME_MAX_PX = 580;
const TALL_IFRAME_MIN_PX = 800;

const LINE_RULES = [
  {
    pattern:
      /\b(?:Active actor|Switch actor|Acting as|Select actor|Reset demo|Simulate tamper|Mock server)\b/iu,
    rule: 'demo-harness-control',
  },
  {
    pattern:
      /\b(?:Evasion test|test card|evil\.example|Document [AB]\b|Sample payload|Single AST|Server-side AST|fluid-hybrid MSO|frozen copy|Each run works on|named root|content roots?|closed-schema)\b/iu,
    rule: 'demo-synthetic-copy',
  },
  {
    ignore: /\b(?:localStorage|sessionStorage)\.setItem\s*\(/u,
    pattern: /\bJSON\.stringify\(/u,
    rule: 'demo-visible-json',
  },
];

const FIXED_PX_HEIGHT_RE = /(?<![a-z0-9-])(?:min-)?h-\[(\d+)px\]/gu;
const FIXED_SCALE_HEIGHT_RE = /(?<![a-z0-9-])(?:min-)?h-(\d{3})\b/gu;
const CLAMPED_HEIGHT_RE = /\bmax-h-full\b|calc\(\s*100d?vh|\bmin\(/u;

const tierForIframeHeight = (iframeHeight) => {
  if (typeof iframeHeight !== 'number' || !Number.isFinite(iframeHeight)) {
    return 'default';
  }
  if (iframeHeight <= COMPACT_IFRAME_MAX_PX) return 'compact';
  if (iframeHeight >= TALL_IFRAME_MIN_PX) return 'tall';

  return 'default';
};

export const scanDemoCraftText = (file, source) => {
  const findings = [];
  const lines = source.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index];
    const trimmed = lineText.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    for (const { ignore, pattern, rule } of LINE_RULES) {
      if (pattern.test(lineText) && !ignore?.test(lineText)) {
        findings.push({
          file,
          identity: lineIdentity(source, index + 1),
          line: index + 1,
          rule,
        });
      }
    }
  }
  return findings;
};

export const scanDemoFrameOverflowText = (file, source, maxDesktopHeight) => {
  const findings = [];
  const lines = source.split(/\r?\n/u);

  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index];
    const trimmed = lineText.trim();
    if (
      trimmed.startsWith('//') ||
      trimmed.startsWith('*') ||
      CLAMPED_HEIGHT_RE.test(lineText)
    ) {
      continue;
    }

    let exceeded = false;

    for (const match of lineText.matchAll(FIXED_PX_HEIGHT_RE)) {
      if (Number(match[1]) > maxDesktopHeight) {
        exceeded = true;
        break;
      }
    }

    if (!exceeded) {
      for (const match of lineText.matchAll(FIXED_SCALE_HEIGHT_RE)) {
        if (Number(match[1]) * 4 > maxDesktopHeight) {
          exceeded = true;
          break;
        }
      }
    }

    if (exceeded) {
      findings.push({
        file,
        identity: lineIdentity(source, index + 1),
        line: index + 1,
        rule: 'demo-frame-overflow',
      });
    }
  }

  return findings;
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

  const catalogPath = path.join(root, BLOCKS_CATALOG_FILE);
  const framePath = path.join(root, BLOCK_PREVIEW_FRAME_FILE);
  const registryPath = path.join(root, REGISTRY_EXAMPLES_FILE);

  if (!existsSync(catalogPath)) {
    return { findings, resolvedHeights };
  }

  const tierPx = parseTierDesktopHeights(root);
  const catalogSource = readFileSync(catalogPath, 'utf-8');
  const catalogTiers = parseCatalogBlockTiers(catalogSource);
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

  for (const [slug, explicitTier] of catalogTiers.entries()) {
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
        catalogSource
          .split(/\r?\n/u)
          .findIndex((line) => line.includes(`'${slug}'`)) + 1;
      findings.push({
        file: BLOCKS_CATALOG_FILE,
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

const collectDemoFiles = (root) => {
  const entries = [];

  const examplesDir = path.join(root, EXAMPLES_DIR);
  if (existsSync(examplesDir)) {
    for (const name of readdirSync(examplesDir)
      .filter((item) => item.endsWith('-demo.tsx'))
      .sort((a, b) => a.localeCompare(b))) {
      entries.push({
        rel: `${EXAMPLES_DIR}/${name}`,
        slug: name.slice(0, -'.tsx'.length),
      });
    }
  }

  const previewsDir = path.join(root, PREVIEWS_DIR);
  if (existsSync(previewsDir)) {
    for (const dirName of readdirSync(previewsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))) {
      const subDir = path.join(previewsDir, dirName);
      for (const name of readdirSync(subDir)
        .filter((item) => item.endsWith('-demo.tsx'))
        .sort((a, b) => a.localeCompare(b))) {
        entries.push({
          rel: `${PREVIEWS_DIR}/${dirName}/${name}`,
          slug: name.slice(0, -'.tsx'.length),
        });
      }
    }
  }

  return entries;
};

const extractBracketedSection = (source, anchorRe, openChar, closeChar) => {
  const match = anchorRe.exec(source);
  if (!match) return null;

  const start = source.indexOf(openChar, match.index + match[0].length);
  if (start === -1) return null;

  let depth = 0;
  let inString = null;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let index = start; index < source.length; index += 1) {
    const ch = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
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
    if (ch === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return {
          end: index + 1,
          start,
          text: source.slice(start, index + 1),
        };
      }
    }
  }

  return null;
};

const extractTopLevelObjectChunks = (source, baseOffset = 0) => {
  const chunks = [];
  let depth = 0;
  let start = -1;
  let inString = null;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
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
    if (ch === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        chunks.push({
          offset: baseOffset + start,
          text: source.slice(start, index + 1),
        });
        start = -1;
      }
    }
  }

  return chunks;
};

const lineNumberAtOffset = (source, offset) =>
  source.slice(0, Math.max(0, offset)).split(/\r?\n/u).length;

const parseBlocksCatalogEntries = (source) => {
  const entries = [];

  const sliceCopySection = extractBracketedSection(
    source,
    /\bSLICE_BLOCK_COPY\b[\s\S]*?=(?=\s*\{)/u,
    '{',
    '}'
  );
  if (sliceCopySection) {
    const inner = sliceCopySection.text.slice(1, -1);
    const innerOffset = sliceCopySection.start + 1;
    for (const chunk of extractTopLevelObjectChunks(inner, innerOffset)) {
      const beforeChunk = source.slice(
        Math.max(sliceCopySection.start, chunk.offset - 120),
        chunk.offset
      );
      const keyMatch = beforeChunk.match(/'([a-z0-9-]+)':\s*$/u);
      if (!keyMatch) continue;
      const sliceMatch = chunk.text.match(/\bsliceName:\s*'([a-z0-9-]+)'/u);
      entries.push({
        fromSliceCopy: true,
        isConceptDemo: false,
        line: lineNumberAtOffset(source, chunk.offset),
        sliceName: sliceMatch?.[1] ?? null,
        slug: keyMatch[1],
      });
    }
  }

  const outsideSliceCopy = sliceCopySection
    ? `${source.slice(0, sliceCopySection.start)}${' '.repeat(sliceCopySection.end - sliceCopySection.start)}${source.slice(sliceCopySection.end)}`
    : source;

  for (const chunk of extractTopLevelObjectChunks(outsideSliceCopy, 0)) {
    const slugMatch = chunk.text.match(/\bslug:\s*'([a-z0-9-]+)'/u);
    if (!slugMatch) continue;
    const sliceMatch = chunk.text.match(/\bsliceName:\s*'([a-z0-9-]+)'/u);
    const isConceptDemo = /\bcategory:\s*'demos'(?=[,\s}])/u.test(chunk.text);
    entries.push({
      fromSliceCopy: false,
      isConceptDemo,
      line: lineNumberAtOffset(source, chunk.offset),
      sliceName: sliceMatch?.[1] ?? null,
      slug: slugMatch[1],
    });
  }

  return entries;
};

const parseRegistryArrayNames = (
  source,
  exportPattern,
  { skipUnpublished = false } = {}
) => {
  const names = new Set();
  const section = extractBracketedSection(source, exportPattern, '[', ']');
  if (!section) return names;
  for (const chunk of extractTopLevelObjectChunks(
    section.text.slice(1, -1),
    section.start + 1
  )) {
    if (skipUnpublished && /\bregistry:\s*false\b/u.test(chunk.text)) continue;
    const nameMatch = chunk.text.match(/\bname:\s*'([a-z0-9-]+)'/u);
    if (nameMatch) names.add(nameMatch[1]);
  }
  return names;
};

const parseRegisteredNamesByExampleStem = (source) => {
  const byStem = new Map();
  for (const chunk of extractTopLevelObjectChunks(source, 0)) {
    const nameMatch = chunk.text.match(/\bname:\s*'([a-z0-9-]+)'/u);
    if (!nameMatch) continue;
    for (const fileMatch of chunk.text.matchAll(
      /path:\s*'examples\/([a-z0-9-]+-demo)\.tsx'/gu
    )) {
      const names = byStem.get(fileMatch[1]) ?? new Set();
      names.add(nameMatch[1]);
      byStem.set(fileMatch[1], names);
    }
  }
  return byStem;
};

const parseAppPreviewManifestNames = (source) => {
  const names = new Set();
  const section = extractBracketedSection(
    source,
    /export\s+const\s+APP_PREVIEW_MANIFEST\b[\s\S]*?=(?=\s*\{)/u,
    '{',
    '}'
  );
  const target = section ? section.text : source;
  for (const match of target.matchAll(/^\s*'([a-z0-9-]+)':\s*\{/gmu)) {
    names.add(match[1]);
  }
  for (const match of target.matchAll(/\bname:\s*'([a-z0-9-]+)'/gu)) {
    names.add(match[1]);
  }
  return names;
};

const parseProSliceDemoSlugs = (source) => {
  const slicesBySlug = new Map();
  const section = extractBracketedSection(
    source,
    /export\s+const\s+PRO_SLICES\b[^=]*=(?=\s*\[)/u,
    '[',
    ']'
  );
  if (!section) return slicesBySlug;

  for (const chunk of extractTopLevelObjectChunks(
    section.text.slice(1, -1),
    section.start + 1
  )) {
    const nameMatch = chunk.text.match(/\bname:\s*'([a-z0-9-]+)'/u);
    const hrefMatch = chunk.text.match(
      /\bdemoHref:\s*'\/blocks\/([a-z0-9-]+)'/u
    );
    if (!nameMatch || !hrefMatch) continue;
    const names = slicesBySlug.get(hrefMatch[1]) ?? [];
    names.push(nameMatch[1]);
    slicesBySlug.set(hrefMatch[1], names);
  }

  return slicesBySlug;
};

const collectEnDocFiles = (dir) => {
  const files = [];
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectEnDocFiles(full));
    } else if (entry.name.endsWith('.mdx') && !entry.name.endsWith('.cn.mdx')) {
      files.push(full);
    }
  }
  return files;
};

const readOptional = (root, rel) => {
  const full = path.join(root, rel);
  return existsSync(full) ? readFileSync(full, 'utf-8') : '';
};

export const scanBlockInstallability = (root = REPO_ROOT) => {
  const findings = [];
  const catalogSource = readOptional(root, BLOCKS_CATALOG_FILE);
  if (!catalogSource) return findings;

  const registrySource = readOptional(root, REGISTRY_EXAMPLES_FILE);
  const publishedNames = new Set([
    ...parseRegistryArrayNames(
      registrySource,
      /export\s+const\s+examples\b[^=]*=(?=\s*\[)/u,
      { skipUnpublished: true }
    ),
    ...parseRegistryArrayNames(
      readOptional(root, REGISTRY_BLOCKS_FILE),
      /export\s+const\s+registryBlocks\b[^=]*=(?=\s*\[)/u
    ),
  ]);
  const unpublishedExampleNames = parseRegistryArrayNames(
    registrySource,
    /export\s+const\s+demoExamples\b[^=]*=(?=\s*\(?\s*\[)/u
  );
  const manifestSource = readOptional(root, PREVIEWS_MANIFEST_FILE);
  const manifestNames = manifestSource
    ? parseAppPreviewManifestNames(manifestSource)
    : new Set();

  const seen = new Set();
  for (const { isConceptDemo, line, slug } of parseBlocksCatalogEntries(
    catalogSource
  )) {
    if (seen.has(slug)) continue;
    seen.add(slug);
    const invalid = isConceptDemo
      ? !manifestNames.has(slug) && !unpublishedExampleNames.has(slug)
      : manifestNames.has(slug) || !publishedNames.has(slug);
    if (invalid) {
      findings.push({
        file: BLOCKS_CATALOG_FILE,
        identity: `block-not-installable:${slug}`,
        line,
        rule: 'demo-blocks-not-installable',
      });
    }
  }

  return findings;
};

export const scanSliceDuplicates = (root = REPO_ROOT) => {
  const findings = [];
  const catalogSource = readOptional(root, BLOCKS_CATALOG_FILE);
  if (!catalogSource) return findings;

  const lines = catalogSource.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    if (/\bSLICE_COMPANION_SLUGS\b/u.test(lines[index])) {
      findings.push({
        file: BLOCKS_CATALOG_FILE,
        identity: 'forbidden:SLICE_COMPANION_SLUGS',
        line: index + 1,
        rule: 'demo-slice-duplicate',
      });
    }
  }

  const accountSource = readOptional(root, ACCOUNT_CATALOG_FILE);
  const proSlicesBySlug = accountSource
    ? parseProSliceDemoSlugs(accountSource)
    : new Map();

  const entriesBySlice = new Map();
  for (const entry of parseBlocksCatalogEntries(catalogSource)) {
    const sliceNames = entry.sliceName
      ? [entry.sliceName]
      : entry.fromSliceCopy
        ? (proSlicesBySlug.get(entry.slug) ?? [])
        : [];

    for (const sliceName of sliceNames) {
      const list = entriesBySlice.get(sliceName) ?? [];
      list.push(entry);
      entriesBySlice.set(sliceName, list);
    }
  }

  for (const [sliceName, list] of entriesBySlice.entries()) {
    if (list.length > 1) {
      findings.push({
        file: BLOCKS_CATALOG_FILE,
        identity: `duplicate-slice:${sliceName}`,
        line: list[1].line,
        rule: 'demo-slice-duplicate',
      });
    }
  }

  return findings;
};

export const scanOrphanDemos = (root = REPO_ROOT) => {
  const findings = [];
  const examplesDir = path.join(root, EXAMPLES_DIR);
  if (!existsSync(examplesDir)) return findings;

  const demoFiles = readdirSync(examplesDir)
    .filter((name) => name.endsWith('-demo.tsx'))
    .sort((a, b) => a.localeCompare(b));
  if (demoFiles.length === 0) return findings;

  const referencedNames = new Set();

  const blocksCatalogSource = readOptional(root, BLOCKS_CATALOG_FILE);
  const accountSource = readOptional(root, ACCOUNT_CATALOG_FILE);
  const proSlicesBySlug = accountSource
    ? parseProSliceDemoSlugs(accountSource)
    : new Map();
  const manifestSource = readOptional(root, PREVIEWS_MANIFEST_FILE);
  const manifestNames = manifestSource
    ? parseAppPreviewManifestNames(manifestSource)
    : new Set();

  for (const entry of parseBlocksCatalogEntries(blocksCatalogSource)) {
    if (entry.fromSliceCopy) {
      if (manifestNames.has(entry.slug)) continue;
      const sliceNames = proSlicesBySlug.get(entry.slug) ?? [];
      if (sliceNames.length === 0) continue;
      if (entry.sliceName && !sliceNames.includes(entry.sliceName)) continue;
    }
    referencedNames.add(entry.slug);
  }

  for (const docFile of collectEnDocFiles(path.join(root, CONTENT_DOCS_DIR))) {
    const docSource = readFileSync(docFile, 'utf-8');
    for (const match of docSource.matchAll(
      /(?:\bname=["']|\/blocks\/|\/demos\/)([a-z0-9-]+)/gu
    )) {
      referencedNames.add(match[1]);
    }
  }

  // Keep intentional Pro-workbench and browser-tested demo routes live.
  const proWorkbenchSrcDir = path.join(root, 'private-apps/pro-workbench/src');
  if (existsSync(proWorkbenchSrcDir)) {
    for (const entry of readdirSync(proWorkbenchSrcDir, {
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const proWorkbenchSource = readFileSync(
        path.join(proWorkbenchSrcDir, entry.name),
        'utf-8'
      );
      for (const match of proWorkbenchSource.matchAll(
        /['"]([a-z0-9-]+-demo)\.tsx['"]/gu
      )) {
        referencedNames.add(match[1]);
      }
    }
  }
  const browserTestsDirs = [
    path.join(root, 'apps/www/tests/browser'),
    path.join(root, 'api/pro/registry/playwright-suite'),
  ];
  const walkSpecs = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkSpecs(full);
      } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
        const specSource = readFileSync(full, 'utf-8');
        for (const match of specSource.matchAll(
          /\/blocks\/([a-z0-9-]+-demo)\b/gu
        )) {
          referencedNames.add(match[1]);
        }
      }
    }
  };
  for (const dir of browserTestsDirs) {
    if (existsSync(dir)) walkSpecs(dir);
  }

  const registrySource = readOptional(root, REGISTRY_EXAMPLES_FILE);
  const registeredByStem = registrySource
    ? parseRegisteredNamesByExampleStem(registrySource)
    : new Map();

  for (const fileName of demoFiles) {
    const stem = fileName.slice(0, -'.tsx'.length);
    const candidates = [stem, ...(registeredByStem.get(stem) ?? [])];
    if (!candidates.some((name) => referencedNames.has(name))) {
      findings.push({
        file: `${EXAMPLES_DIR}/${fileName}`,
        identity: `orphan-demo:${stem}`,
        line: 1,
        rule: 'demo-orphan',
      });
    }
  }

  return findings;
};

export const scanDemoCraft = (root = REPO_ROOT) => {
  const entries = collectDemoFiles(root);
  const { findings: contractFindings, resolvedHeights } =
    scanBlockFrameContracts(root);
  const inlinePreviewFindings = scanInlinePreviewContracts(root);
  const installabilityFindings = scanBlockInstallability(root);
  const sliceDuplicateFindings = scanSliceDuplicates(root);
  const orphanDemoFindings = scanOrphanDemos(root);

  const findings = [];
  const byFile = new Map();

  const recordHits = (rel, source, hits) => {
    if (hits.length === 0) return;
    findings.push(...hits);
    const existing = byFile.get(rel);
    const rules = [
      ...new Set([...(existing?.rules ?? []), ...hits.map((hit) => hit.rule)]),
    ].sort((a, b) => a.localeCompare(b));
    byFile.set(rel, {
      count: (existing?.count ?? 0) + hits.length,
      file: rel,
      loc: source.split(/\r?\n/u).length,
      rules,
      slug: path.basename(rel, '.tsx').replace(/-demo$/u, ''),
    });
  };

  for (const hit of [
    ...contractFindings,
    ...inlinePreviewFindings,
    ...installabilityFindings,
    ...sliceDuplicateFindings,
    ...orphanDemoFindings,
  ]) {
    const fullPath = path.join(root, hit.file);
    const source = existsSync(fullPath) ? readFileSync(fullPath, 'utf-8') : '';
    recordHits(hit.file, source, [hit]);
  }

  for (const { rel, slug } of entries) {
    const source = readFileSync(path.join(root, rel), 'utf-8');
    const hits = scanDemoCraftText(rel, source);
    const frameBudget = resolvedHeights.get(slug);
    if (frameBudget) {
      hits.push(
        ...scanDemoFrameOverflowText(rel, source, frameBudget.desktopPx)
      );
    }
    recordHits(rel, source, hits);
  }

  const files = [...byFile.values()].sort(
    (a, b) => b.count - a.count || b.loc - a.loc || a.slug.localeCompare(b.slug)
  );
  return {
    files,
    findings,
    grouped: groupFindings(findings),
    totalFiles: files.length,
    totalFindings: findings.length,
  };
};

const main = (argv = process.argv.slice(2)) => {
  const scan = scanDemoCraft(REPO_ROOT);
  if (argv.includes('--json')) {
    console.info(
      JSON.stringify(
        {
          files: scan.files,
          totalFiles: scan.totalFiles,
          totalFindings: scan.totalFindings,
        },
        null,
        2
      )
    );
    return 0;
  }

  const mode = argv.includes('--init')
    ? 'init'
    : argv.includes('--check')
      ? 'check'
      : 'lower';

  return enforceBaseline({
    describe: (key) => {
      const rule = key.split(' ', 1)[0];
      const help = RULE_FIX_HELP[rule];
      return help ? `${key}\n  Fix: ${help}` : key;
    },
    file: BASELINE,
    found: scan.grouped,
    lowerCommand: 'node tooling/scripts/check-demo-craft.mjs',
    mode,
    newFindingsHelp:
      'Every demo in apps/www/src/registry/examples/*-demo.tsx and apps/www/src/previews/*/*-demo.tsx must tell a product story (<=300 lines, no QA-harness controls, no architecture/synthetic copy, no raw JSON dumps), fit its /blocks desktop frame height without ignoring meta.iframeHeight, keep every /blocks slug installable in `export const examples`, keep at most 1 /blocks card per Pro slice, and leave zero orphan `*-demo.tsx` files. Follow .agents/skills/plate-ui/SKILL.md Principle #3 and keep adversarial/multi-actor probes in Playwright tests.',
    rules: DEMO_CRAFT_RULES,
  });
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
