import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { applyMutantSource, MUTANTS } from './mutants.mjs';

export async function runCalibration({
  api,
  replayTraces,
  repoRoot,
  runLane,
  selectedLanes,
}) {
  const t0 = performance.now();
  const scratchDir = mkdtempSync(
    path.join(tmpdir(), 'plate-formal-calibrate-')
  );
  try {
    const headLanes = await Promise.all(
      selectedLanes.map((ver) => runLane(ver))
    );
    const headLane193 = headLanes.find((l) => l.reactVersion === '19.3.1');
    const headReplay = headLane193?.pass
      ? replayTraces(api, headLane193)
      : null;
    const headPass =
      headLanes.every((l) => l.pass) && (headReplay ? headReplay.pass : true);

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

        const run = await runLane('19.2.8', { mutantFile: specPath });
        const failedIds = run.results.filter((r) => !r.pass).map((r) => r.id);
        let replayRejected = null;
        if (mutant.id === 'M-F02') {
          const run193 = await runLane('19.3.1', { mutantFile: specPath });
          const f02Trace = (run193.storeTraces ?? []).find(
            (t) => t.id === 'F-02'
          );
          if (f02Trace) {
            const mutantReplay = replayTraces(api, {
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

export function printCalibrationReport(report, selectedLanes) {
  const { meta } = report;
  console.log(
    `[react-tla] calibration (${report.elapsedMs}ms) @0no-co/react-tla@${meta.version} rev=${meta.revision.slice(0, 8)} pin=${meta.reactPin.slice(0, 8)}`
  );
  console.log(
    `  HEAD (${selectedLanes.join(' + ')}): ${report.headPass ? 'PASS' : 'FAIL'}`
  );
  for (const lane of report.headLanes) {
    console.log(
      `    React ${lane.reactVersion}: ${lane.pass ? 'PASS' : 'FAIL'} (${lane.wallMs}ms, suite ${lane.elapsedMs}ms)`
    );
  }
  if (report.headReplay) {
    console.log(
      `    replayStoreTrace (19.3.1): ${report.headReplay.pass ? 'PASS' : 'FAIL'} (${report.headReplay.elapsedMs}ms, ${report.headReplay.replays.length} traces)`
    );
  }
  console.log(
    `  Mutants caught: ${report.caughtCount}/${report.totalMutants} (${Math.round((report.caughtCount / report.totalMutants) * 100)}%)`
  );
  for (const m of report.mutants) {
    const replayTag =
      typeof m.replayRejected === 'boolean'
        ? ` replayRejected=${m.replayRejected}`
        : '';
    console.log(
      `    ${m.caught ? 'CAUGHT' : 'MISSED'} ${m.id} (${m.targetRelPath}, ${m.elapsedMs}ms) expected=${m.expectedFailure} failed=[${m.failedIds.join(',')}]${replayTag}`
    );
    if (!m.caught) {
      console.log(`      detail: ${m.failureDetail ?? 'no failure recorded'}`);
    }
  }
}
