#!/usr/bin/env node
/**
 * Generates `.tmp/ax-w9-w10-proof.json` directly from live measured runs:
 * 1. 3-browser runner (`bun packages/platejs/test/ax-w8-browser-runner.ts`)
 * 2. React TLA formal gate (`node tooling/formal/run-react-tla.mjs`)
 * 3. Bundle ratchet & substrate LOC (`node tooling/scripts/check-vnext-dag.mjs`)
 * 4. Paired alternating A/B/B/A multi-sample `--suite=smoke` (`multi-20:mount`,
 *    `multi-20:type`) benchmark comparing `origin/next` vs `HEAD` via
 *    `benchmarks/cross-editor/ab.mjs`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');

function git(args, extra = {}) {
  return execFileSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    ...extra,
  }).trim();
}

function runChecked(cmd, args, label) {
  process.stderr.write(
    `[ax-w9-w10-proof] running ${label}: ${cmd} ${args.join(' ')}\n`
  );
  const res = spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const combined = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  if (res.status !== 0) {
    process.stderr.write(combined);
    throw new Error(`${label} failed (exit ${res.status ?? 1})`);
  }
  return combined;
}

function parseRatchetMetrics(output) {
  const bundles = {};
  for (const line of output.split('\n')) {
    const m =
      /^\[vnext-bench\]\s+(\S+)\s+total=([\d.]+)\s+KiB gz\s+initial=([\d.]+)\s+KiB gz\s+cap=([\d.]+)\s+KiB gz\s+lazyChunks=(\d+)\/(\d+)/.exec(
        line.trim()
      );
    if (m) {
      bundles[m[1]] = {
        capKiBGz: Number(m[4]),
        initialKiBGz: Number(m[3]),
        lazyChunks: Number(m[5]),
        totalKiBGz: Number(m[2]),
      };
    }
  }
  const locMatch = /^\[vnext-dag\]\s+substrate LOC\s+(\d+)\/(\d+)/m.exec(
    output
  );
  return {
    bundles,
    substrateLoc: locMatch ? Number(locMatch[1]) : null,
    substrateLocCap: locMatch ? Number(locMatch[2]) : null,
  };
}

function main() {
  const argv = process.argv.slice(2);
  const allowDirty = argv.includes('--allow-dirty');
  const abRoundsArg = argv.find((a) => a.startsWith('--ab-rounds='));
  const roundsArg = argv.find((a) => a.startsWith('--rounds='));
  const warmupsArg = argv.find((a) => a.startsWith('--warmups='));
  const baseArg = argv.find((a) => a.startsWith('--base='));

  const abRounds = abRoundsArg ? Number(abRoundsArg.split('=')[1]) : 6;
  const rounds = roundsArg ? Number(roundsArg.split('=')[1]) : 1;
  const warmups = warmupsArg ? Number(warmupsArg.split('=')[1]) : 0;
  const baseRef = baseArg ? baseArg.split('=')[1] : 'origin/next';

  const pubDirty = git(['status', '--porcelain']);
  const privDirty = existsSync(resolve(REPO_ROOT, '.git-private'))
    ? git(['--git-dir=.git-private', '--work-tree=.', 'status', '--porcelain'])
    : '';
  const dirty = Boolean(pubDirty || privDirty);

  if (!allowDirty) {
    if (pubDirty) {
      throw new Error(
        `Public working tree is dirty; commit cleanly before generating proof:\n${pubDirty}`
      );
    }
    if (privDirty) {
      throw new Error(
        `Private working tree is dirty; commit cleanly before generating proof:\n${privDirty}`
      );
    }
  }

  const publicHead = git(['rev-parse', 'HEAD']);
  const baseHead = git(['merge-base', baseRef, 'HEAD']);
  const privateHead = existsSync(resolve(REPO_ROOT, '.git-private'))
    ? git(['--git-dir=.git-private', '--work-tree=.', 'rev-parse', 'HEAD'])
    : null;

  mkdirSync(resolve(REPO_ROOT, '.tmp'), { recursive: true });

  // 1. Bundle & DAG ratchet (check-vnext-dag runs all 12 small bundle closure ratchets + substrate LOC)
  const dagOut = runChecked(
    'node',
    ['tooling/scripts/check-vnext-dag.mjs'],
    'check-vnext-dag'
  );
  const ratchet = parseRatchetMetrics(dagOut);

  // 2. React TLA formal gate (React 19.2.8 + 19.3.1 + TLA+ F-02/F-04/F-05)
  runChecked('node', ['tooling/formal/run-react-tla.mjs'], 'react-tla');

  // 3. 3-browser runner (Chromium, Firefox, WebKit)
  runChecked(
    'bun',
    ['packages/platejs/test/ax-w8-browser-runner.ts'],
    'ax-w8-browser-runner'
  );
  const browserProof = JSON.parse(
    readFileSync(resolve(REPO_ROOT, '.tmp/ax-w8-browser-proof.json'), 'utf-8')
  );
  for (const eng of ['chromium', 'firefox', 'webkit']) {
    if (
      !browserProof?.browsers?.[eng]?.passed ||
      browserProof.browsers[eng].failed !== 0
    ) {
      throw new Error(`Browser engine ${eng} did not pass cleanly`);
    }
  }

  // 4. Paired alternating A/B/B/A multi-20:mount benchmark (origin/next vs HEAD via --suite=smoke)
  const abOutRel = '.tmp/ax-w9-w10-multi20-ab';
  const abOutDir = resolve(REPO_ROOT, abOutRel);
  runChecked(
    'node',
    [
      'benchmarks/cross-editor/ab.mjs',
      'ab',
      baseHead,
      publicHead,
      '--suite=smoke',
      '--surfaces=plite-default,plate-ui-default',
      `--ab-rounds=${abRounds}`,
      `--out=${abOutRel}`,
    ],
    'paired multi-20 A/B/B/A benchmark (--suite=smoke)'
  );

  const abReport = JSON.parse(
    readFileSync(resolve(abOutDir, 'ab-report.json'), 'utf-8')
  );
  const readRoundFiles = (prefix) =>
    Array.from({ length: abRounds }, (_, idx) =>
      JSON.parse(
        readFileSync(resolve(abOutDir, `${prefix}-r${idx + 1}.json`), 'utf-8')
      )
    );
  const baseRuns = readRoundFiles('a');
  const headRuns = readRoundFiles('b');

  const medianOf = (vals) => {
    const sorted = [...vals].sort((a, b) => a - b);
    if (!sorted.length) return null;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
      ? (sorted[mid - 1] + sorted[mid]) / 2
      : sorted[mid];
  };

  const summarizeContention = (runs) => ({
    meanBusyPctMax: Math.max(
      0,
      ...runs.map((r) => r?.identity?.host?.contention?.meanBusyPct ?? 0)
    ),
    noisySamplesTotal: runs.reduce(
      (sum, r) => sum + (r?.identity?.host?.contention?.noisySamples ?? 0),
      0
    ),
    rounds: runs.length,
    samplesTotal: runs.reduce(
      (sum, r) => sum + (r?.identity?.host?.contention?.totalSamples ?? 0),
      0
    ),
    warnedRounds: runs.filter((r) =>
      Boolean(r?.identity?.host?.contention?.warned)
    ).length,
  });

  const extractBenchSeries = (runs, benchName, surface) => {
    const out = {};
    for (const run of runs) {
      const cell = run?.results?.multiEditor?.[benchName]?.[surface];
      if (!cell) continue;
      if (cell.status !== 'ok') {
        throw new Error(
          `Benchmark ${benchName} on ${surface} failed (status=${cell.status}): ${cell.firstError ?? 'unknown error'}`
        );
      }
      for (const field of [
        'cpuMs',
        'scriptMs',
        'latencyMs',
        'jsHeapMB',
        'nodes',
      ]) {
        const raw = cell[field];
        const v =
          typeof raw === 'number'
            ? raw
            : typeof raw?.median === 'number'
              ? raw.median
              : null;
        if (v !== null && Number.isFinite(v)) {
          (out[field] ??= []).push(v);
        }
      }
    }
    return Object.fromEntries(
      Object.entries(out).map(([k, arr]) => [
        k,
        { median: medianOf(arr), samples: arr },
      ])
    );
  };
  const extractAllMulti20 = (runs, sideLabel) => {
    const benches = ['multi-20:mount', 'multi-20:type'];
    const extracted = Object.fromEntries(
      benches.map((bench) => [
        bench,
        {
          'plate-ui-default': extractBenchSeries(
            runs,
            bench,
            'plate-ui-default'
          ),
          'plite-default': extractBenchSeries(runs, bench, 'plite-default'),
        },
      ])
    );
    for (const surface of ['plate-ui-default', 'plite-default']) {
      const samples =
        extracted['multi-20:mount']?.[surface]?.cpuMs?.samples?.length ?? 0;
      if (samples < abRounds) {
        throw new Error(
          `Expected ${abRounds} multi-20:mount samples for ${sideLabel}/${surface}, got ${samples}`
        );
      }
    }
    return extracted;
  };

  const proof = {
    allowDirty,
    baseHead,
    browsers: browserProof.browsers,
    dirty,
    generatedAt: new Date().toISOString(),
    generator: 'tooling/scripts/generate-ax-w9-w10-proof.mjs',
    multi20MountAb: {
      abRounds,
      artifactDir: abOutRel,
      base: extractAllMulti20(baseRuns, 'base'),
      baseContention: summarizeContention(baseRuns),
      baseHead,
      compared: abReport.compared ?? 0,
      head: extractAllMulti20(headRuns, 'head'),
      headContention: summarizeContention(headRuns),
      headSha: publicHead,
      improved: abReport.improved ?? [],
      noisy: abReport.noisy ?? [],
      regressed: abReport.regressed ?? [],
      roundsPerRun: rounds,
      suite: 'smoke',
      table: abReport.table ?? '',
      warmupsPerRun: warmups,
    },
    privateHead,
    progressiveHydrationPassed: Boolean(
      browserProof.progressiveHydrationPassed
    ),
    publicHead,
    ratchet,
    reactTla: {
      passed: true,
      script: 'tooling/formal/run-react-tla.mjs',
    },
    ssrStaticParityPassed: Boolean(browserProof.ssrStaticParityPassed),
  };

  const outPath = resolve(REPO_ROOT, '.tmp/ax-w9-w10-proof.json');
  writeFileSync(outPath, `${JSON.stringify(proof, null, 2)}\n`);
  console.log(`[ax-w9-w10-proof] wrote ${outPath}`);
}

main();
