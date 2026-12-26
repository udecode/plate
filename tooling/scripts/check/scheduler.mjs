import { spawn } from 'node:child_process';
import { join } from 'node:path';

const computeWriteWaiting = (pending, { held, readCounts, unfinished }) => {
  const writeWaiting = new Set();
  for (const entry of pending) {
    const holds = entry.step.holds ?? [];
    if (holds.length === 0) continue;
    const after = entry.step.after ?? [];
    if (after.some((name) => unfinished.has(name))) continue;
    if (holds.some((name) => held.has(name))) continue;
    if (holds.some((name) => (readCounts.get(name) ?? 0) > 0)) {
      for (const name of holds) writeWaiting.add(name);
    }
  }
  return writeWaiting;
};

export const canAcquireLocks = ({
  held,
  holds = [],
  readCounts,
  reads = [],
  writeWaiting = new Set(),
}) => {
  if (holds.some((name) => held.has(name) || (readCounts.get(name) ?? 0) > 0)) {
    return false;
  }
  for (const name of reads) {
    if (holds.includes(name)) continue;
    if (held.has(name) || writeWaiting.has(name)) return false;
  }
  return true;
};

export const planUpfrontDistBuilds = (entries, prebuiltDist = new Set()) => {
  let needsTest = false;
  let needsCli = false;
  let needsPlate = false;
  for (const { step } of entries) {
    const reads = step.reads ?? [];
    if (reads.includes('packages/playwright/dist')) needsTest = true;
    if (reads.includes('packages/cli/dist')) needsCli = true;
    if (reads.includes('packages/platejs/dist')) needsPlate = true;
  }
  if (needsTest && !prebuiltDist.has('test')) {
    return ['platejs', 'cli', 'test'];
  }
  if (needsCli && !prebuiltDist.has('cli')) {
    return ['platejs', 'cli'];
  }
  if (needsPlate && !prebuiltDist.has('platejs')) {
    return ['platejs'];
  }
  return [];
};

export const ensureUpfrontDistBuilds = async ({
  entries,
  env = process.env,
  fresh = false,
  prebuiltDist = new Set(),
  root,
  running = new Set(),
  spawnProcess = spawn,
}) => {
  const targets = planUpfrontDistBuilds(entries, prebuiltDist);
  if (targets.length === 0) {
    return { ok: true, status: 0 };
  }
  const args = [join(root, 'tooling/scripts/ensure-platejs-dist.mjs')];
  if (targets.includes('test')) args.push('--release-packages');
  else if (targets.includes('cli')) args.push('--cli');
  if (fresh) args.push('--force');
  const child = spawnProcess(process.execPath, args, {
    cwd: root,
    detached: process.platform !== 'win32',
    env: { ...env, TURBO_DAEMON: 'false' },
    stdio: 'inherit',
  });
  running.add(child);
  const status = await new Promise((resolveStatus) => {
    const finish = (code) => {
      if (!running.delete(child)) return;
      resolveStatus(code);
    };
    child.once('error', () => finish(1));
    child.once('exit', (code) => finish(code ?? 1));
  });
  if (status === 0) {
    for (const target of targets) prebuiltDist.add(target);
    return { ok: true, status: 0 };
  }
  return { ok: false, status };
};

// Longest steps start first so slow Local CI jobs do not wait behind short
// ones; shared `reads` overlap while exclusive `holds` drain active readers
// and block trailing readers via writeWaiting fairness.
export const schedule = async (entries, budget, start, stopped, seconds) => {
  const slots = ({ step }) => Math.min(step.cores ?? 1, budget);
  const pending = entries
    .filter(({ step }) => !step.alone)
    .toSorted(
      (a, b) =>
        (seconds.get(b.step.name) ?? 0) - (seconds.get(a.step.name) ?? 0) ||
        (b.step.cores ?? 1) - (a.step.cores ?? 1)
    );
  const unfinished = new Set(pending.map(({ step }) => step.name));
  const held = new Set();
  const readCounts = new Map();
  const active = new Set();
  let free = budget;
  const launch = () => {
    const writeWaiting = computeWriteWaiting(pending, {
      held,
      readCounts,
      unfinished,
    });
    for (const entry of [...pending]) {
      const holds = entry.step.holds ?? [];
      const reads = entry.step.reads ?? [];
      const after = entry.step.after ?? [];
      if (
        slots(entry) > free ||
        after.some((name) => unfinished.has(name)) ||
        !canAcquireLocks({ held, holds, readCounts, reads, writeWaiting })
      ) {
        continue;
      }
      pending.splice(pending.indexOf(entry), 1);
      free -= slots(entry);
      for (const name of holds) held.add(name);
      const sharedReads = reads.filter((name) => !holds.includes(name));
      for (const name of sharedReads) {
        readCounts.set(name, (readCounts.get(name) ?? 0) + 1);
      }
      const run = start(entry).finally(() => {
        free += slots(entry);
        for (const name of holds) held.delete(name);
        for (const name of sharedReads) {
          const next = (readCounts.get(name) ?? 1) - 1;
          if (next <= 0) readCounts.delete(name);
          else readCounts.set(name, next);
        }
        unfinished.delete(entry.step.name);
        active.delete(run);
      });
      active.add(run);
    }
  };
  launch();
  while (active.size > 0) {
    await Promise.race(active);
    if (!stopped()) launch();
  }
  for (const entry of entries.filter(({ step }) => step.alone)) {
    if (stopped()) break;
    await start(entry);
  }
};
