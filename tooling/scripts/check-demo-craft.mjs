#!/usr/bin/env node
// Deterministic demo-craft gate over apps/www/src/registry/examples/*-demo.tsx.
// Catches oversized demos, QA-harness controls, architecture/synthetic copy,
// and visible JSON dumps using a shrink-only baseline so legacy debt only drops
// while newly authored demos pass cleanly on first land.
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
export const BASELINE = 'tooling/scripts/check-demo-craft-baseline.json';
export const DEMO_MAX_LINES = 300;

export const DEMO_CRAFT_RULES = [
  'demo-harness-control',
  'demo-size',
  'demo-synthetic-copy',
  'demo-visible-json',
];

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

export const scanDemoCraftText = (file, source) => {
  const findings = [];
  const lines = source.split(/\r?\n/u);
  if (lines.length > DEMO_MAX_LINES) {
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

export const scanDemoCraft = (root = REPO_ROOT) => {
  const dir = path.join(root, EXAMPLES_DIR);
  if (!existsSync(dir)) {
    return {
      files: [],
      findings: [],
      grouped: {},
      totalFiles: 0,
      totalFindings: 0,
    };
  }
  const names = readdirSync(dir)
    .filter((name) => name.endsWith('-demo.tsx'))
    .sort((a, b) => a.localeCompare(b));
  const findings = [];
  const byFile = new Map();

  for (const name of names) {
    const rel = `${EXAMPLES_DIR}/${name}`;
    const source = readFileSync(path.join(dir, name), 'utf-8');
    const hits = scanDemoCraftText(rel, source);
    if (hits.length === 0) continue;
    findings.push(...hits);
    const rules = [...new Set(hits.map((hit) => hit.rule))].sort((a, b) =>
      a.localeCompare(b)
    );
    byFile.set(rel, {
      count: hits.length,
      file: rel,
      loc: source.split(/\r?\n/u).length,
      rules,
      slug: name.slice(0, -'-demo.tsx'.length),
    });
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
      'Every demo in apps/www/src/registry/examples/*-demo.tsx must tell a product story (<=300 lines, no QA-harness controls, no architecture/synthetic copy, no raw JSON dumps). Follow .agents/skills/plate-ui/SKILL.md Principle #4 and keep adversarial/multi-actor probes in Playwright tests.',
    rules: DEMO_CRAFT_RULES,
  });
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
