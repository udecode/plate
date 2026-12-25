import { nodeText } from 'platejs';

import { claimOf, COHORTS, type ModelLaneConfig } from './model-lane-config.ts';
import { createTeammate, lettersIn } from './model-lane-teammate.ts';
import {
  checkReadback,
  plantTarget,
  textAt,
  workloadOf,
} from './model-lane-workload.ts';
import {
  createBoardDriver,
  readIntent,
  type TextTarget,
} from './stub-board.ts';

const cpuNow = () => {
  const { system, user } = process.threadCpuUsage();

  return (user + system) / 1000;
};

const burnCpu = (ms: number) => {
  const end = cpuNow() + ms;

  while (cpuNow() < end) {
    // Spin until the thread has used `ms` of CPU.
  }
};

const percentile = (sorted: readonly number[], ratio: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];

export const measureCohort = async ({
  cohort,
  config,
  entry,
  fail,
  modeRead,
  writeLog,
}: Readonly<{
  cohort: string;
  config: ModelLaneConfig;
  entry: Record<string, unknown>;
  fail: (message: string) => never;
  modeRead: string | undefined;
  writeLog: () => void;
}>) => {
  const {
    arm,
    bimodal,
    capMs,
    deadlineMs,
    factor,
    fault,
    keys,
    layer,
    line,
    onBase,
    tailRatio,
    warmup,
  } = config;

  const plantWork = (
    target: ReturnType<typeof plantTarget>,
    work: { frozenEntries: number; stringChars: number }
  ) => {
    if (!target) return;
    if (arm === 'plant-string') work.stringChars += nodeText(target).length;
    else work.frozenEntries += Object.freeze([...target.children]).length;
  };

  const { keysBefore, workload } = workloadOf(cohort, config);
  const claimed = claimOf(cohort, fault);
  const value =
    workload.kind === 'board' ? workload.fixture.value : workload.value;
  const target: TextTarget =
    workload.kind === 'board'
      ? {
          path: workload.fixture.typed.textPath,
          root: workload.fixture.typed.root,
        }
      : { path: workload.textPath };
  entry.kind = workload.kind;
  const buildStart = performance.now();
  const intent =
    workload.kind === 'board' ? workload.claim.intent : ('plain' as const);
  const driver = createBoardDriver(
    layer,
    value,
    fault === 'intent' ? (intent === 'plain' ? 'suggesting' : 'plain') : intent
  );
  entry.buildMs = performance.now() - buildStart;
  checkReadback({ cohort, driver, entry, fail, workload, writeLog });

  const plant = plantTarget(cohort, config);

  if (plant) entry.plantTarget = { children: plant.children.length };

  const teammate =
    line === 'h1' && workload.kind === 'board'
      ? await createTeammate({
          cohort,
          driver,
          fail,
          fixture: workload.fixture,
          hear: claimed.hear ?? 'none',
          layer,
        })
      : undefined;

  entry.hear = claimed.hear ?? null;
  const pendingBefore = driver.pendingShapes().length;
  const textBefore = textAt(driver.stored(), target);
  driver.select(target);

  const keysStart = performance.now();

  for (let key = 0; key < keysBefore; key++) {
    driver.type('k');
    if (performance.now() - keysStart > deadlineMs) {
      fail(
        `cohort ${cohort}: K ${keysBefore} did not finish in ${deadlineMs / 1000} s, ${key + 1} keys typed`
      );
    }
  }
  entry.keysBeforeMs = performance.now() - keysStart;
  if (!teammate) {
    const designed =
      line === 'k1' ? (onBase ? 1000 : (COHORTS[cohort].keysBefore ?? 0)) : 0;
    const typedBefore =
      /^k*/.exec(textAt(driver.stored(), target))?.[0].length ?? 0;

    entry.keysBefore = typedBefore;
    writeLog();
    if (typedBefore !== designed) {
      fail(
        `cohort ${cohort}: read back ${typedBefore} keys before the timed keys, but its name claims ${designed}`
      );
    }
  }

  const samples: number[] = [];
  const cpuSamples: number[] = [];
  const work = { busyMs: 0, delayedKeys: 0, frozenEntries: 0, stringChars: 0 };
  const undelayed: number[] = [];
  const lettersBefore = lettersIn(
    driver.stored().roots?.[target.root ?? ''],
    'x'
  );

  for (let key = 0; key < warmup + keys; key++) {
    await teammate?.hear(key);
    const start = performance.now();
    const cpuStart = cpuNow();
    driver.type('x');
    plantWork(plant, work);

    const own = cpuNow() - cpuStart;
    const extra =
      arm === 'plant-slow' || (arm === 'plant-bimodal' && bimodal?.slow)
        ? own * (factor - 1)
        : arm === 'plant-tail' && key % 10 === 9
          ? Math.max(
              0,
              tailRatio *
                percentile(
                  [...undelayed].sort((left, right) => left - right),
                  0.95
                ) -
                own
            )
          : arm === 'plant-pastcap'
            ? Math.max(0, capMs + 0.25 - own)
            : 0;

    if (extra > 0) {
      burnCpu(extra);
      work.busyMs += extra;
      work.delayedKeys += 1;
    } else if (key >= 10) {
      undelayed.push(own);
    }
    if (key >= warmup) {
      cpuSamples.push(cpuNow() - cpuStart);
      samples.push(performance.now() - start);
    }
    await teammate?.toB();
  }

  entry.samples = samples;
  entry.cpuSamples = cpuSamples;
  entry.work = work;

  const typedIntent = readIntent(pendingBefore, driver.pendingShapes().length);
  entry.intent = typedIntent;
  writeLog();

  if (typedIntent !== intent) {
    fail(
      `cohort ${cohort}: read back intent ${JSON.stringify(typedIntent)}, but its name claims ${JSON.stringify(intent)}`
    );
  }

  if (teammate) {
    const letters =
      lettersIn(driver.stored().roots?.[target.root ?? ''], 'x') -
      lettersBefore;

    const heardWant =
      (COHORTS[cohort].hear ?? 'none') === 'none' ? 0 : warmup + keys;

    const heard = teammate.observed();

    entry.heard = heard;
    entry.collaboration = await teammate.agree();
    writeLog();
    if (heard !== heardWant) {
      fail(
        `cohort ${cohort}: read back ${heard} teammate changes heard, but its name claims ${heardWant}`
      );
    }
    if (letters !== warmup + keys) {
      fail(
        `cohort ${cohort}: the typing peer's root holds ${letters} typed keys, not ${warmup + keys}`
      );
    }
    if (!entry.collaboration) {
      fail(
        `cohort ${cohort}: the receiving peer's document differs from the typing peer's after the typed keys`
      );
    }
  } else {
    const typed = textAt(driver.stored(), target);
    const expectedText =
      'k'.repeat(keysBefore) + 'x'.repeat(warmup + keys) + textBefore;

    if (typed !== expectedText) {
      fail(
        `cohort ${cohort}: the typed paragraph reads ${JSON.stringify(typed.slice(0, 40))}, not ${warmup + keys} typed keys after ${keysBefore} before ${JSON.stringify(textBefore)}`
      );
    }
  }
  if (arm === 'plant-string' && work.stringChars === 0) {
    fail(`cohort ${cohort}: plant-string read no text`);
  }
  if (arm === 'plant-freeze' && work.frozenEntries === 0) {
    fail(`cohort ${cohort}: plant-freeze froze no entries`);
  }
  if (['plant-slow', 'plant-tail'].includes(arm) && work.delayedKeys === 0) {
    fail(`cohort ${cohort}: ${arm} delayed no key`);
  }
  if (
    arm === 'plant-bimodal' &&
    bimodal?.slow &&
    work.delayedKeys !== warmup + keys
  ) {
    fail(
      `cohort ${cohort}: plant-bimodal is slow in packet ${bimodal.packet} but delayed ${work.delayedKeys} keys`
    );
  }

  const sorted = [...samples].sort((left, right) => left - right);
  const sortedCpu = [...cpuSamples].sort((left, right) => left - right);
  const p95CpuMs = percentile(sortedCpu, 0.95);

  if (arm === 'plant-pastcap' && p95CpuMs <= capMs) {
    fail(
      `cohort ${cohort}: plant-pastcap reads CPU p95 ${p95CpuMs} ms, not past the ${capMs} ms cap`
    );
  }

  return {
    cohort,
    keys,
    medianCpuMs: percentile(sortedCpu, 0.5),
    medianMs: percentile(sorted, 0.5),
    mode: modeRead ?? null,
    p95CpuMs,
    p95Ms: percentile(sorted, 0.95),
    work: { ...work, bimodal },
  };
};
