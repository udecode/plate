#!/usr/bin/env bun

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CWD = process.cwd();
const REPORTS_DIR = resolve(CWD, '.tmp/vnext-m5-reports');
const PROOF_PATH = resolve(CWD, '.tmp/vnext-m5-proof.json');

export interface SuiteReport {
  readonly command: string;
  readonly durationMs: number;
  readonly executed: number;
  readonly exitCode: number;
  readonly expected: number;
  readonly failed: number;
  readonly finishedAt: string;
  readonly outputTail: string;
  readonly passed: boolean;
  readonly reportPath: string;
  readonly skipped: number;
  readonly suite: string;
}

interface SuiteSpec {
  readonly command: string;
  readonly cwd?: string;
  readonly name: string;
  readonly parseCounts?: (
    out: string,
    ok: boolean
  ) => {
    readonly executed: number;
    readonly expected: number;
    readonly failed: number;
    readonly skipped: number;
  };
  readonly timeoutMs?: number;
}

function parseBunTestCounts(out: string, ok: boolean) {
  let pass = 0;
  let fail = 0;
  let skip = 0;
  for (const m of out.matchAll(/^\s*(\d+)\s+pass\s*$/gm)) {
    pass += Number.parseInt(m[1], 10);
  }
  for (const m of out.matchAll(/^\s*(\d+)\s+fail\s*$/gm)) {
    fail += Number.parseInt(m[1], 10);
  }
  for (const m of out.matchAll(/^\s*(\d+)\s+skip\s*$/gm)) {
    skip += Number.parseInt(m[1], 10);
  }
  const executed = pass + fail;
  return {
    executed: executed > 0 ? executed : ok ? 1 : 0,
    expected: executed + skip > 0 ? executed + skip : 1,
    failed: ok ? fail : Math.max(1, fail),
    skipped: skip,
  };
}

function parsePlaywrightCounts(out: string, ok: boolean) {
  const passed = Number.parseInt(/(\d+)\s+passed/i.exec(out)?.[1] ?? '0', 10);
  const failed = Number.parseInt(/(\d+)\s+failed/i.exec(out)?.[1] ?? '0', 10);
  const skipped = Number.parseInt(/(\d+)\s+skipped/i.exec(out)?.[1] ?? '0', 10);
  const executed = passed + failed;
  return {
    executed: executed > 0 ? executed : ok ? 1 : 0,
    expected: executed > 0 ? executed : 1,
    failed: ok ? failed : Math.max(1, failed),
    skipped,
  };
}

function parseSimpleGate(out: string, ok: boolean) {
  return {
    executed: ok ? 1 : 0,
    expected: 1,
    failed: ok ? 0 : 1,
    skipped: 0,
  };
}

