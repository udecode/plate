// CI run ephemeral worker batch dispatch, stranded red reconciliation, and
// friction-triggered ephemeral worker spawning.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, loadavg } from 'node:os';
import { join } from 'node:path';

import {
  buildEphemeralOpsWorkerPlan,
  countLiveFlakeFixerThreads,
  countLiveHardenFixerThreads,
  countLiveRedFixerThreads,
  findMatchingActiveEphemeralThread,
  groupRedEpisodes,
  MAX_EPHEMERAL_FLAKE_WORKERS_PER_RUN,
  MAX_EPHEMERAL_HARDEN_WORKERS_PER_RUN,
  MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
  PENDING_RED_GRACE_MS,
  resolveEphemeralWorkerCaps,
  sortRedRecoveryEntries,
} from './local-ci-ephemeral-plan.mjs';
import {
  resolveProjectAndThreads,
  spawnEphemeralOpsWorker,
  workerResult,
} from './local-ci-ephemeral-spawn.mjs';
import { frictionCommand } from './local-ci-friction.mjs';
import { withDirLock } from './local-ci-locks.mjs';
import { activeRedEvents } from './local-ci-rules.mjs';
import { filled } from './local-ci-settle-core.mjs';
import {
  localCiFiles,
  readLocalCiEvents,
  readLocalCiState,
} from './local-ci-store.mjs';
import { callLocalT3McpTools } from './local-ci-t3-rpc.mjs';
import { probeLocalT3ProjectId } from './local-ci-t3-threads.mjs';

