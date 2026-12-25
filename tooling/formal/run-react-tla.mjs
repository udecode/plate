#!/usr/bin/env node
// Isolated @0no-co/react-tla formal verification gate for Plate's native React
// layer (packages/platejs/src/react/**).
//
// Modes:
//   default       Fast dual-React replay on workspace React 19.2.8 AND isolated
//                 React 19.3.1 + @0no-co/react-tla replayStoreTrace (everystate).
//   --upstream    Default mode + upstream @0no-co/react-tla 19.3.1 profiles,
//                 conformance suites, and StorePublication consumerVerdict proof.
//   --calibrate   Verify HEAD passes (exit 0) and 100% of seeded real-code
//                 mutants fail on their targeted invariants (exit 1).
//   --react <ver> Run only one React lane (19.2.8 or 19.3.1).
//   --json        Emit structured JSON summary.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { installLockfile, lockfileInstalled } from '../scripts/check-steps.mjs';
import {
  printCalibrationReport,
  runCalibration,
} from './react-tla-calibrate.mjs';
import { runUpstreamSuite } from './react-tla-upstream.mjs';

const formalDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(formalDir, '..', '..');
const bunBin = existsSync(path.join(repoRoot, 'node_modules/.bin/bun'))
  ? path.join(repoRoot, 'node_modules/.bin/bun')
  : 'bun';
const laneRunnerPath = path.join(formalDir, 'run-suite-lane.ts');

const USAGE = `Usage: node tooling/formal/run-react-tla.mjs [options]

Options:
  --upstream         Run full @0no-co/react-tla 19.3.1 profiles + conformance + StorePublication proof
  --calibrate        Run HEAD + seeded real-code mutants (M-F01..M-F07) and assert 100% mutant catch rate
  --react <version>  Restrict Plate trace suite to one React lane: 19.2.8 | 19.3.1 (default: both)
  --json             Print full JSON report to stdout
  --help, -h         Show this help`;

function ensureFormalInstalled() {
  const pkgPath = path.join(
    formalDir,
    'node_modules/@0no-co/react-tla/package.json'
  );
  const reactPath = path.join(formalDir, 'node_modules/react/package.json');
  const lockPath = path.join(formalDir, 'pnpm-lock.yaml');
  const hashStampPath = path.join(formalDir, 'node_modules/.lock-hash');
  const expectedLockHash = createHash('sha256')
    .update(readFileSync(lockPath))
    .digest('hex');

  const stampMatches =
    existsSync(hashStampPath) &&
    readFileSync(hashStampPath, 'utf-8').trim() === expectedLockHash;

  if (
    existsSync(pkgPath) &&
    existsSync(reactPath) &&
    lockfileInstalled(formalDir) === true &&
    stampMatches
  ) {
    return;
  }

  const failure = installLockfile(formalDir, { ignoreWorkspace: true });
  if (failure !== null) {
    throw new Error(
      `Failed to install isolated tooling/formal dependencies:\n${failure}`
    );
  }
  writeFileSync(hashStampPath, `${expectedLockHash}\n`, 'utf-8');
}

function runLaneAsync(reactVersion, { mutantFile } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const t0 = performance.now();
    const args = [
      laneRunnerPath,
      `--react=${reactVersion}`,
      '--json',
      ...(mutantFile ? [`--mutant-file=${mutantFile}`] : []),
    ];
    const child = spawn(bunBin, args, {
      cwd: repoRoot,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', rejectRun);
    child.once('close', (code) => {
      const wallMs = Math.round(performance.now() - t0);
      const trimmed = stdout.trim();
      let parsed = null;
      if (trimmed) {
        const lastLine = trimmed.split('\n').at(-1);
        try {
          parsed = JSON.parse(lastLine);
        } catch {
          parsed = null;
        }
      }
      if (!parsed) {
        resolveRun({
          code: code ?? 1,
          elapsedMs: wallMs,
          error: `Unparseable suite output (exit ${code}):\n${stdout}\n${stderr}`,
          pass: false,
          reactVersion,
          results: [],
          storeTraces: [],
          wallMs,
        });
        return;
      }
      if (parsed.reactVersion !== reactVersion) {
        resolveRun({
          ...parsed,
          code: 1,
          error:
            parsed.error ??
            `React version mismatch: expected ${reactVersion}, resolved ${parsed.reactVersion}`,
          pass: false,
          stderr: stderr.trim(),
          wallMs,
        });
        return;
      }
      resolveRun({
        ...parsed,
        code: code ?? (parsed.pass ? 0 : 1),
        stderr: stderr.trim(),
        wallMs,
      });
    });
  });
}

