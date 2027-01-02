#!/usr/bin/env node
// node tooling/scripts/speed-pareto.mjs [--days 7] [--json] [--record verification.json | --start-campaign]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  commonDir,
  INTERRUPTED,
  readStepLog,
  STEP_LOG,
  summarize,
} from './check-steps.mjs';
import { withDirLock } from './local-ci-locks.mjs';
import { writeJsonAtomic } from './local-ci-store.mjs';

const DAY = 86_400_000;
const readJson = (file) => JSON.parse(readFileSync(file, 'utf-8'));

function updateLedger(ledger, record, nowMs) {
  if (ledger.loopPlateaus >= 3) {
    throw new Error('Campaign stopped. Use --start-campaign to restart.');
  }
  const { step, ok, speed } = record;
  if (
    typeof step !== 'string' ||
    !step.trim() ||
    typeof ok !== 'boolean' ||
    !Number.isFinite(speed?.ci95Low)
  ) {
    throw new Error(
      'Expected verify-check-speed JSON with step, ok and speed.ci95Low'
    );
  }
  const previous = ledger.targets[step];
  if (previous?.until > nowMs) throw new Error(`${step} is on cooldown`);
  const win = ok && speed.ci95Low >= 15;
  ledger.loopPlateaus = win ? 0 : ledger.loopPlateaus + 1;
  const plateaus = win ? 0 : (previous?.plateaus ?? 0) + 1;
  const lastWinAt = win ? nowMs : previous?.lastWinAt;
  const winField = Number.isFinite(lastWinAt) ? { lastWinAt } : {};
  ledger.targets = {
    ...ledger.targets,
    [step]:
      plateaus >= 2
        ? { plateaus: 0, until: nowMs + 14 * DAY, ...winField }
        : { plateaus, ...winField },
  };
}

export function collectCheckSpeed(
  dir,
  { days = 7, nowMs = Date.now(), record, startCampaign = false } = {}
) {
  if (!Number.isFinite(days) || days <= 0) {
    throw new Error('Expected positive --days');
  }
  const file = join(dir, 'plate-check-speed-cooldowns.json');
  const read = () =>
    existsSync(file) ? readJson(file) : { loopPlateaus: 0, targets: {} };
  const ledger =
    record !== undefined || startCampaign
      ? withDirLock(`${file}.lock`, () => {
          const state = read();
          if (startCampaign && record !== undefined) {
            throw new Error('Start and record separately');
          }
          if (startCampaign) state.loopPlateaus = 0;
          else updateLedger(state, record, nowMs);
          writeJsonAtomic(file, state);
          return state;
        })
      : read();

  const windowStart = nowMs - days * DAY;
  const allRows = readStepLog(join(dir, STEP_LOG)).filter((row) => {
    const at = Date.parse(row?.at);
    return (
      at >= windowStart &&
      at <= nowMs &&
      typeof row.step === 'string' &&
      row.step &&
      row.exit !== INTERRUPTED &&
      Number.isFinite(row.seconds) &&
      row.seconds >= 0
    );
  });
  const totalRunsByStep = new Map();
  for (const row of allRows) {
    totalRunsByStep.set(row.step, (totalRunsByStep.get(row.step) ?? 0) + 1);
  }
  const recentRows = allRows.filter((row) => {
    const lastWinAt = ledger.targets[row.step]?.lastWinAt;
    return !Number.isFinite(lastWinAt) || Date.parse(row.at) >= lastWinAt;
  });
  const steps = summarize(recentRows)
    .map(({ step, runs, p50, p90 }) => {
      const dailyRuns = (totalRunsByStep.get(step) ?? runs) / days;
      const { plateaus = 0, until } = ledger.targets[step] ?? {};
      return {
        step,
        runs,
        p50,
        p90,
        dailyRuns,
        paretoCost: p50 * dailyRuns,
        plateaus,
        cooldownUntil: until > nowMs ? new Date(until).toISOString() : null,
      };
    })
    .sort(
      (a, b) => b.paretoCost - a.paretoCost || a.step.localeCompare(b.step)
    );
  const stopped = ledger.loopPlateaus >= 3;
  const target = stopped
    ? null
    : (steps.find((row) => !row.cooldownUntil && row.paretoCost > 0) ?? null);
  return { days, loopPlateaus: ledger.loopPlateaus, stopped, target, steps };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      days: { type: 'string', default: '7' },
      json: { type: 'boolean' },
      record: { type: 'string' },
      'start-campaign': { type: 'boolean' },
    },
  });
  const report = collectCheckSpeed(commonDir(process.cwd()) ?? '.git', {
    days: Number(values.days),
    record: values.record ? readJson(values.record) : undefined,
    startCampaign: values['start-campaign'],
  });
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(
      `Target: ${report.stopped ? 'stopped' : (report.target?.step ?? 'none')} (${report.loopPlateaus}/3 plateaus, cost in seconds/day)`
    );
    console.table(report.steps);
  }
}
