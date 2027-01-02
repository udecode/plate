#!/usr/bin/env node
// Tree-wide, receiver-aware AST + inline-backtick gate blocking retired Plate
// APIs across English content/docs/**/*.{md,mdx} and skills/plate/**/*.md.
//
// Scans ALL code fences INCLUDING `pseudo` fences (skipping only `diff` and
// explicitly annotated legacy `v53`/`legacy` fences, which are themselves
// tracked shrink-only) plus inline backticks in prose, lists, and tables.
// Uses a shrink-only finding-baseline.mjs baseline at
// tooling/config/retired-api-teaching-baseline.json.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CODE_FENCE_LANGS, parseFenceMeta } from './doc-fence-meta.mjs';
import { enforceBaseline, groupFindings } from './finding-baseline.mjs';
import {
  scanCodeSourceForRetiredApi,
  scanDocumentForRetiredApi,
  splitMarkdownDocument,
} from './retired-api-teaching/markdown-scanner.mjs';
import {
  BASELINE_PATH,
  RETIRED_API_RULES,
  RETIRED_SYMBOLS,
} from './retired-api-teaching/patterns.mjs';

export {
  BASELINE_PATH,
  CODE_FENCE_LANGS,
  parseFenceMeta,
  RETIRED_API_RULES,
  RETIRED_SYMBOLS,
  scanDocumentForRetiredApi,
  splitMarkdownDocument,
};

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);
const SKIPPED_DOC_DIRS = new Set(['changelog', 'releases']);

if (!RETIRED_SYMBOLS.has('toReactPlugin')) {
  throw new Error('RETIRED_SYMBOLS must enforce retired toReactPlugin');
}

const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const toPosix = (p) => p.split(path.sep).join('/');

function collectTargetFiles(root) {
  const results = [];

  const walkDocs = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareStrings(a.name, b.name)
    )) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DOC_DIRS.has(entry.name)) walkDocs(full);
      } else if (
        entry.isFile() &&
        /\.(?:md|mdx)$/u.test(entry.name) &&
        !entry.name.endsWith('.cn.mdx') &&
        !entry.name.endsWith('.cn.md')
      ) {
        results.push(toPosix(path.relative(root, full)));
      }
    }
  };

  const walkSkills = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareStrings(a.name, b.name)
    )) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkSkills(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(toPosix(path.relative(root, full)));
      }
    }
  };

  walkDocs(path.join(root, 'content/docs'));
  walkSkills(path.join(root, 'skills/plate'));
  for (const rel of [
    'README.md',
    'packages/platejs/README.md',
    'apps/www/src/lib/llm-llms-index.ts',
    'apps/www/src/lib/setup-prompts.ts',
  ]) {
    if (existsSync(path.join(root, rel))) results.push(rel);
  }
  return results.sort(compareStrings);
}

export function groupRetiredFindings(findings) {
  const emptyRules = Object.fromEntries(
    RETIRED_API_RULES.map((rule) => [rule, {}])
  );
  return {
    ...emptyRules,
    ...groupFindings(findings),
  };
}

export function checkRetiredApiTeaching({ root = DEFAULT_ROOT } = {}) {
  const startedAt = performance.now();
  const resolvedRoot = path.resolve(root);
  const files = collectTargetFiles(resolvedRoot);
  const findings = [];

  for (const relFile of files) {
    const source = readFileSync(path.join(resolvedRoot, relFile), 'utf-8');
    if (/\.(?:ts|tsx|js|mjs)$/u.test(relFile)) {
      findings.push(...scanCodeSourceForRetiredApi(relFile, source));
    } else {
      findings.push(
        ...scanDocumentForRetiredApi(relFile, source, {
          includeLegacyFences: true,
        })
      );
    }
  }

  const grouped = groupRetiredFindings(findings);
  const legacyCount = findings.filter((f) => f.rule === 'legacy-fence').length;
  return {
    elapsedMs: Math.round(performance.now() - startedAt),
    fileCount: files.length,
    findings,
    grouped,
    legacyCount,
  };
}

export function runRetiredApiTeaching({
  base,
  mode = 'check',
  root = DEFAULT_ROOT,
} = {}) {
  const result = checkRetiredApiTeaching({ root });
  if (mode === 'init') {
    mkdirSync(path.dirname(path.join(root, BASELINE_PATH)), {
      recursive: true,
    });
  }
  const exitCode = enforceBaseline({
    base,
    file: BASELINE_PATH,
    found: result.grouped,
    lowerCommand: 'node tooling/scripts/check-retired-api-teaching.mjs --lower',
    mode,
    newFindingsHelp:
      'Replace each newly flagged retired Plate API in docs or skills (and never grow legacy-fence exemptions or retired-api-teaching-baseline.json).',
    root,
    rules: RETIRED_API_RULES,
  });
  return { exitCode, result };
}

function main(argv = process.argv.slice(2)) {
  const noBaseline = argv.includes('--no-baseline');
  const json = argv.includes('--json');
  const mode = argv.includes('--init')
    ? 'init'
    : argv.includes('--lower')
      ? 'lower'
      : argv.includes('--light')
        ? 'light'
        : 'check';

  if (json || noBaseline) {
    const result = checkRetiredApiTeaching({ root: DEFAULT_ROOT });
    const summaryLine = `[retired-api-teaching] files=${result.fileCount} findings=${result.findings.length} legacy=${result.legacyCount} elapsed=${result.elapsedMs}ms`;

    if (json) {
      console.info(
        JSON.stringify(
          {
            elapsedMs: result.elapsedMs,
            fileCount: result.fileCount,
            findings: result.findings.length,
            legacyCount: result.legacyCount,
          },
          null,
          2
        )
      );
      return result.findings.length === 0 ? 0 : 1;
    }

    console.info(summaryLine);
    if (result.findings.length > 0) {
      for (const f of result.findings.slice(0, 60)) {
        console.error(`  [${f.rule}] ${f.file}:${f.line}: ${f.identity}`);
      }
      console.error(
        `[retired-api-teaching] failed with ${result.findings.length} finding(s) (--no-baseline).`
      );
      return 1;
    }
    console.info(
      '[retired-api-teaching] passed with 0 findings (--no-baseline).'
    );
    return 0;
  }

  const { exitCode, result } = runRetiredApiTeaching({
    mode,
    root: DEFAULT_ROOT,
  });
  console.info(
    `[retired-api-teaching] files=${result.fileCount} findings=${result.findings.length} legacy=${result.legacyCount} elapsed=${result.elapsedMs}ms`
  );
  return exitCode;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main();
}