export async function dispatchCiRunEphemeralWorkers({
  callLocalMcp = callLocalT3McpTools,
  common = null,
  cpuCount = availableParallelism(),
  currentPrivateTip = null,
  currentTip = null,
  cwd = process.cwd(),
  emittedEvents = [],
  env = process.env,
  events = null,
  homeDir = homedir(),
  instanceId = null,
  isAncestor = () => false,
  listProjects = null,
  listThreads = null,
  loadAvg1m = null,
  log = (msg) => console.info(msg),
  maxFlakePerRun = MAX_EPHEMERAL_FLAKE_WORKERS_PER_RUN,
  maxHardenPerRun = MAX_EPHEMERAL_HARDEN_WORKERS_PER_RUN,
  maxRedPerRun = MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
  now = Date.now(),
  projectId = null,
  t3Home = null,
} = {}) {
  const byStep = new Map();
  const recurrences = new Map();
  const releases = [];

  for (const item of Array.isArray(emittedEvents) ? emittedEvents : []) {
    const event = item?.event ?? item;
    const rawWake =
      item && typeof item === 'object' && 'rawWake' in item
        ? Boolean(item.rawWake)
        : Boolean(event?.wake);
    if (!event || event.dry || event.offNext || event.leftToMain) continue;
    if (event.kind === 'flake' && filled(event.step)) {
      byStep.set(event.step, { event, kind: 'flake', shouldSpawn: rawWake });
    } else if (event.kind === 'red' && filled(event.step)) {
      const prev = byStep.get(event.step);
      if (prev?.kind === 'flake') continue;
      byStep.set(event.step, {
        event: prev ? { ...prev.event, ...event } : event,
        kind: 'red',
        shouldSpawn: true,
      });
    } else if (event.kind === 'recurrence' && filled(event.step)) {
      recurrences.set(event.step, event);
    } else if (event.kind === 'release' && rawWake) {
      releases.push(event);
    }
  }

  const existingEvents = Array.isArray(events)
    ? events
    : common
      ? readLocalCiEvents(common)
      : [];
  const rawRedEntries = [...byStep.values()]
    .filter((entry) => entry.kind === 'red' && entry.shouldSpawn)
    .map(({ event }) => event);
  const redSpecs = sortRedRecoveryEntries(
    groupRedEpisodes(rawRedEntries, existingEvents, { isAncestor }),
    existingEvents,
    now,
    { isAncestor }
  );
  const otherSpecs = [
    ...[...byStep.values()]
      .filter((entry) => entry.kind === 'flake' && entry.shouldSpawn)
      .map(({ event }) => ({
        failures: event.failures,
        kind: 'flake',
        load: event.load,
        loaded: event.loaded,
        log: event.log,
        results: event.results,
        step: event.step,
        tip: event.tip,
      })),
    ...releases.map((event) => ({
      green: event.green ?? event.tip,
      kind: 'beta-release',
      mode: event.mode ?? 'manual',
      reason: event.reason ?? null,
      tip: event.tip ?? null,
      why: event.why ?? null,
    })),
    ...[...recurrences.values()].map((event) => ({
      files: event.files,
      finding: event.finding,
      kind: 'harden',
      step: event.step,
      substrate: Boolean(event.substrate),
      tip: event.tip ?? null,
      title: event.title ?? null,
    })),
  ];

  if (redSpecs.length === 0 && otherSpecs.length === 0) return [];

  let sharedProjectId = projectId;
  let sharedProject = null;
  let sharedThreads = null;
  let lookupError = null;
  if (env?.LOCAL_CI_EPHEMERAL_WORKERS !== '0') {
    const resolved = await resolveProjectAndThreads({
      callLocalMcp,
      cwd,
      explicitProjectId: projectId,
      listProjects,
      listThreads,
      mcpOpts: {
        cwd,
        env,
        homeDir,
        label: 'local-ci-ephemeral-dispatch',
        t3Home,
      },
    });
    if (resolved.ok) {
      sharedProjectId = resolved.projectId;
      sharedProject = resolved.matchedProject;
      sharedThreads = [...resolved.activeThreads];
    } else {
      lookupError = resolved;
    }
  }

  const effectiveLoad =
    loadAvg1m ?? (callLocalMcp === callLocalT3McpTools ? loadavg()[0] : 0);
  const { flakeCap, hardenCap, redCap, throttled } = resolveEphemeralWorkerCaps(
    {
      cpuCount,
      loadAvg1m: effectiveLoad,
      maxFlakePerRun,
      maxHardenPerRun,
      maxRedPerRun,
    }
  );
  let liveRedFixers = sharedThreads
    ? countLiveRedFixerThreads(sharedThreads)
    : 0;
  let liveFlakeFixers = sharedThreads
    ? countLiveFlakeFixerThreads(sharedThreads)
    : 0;
  let liveHardenFixers = sharedThreads
    ? countLiveHardenFixerThreads(sharedThreads)
    : 0;
  let offlineCount = 0;

  const results = [];
  const runSpec = async (spec) => {
    const res = lookupError
      ? workerResult(buildEphemeralOpsWorkerPlan(spec, { cwd, now }), {
          error: lookupError.error,
          reason: lookupError.reason,
        })
      : await spawnEphemeralOpsWorker(spec, {
          activeThreads: sharedThreads,
          callLocalMcp,
          common,
          currentPrivateTip,
          currentTip,
          cwd,
          env,
          events: common ? null : existingEvents,
          homeDir,
          instanceId,
          isAncestor,
          listProjects,
          listThreads,
          matchedProject: sharedProject,
          now,
          projectId: sharedProjectId,
          t3Home,
        });
    results.push({ res, spec });
    if (res.spawned) {
      sharedThreads?.push({
        settled: false,
        status: 'running',
        threadId: res.threadId ?? res.clientRequestId,
        title: res.title,
      });
      log(
        `[local-ci] spawned ephemeral worker "${res.title}" (${res.threadId ?? res.clientRequestId})`
      );
    } else if (res.action === 'attached') {
      log(
        `[local-ci] attached ${(res.attachedSteps ?? []).join(', ')} to active ephemeral worker "${res.title}" (${res.threadId})`
      );
    } else if (res.deduped) {
      log(
        `[local-ci] skipped duplicate ephemeral worker "${res.title}" (${res.reason})`
      );
    } else if (!res.ok) {
      log(
        `[local-ci] ephemeral worker fallback for "${res.title}": ${res.error ?? res.reason}`
      );
    }
    return res;
  };

  for (const spec of redSpecs) {
    if (lookupError && offlineCount >= redCap) break;
    if (sharedThreads && liveRedFixers >= redCap) {
      const plan = buildEphemeralOpsWorkerPlan(spec, { cwd, now });
      if (!findMatchingActiveEphemeralThread(sharedThreads, plan)) {
        const why = throttled
          ? `host-load-${throttled}: load=${effectiveLoad.toFixed(1)}/${cpuCount}, ${liveRedFixers}/${redCap} live`
          : `red-slot-cap: ${liveRedFixers}/${redCap} live`;
        log(`[local-ci] deferred ephemeral worker "${plan.title}" (${why})`);
        continue;
      }
    }
    const res = await runSpec(spec);
    if (res.spawned) liveRedFixers += 1;
    else if (lookupError) offlineCount += 1;
  }
  for (const spec of otherSpecs) {
    if (spec.kind === 'flake' && sharedThreads && liveFlakeFixers >= flakeCap) {
      const plan = buildEphemeralOpsWorkerPlan(spec, { cwd, now });
      if (!findMatchingActiveEphemeralThread(sharedThreads, plan)) {
        const why = throttled
          ? `host-load-${throttled}: load=${effectiveLoad.toFixed(1)}/${cpuCount}, ${liveFlakeFixers}/${flakeCap} live`
          : `flake-slot-cap: ${liveFlakeFixers}/${flakeCap} live`;
        log(`[local-ci] deferred ephemeral worker "${plan.title}" (${why})`);
        continue;
      }
    }
    if (
      spec.kind === 'harden' &&
      sharedThreads &&
      liveHardenFixers >= hardenCap
    ) {
      const plan = buildEphemeralOpsWorkerPlan(spec, { cwd, now });
      if (!findMatchingActiveEphemeralThread(sharedThreads, plan)) {
        const why = throttled
          ? `host-load-${throttled}: load=${effectiveLoad.toFixed(1)}/${cpuCount}, ${liveHardenFixers}/${hardenCap} live`
          : `harden-slot-cap: ${liveHardenFixers}/${hardenCap} live`;
        log(`[local-ci] deferred ephemeral worker "${plan.title}" (${why})`);
        continue;
      }
    }
    const res = await runSpec(spec);
    if (spec.kind === 'flake' && res.spawned) liveFlakeFixers += 1;
    if (spec.kind === 'harden' && res.spawned) liveHardenFixers += 1;
  }
  return results;
}

