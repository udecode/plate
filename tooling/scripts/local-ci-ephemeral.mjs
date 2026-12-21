// Ephemeral auto-settling ops worker spawning, CI run dispatch, and friction handling.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildEphemeralOpsWorkerPlan,
  countLiveRedFixerThreads,
  evaluateRedWorkerRetryState,
  findMatchingActiveEphemeralThread,
  isEphemeralWorkerInCooldown,
  MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
  PENDING_RED_GRACE_MS,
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
import { canonicalPathCandidates } from './local-ci-t3-env.mjs';
import {
  callLocalT3McpTools,
  extractMcpToolPayload,
  isMcpCallResultOk,
} from './local-ci-t3-rpc.mjs';
import {
  probeLocalT3ProjectId,
  readActiveAntigravityInstanceId,
} from './local-ci-t3-threads.mjs';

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
  let plan = buildEphemeralOpsWorkerPlan(spec, { cwd, now });
  if (env?.LOCAL_CI_EPHEMERAL_WORKERS === '0') {
    return workerResult(plan, { action: 'disabled', reason: 'disabled' });
  }

  const existingEvents = Array.isArray(events)
    ? events
    : common
      ? readLocalCiEvents(common)
      : [];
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
          { ...spec, attempt: retry.attempt },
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
        ...(filled(spec?.culprit) ? { culprit: spec.culprit.trim() } : {}),
        fingerprint: plan.fingerprint,
        kind: 'ephemeral-worker',
        ...(link ? { link } : {}),
        ...(filled(spec?.privateTip)
          ? { privateTip: spec.privateTip.trim() }
          : {}),
        ...(filled(spec?.redSince) ? { redSince: spec.redSince.trim() } : {}),
        spawned: true,
        ...(plan.step ? { step: plan.step } : {}),
        ...(threadId ? { threadId } : {}),
        ...(filled(spec?.tip) ? { tip: spec.tip.trim() } : {}),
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
  currentPrivateTip = null,
  currentTip = null,
  cwd = process.cwd(),
  emittedEvents = [],
  env = process.env,
  events = null,
  homeDir = homedir(),
  instanceId = null,
  listProjects = null,
  listThreads = null,
  log = (msg) => console.info(msg),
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
  const redSpecs = sortRedRecoveryEntries(
    [...byStep.values()].filter(
      (entry) => entry.kind === 'red' && entry.shouldSpawn
    ),
    existingEvents,
    now
  ).map(({ event }) => ({
    author: event.author,
    culprit: event.culprit,
    failures: event.failures,
    kind: 'red',
    log: event.log,
    privateTip: event.privateTip,
    range: event.range,
    redSince: event.redSince ?? event.at,
    results: event.results,
    session: event.session,
    step: event.step,
    subject: event.subject,
    tip: event.tip,
  }));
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

  const redCap = Math.max(0, maxRedPerRun);
  let liveRedFixers = sharedThreads
    ? countLiveRedFixerThreads(sharedThreads)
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
        log(
          `[local-ci] deferred ephemeral worker "${plan.title}" (red-slot-cap: ${liveRedFixers}/${redCap} live)`
        );
        continue;
      }
    }
    const res = await runSpec(spec);
    if (res.spawned) liveRedFixers += 1;
    else if (lookupError) offlineCount += 1;
  }
  for (const spec of otherSpecs) {
    await runSpec(spec);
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
