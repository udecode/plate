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
  EXAMPLES_DIR,
  REPO_ROOT,
  scanBlockInstallability,
  scanOrphanDemos,
  scanSliceDuplicates,
} from './check-demo-craft-catalog.mjs';
import {
  scanBlockFrameContracts,
  scanInlinePreviewContracts,
} from './check-demo-craft-contracts.mjs';
import {
  enforceBaseline,
  groupFindings,
  lineIdentity,
} from './finding-baseline.mjs';

export {
  BLOCKS_CATALOG_FILE,
  scanBlockInstallability,
  scanOrphanDemos,
  scanSliceDuplicates,
} from './check-demo-craft-catalog.mjs';
export {
  scanBlockFrameContracts,
  scanInlinePreviewContracts,
} from './check-demo-craft-contracts.mjs';

const PREVIEWS_DIR = 'apps/www/src/previews';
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