const SUITES: readonly SuiteSpec[] = [
  {
    command:
      'pnpm --filter @platejs/cli build && pnpm --filter @platejs/cli typecheck && (cd packages/cli && GOMAXPROCS=2 bun test --parallel=3 --max-concurrency=4 --timeout 30000 src test)',
    name: 'cliTests',
    parseCounts: parseBunTestCounts,
    timeoutMs: 300_000,
  },
  {
    command:
      '(cd business && bun test) && (cd private-apps/pro-workbench && bun test)',
    name: 'businessTests',
    parseCounts: parseBunTestCounts,
    timeoutMs: 300_000,
  },
  {
    command: '(cd api && pnpm run test && pnpm exec wrangler deploy --dry-run)',
    name: 'apiProAndWorker',
    parseCounts: parseBunTestCounts,
    timeoutMs: 300_000,
  },
  {
    command: '(cd private-apps/agent && bun run test && bun run build)',
    name: 'agentTests',
    parseCounts: parseBunTestCounts,
    timeoutMs: 600_000,
  },
  {
    command:
      '(cd private-apps/space && bun run test && bun run build && bun run build:mobile-editor && bun run build:desktop)',
    name: 'spaceWebMobileDesktop',
    parseCounts: parseBunTestCounts,
    timeoutMs: 600_000,
  },
  {
    command:
      '(cd private-apps/paper && bun run test && bun run build) && node .tmp/run-paper-e2e.mjs',
    name: 'paperTestsAndE2e',
    parseCounts: parseBunTestCounts,
    timeoutMs: 600_000,
  },
  {
    command:
      'pnpm --filter www typecheck:registry && pnpm --filter www typecheck:docs && pnpm --filter www build',
    name: 'wwwBuildAndRegistry',
    parseCounts: parseSimpleGate,
    timeoutMs: 600_000,
  },
  {
    command: 'pnpm --filter www test:create-install',
    name: 'createInstall',
    parseCounts: parseSimpleGate,
    timeoutMs: 600_000,
  },
  {
    command: 'node apps/plite/scripts/run-plite-browser.mjs project chromium',
    name: 'pliteBrowserChromium',
    parseCounts: parsePlaywrightCounts,
    timeoutMs: 1_800_000,
  },
  {
    command: 'node apps/plite/scripts/run-plite-browser.mjs project firefox',
    name: 'pliteBrowserFirefox',
    parseCounts: parsePlaywrightCounts,
    timeoutMs: 1_800_000,
  },
  {
    command: 'node apps/plite/scripts/run-plite-browser.mjs project webkit',
    name: 'pliteBrowserWebkit',
    parseCounts: parsePlaywrightCounts,
    timeoutMs: 1_800_000,
  },
  {
    command: 'node apps/plite/scripts/run-plite-browser.mjs project mobile',
    name: 'pliteBrowserMobile',
    parseCounts: parsePlaywrightCounts,
    timeoutMs: 1_800_000,
  },
  {
    command:
      'node apps/plite/scripts/run-plite-browser.mjs project mobile-webkit',
    name: 'pliteBrowserMobileWebkit',
    parseCounts: parsePlaywrightCounts,
    timeoutMs: 1_800_000,
  },
  {
    command: 'node apps/www/scripts/run-www-browser.mjs chromium',
    name: 'wwwBrowserChromium',
    parseCounts: parsePlaywrightCounts,
    timeoutMs: 1_800_000,
  },
  {
    command: 'node apps/www/scripts/run-www-browser.mjs firefox',
    name: 'wwwBrowserFirefox',
    parseCounts: parsePlaywrightCounts,
    timeoutMs: 1_800_000,
  },
  {
    command: 'node apps/www/scripts/run-www-browser.mjs webkit',
    name: 'wwwBrowserWebkit',
    parseCounts: parsePlaywrightCounts,
    timeoutMs: 1_800_000,
  },
  {
    command:
      'pnpm --filter www exec playwright test --config=playwright.native-ime.config.ts',
    name: 'nativeIme',
    parseCounts: parsePlaywrightCounts,
    timeoutMs: 600_000,
  },
];

const M5A_SUITES = SUITES.filter((s) =>
  [
    'cliTests',
    'businessTests',
    'apiProAndWorker',
    'agentTests',
    'spaceWebMobileDesktop',
    'paperTestsAndE2e',
    'wwwBuildAndRegistry',
    'createInstall',
    'pliteBrowserChromium',
    'wwwBrowserChromium',
  ].includes(s.name)
);

const MAX_ALLOWED_SKIPS: Readonly<Record<string, number>> = {
  pliteBrowserChromium: 17,
  wwwBrowserChromium: 25,
};

const NON_BROWSER_NAMES = new Set([
  'cliTests',
  'businessTests',
  'apiProAndWorker',
  'agentTests',
  'spaceWebMobileDesktop',
  'paperTestsAndE2e',
  'wwwBuildAndRegistry',
  'createInstall',
]);

function gitHead(gitDir?: string): string | null {
  const args = gitDir
    ? ['--git-dir', gitDir, '--work-tree', CWD, 'rev-parse', 'HEAD']
    : ['rev-parse', 'HEAD'];
  const res = spawnSync('git', args, { cwd: CWD, encoding: 'utf-8' });
  return res.status === 0 ? res.stdout.trim() : null;
}

