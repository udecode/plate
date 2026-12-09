#!/usr/bin/env node
// Fast source-based gate enforcing JSDoc presence on public platejs exports
// against apps/www/api-reference-baseline.json without running turbo build.
// Usage:
//   node tooling/scripts/check-api-reference-docs.mjs          (check against baseline)
//   node tooling/scripts/check-api-reference-docs.mjs --lower  (drop documented/removed entries)
//   node tooling/scripts/check-api-reference-docs.mjs --light  (fail only on new undocumented exports)
//   node tooling/scripts/check-api-reference-docs.mjs --root=<dir>
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceBaseline, groupFindings } from './finding-baseline.mjs';
import { collectWorkspacePlateExports } from './plate-public-exports.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const API_REFERENCE_BASELINE_FILE =
  'apps/www/api-reference-baseline.json';
export const UNDOCUMENTED_EXPORT_RULE = 'undocumented-export';

export function collectUndocumentedPlateExports(root = REPO_ROOT) {
  const { documentationByEntrypoint } = collectWorkspacePlateExports(root);
  const findings = [];
  let totalExports = 0;

  for (const [entrypoint, docs] of documentationByEntrypoint) {
    for (const [name, documented] of docs) {
      totalExports += 1;
      if (!documented) {
        findings.push({
          file: entrypoint,
          identity: name,
          rule: UNDOCUMENTED_EXPORT_RULE,
        });
      }
    }
  }

  return {
    findings,
    found: {
      [UNDOCUMENTED_EXPORT_RULE]: {},
      ...groupFindings(findings),
    },
    totalExports,
    undocumentedCount: findings.length,
  };
}

export function runApiReferenceDocsCheck(
  root = REPO_ROOT,
  { mode = 'check' } = {}
) {
  const { found } = collectUndocumentedPlateExports(root);

  return enforceBaseline({
    file: API_REFERENCE_BASELINE_FILE,
    found,
    lowerCommand: 'node tooling/scripts/check-api-reference-docs.mjs --lower',
    mode,
    newFindingsHelp:
      'Each public platejs export needs a doc comment that says what it is for. Write it on the declaration in the package source.',
    root,
    rules: [UNDOCUMENTED_EXPORT_RULE],
  });
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const argv = process.argv.slice(2);
  const rootArg = argv.find((arg) => arg.startsWith('--root='));
  const root = rootArg
    ? path.resolve(rootArg.slice('--root='.length))
    : REPO_ROOT;
  const mode = argv.includes('--lower')
    ? 'lower'
    : argv.includes('--light')
      ? 'light'
      : 'check';

  process.exit(runApiReferenceDocsCheck(root, { mode }));
}
