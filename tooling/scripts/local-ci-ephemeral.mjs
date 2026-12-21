// Ephemeral auto-settling ops worker spawning, CI run dispatch, and friction handling.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, loadavg } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildEphemeralOpsWorkerPlan,
  buildRedEpisodeFollowUpMessage,
  collectDeliveredStepsForThread,
  countLiveFlakeFixerThreads,
  countLiveRedFixerThreads,
  evaluateRedWorkerRetryState,
  findMatchingActiveEphemeralThread,
  groupRedEpisodes,
  hasDeadUnsettledRedThread,
  isEphemeralWorkerInCooldown,
  isLiveEphemeralThread,
  isOrangeEscalatedThread,
  isRedStepStale,
  MAX_EPHEMERAL_FLAKE_WORKERS_PER_RUN,
  MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
  PENDING_RED_GRACE_MS,
  resolveEphemeralWorkerCaps,
  sortRedRecoveryEntries,
} from './local-ci-ephemeral-plan.mjs';
import { frictionCommand } from './local-ci-friction.mjs';
import { withDirLock } from './local-ci-locks.mjs';
import { activeRedEvents } from './local-ci-rules.mjs';
import { filled } from './local-ci-settle-core.mjs';
import {
  appendLocalCiEvent,
  localCiFiles,
  readLocalCiEvents,
  readLocalCiState,
} from './local-ci-store.mjs';
import {
  canonicalPathCandidates,
  resolveLocalT3Home,
  runLocalT3Cli,
} from './local-ci-t3-env.mjs';
import {
  callLocalT3McpTools,
  extractMcpToolPayload,
  isMcpCallResultOk,
} from './local-ci-t3-rpc.mjs';
import {
  probeLocalT3ProjectId,
  readActiveAntigravityInstanceId,
} from './local-ci-t3-threads.mjs';

const T3_THREAD_SEND_TIMEOUT_MS = 15_000;

const recordEphemeralWorkerEvent = (common, payload) => {
  if (!common) return;
  const { home } = localCiFiles(common);
  withDirLock(join(home, 'events.lock'), () => {
    appendLocalCiEvent(common, payload);
  });
};

const workerResult = (plan, fields) => ({
  action: 'fallback',
  clientRequestId: plan.clientRequestId,
  deduped: false,
  error: null,
  link: null,
  ok: false,
  reason: null,
  spawned: false,
  threadId: null,
  title: plan.title,
  ...fields,
});

const sendRedEpisodeFollowUp = async ({
  callLocalMcp,
  cwd,
  env,
  homeDir,
  mcpOpts,
  message,
  t3Home,
  threadId,
}) => {
  if (callLocalMcp !== callLocalT3McpTools) {
    const results = await callLocalMcp(
      [['t3_thread_send', { message, threadId }]],
      mcpOpts
    );
    const ok = isMcpCallResultOk(results, 0, 't3_thread_send');
    return {
      error: ok ? null : results?.[0]?.error || 't3_thread_send failed',
      ok,
    };
  }
  try {
    const baseDir = resolveLocalT3Home({ env, homeDir, t3Home });
    await runLocalT3Cli(
      ['thread', 'send', '--base-dir', baseDir, '--json', threadId, '-'],
      {
        cwd,
        env,
        homeDir,
        input: message,
        t3Home,
        timeoutMs: T3_THREAD_SEND_TIMEOUT_MS,
      }
    );
    return { error: null, ok: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ok: false,
    };
  }
};

