#!/usr/bin/env node
// Deterministic demo-craft gate over apps/www/src/registry/examples/*-demo.tsx
// and apps/www/src/previews/*/*-demo.tsx, plus /blocks frame height contracts.
// Catches oversized demos, QA-harness controls, architecture/synthetic copy,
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
export const EXAMPLES_DIR = 'apps/www/src/registry/examples';
export const PREVIEWS_DIR = 'apps/www/src/previews';
export const BLOCKS_CATALOG_FILE =
  'apps/www/src/app/(app)/blocks/blocks-catalog.ts';
export const BLOCK_PREVIEW_FRAME_FILE =
  'apps/www/src/app/(app)/blocks/block-preview-frame.tsx';
export const BLOCK_FRAME_HEIGHT_FILE = 'apps/www/src/lib/block-frame-height.ts';
export const BLOCK_VIEWER_FILE = 'apps/www/src/components/block-viewer.tsx';
export const COMPONENT_PREVIEW_FILE =
  'apps/www/src/components/component-preview.tsx';
export const EXAMPLE_RUNTIME_FILE =
  'apps/www/src/components/example-runtime.tsx';
export const REGISTRY_EXAMPLES_FILE =
  'apps/www/src/registry/registry-examples.ts';
export const BASELINE = 'tooling/scripts/check-demo-craft-baseline.json';
export const DEMO_MAX_LINES = 300;

export const DEMO_CRAFT_RULES = [
  'demo-frame-overflow',
  'demo-harness-control',
  'demo-ignored-iframe-height',
  'demo-inline-preview-containment',
  'demo-size',
  'demo-synthetic-copy',
  'demo-visible-json',
];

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
  const lineCount = lines.at(-1) === '' ? lines.length - 1 : lines.length;
  if (lineCount > DEMO_MAX_LINES) {
    findings.push({
      file,
      identity: `loc>${DEMO_MAX_LINES}`,
      line: 1,
      rule: 'demo-size',
    });
  }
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

export const scanDemoCraft = (root = REPO_ROOT) => {
  const entries = collectDemoFiles(root);
  const { findings: contractFindings, resolvedHeights } =
    scanBlockFrameContracts(root);
  const inlinePreviewFindings = scanInlinePreviewContracts(root);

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

  for (const hit of [...contractFindings, ...inlinePreviewFindings]) {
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
    file: BASELINE,
    found: scan.grouped,
    lowerCommand: 'node tooling/scripts/check-demo-craft.mjs',
    mode,
    newFindingsHelp:
      'Every demo in apps/www/src/registry/examples/*-demo.tsx and apps/www/src/previews/*/*-demo.tsx must tell a product story (<=300 lines, no QA-harness controls, no architecture/synthetic copy, no raw JSON dumps) and fit its /blocks desktop frame height without ignoring meta.iframeHeight. Follow .agents/skills/plate-ui/SKILL.md Principle #3 and keep adversarial/multi-actor probes in Playwright tests.',
    rules: DEMO_CRAFT_RULES,
  });
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
