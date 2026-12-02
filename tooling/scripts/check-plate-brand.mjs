#!/usr/bin/env node
// Zero-baseline brand-boundary gate: Plate is the public product brand.
// Plite/plitejs belongs in /docs/plite (and explicit engine-comparison or
// benchmark caveats), never in homepage, pricing, account, sink, registry
// demos, or general Plate docs.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PLITE_MENTION_RE = /\bplite(?:js)?\b/iu;

const ALLOWLISTED_FILES = new Set([
  'content/docs/(guides)/comparison.cn.mdx',
  'content/docs/(guides)/comparison.mdx',
  'content/docs/(guides)/performance.cn.mdx',
  'content/docs/(guides)/performance.mdx',
]);

const SINGLE_FILES = [
  'apps/www/src/app/(app)/page.tsx',
  'apps/www/src/app/cn/page.tsx',
  'apps/www/src/lib/pricing.ts',
  'skills/plate/references/pricing.md',
];

const SCANNED_DIRS = [
  { dir: 'apps/www/src/app/(app)/_components', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/pricing', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/pricing.md', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/account', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/cn/pricing', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/cn/account', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/components/sink', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/registry/examples', ext: /-demo\.tsx$/u },
  { dir: 'content/docs', ext: /\.mdx?$/u },
];

const walkFiles = (root, relDir, extRe, out) => {
  const fullDir = path.join(root, relDir);
  if (!existsSync(fullDir)) return;
  for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (rel === 'content/docs/plite') continue;
      walkFiles(root, rel, extRe, out);
    } else if (
      entry.isFile() &&
      extRe.test(entry.name) &&
      !/\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(entry.name)
    ) {
      out.push(rel);
    }
  }
};

export const scanPlateBrandText = (file, source) => {
  if (ALLOWLISTED_FILES.has(file) || file.startsWith('content/docs/plite/')) {
    return [];
  }
  const findings = [];
  const lines = source.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index];
    const trimmed = lineText.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    if (PLITE_MENTION_RE.test(lineText)) {
      findings.push({
        file,
        line: index + 1,
        text: trimmed,
      });
    }
  }
  return findings;
};

export const scanPlateBrand = (root = REPO_ROOT) => {
  const files = [];
  for (const rel of SINGLE_FILES) {
    if (existsSync(path.join(root, rel))) files.push(rel);
  }
  for (const { dir, ext } of SCANNED_DIRS) {
    walkFiles(root, dir, ext, files);
  }
  const unique = [...new Set(files)].sort((a, b) => a.localeCompare(b));
  const findings = [];
  for (const rel of unique) {
    const source = readFileSync(path.join(root, rel), 'utf-8');
    findings.push(...scanPlateBrandText(rel, source));
  }
  return { filesChecked: unique.length, findings };
};

const main = () => {
  const { filesChecked, findings } = scanPlateBrand(REPO_ROOT);
  if (findings.length > 0) {
    for (const finding of findings) {
      console.error(`${finding.file}:${finding.line}: ${finding.text}`);
    }
    console.error(
      `Found ${findings.length} Plite/plitejs brand leak(s) across public Plate surfaces. Plate is the public brand; keep Plite/plitejs inside content/docs/plite/ (or explicit comparison/performance caveats).`
    );
    return 1;
  }
  console.info(`Plate brand boundary passed (${filesChecked} files).`);
  return 0;
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