export async function reconcileStrandedRedWorkers({
  callLocalMcp = callLocalT3McpTools,
  common,
  currentPrivateTip = null,
  currentTip = null,
  cwd = process.cwd(),
  env = process.env,
  homeDir = homedir(),
  instanceId = null,
  isAncestor = () => false,
  listProjects = null,
  listThreads = null,
  log = (msg) => console.info(msg),
  maxRedPerRun = MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
  now = Date.now(),
  projectId = null,
  t3Home = null,
  validSteps = null,
} = {}) {
  if (!common || env?.LOCAL_CI_EPHEMERAL_WORKERS === '0') return [];
  const state = readLocalCiState(common);
  const events = readLocalCiEvents(common);
  const active = activeRedEvents(state, events, isAncestor, { validSteps });
  const stranded = [];
  for (const event of active.values()) {
    if (event?.kind !== 'red' || !filled(event.step)) continue;
    if (event.attribution === 'pending') {
      const atMs = Date.parse(event.at ?? '');
      if (Number.isFinite(atMs) && now - atMs < PENDING_RED_GRACE_MS) {
        continue;
      }
    }
    stranded.push({ event, rawWake: false });
  }
  if (stranded.length === 0) return [];

  let resolvedProjectId = filled(projectId) ? projectId.trim() : null;
  if (
    !resolvedProjectId &&
    callLocalMcp === callLocalT3McpTools &&
    typeof listProjects !== 'function'
  ) {
    resolvedProjectId = probeLocalT3ProjectId({ cwd, env, homeDir, t3Home });
    if (!resolvedProjectId) return [];
  }

  return dispatchCiRunEphemeralWorkers({
    callLocalMcp,
    common,
    currentPrivateTip,
    currentTip,
    cwd,
    emittedEvents: stranded,
    env,
    events,
    homeDir,
    instanceId,
    isAncestor,
    listProjects,
    listThreads,
    log,
    maxRedPerRun,
    now,
    projectId: resolvedProjectId,
    t3Home,
  });
}