async function loadReactTla() {
  const apiUrl = pathToFileURL(
    path.join(formalDir, 'node_modules/@0no-co/react-tla/src/api.mjs')
  ).href;
  const api = await import(apiUrl);
  const pkg = JSON.parse(
    readFileSync(
      path.join(formalDir, 'node_modules/@0no-co/react-tla/package.json'),
      'utf-8'
    )
  );
  const reactPin = readFileSync(
    path.join(formalDir, 'node_modules/@0no-co/react-tla/react.sha'),
    'utf-8'
  ).trim();
  return {
    api,
    meta: {
      reactPin,
      revision: api.reactTlaRevision(),
      version: pkg.version,
    },
  };
}

const TRACE_PROJECTIONS = {
  'boolean-inverted-ce': (isReadOnly) => {
    if (typeof isReadOnly !== 'boolean') {
      throw new TypeError(
        `Expected boolean readOnly snapshot, got ${typeof isReadOnly}`
      );
    }
    return isReadOnly ? 'ce=false,widgetRo=true' : 'ce=true,widgetRo=false';
  },
  'double-string': (count) => {
    if (typeof count !== 'number') {
      throw new TypeError(
        `Expected numeric count snapshot, got ${typeof count}`
      );
    }
    return String(count * 2);
  },
  'identity-string': (count) => {
    if (typeof count !== 'number') {
      throw new TypeError(
        `Expected numeric count snapshot, got ${typeof count}`
      );
    }
    return String(count);
  },
};

function replayPlateTracesWithReactTla(api, lane193) {
  const t0 = performance.now();
  const rev = api.reactTlaRevision();
  const replays = [];

  for (const trace of lane193.storeTraces ?? []) {
    const start = performance.now();
    const project = TRACE_PROJECTIONS[trace.projection];
    if (!project) {
      throw new Error(
        `Unknown trace projection "${trace.projection}" in ${trace.id}`
      );
    }
    const result = api.replayStoreTrace({
      project,
      reactTlaRevision: rev,
      reactVersion: lane193.reactVersion,
      rows: trace.rows,
    });
    replays.push({
      accepted: Boolean(result.accepted),
      artifact: trace.artifact,
      elapsedMs: Math.round(performance.now() - start),
      id: trace.id,
      reason: result.reason ?? null,
      rejectedTampered: Boolean(result.rejectedTampered),
      rows: result.rows,
      states: result.states ?? null,
    });
  }

  return {
    elapsedMs: Math.round(performance.now() - t0),
    pass:
      replays.length > 0 &&
      replays.every((r) => r.accepted && r.rejectedTampered),
    replays,
  };
}