const resolveProjectAndThreads = async ({
  callLocalMcp,
  cwd,
  explicitProjectId,
  listProjects,
  listThreads,
  mcpOpts,
}) => {
  let projectId = filled(explicitProjectId) ? explicitProjectId.trim() : null;
  let matchedProject = null;
  if (!projectId) {
    try {
      let projects = [];
      if (typeof listProjects === 'function') {
        projects = await listProjects();
      } else {
        const projResults = await callLocalMcp(
          [['t3_project_list', { limit: 100 }]],
          mcpOpts
        );
        if (!isMcpCallResultOk(projResults, 0, 't3_project_list')) {
          return {
            error: projResults?.[0]?.error || 't3_project_list failed',
            ok: false,
            reason: 'mcp-unreachable',
          };
        }
        const payload = extractMcpToolPayload(projResults[0]?.result);
        projects = Array.isArray(payload?.projects)
          ? payload.projects
          : Array.isArray(payload)
            ? payload
            : [];
      }
      const cwdPaths = canonicalPathCandidates(cwd);
      matchedProject =
        projects.find((proj) => {
          if (!proj?.workspaceRoot || proj.deletedAt) return false;
          for (const candidate of canonicalPathCandidates(proj.workspaceRoot)) {
            if (cwdPaths.has(candidate)) return true;
          }
          return false;
        }) ?? null;
      projectId = matchedProject?.id ? String(matchedProject.id) : null;
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
        ok: false,
        reason: 'mcp-unreachable',
      };
    }
  }
  if (!projectId) {
    return {
      error: `Project is not registered in local T3 Code server: ${resolve(cwd)}`,
      ok: false,
      reason: 'project-not-registered',
    };
  }
  try {
    let activeThreads = [];
    if (typeof listThreads === 'function') {
      activeThreads = await listThreads(projectId);
    } else {
      const listResults = await callLocalMcp(
        [
          [
            't3_thread_list',
            {
              includeSubagents: false,
              limit: 100,
              projectId,
              settled: false,
            },
          ],
        ],
        mcpOpts
      );
      if (!isMcpCallResultOk(listResults, 0, 't3_thread_list')) {
        return {
          error: listResults?.[0]?.error || 't3_thread_list failed',
          ok: false,
          reason: 'mcp-unreachable',
        };
      }
      const listPayload = extractMcpToolPayload(listResults[0]?.result);
      activeThreads = Array.isArray(listPayload?.threads)
        ? listPayload.threads
        : Array.isArray(listPayload)
          ? listPayload
          : [];
    }
    return { activeThreads, matchedProject, ok: true, projectId };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ok: false,
      reason: 'mcp-unreachable',
    };
  }
};

