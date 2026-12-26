#!/usr/bin/env node
// Shift-Left public-surface guard: bans word-boundary `plite` / `Plite` / `plitejs`
// leaks from public GitHub issue templates, published package sources, www app
// sources, and public Plate skill docs.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export const PUBLIC_PLITE_LEAK_RE = /\bplite(?:js)?\b/iu;

const SCANNED_DIRS = [
  '.github/ISSUE_TEMPLATE',
  'packages/platejs/src',
  'packages/cli/src',
  'apps/www/src',
  'skills/plate',
];

const TEXT_EXTENSIONS = new Set([
  '.cjs',
  '.css',
  '.html',
  '.js',
  '.json',
  '.jsx',
  '.md',
  '.mdx',
  '.mjs',
  '.mts',
  '.ts',
  '.tsx',
  '.txt',
  '.yaml',
  '.yml',
]);

const SKIPPED_DIR_NAMES = new Set([
  '.git',
  '.next',
  '.registry-build',
  '.source',
  '.source-async',
  '.source-dev',
  '__registry__',
  '__tests__',
  'dist',
  'node_modules',
]);

const TEST_FILE_RE = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;
const SKILL_WARNING_RE = /\bnever\s+`?plitejs`?\b/iu;

const normalizeRelPath = (file) => file.replaceAll('\\', '/');

export const isExcludedPublicPliteFile = (rawFile) => {
  const file = normalizeRelPath(rawFile);
  if (
    file === 'apps/www/docs-redirects.json' ||
    file.startsWith('apps/www/src/generated/') ||
    file === 'CHANGELOG.md' ||
    file.endsWith('/CHANGELOG.md') ||
    file.startsWith('apps/www/src/registry/changelog/') ||
    file.includes('/__tests__/') ||
    TEST_FILE_RE.test(file)
  ) {
    return true;
  }
  return false;
};

const isCommentLine = (trimmed) =>
  trimmed.startsWith('//') ||
  trimmed.startsWith('*') ||
  trimmed.startsWith('/*');

export const scanPublicPliteText = (rawFile, source) => {
  const file = normalizeRelPath(rawFile);
  if (isExcludedPublicPliteFile(file)) return [];

  const findings = [];
  if (PUBLIC_PLITE_LEAK_RE.test(file)) {
    findings.push({
      file,
      line: 1,
      rule: 'no-public-plite-path',
      text: `Public file path contains retired Plite identifier: ${file}`,
    });
  }

  // Registry component files owned by parallel tracks still have internal
  // comments mentioning Plite; block all runtime/JSX/string/import leaks now.
  const skipCommentLines = file.startsWith('apps/www/src/registry/');
  const allowNeverPlitejsWarning = file === 'skills/plate/SKILL.md';
  const lines = source.split(/\r?\n/u);

  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index];
    const trimmed = lineText.trim();
    if (skipCommentLines && isCommentLine(trimmed)) continue;
    if (allowNeverPlitejsWarning && SKILL_WARNING_RE.test(lineText)) continue;

    if (PUBLIC_PLITE_LEAK_RE.test(lineText)) {
      findings.push({
        file,
        line: index + 1,
        rule: 'no-public-plite',
        text: trimmed,
      });
    }
  }

  return findings;
};

const walkFiles = (root, relDir, out) => {
  if (relDir === 'apps/www/src/generated') return;
  const absDir = path.join(root, relDir);
  if (!existsSync(absDir)) return;

  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIR_NAMES.has(entry.name)) continue;
      walkFiles(root, path.posix.join(relDir, entry.name), out);
      continue;
    }
    if (!entry.isFile()) continue;

    const ext = path.extname(entry.name).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;

    const relFile = path.posix.join(relDir, entry.name);
    if (isExcludedPublicPliteFile(relFile)) continue;
    out.push(relFile);
  }
};

export const scanPublicPlite = (root = REPO_ROOT) => {
  const files = [];
  for (const dir of SCANNED_DIRS) {
    walkFiles(root, dir, files);
  }
  files.sort((a, b) => a.localeCompare(b));

  const findings = [];
  for (const rel of files) {
    const source = readFileSync(path.join(root, rel), 'utf-8');
    findings.push(...scanPublicPliteText(rel, source));
  }

  return {
    filesChecked: files.length,
    findings,
  };
};

const main = () => {
  const rootArgIndex = process.argv.indexOf('--root');
  const targetRoot =
    rootArgIndex !== -1 && process.argv[rootArgIndex + 1]
      ? path.resolve(process.argv[rootArgIndex + 1])
      : REPO_ROOT;

  const { filesChecked, findings } = scanPublicPlite(targetRoot);
  if (findings.length > 0) {
    for (const finding of findings) {
      console.error(
        `[${finding.rule}] ${finding.file}:${finding.line}: ${finding.text}`
      );
    }
    console.error(
      `Found ${findings.length} public Plite leak(s) across ${filesChecked} scanned files. Remove user-facing plite/Plite/plitejs identifiers, routes, and strings from public surfaces.`
    );
    return 1;
  }

  console.info(`Public Plite leak guard passed (${filesChecked} files).`);
  return 0;
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
