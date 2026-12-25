/**
 * The Scale gate's model lane. One run is one packet of one arm: it builds
 * each named cohort, reads its workload back, types one character per key
 * into the typed note's first paragraph and prints the final JSON line that
 * `tooling/scripts/benchmark/paired-timing.mjs` reads.
 *
 * Bun, from source:
 *   bun --preload ./config/plite-source-aliases.ts apps/plite/src/board-scale/model-lane.ts <args>
 * Node, from each package's built dist:
 *   node apps/plite/src/board-scale/model-lane.ts <args>
 *
 * Args: --line m0|m1|m2|j1|h1|k1 --arm <arm> --layer plite|plate|composed
 *   --cohorts <name,...> --log-dir <dir> [--keys 120] [--warmup 20]
 *   [--known-bad N|A|S|F|B|position|placement|intent|H|K] [--factor <ratio>]
 *   [--cap-ms <ms>] [--tail-ratio <ratio>] [--state <file>] [--mode production|unset]
 *   [--deadline-s <s>]
 * Arms: base, candidate, copy, control-unframed, plant-string, plant-freeze,
 *   plant-slow, plant-bimodal, plant-tail, plant-pastcap.
 *
 * Each cohort runs in a process of its own under `NODE_ENV` as `--mode`
 * names it, production by default, so a later cohort never reads against a
 * base the earlier ones warmed. The parent prints the merged line.
 *
 * Each key records its wall time and its main-thread CPU time. The gate's
 * model lines judge `medianCpuMs` and `p95CpuMs`, and a synthetic plant sizes
 * and burns its slowdown on that CPU clock.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  attemptPath,
  bimodalSlow,
  type LaneResult,
  parseModelLaneConfig,
} from './model-lane-config.ts';

const loadedUrls = new Set<string>();

// Node's ESM loader keeps no module cache to list, so a resolve hook records
// each file the run loads; it must be in place before the stub board imports.
if (!process.versions.bun) {
  nodeModule.registerHooks({
    resolve: (specifier, context, nextResolve) => {
      const result = nextResolve(specifier, context);
      loadedUrls.add(result.url);

      return result;
    },
  });
}

const config = parseModelLaneConfig(process.argv);

mkdirSync(config.logDir, { recursive: true });

if (!config.child) {
  const bimodal =
    config.arm === 'plant-bimodal' && config.stateFile
      ? bimodalSlow(config.stateFile)
      : undefined;
  const logPath = attemptPath(config.logDir, config.runStem);
  const runs: LaneResult[] = [];
  const passed = [...config.args].flatMap(([flag, value]) =>
    flag === 'cohorts' || flag === 'state' ? [] : [`--${flag}`, value]
  );

  for (const cohort of config.cohorts) {
    const env = { ...process.env };

    if (config.mode === 'production') env.NODE_ENV = 'production';
    else Reflect.deleteProperty(env, 'NODE_ENV');
    const run = spawnSync(
      process.execPath,
      [
        ...process.execArgv,
        fileURLToPath(import.meta.url),
        ...passed,
        '--cohorts',
        cohort,
        '--child',
        '1',
        ...(bimodal
          ? [
              '--bimodal-packet',
              String(bimodal.packet),
              '--bimodal-slow',
              bimodal.slow ? '1' : '0',
            ]
          : []),
      ],
      { encoding: 'utf-8', env, maxBuffer: 64 * 1024 * 1024 }
    );

    if (run.status !== 0) {
      process.stderr.write(run.stderr);
      writeFileSync(
        logPath,
        `${JSON.stringify({ args: Object.fromEntries(config.args), failed: cohort, runs, runtime: config.runtime, stderr: run.stderr.slice(-4000) }, null, 1)}\n`
      );
      throw new Error(
        `model lane: cohort ${cohort} failed in its own process: ${
          run.stderr
            .trim()
            .split('\n')
            .find(
              (text) => text.includes('cohort') || text.includes('model lane')
            ) ?? run.stderr.trim().split('\n').at(-1)
        }`
      );
    }
    const last = run.stdout.trim().split('\n').at(-1) ?? '';
    runs.push(JSON.parse(last) as LaneResult);
  }

  const loaded = [...new Set(runs.flatMap((run) => run.loaded))];
  writeFileSync(
    logPath,
    `${JSON.stringify({ args: Object.fromEntries(config.args), cohortLogs: runs.map((run) => run.log), mode: config.mode, runtime: config.runtime }, null, 1)}\n`
  );
  // Exit only once the line is flushed, or a pipe reads it cut off.
  await new Promise((resolve) => {
    process.stdout.write(
      `${JSON.stringify({
        label: config.label,
        loaded,
        log: logPath,
        results: runs.flatMap((run) => run.results),
      })}\n`,
      resolve
    );
  });
  process.exit(0);
}

const modeRead = process.env.NODE_ENV;

if ((config.mode === 'production' ? 'production' : undefined) !== modeRead) {
  throw new Error(
    `model lane: read back NODE_ENV ${JSON.stringify(modeRead ?? null)}, but the lane runs ${config.mode}`
  );
}

const { measureCohort } = await import('./model-lane-measure.ts');

const [cohort] = config.cohorts;
const logPath = attemptPath(config.logDir, `${config.runStem}-${cohort}`);
const entry: Record<string, unknown> = {
  arm: config.arm,
  cohort,
  fault: config.fault ?? null,
  mode: modeRead ?? null,
};
const log = {
  args: Object.fromEntries(config.args),
  entry,
  runtime: config.runtime,
};
const writeLog = () =>
  writeFileSync(logPath, `${JSON.stringify(log, null, 1)}\n`);
const fail = (message: string): never => {
  writeLog();
  throw new Error(message);
};

const result = await measureCohort({
  cohort,
  config,
  entry,
  fail,
  modeRead,
  writeLog,
});
const packageRoots = ['/packages/platejs/'];
const loaded = [
  fileURLToPath(import.meta.url),
  ...(process.versions.bun
    ? Object.keys(nodeModule.createRequire(import.meta.url).cache)
    : [...loadedUrls]
        .filter((url) => url.startsWith('file:'))
        .map((url) => fileURLToPath(url))),
].filter(
  (file, index, files) =>
    files.indexOf(file) === index &&
    (file.includes('/apps/plite/src/board-scale/') ||
      packageRoots.some((root) => file.includes(root)))
);

if (!packageRoots.every((root) => loaded.some((file) => file.includes(root)))) {
  fail(`model lane: loaded no file from ${packageRoots.join(' or ')}`);
}

entry.loaded = loaded.length;
writeLog();
process.stdout.write(
  `${JSON.stringify({ label: config.label, loaded, log: logPath, results: [result] })}\n`
);