function runSuite(spec: SuiteSpec): SuiteReport {
  mkdirSync(REPORTS_DIR, { recursive: true });
  const reportRelPath = `.tmp/vnext-m5-reports/${spec.name}.json`;
  const reportAbsPath = resolve(CWD, reportRelPath);
  const start = Date.now();
  const res = spawnSync('zsh', ['-lc', spec.command], {
    cwd: spec.cwd ? resolve(CWD, spec.cwd) : CWD,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: spec.timeoutMs ?? 600_000,
  });
  const durationMs = Date.now() - start;
  const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const exitCode = res.status ?? 1;
  const ok = exitCode === 0;
  const counts = (spec.parseCounts ?? parseSimpleGate)(out, ok);
  const maxSkip = MAX_ALLOWED_SKIPS[spec.name] ?? 0;
  const passed =
    ok &&
    counts.failed === 0 &&
    counts.skipped <= maxSkip &&
    counts.executed >= counts.expected &&
    counts.expected > 0;
  const report: SuiteReport = {
    command: spec.command,
    durationMs,
    executed: counts.executed,
    exitCode,
    expected: counts.expected,
    failed: counts.failed,
    finishedAt: new Date().toISOString(),
    outputTail: out.slice(-4000),
    passed,
    reportPath: reportRelPath,
    skipped: counts.skipped,
    suite: spec.name,
  };
  writeFileSync(reportAbsPath, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
  return report;
}

const args = process.argv.slice(2);
const selectedNames = new Set<string>();
let nonBrowserOnly = false;
let writeProofFlag = false;

for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--non-browser') {
    nonBrowserOnly = true;
  } else if (a === '--write-proof') {
    writeProofFlag = true;
  } else if (a === '--suite' && args[i + 1]) {
    selectedNames.add(args[i + 1]);
    i += 1;
  } else if (a.startsWith('--suite=')) {
    selectedNames.add(a.slice('--suite='.length));
  }
}

const toRun =
  selectedNames.size > 0
    ? SUITES.filter((s) => selectedNames.has(s.name))
    : nonBrowserOnly
      ? SUITES.filter((s) => NON_BROWSER_NAMES.has(s.name))
      : M5A_SUITES;

let allRanPassed = true;
for (const spec of toRun) {
  console.log(`[verify-vnext-m5] Running ${spec.name}...`);
  const rep = runSuite(spec);
  console.log(
    `[verify-vnext-m5] ${rep.passed ? 'PASS' : 'FAIL'} ${spec.name} (executed=${rep.executed}/${rep.expected}, failed=${rep.failed}, skipped=${rep.skipped}, ${Math.round(rep.durationMs / 1000)}s)`
  );
  if (!rep.passed) allRanPassed = false;
}

if (writeProofFlag) {
  const suitesMap: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const spec of M5A_SUITES) {
    const p = resolve(CWD, `.tmp/vnext-m5-reports/${spec.name}.json`);
    if (!existsSync(p)) {
      missing.push(spec.name);
      continue;
    }
    const rep = JSON.parse(readFileSync(p, 'utf-8')) as SuiteReport;
    const maxSkip = MAX_ALLOWED_SKIPS[spec.name] ?? 0;
    if (
      !rep.passed ||
      rep.failed > 0 ||
      rep.skipped > maxSkip ||
      rep.executed < rep.expected
    ) {
      missing.push(spec.name);
      continue;
    }
    suitesMap[spec.name] = {
      executed: rep.executed,
      expected: rep.expected,
      failed: rep.failed,
      passed: true,
      reportPath: rep.reportPath,
      skipped: rep.skipped,
    };
  }
  if (missing.length > 0) {
    console.error(
      `[verify-vnext-m5] Cannot write ${PROOF_PATH}: incomplete/failing suites: ${missing.join(', ')}`
    );
    process.exit(1);
  }
  const proof = {
    generatedAt: new Date().toISOString(),
    privateHead: gitHead(resolve(CWD, '.git-private')),
    publicHead: gitHead(),
    suites: suitesMap,
  };
  writeFileSync(PROOF_PATH, `${JSON.stringify(proof, null, 2)}\n`, 'utf-8');
  console.log(`[verify-vnext-m5] Wrote verified proof manifest: ${PROOF_PATH}`);
}

process.exit(allRanPassed ? 0 : 1);
