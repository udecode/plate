#!/usr/bin/env bun
/**
 * Comprehensive Milestone M3 Proof Runner for Zero-Bridge platejs vNext.
 *
 * Runs 6 modular commercial-primitive suites under tooling/scripts/vnext-m3/ and
 * emits per-suite reports under .tmp/vnext-m3-reports/ plus aggregate proof
 * .tmp/vnext-m3-proof.json.
 */

import { execSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { agentSqliteRoomsTests } from './vnext-m3/agent-sqlite.suite';
import { authoredReviewDomTests } from './vnext-m3/authored-dom.suite';
import { businessLensTests } from './vnext-m3/business-lens.suite';
import { featureCodecsTests } from './vnext-m3/feature-codecs.suite';
import { runSuite } from './vnext-m3/helpers';
import { serverEdgeHermesPurityTests } from './vnext-m3/purity.suite';
import { workspaceSqliteShapesTests } from './vnext-m3/workspace-sqlite.suite';

const CWD = process.cwd();

const businessLensContract = await runSuite(
  CWD,
  'businessLensContract',
  businessLensTests
);
const authoredReviewDom = await runSuite(
  CWD,
  'authoredReviewDom',
  authoredReviewDomTests
);
const workspaceSqliteShapes = await runSuite(
  CWD,
  'workspaceSqliteShapes',
  workspaceSqliteShapesTests
);
const agentSqliteRooms = await runSuite(
  CWD,
  'agentSqliteRooms',
  agentSqliteRoomsTests
);
const featureCodecs = await runSuite(CWD, 'featureCodecs', featureCodecsTests);
const serverEdgeHermesPurity = await runSuite(
  CWD,
  'serverEdgeHermesPurity',
  serverEdgeHermesPurityTests
);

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

const toEntry = (r: Awaited<ReturnType<typeof runSuite>>) => ({
  executed: r.executed,
  expected: r.expected,
  failed: r.failed,
  passed: r.passed,
  reportPath: r.reportPath,
  skipped: r.skipped,
});

const proof = {
  generatedAt: new Date().toISOString(),
  milestone: 'M3',
  ...(privateHead ? { privateHead } : {}),
  publicHead,
  suites: {
    agentSqliteRooms: toEntry(agentSqliteRooms),
    authoredReviewDom: toEntry(authoredReviewDom),
    businessLensContract: toEntry(businessLensContract),
    featureCodecs: toEntry(featureCodecs),
    serverEdgeHermesPurity: toEntry(serverEdgeHermesPurity),
    workspaceSqliteShapes: toEntry(workspaceSqliteShapes),
  },
};

writeFileSync(
  resolve(CWD, '.tmp/vnext-m3-proof.json'),
  JSON.stringify(proof, null, 2)
);

const allSuites = [
  businessLensContract,
  authoredReviewDom,
  workspaceSqliteShapes,
  agentSqliteRooms,
  featureCodecs,
  serverEdgeHermesPurity,
];
const allPassed = allSuites.every((s) => s.passed);
const totalExecuted = allSuites.reduce((sum, s) => sum + s.executed, 0);

if (!allPassed) {
  console.error('\n[verify-vnext-m3] FAILED — see suite failures above.');
  process.exit(1);
}

console.log(
  `\n[verify-vnext-m3] ALL 6 SUITES PASSED (${totalExecuted} behavioral test cases, publicHead=${publicHead.slice(0, 10)})`
);
process.exit(0);
