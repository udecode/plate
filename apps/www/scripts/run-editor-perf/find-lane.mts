import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, loadavg } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FindRendering } from '../../src/app/dev/editor-perf/find-workload';
import { runFindDoc } from './find-cohorts.mts';
import {
  FIND_COHORTS,
  FIND_DOCS,
  findDocExpectation,
} from './find-constants.mts';
import { closeFindBrowser, openFindPage } from './find-harness.mts';
import { getArg, hasFlag } from './shared.mts';

export async function readServedSource(url: string, outputPath?: string) {
  const response = await fetch(new URL('/api/plite/ready', url));
  const ready = (await response.json()) as { devSource?: boolean };

  if (!ready.devSource) {
    throw new Error(
      `${url} serves built packages; start it with PLATE_WWW_DEV_SOURCE=1 so Find runs from source`
    );
  }

  const port = new URL(url).port || '80';
  const [pid] = execFileSync(
    'lsof',
    ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'],
    { encoding: 'utf-8' }
  )
    .trim()
    .split('\n');
  const cwd = execFileSync('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'], {
    encoding: 'utf-8',
  })
    .split('\n')
    .find((line) => line.startsWith('n'))
    ?.slice(1);

  if (!cwd) {
    throw new Error(`Cannot read the cwd of the server on port ${port}`);
  }

  const root = execFileSync(
    'git',
    ['-C', cwd, 'rev-parse', '--show-toplevel'],
    {
      encoding: 'utf-8',
    }
  ).trim();
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf-8' }).trim();
  const files = [
    'packages/platejs/src/features/find/lib/BaseFindPlugin.ts',
    'apps/www/src/registry/components/editor/find.tsx',
    'apps/www/src/app/dev/editor-perf/find-surface.tsx',
    'apps/www/src/app/dev/editor-perf/find-workload.ts',
    'apps/www/src/app/dev/editor-perf/page.tsx',
  ];
  const dirty = [
    ...git('diff', 'HEAD', '--name-only').split('\n'),
    ...git('ls-files', '--others', '--exclude-standard').split('\n'),
  ]
    .filter((file) => file && path.join(root, file) !== outputPath)
    .sort();
  const fingerprint = createHash('sha256');

  for (const file of dirty) {
    const full = path.join(root, file);

    fingerprint.update(`${file}\0`);
    fingerprint.update(existsSync(full) ? readFileSync(full) : 'deleted');
    fingerprint.update('\0');
  }

  return {
    dirty,
    fingerprint: fingerprint.digest('hex'),
    head: git('rev-parse', 'HEAD'),
    loaded: [
      ...files.map((file) => path.join(root, file)),
      fileURLToPath(import.meta.url),
    ],
    pid: Number(pid),
    root,
    status: git(
      'status',
      '--porcelain',
      '--',
      ...files,
      'apps/www/scripts/run-editor-perf.mts',
      'apps/www/scripts/run-editor-perf'
    ),
  };
}