export async function spawnEphemeralOpsWorker(
  spec,
  {
    activeThreads: providedThreads = null,
    callLocalMcp = callLocalT3McpTools,
    common = null,
    currentPrivateTip = null,
    currentTip = null,
    cwd = process.cwd(),
    env = process.env,
    events = null,
    homeDir = homedir(),
    instanceId = null,
    isAncestor = () => false,
    listProjects = null,
    listThreads = null,
    matchedProject: providedProject = null,
    model = 'gemini-4-neon',
    now = Date.now(),
    projectId: explicitProjectId = null,
    t3Home = null,
    thoughtLevel = 'high',
  } = {}
) {
  const existingEvents = Array.isArray(events)
    ? events
    : common
      ? readLocalCiEvents(common)
      : [];

  let effectiveSpec = spec;
  if (spec?.kind === 'red') {
    const rawSteps =
      Array.isArray(spec.steps) && spec.steps.length > 0 ? spec.steps : [spec];
    const activeSteps = rawSteps.filter(
      (entry) => !isRedStepStale(existingEvents, entry, { isAncestor })
    );
    if (activeSteps.length === 0) {
      const stalePlan = buildEphemeralOpsWorkerPlan(spec, { cwd, now });
      return workerResult(stalePlan, {
        action: 'skipped',
        deduped: true,
        ok: true,
        reason: 'already-passed',
      });
    }
    if (!Array.isArray(spec.steps) || activeSteps.length !== rawSteps.length) {
      const [grouped] = groupRedEpisodes(activeSteps, existingEvents, {
        isAncestor,
      });
      if (grouped) {
        effectiveSpec = {
          ...grouped,
          ...(Number.isInteger(spec.attempt) && spec.attempt > 0
            ? { attempt: spec.attempt }
            : {}),
        };
      }
    }
  }

  let plan = buildEphemeralOpsWorkerPlan(effectiveSpec, { cwd, now });
  if (env?.LOCAL_CI_EPHEMERAL_WORKERS === '0') {
    return workerResult(plan, { action: 'disabled', reason: 'disabled' });
  }

  if (isEphemeralWorkerInCooldown(existingEvents, plan, now)) {
    return workerResult(plan, {
      action: 'skipped',
      deduped: true,
      ok: true,
      reason: 'cooldown',
    });
  }

  const mcpOpts = {
    cwd,
    env,
    homeDir,
    label: `local-ci-ephemeral-${plan.kind}`,
    t3Home,
  };

  let projectId = filled(explicitProjectId) ? explicitProjectId.trim() : null;
  let matchedProject = providedProject;
  let activeThreads = Array.isArray(providedThreads) ? providedThreads : null;
  if (!projectId || !activeThreads) {
    const resolved = await resolveProjectAndThreads({
      callLocalMcp,
      cwd,
      explicitProjectId: projectId,
      listProjects,
      listThreads,
      mcpOpts,
    });
    if (!resolved.ok) {
      return workerResult(plan, {
        error: resolved.error,
        reason: resolved.reason,
      });
    }
    ({ activeThreads, matchedProject, projectId } = resolved);
  }

  try {
    const existing = findMatchingActiveEphemeralThread(activeThreads, plan);
    if (existing) {
      if (
        plan.kind === 'red' &&
        filled(existing.threadId) &&
        isLiveEphemeralThread(existing, activeThreads) &&
        !isOrangeEscalatedThread(existing)
      ) {
        const delivered = collectDeliveredStepsForThread(
          existingEvents,
          existing,
          plan
        );
        const addedSteps = plan.steps.filter(
          (entry) => !delivered.has(entry.step)
        );
        if (addedSteps.length > 0) {
          const sent = await sendRedEpisodeFollowUp({
            callLocalMcp,
            cwd,
            env,
            homeDir,
            mcpOpts,
            message: buildRedEpisodeFollowUpMessage(plan, addedSteps, [
              ...delivered,
            ]),
            t3Home,
            threadId: existing.threadId.trim(),
          });
          if (!sent.ok) {
            return workerResult(plan, {
              action: 'attach-failed',
              deduped: false,
              error: sent.error || 't3 thread send failed',
              existingThreadId: existing.threadId,
              link: existing.link ?? null,
              ok: false,
              reason: 'attach-failed',
              threadId: existing.threadId,
              title: existing.title ?? plan.title,
            });
          }
          const addedNames = addedSteps.map((s) => s.step);
          if (common) {
            recordEphemeralWorkerEvent(common, {
              at: new Date(now).toISOString(),
              attached: true,
              ...(plan.culprit ? { culprit: plan.culprit } : {}),
              episode: plan.episodeId,
              fingerprint: plan.fingerprint,
              kind: 'ephemeral-worker',
              ...(existing.link ? { link: existing.link } : {}),
              ...(plan.privateTip ? { privateTip: plan.privateTip } : {}),
              spawned: false,
              step: addedNames[0],
              steps: addedNames,
              threadId: existing.threadId.trim(),
              ...(plan.tip ? { tip: plan.tip } : {}),
              title: existing.title ?? plan.title,
              wake: false,
              workerKind: 'red',
            });
          }
          return workerResult(plan, {
            action: 'attached',
            attachedSteps: addedNames,
            deduped: true,
            existingThreadId: existing.threadId,
            link: existing.link ?? null,
            ok: true,
            reason: 'attached-to-active',
            threadId: existing.threadId,
            title: existing.title ?? plan.title,
          });
        }
      }
      return workerResult(plan, {
        action: 'deduped',
        deduped: true,
        existingThreadId: existing.threadId ?? null,
        link: existing.link ?? null,
        ok: true,
        reason: 'already-active',
        threadId: existing.threadId ?? null,
        title: existing.title ?? plan.title,
      });
    }

    if (plan.kind === 'red') {
      const retry = evaluateRedWorkerRetryState(existingEvents, plan, now, {
        currentPrivateTip,
        currentTip,
        deadUnsettledThread: hasDeadUnsettledRedThread(activeThreads, plan),
        isAncestor,
      });
      if (!retry.allow) {
        return workerResult(plan, {
          action: 'skipped',
          deduped: true,
          ok: true,
          reason: retry.reason,
        });
      }
      if (retry.attempt > 0 && retry.attempt !== plan.attempt) {
        plan = buildEphemeralOpsWorkerPlan(
          { ...effectiveSpec, attempt: retry.attempt },
          { cwd, now }
        );
      }
    }

    const resolvedInstanceId =
      (filled(instanceId) ? instanceId.trim() : null) ||
      readActiveAntigravityInstanceId({ env, homeDir }) ||
      (filled(matchedProject?.defaultModelSelection?.instanceId)
        ? matchedProject.defaultModelSelection.instanceId.trim()
        : null) ||
      'antigravity';

    const launchArgs = {
      clientRequestId: plan.clientRequestId,
      interactionMode: 'default',
      message: plan.prompt,
      modelSelection: {
        instanceId: resolvedInstanceId,
        model,
        options: { thought_level: thoughtLevel },
      },
      projectId,
      runtimeMode: 'full-access',
      title: plan.title,
      workspaceStrategy: {
        baseRef: 'origin/next',
        branch: plan.branch,
        startFromOrigin: true,
        type: 'worktree',
      },
    };

    const launchResults = await callLocalMcp(
      [['t3_thread_launch', launchArgs]],
      mcpOpts
    );
    if (!isMcpCallResultOk(launchResults, 0, 't3_thread_launch')) {
      return workerResult(plan, {
        error: launchResults?.[0]?.error || 't3_thread_launch failed',
        reason: 'launch-failed',
      });
    }

    const launchPayload = extractMcpToolPayload(launchResults[0]?.result);
    const threadId =
      launchPayload?.threadId ??
      launchPayload?.id ??
      launchPayload?.thread?.threadId ??
      null;
    const link = launchPayload?.link ?? launchPayload?.thread?.link ?? null;

    if (common) {
      recordEphemeralWorkerEvent(common, {
        at: new Date(now).toISOString(),
        ...(plan.attempt > 0 ? { attempt: plan.attempt } : {}),
        clientRequestId: plan.clientRequestId,
        ...(plan.culprit ? { culprit: plan.culprit } : {}),
        ...(plan.episodeId ? { episode: plan.episodeId } : {}),
        fingerprint: plan.fingerprint,
        kind: 'ephemeral-worker',
        ...(link ? { link } : {}),
        ...(plan.privateTip ? { privateTip: plan.privateTip } : {}),
        ...(plan.redSince ? { redSince: plan.redSince } : {}),
        spawned: true,
        ...(plan.step ? { step: plan.step } : {}),
        ...(Array.isArray(plan.stepNames) && plan.stepNames.length > 0
          ? { steps: plan.stepNames }
          : {}),
        ...(threadId ? { threadId } : {}),
        ...(plan.tip ? { tip: plan.tip } : {}),
        title: plan.title,
        wake: false,
        workerKind: plan.kind,
      });
    }

    return workerResult(plan, {
      action: 'spawned',
      link,
      ok: true,
      spawned: true,
      threadId,
    });
  } catch (error) {
    return workerResult(plan, {
      error: error instanceof Error ? error.message : String(error),
      reason: 'mcp-unreachable',
    });
  }
}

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
  maxRedPerRun = MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
  now = Date.now(),
  projectId = null,
  t3Home = null,
} = {}) {
  const byStep = new Map();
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
  const { flakeCap, redCap, throttled } = resolveEphemeralWorkerCaps({
    cpuCount,
    loadAvg1m: effectiveLoad,
    maxFlakePerRun,
    maxRedPerRun,
  });
  let liveRedFixers = sharedThreads
    ? countLiveRedFixerThreads(sharedThreads)
    : 0;
  let liveFlakeFixers = sharedThreads
    ? countLiveFlakeFixerThreads(sharedThreads)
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
    const res = await runSpec(spec);
    if (spec.kind === 'flake' && res.spawned) liveFlakeFixers += 1;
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