const clearFrictionWakeIfHandled = (common, id, workerThreadId) => {
  const { events: eventsPath, home } = localCiFiles(common);
  if (!existsSync(eventsPath)) return;
  withDirLock(join(home, 'events.lock'), () => {
    const rawLines = readFileSync(eventsPath, 'utf-8')
      .split('\n')
      .filter(Boolean);
    let updated = false;
    for (let i = rawLines.length - 1; i >= 0; i -= 1) {
      let parsed;
      try {
        parsed = JSON.parse(rawLines[i]);
      } catch {
        continue;
      }
      if (parsed.kind === 'friction' && parsed.id === id && parsed.wake) {
        rawLines[i] = JSON.stringify({
          ...parsed,
          ephemeralHandled: true,
          wake: false,
          ...(workerThreadId ? { workerThreadId } : {}),
        });
        updated = true;
        break;
      }
    }
    if (updated) {
      const tmpPath = `${eventsPath}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmpPath, `${rawLines.join('\n')}\n`);
      renameSync(tmpPath, eventsPath);
    }
  });
};

export async function runFrictionWithEphemeralWorker({
  args = [],
  callLocalMcp = callLocalT3McpTools,
  common,
  cwd = process.cwd(),
  env = process.env,
  homeDir = homedir(),
  input = () => readFileSync(0, 'utf-8'),
  instanceId = null,
  listProjects = null,
  listThreads = null,
  log = (msg) => console.info(msg),
  now = Date.now(),
  projectId = null,
  t3Home = null,
} = {}) {
  const beforeLen = readLocalCiEvents(common).length;
  const code = frictionCommand(common, args, input);
  if (code !== 0) return { code, spawned: [] };
  const sub = args[0];
  if (sub !== 'add' && sub !== 'add-agent') {
    return { code, spawned: [] };
  }
  const added = readLocalCiEvents(common).slice(beforeLen);
  const spawned = [];
  for (const ev of added) {
    if (ev.kind === 'friction-agent') {
      const res = await spawnEphemeralOpsWorker(
        {
          category: ev.category ?? 'tooling',
          detail: ev.detail,
          id: ev.id,
          kind: 'friction',
          sig: ev.sig,
          waiters: ev.waiters,
        },
        {
          callLocalMcp,
          common,
          cwd,
          env,
          homeDir,
          instanceId,
          listProjects,
          listThreads,
          now,
          projectId,
          t3Home,
        }
      );
      spawned.push(res);
      if (!res.ok) {
        log(
          `[local-ci] ephemeral friction worker fallback for "${res.title}": ${res.error ?? res.reason}`
        );
      }
    } else if (ev.kind === 'friction') {
      const res = await spawnEphemeralOpsWorker(
        {
          category: 'zbot',
          from: ev.from,
          id: ev.id,
          kind: 'friction',
          lines: ev.lines,
          sig: ev.id,
        },
        {
          callLocalMcp,
          common,
          cwd,
          env,
          homeDir,
          instanceId,
          listProjects,
          listThreads,
          now,
          projectId,
          t3Home,
        }
      );
      spawned.push(res);
      if (res.ok) {
        clearFrictionWakeIfHandled(common, ev.id, res.threadId);
      } else {
        log(
          `[local-ci] ephemeral friction worker fallback for "${res.title}": ${res.error ?? res.reason}`
        );
      }
    }
  }
  return { code, spawned };
}