export async function runFindLane({
  out,
  timeoutMs,
  url,
}: {
  out?: string;
  timeoutMs: number;
  url: string;
}) {
  const list = (name: string, fallback: string) =>
    (getArg(name) ?? fallback).split(',').filter(Boolean);
  const selected = list('find-cohorts', 'all');
  const renderingArg = getArg('find-rendering') ?? 'complete';

  if (renderingArg !== 'complete' && renderingArg !== 'virtualized') {
    throw new Error(`Unknown --find-rendering ${renderingArg}`);
  }

  const rendering: FindRendering = renderingArg;
  const samples = Number(getArg('find-samples') ?? '40');

  if (!(Number.isInteger(samples) && samples > 0)) {
    throw new Error(`--find-samples needs a positive integer, got ${samples}`);
  }
  const phases = list('find-phases', 'timing,counts');
  const planted = new Map(
    list('find-plant', '').map((entry) => {
      const [id, ms] = entry.split('=');

      if (
        !FIND_COHORTS.some((cohort) => cohort.id === id) ||
        !(Number(ms) > 0)
      ) {
        throw new Error(`--find-plant needs <cohort>=<ms> pairs, got ${entry}`);
      }

      return [id, Number(ms)] as const;
    })
  );
  const refreshModes = new Map(
    list('find-refresh', '').map((entry) => {
      const [id, mode] = entry.split('=');

      if (
        !FIND_COHORTS.some((cohort) => cohort.id === id) ||
        (mode !== 'drop' && mode !== 'oracle' && mode !== 'wrong-node')
      ) {
        throw new Error(
          `--find-refresh needs <cohort>=drop|oracle|wrong-node pairs, got ${entry}`
        );
      }

      return [id, mode] as const;
    })
  );
  const knownBad = getArg('find-known-bad');

  if (
    knownBad !== undefined &&
    knownBad !== 'workload' &&
    knownBad !== 'active'
  ) {
    throw new Error(`Unknown --find-known-bad ${knownBad}`);
  }

  const assertLines = hasFlag('find-assert-lines');

  if (assertLines && !phases.includes('counts')) {
    throw new Error('--find-assert-lines needs the counts phase');
  }
  const cohorts = FIND_COHORTS.filter(
    ({ id }) => selected.includes('all') || selected.includes(id)
  );
  const unknown = selected.filter(
    (id) => id !== 'all' && !FIND_COHORTS.some((cohort) => cohort.id === id)
  );

  if (cohorts.length === 0 || unknown.length > 0) {
    throw new Error(
      `--find-cohorts names no known cohort: ${unknown.join(',') || selected.join(',')}`
    );
  }

  const docs = FIND_DOCS.filter((doc) =>
    cohorts.some((cohort) => cohort.doc === doc.id)
  );
  const outputPath = out && path.resolve(process.cwd(), out);
  const source = await readServedSource(url, outputPath);
  const label = getArg('find-label') ?? `find-${rendering}`;
  const results: Array<
    Record<string, unknown> & { cohort: string; plantMs: number }
  > = cohorts.map((cohort) => {
    const doc = FIND_DOCS.find(({ id }) => id === cohort.doc);

    return {
      ...cohort,
      cohort: cohort.id,
      expected: doc ? findDocExpectation(doc) : null,
      plantMs: planted.get(cohort.id) ?? 0,
      refresh: refreshModes.get(cohort.id) ?? 'pass',
    };
  });
  const payload = {
    capturedAt: new Date().toISOString(),
    host: {
      cores: cpus().length,
      loadAfter: [] as number[],
      loadBefore: loadavg(),
    },
    label,
    rendering,
    results,
    samples,
    source,
    url,
  };
  const save = async () => {
    if (!outputPath) return;

    await mkdir(path.dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`);
  };

  for (const phase of phases) {
    if (phase !== 'timing' && phase !== 'counts') {
      throw new Error(`Unknown --find-phases entry ${phase}`);
    }

    for (const doc of docs) {
      // Coverage deoptimizes the page, so counting runs in its own browser.
      const { browser, client, page } = await openFindPage({
        coverage: phase === 'counts',
        timeoutMs,
        url,
      });

      try {
        await runFindDoc({
          client,
          cohorts,
          doc,
          onCohort: async (index, result) => {
            results[index][phase] = result;
            payload.host.loadAfter = loadavg();
            await save();
          },
          options: {
            phase,
            plantMs: planted,
            refresh: refreshModes,
            rendering,
            samples,
          },
          page,
        });
      } finally {
        await closeFindBrowser(browser);
      }
    }
  }

  const misses = results.flatMap((result) => {
    const line = (
      result.counts as { line?: { misses: string[] } | null } | undefined
    )?.line;

    return (line?.misses ?? []).map((miss) => `${result.cohort} ${miss}`);
  });
  const stat = (
    result: Record<string, unknown>,
    phase: 'counts' | 'timing',
    key: string,
    at: 'median' | 'p95' = 'median'
  ) =>
    (
      result[phase] as
        | Record<string, { median: number; p95: number } | null>
        | undefined
    )?.[key]?.[at] ?? null;

  const served = await readServedSource(url, outputPath);

  if (
    served.fingerprint !== source.fingerprint ||
    served.head !== source.head
  ) {
    throw new Error(
      `The served checkout changed during the run: ${source.head} ${source.fingerprint} became ${served.head} ${served.fingerprint}`
    );
  }

  process.stdout.write(
    `${JSON.stringify({
      fingerprint: source.fingerprint,
      label,
      load: { after: payload.host.loadAfter, before: payload.host.loadBefore },
      loaded: source.loaded,
      results: results.map((result) => ({
        cohort: result.cohort,
        medianTextRunsScanned: stat(result, 'counts', 'textRunsScanned'),
        medianRefreshCalls: stat(result, 'counts', 'refreshCalls'),
        medianRefreshKeys: stat(result, 'counts', 'refreshKeys'),
        medianRuntimeReads: stat(result, 'counts', 'runtimeReads'),
        medianLayoutCount: stat(result, 'timing', 'layoutCount'),
        medianPresentationMs: stat(result, 'timing', 'presentationMs'),
        medianTimedStoreWrites: stat(result, 'timing', 'storeWrites'),
        medianRecalcStyleCount: stat(result, 'timing', 'recalcStyleCount'),
        medianSearches: stat(result, 'counts', 'searches'),
        medianStoreWrites: stat(result, 'counts', 'storeWrites'),
        medianTaskDurationMs: stat(result, 'timing', 'taskDurationMs'),
        p95TaskDurationMs: stat(result, 'timing', 'taskDurationMs', 'p95'),
      })),
    })}\n`
  );

  if (assertLines && misses.length > 0) {
    throw new Error(`Find count lines missed:\n${misses.join('\n')}`);
  }
}