function printGateReport(report) {
  const { lanes, meta, pass, replay, upstream } = report;
  console.log(
    `[react-tla] ${report.mode} gate ${pass ? 'PASS' : 'FAIL'} in ${report.elapsedMs}ms (@0no-co/react-tla@${meta.version} rev=${meta.revision.slice(0, 8)} pin=${meta.reactPin.slice(0, 8)})`
  );
  for (const lane of lanes) {
    console.log(
      `  React ${lane.reactVersion}: ${lane.pass ? 'PASS' : 'FAIL'} (${lane.wallMs}ms wall, ${lane.elapsedMs}ms suite)`
    );
    for (const r of lane.results) {
      if (!r.pass || process.env.VERBOSE) {
        console.log(
          `    ${r.pass ? 'PASS' : 'FAIL'} ${r.id} (${r.elapsedMs}ms): ${r.detail}`
        );
      }
    }
    if (!lane.pass && lane.error) console.error(lane.error);
  }
  if (replay) {
    console.log(
      `  TLA+ replayStoreTrace (19.3.1): ${replay.pass ? 'PASS' : 'FAIL'} (${replay.elapsedMs}ms)`
    );
    for (const r of replay.replays) {
      console.log(
        `    ${r.accepted && r.rejectedTampered ? 'PASS' : 'FAIL'} ${r.id} (${r.artifact}, ${r.elapsedMs}ms): rows=${r.rows} states=${r.states?.distinct ?? 0} tamperedRejected=${r.rejectedTampered}${r.reason ? ` reason=${r.reason}` : ''}`
      );
    }
  }
  if (upstream) {
    console.log(
      `  Upstream 19.3.1 suite: ${upstream.pass ? 'PASS' : 'FAIL'} (${upstream.elapsedMs}ms)`
    );
    for (const p of upstream.profiles) {
      console.log(
        `    ${p.pass ? 'PASS' : 'FAIL'} profile ${p.name} (${p.elapsedMs}ms)`
      );
    }
    for (const c of upstream.conformance) {
      console.log(
        `    ${c.pass ? 'PASS' : 'FAIL'} conformance ${c.leaf} (${c.elapsedMs}ms)`
      );
    }
    console.log(
      `    ${upstream.storePublication.pass ? 'PASS' : 'FAIL'} StorePublication consumerVerdict (${upstream.storePublication.elapsedMs}ms, evidence="${upstream.storePublication.evidence ?? 'failed'}")`
    );
    if (!upstream.storePublication.pass && upstream.storePublication.error) {
      console.error(`      error: ${upstream.storePublication.error}`);
    }
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }

  const upstreamMode = argv.includes('--upstream');
  const calibrateMode = argv.includes('--calibrate');
  const jsonMode = argv.includes('--json');

  let reactFilter = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--react') {
      reactFilter = argv[i + 1] ?? null;
      i += 1;
    } else if (argv[i].startsWith('--react=')) {
      reactFilter = argv[i].slice('--react='.length);
    }
  }
  if (reactFilter && reactFilter !== '19.2.8' && reactFilter !== '19.3.1') {
    console.error(
      `[react-tla] Invalid --react value "${reactFilter}". Expected 19.2.8 or 19.3.1.`
    );
    return 1;
  }

  const totalStart = performance.now();
  ensureFormalInstalled();
  const { api, meta } = await loadReactTla();
  const selectedLanes = reactFilter ? [reactFilter] : ['19.2.8', '19.3.1'];

  if (calibrateMode) {
    const cal = await runCalibration({
      api,
      replayTraces: replayPlateTracesWithReactTla,
      repoRoot,
      runLane: runLaneAsync,
      selectedLanes,
    });
    const report = {
      elapsedMs: Math.round(performance.now() - totalStart),
      mode: 'calibrate',
      pass: cal.pass,
      reactTla: meta,
      ...cal,
    };
    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printCalibrationReport({ ...report, meta }, selectedLanes);
    }
    return cal.pass ? 0 : 1;
  }

  const lanes = await Promise.all(
    selectedLanes.map((ver) => runLaneAsync(ver))
  );
  const lane193 = lanes.find((l) => l.reactVersion === '19.3.1');
  const replay = lane193?.pass
    ? replayPlateTracesWithReactTla(api, lane193)
    : null;
  const upstream = upstreamMode ? runUpstreamSuite(formalDir, api) : null;

  const pass =
    lanes.every((l) => l.pass) &&
    (replay ? replay.pass : !selectedLanes.includes('19.3.1')) &&
    (upstream ? upstream.pass : true);

  const report = {
    elapsedMs: Math.round(performance.now() - totalStart),
    lanes,
    mode: upstreamMode ? 'upstream' : 'fast',
    pass,
    reactTla: meta,
    replay,
    ...(upstream ? { upstream } : {}),
  };

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printGateReport({ ...report, meta });
  }

  return pass ? 0 : 1;
}

process.exitCode = await main();
