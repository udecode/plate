#!/usr/bin/env bun
/**
 * Comprehensive Milestone M2 Proof Runner for Zero-Bridge platejs vNext.
 *
 * Orchestrates 4 modular domain suites under tooling/scripts/vnext-m2/ and emits
 * per-suite reports under .tmp/vnext-m2-reports/ plus aggregate proof .tmp/vnext-m2-proof.json.
 */

import { execSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { authorityDagTests } from './vnext-m2/authority-dag.suite';
import { causalE2eeTests } from './vnext-m2/causal-e2ee.suite';
import { runSuite } from './vnext-m2/helpers';
import { migrationsFuzzTests } from './vnext-m2/migrations-fuzz.suite';
import { migrationsTests } from './vnext-m2/migrations.suite';
import { durableStorageTests } from './vnext-m2/storage.suite';
import { syncFuzzTests } from './vnext-m2/sync-fuzz.suite';
import { syncConvergenceTests } from './vnext-m2/sync.suite';

const CWD = process.cwd();

const syncConvergence = await runSuite(CWD, 'syncConvergence', [
  ...syncConvergenceTests,
  ...syncFuzzTests,
]);
const migrationsV54SpacePaper = await runSuite(CWD, 'migrationsV54SpacePaper', [
  ...migrationsTests,
  ...migrationsFuzzTests,
]);
const durableStorage = await runSuite(
  CWD,
  'durableStorage',
  durableStorageTests
);
const causalE2eeInvariants = await runSuite(CWD, 'causalE2eeInvariants', [
  ...causalE2eeTests,
  ...authorityDagTests,
]);

const publicHead = execSync('git rev-parse HEAD', {
  cwd: CWD,
  encoding: 'utf-8',
}).trim();

let privateHead: string | undefined;
if (existsSync(resolve(CWD, '.git-private'))) {
  try {
    privateHead = execSync(
      'git --git-dir=.git-private --work-tree=. rev-parse HEAD',
      { cwd: CWD, encoding: 'utf-8' }
    ).trim();
  } catch {
    privateHead = undefined;
  }
}

const proof = {
  generatedAt: new Date().toISOString(),
  milestone: 'M2',
  ...(privateHead ? { privateHead } : {}),
  publicHead,
  suites: {
    causalE2eeInvariants: {
      executed: causalE2eeInvariants.executed,
      expected: causalE2eeInvariants.expected,
      failed: causalE2eeInvariants.failed,
      passed: causalE2eeInvariants.passed,
      reportPath: causalE2eeInvariants.reportPath,
      skipped: causalE2eeInvariants.skipped,
    },
    durableStorage: {
      executed: durableStorage.executed,
      expected: durableStorage.expected,
      failed: durableStorage.failed,
      passed: durableStorage.passed,
      reportPath: durableStorage.reportPath,
      skipped: durableStorage.skipped,
    },
    migrationsV54SpacePaper: {
      executed: migrationsV54SpacePaper.executed,
      expected: migrationsV54SpacePaper.expected,
      failed: migrationsV54SpacePaper.failed,
      passed: migrationsV54SpacePaper.passed,
      reportPath: migrationsV54SpacePaper.reportPath,
      skipped: migrationsV54SpacePaper.skipped,
    },
    syncConvergence: {
      executed: syncConvergence.executed,
      expected: syncConvergence.expected,
      failed: syncConvergence.failed,
      passed: syncConvergence.passed,
      reportPath: syncConvergence.reportPath,
      skipped: syncConvergence.skipped,
    },
  },
};

writeFileSync(
  resolve(CWD, '.tmp/vnext-m2-proof.json'),
  JSON.stringify(proof, null, 2)
);

const allPassed =
  syncConvergence.passed &&
  migrationsV54SpacePaper.passed &&
  durableStorage.passed &&
  causalE2eeInvariants.passed;

if (!allPassed) {
  console.error('\n[verify-vnext-m2] FAILED — see failures above.');
  process.exit(1);
}

console.log(
  `\n[verify-vnext-m2] ALL 4 SUITES PASSED (${
    syncConvergence.executed +
    migrationsV54SpacePaper.executed +
    durableStorage.executed +
    causalE2eeInvariants.executed
  } total test suites + fuzz seeds, publicHead=${publicHead.slice(0, 10)})`
);
process.exit(0);
