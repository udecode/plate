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

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { installLockfile, lockfileInstalled } from '../scripts/check-steps.mjs';
import { applyMutantSource, MUTANTS } from './mutants.mjs';

const formalDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(formalDir, '..', '..');
const bunBin = existsSync(path.join(repoRoot, 'node_modules/.bin/bun'))
  ? path.join(repoRoot, 'node_modules/.bin/bun')
  : 'bun';
const laneRunnerPath = path.join(formalDir, 'run-suite-lane.ts');

const UPSTREAM_PROFILES = [
  'l5/library-contracts/SelectorStore.alt.cfg',
  'l5/library-contracts/SelectorStore.cfg',
  'l0/external-store/StoreAttempts.cfg',
  'l0/external-store/HydrationOwnership.cfg',
  'l0/refs/RefsRefinement.cfg',
];

const UPSTREAM_CONFORMANCE = [
  [
    'conformance',
    '--source',
    'release',
    '--mode',
    'production',
    '--host',
    'mutation',
    '--leaf',
    'strict-mode',
    '--strict',
  ],
  [
    'conformance',
    '--source',
    'release',
    '--mode',
    'production',
    '--host',
    'mutation',
    '--leaf',
    'render-commit',
  ],
];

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

function runReactTlaCli(cliArgs) {
  const t0 = performance.now();
  const cliBin = path.join(
    formalDir,
    'node_modules/@0no-co/react-tla/src/cli/react-tla.mjs'
  );
  const res = spawnSync(process.execPath, [cliBin, ...cliArgs], {
    cwd: formalDir,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    elapsedMs: Math.round(performance.now() - t0),
    pass: res.status === 0,
    status: res.status ?? 1,
    stderr: (res.stderr ?? '').trim(),
    stdout: (res.stdout ?? '').trim(),
  };
}

function runUpstreamStorePublicationProof(api) {
  const t0 = performance.now();
  const pkgRoot = path.join(formalDir, 'node_modules/@0no-co/react-tla');
  const read = (rel) => readFileSync(path.join(pkgRoot, rel), 'utf-8');
  const source = read('tree/l0/external-store/StorePublication.tla');
  const helpers = {
    'ExternalStoreContract.tla': read(
      'public/contracts/ExternalStoreContract.tla'
    ),
    'ExternalStoreEnvironment.tla': read(
      'public/environments/ExternalStoreEnvironment.tla'
    ),
  };
  const config = read('tree/l0/external-store/StorePublication.cfg').replace(
    /INVARIANTS .*/,
    'INVARIANT PublishedProjection'
  );

  // Live captureReleaseTrace matching StorePublication.tla's two-state external store
  let roVersion = 0;
  const listeners = new Set();
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const labels = ['server', 'client'];
  const artifact = 'plate-store-publication-v1';
  const StorePublicationProbe = (R) => {
    const text = labels[roVersion];
    R.useSyncExternalStore(subscribe, () => `v${roVersion}`);
    return text;
  };
  const capture = api.captureReleaseTrace({
    artifact,
    component: StorePublicationProbe,
    steps({ drain, input }) {
      drain();
      input('toggleReadOnly', () => {
        roVersion += 1;
        for (const notify of listeners) notify();
      });
    },
  });

  const expected = new Map([
    ['v0', 'server'],
    ['v1', 'client'],
  ]);
  const replay = api.replayStoreTrace({
    ...capture,
    project: (token) => expected.get(token),
    reactTlaRevision: api.reactTlaRevision(),
  });
  assert.ok(
    replay.accepted && replay.rejectedTampered,
    replay.reason ?? 'replayStoreTrace rejected live capture'
  );

  const claim = api.withScratch('plate-rtla-pub-', (dir) => {
    const run = (label, model, cfg = config) => {
      const home = path.join(dir, label);
      const file = api.stageProfile(
        home,
        'StorePublication',
        model,
        cfg,
        helpers
      );
      assert.deepEqual(api.auditPublicBoundary([file]).requiredPremises, []);
      return {
        file,
        result: api.checkModule(
          'StorePublication.tla',
          'StorePublication.cfg',
          home
        ),
      };
    };
    const pristine = run('control', source);
    const fault = run(
      'stale',
      source.replace("Env!Publish(text')", 'Env!Publish(Project(sampled))')
    );
    const witness = run(
      'witness',
      source.replace('====', 'NeverClient == text # "client"\n===='),
      config.replace('PublishedProjection', 'NeverClient')
    );
    const grade = api.consumerVerdict({
      faults: { PublishedProjection: fault.result },
      modelFiles: [pristine.file],
      pristine: pristine.result,
      pristineConfig: config,
      projection: 'drained',
      properties: [
        {
          name: 'PublishedProjection',
          statement:
            'Each drained Plate external-store text matches its store version.',
        },
      ],
      replay,
      replayMapping: {
        PublishedProjection: {
          artifact,
          inputs: ['toggleReadOnly'],
          model: 'StorePublication',
          observer: 'StoreReplay',
          property: 'StoreAgreement',
        },
      },
      witnesses: [{ name: 'NeverClient', run: witness.result }],
    });
    assert.equal(grade.pass, true, grade.expected);
    return grade.claim;
  });

  return {
    elapsedMs: Math.round(performance.now() - t0),
    evidence: claim.evidence,
    pass: true,
    states: replay.states,
    verdict: claim.verdict,
  };
}

function runUpstreamSuite(api) {
  const t0 = performance.now();
  const profiles = [];
  for (const profile of UPSTREAM_PROFILES) {
    const r = runReactTlaCli(['check', '--only', profile]);
    profiles.push({
      elapsedMs: r.elapsedMs,
      name: profile,
      pass: r.pass,
      ...(r.pass ? {} : { error: r.stderr || r.stdout }),
    });
  }
  const conformance = [];
  for (const args of UPSTREAM_CONFORMANCE) {
    const leaf = args[args.indexOf('--leaf') + 1];
    const r = runReactTlaCli(args);
    conformance.push({
      elapsedMs: r.elapsedMs,
      leaf,
      pass: r.pass,
      ...(r.pass ? {} : { error: r.stderr || r.stdout }),
    });
  }
  let storePublication;
  try {
    storePublication = runUpstreamStorePublicationProof(api);
  } catch (error) {
    storePublication = {
      elapsedMs: 0,
      error: error instanceof Error ? error.message : String(error),
      pass: false,
    };
  }

  return {
    conformance,
    elapsedMs: Math.round(performance.now() - t0),
    pass:
      profiles.every((p) => p.pass) &&
      conformance.every((c) => c.pass) &&
      storePublication.pass,
    profiles,
    storePublication,
  };
}

async function runCalibration(selectedLanes, api) {
  const t0 = performance.now();
  const scratchDir = mkdtempSync(
    path.join(tmpdir(), 'plate-formal-calibrate-')
  );
  try {
    // Step 1: Verify HEAD passes across all selected lanes + replayStoreTrace
    const headLanes = await Promise.all(
      selectedLanes.map((ver) => runLaneAsync(ver))
    );
    const headLane193 = headLanes.find((l) => l.reactVersion === '19.3.1');
    const headReplay = headLane193?.pass
      ? replayPlateTracesWithReactTla(api, headLane193)
      : null;
    const headPass =
      headLanes.every((l) => l.pass) && (headReplay ? headReplay.pass : true);

    // Step 2: Run every real-code mutant in memory (never touching tracked files)
    const mutantResults = await Promise.all(
      MUTANTS.map(async (mutant) => {
        const targetAbsPath = path.join(repoRoot, mutant.targetRelPath);
        const original = readFileSync(targetAbsPath, 'utf-8');
        const contents = applyMutantSource(original, mutant);
        const specPath = path.join(scratchDir, `${mutant.id}.json`);
        writeFileSync(
          specPath,
          JSON.stringify({ contents, targetAbsPath }),
          'utf-8'
        );

        const run = await runLaneAsync('19.2.8', { mutantFile: specPath });
        const failedIds = run.results.filter((r) => !r.pass).map((r) => r.id);
        let replayRejected = null;
        if (mutant.id === 'M-F02') {
          const run193 = await runLaneAsync('19.3.1', { mutantFile: specPath });
          const f02Trace = (run193.storeTraces ?? []).find(
            (t) => t.id === 'F-02'
          );
          if (f02Trace) {
            const mutantReplay = replayPlateTracesWithReactTla(api, {
              ...run193,
              storeTraces: [f02Trace],
            });
            replayRejected =
              mutantReplay.replays.length === 1 &&
              !mutantReplay.replays[0].accepted;
          } else {
            replayRejected = false;
          }
        }
        const caughtTargeted =
          !run.pass &&
          failedIds.includes(mutant.expectedFailure) &&
          (replayRejected === null || replayRejected);
        return {
          caught: caughtTargeted,
          description: mutant.description,
          elapsedMs: run.wallMs,
          expectedFailure: mutant.expectedFailure,
          failedIds,
          failureDetail:
            run.results.find((r) => r.id === mutant.expectedFailure)?.detail ??
            run.error ??
            null,
          id: mutant.id,
          ...(replayRejected === null ? {} : { replayRejected }),
          targetRelPath: mutant.targetRelPath,
        };
      })
    );

    const caughtCount = mutantResults.filter((m) => m.caught).length;
    return {
      caughtCount,
      elapsedMs: Math.round(performance.now() - t0),
      headLanes,
      headPass,
      headReplay,
      mutants: mutantResults,
      pass: headPass && caughtCount === MUTANTS.length,
      totalMutants: MUTANTS.length,
    };
  } finally {
    rmSync(scratchDir, { force: true, recursive: true });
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
    const cal = await runCalibration(selectedLanes, api);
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
      console.log(
        `[react-tla] calibration (${report.elapsedMs}ms) @0no-co/react-tla@${meta.version} rev=${meta.revision.slice(0, 8)} pin=${meta.reactPin.slice(0, 8)}`
      );
      console.log(
        `  HEAD (${selectedLanes.join(' + ')}): ${cal.headPass ? 'PASS' : 'FAIL'}`
      );
      for (const lane of cal.headLanes) {
        console.log(
          `    React ${lane.reactVersion}: ${lane.pass ? 'PASS' : 'FAIL'} (${lane.wallMs}ms, suite ${lane.elapsedMs}ms)`
        );
      }
      if (cal.headReplay) {
        console.log(
          `    replayStoreTrace (19.3.1): ${cal.headReplay.pass ? 'PASS' : 'FAIL'} (${cal.headReplay.elapsedMs}ms, ${cal.headReplay.replays.length} traces)`
        );
      }
      console.log(
        `  Mutants caught: ${cal.caughtCount}/${cal.totalMutants} (${Math.round((cal.caughtCount / cal.totalMutants) * 100)}%)`
      );
      for (const m of cal.mutants) {
        const replayTag =
          typeof m.replayRejected === 'boolean'
            ? ` replayRejected=${m.replayRejected}`
            : '';
        console.log(
          `    ${m.caught ? 'CAUGHT' : 'MISSED'} ${m.id} (${m.targetRelPath}, ${m.elapsedMs}ms) expected=${m.expectedFailure} failed=[${m.failedIds.join(',')}]${replayTag}`
        );
        if (!m.caught) {
          console.log(
            `      detail: ${m.failureDetail ?? 'no failure recorded'}`
          );
        }
      }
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
  const upstream = upstreamMode ? runUpstreamSuite(api) : null;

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

  return pass ? 0 : 1;
}

process.exitCode = await main();
