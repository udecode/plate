// Ephemeral auto-settling ops worker spawning, CI run dispatch, and friction handling.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildEphemeralOpsWorkerPlan,
  findMatchingActiveEphemeralThread,
  isEphemeralWorkerInCooldown,
  MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
} from './local-ci-ephemeral-plan.mjs';
import { frictionCommand } from './local-ci-friction.mjs';
import { withDirLock } from './local-ci-locks.mjs';
import { filled } from './local-ci-settle-core.mjs';
import {
  appendLocalCiEvent,
  localCiFiles,
  readLocalCiEvents,
} from './local-ci-store.mjs';
import { canonicalPathCandidates } from './local-ci-t3-env.mjs';
import {
  callLocalT3McpTools,
  extractMcpToolPayload,
  isMcpCallResultOk,
} from './local-ci-t3-rpc.mjs';
import { readActiveAntigravityInstanceId } from './local-ci-t3-threads.mjs';

const recordEphemeralWorkerEvent = (common, payload) => {
  if (!common) return;
  const { home } = localCiFiles(common);
  withDirLock(join(home, 'events.lock'), () => {
    appendLocalCiEvent(common, payload);
  });
};

export async function spawnEphemeralOpsWorker(
  spec,
  {
    callLocalMcp = callLocalT3McpTools,
    common = null,
    cwd = process.cwd(),
    env = process.env,
    events = null,
    homeDir = homedir(),
    instanceId = null,
    listProjects = null,
    listThreads = null,
    model = 'gemini-4-neon',
    now = Date.now(),
    projectId: explicitProjectId = null,
    t3Home = null,
    thoughtLevel = 'high',
  } = {}
) {
  const plan = buildEphemeralOpsWorkerPlan(spec, { cwd, now });
  if (env?.LOCAL_CI_EPHEMERAL_WORKERS === '0') {
    return {
      action: 'disabled',
      clientRequestId: plan.clientRequestId,
      deduped: false,
      error: null,
      link: null,
      ok: false,
      reason: 'disabled',
      spawned: false,
      threadId: null,
      title: plan.title,
    };
  }

  const existingEvents = Array.isArray(events)
    ? events
    : common
      ? readLocalCiEvents(common)
      : [];
  if (isEphemeralWorkerInCooldown(existingEvents, plan, now)) {
    return {
      action: 'skipped',
      clientRequestId: plan.clientRequestId,
      deduped: true,
      error: null,
      link: null,
      ok: true,
      reason: 'cooldown',
      spawned: false,
      threadId: null,
      title: plan.title,
    };
  }

  const mcpOpts = {
    cwd,
    env,
    homeDir,
    label: `local-ci-ephemeral-${plan.kind}`,
    t3Home,
  };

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
            action: 'fallback',
            clientRequestId: plan.clientRequestId,
            deduped: false,
            error: projResults?.[0]?.error || 't3_project_list failed',
            link: null,
            ok: false,
            reason: 'mcp-unreachable',
            spawned: false,
            threadId: null,
            title: plan.title,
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
        action: 'fallback',
        clientRequestId: plan.clientRequestId,
        deduped: false,
        error: error instanceof Error ? error.message : String(error),
        link: null,
        ok: false,
        reason: 'mcp-unreachable',
        spawned: false,
        threadId: null,
        title: plan.title,
      };
    }
  }

  if (!projectId) {
    return {
      action: 'fallback',
      clientRequestId: plan.clientRequestId,
      deduped: false,
      error: `Project is not registered in local T3 Code server: ${resolve(cwd)}`,
      link: null,
      ok: false,
      reason: 'project-not-registered',
      spawned: false,
      threadId: null,
      title: plan.title,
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
          action: 'fallback',
          clientRequestId: plan.clientRequestId,
          deduped: false,
          error: listResults?.[0]?.error || 't3_thread_list failed',
          link: null,
          ok: false,
          reason: 'mcp-unreachable',
          spawned: false,
          threadId: null,
          title: plan.title,
        };
      }
      const listPayload = extractMcpToolPayload(listResults[0]?.result);
      activeThreads = Array.isArray(listPayload?.threads)
        ? listPayload.threads
        : Array.isArray(listPayload)
          ? listPayload
          : [];
    }

    const existing = findMatchingActiveEphemeralThread(activeThreads, plan);
    if (existing) {
      return {
        action: 'deduped',
        clientRequestId: plan.clientRequestId,
        deduped: true,
        error: null,
        existingThreadId: existing.threadId ?? null,
        link: existing.link ?? null,
        ok: true,
        reason: 'already-active',
        spawned: false,
        threadId: existing.threadId ?? null,
        title: existing.title ?? plan.title,
      };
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
      return {
        action: 'fallback',
        clientRequestId: plan.clientRequestId,
        deduped: false,
        error: launchResults?.[0]?.error || 't3_thread_launch failed',
        link: null,
        ok: false,
        reason: 'launch-failed',
        spawned: false,
        threadId: null,
        title: plan.title,
      };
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
        clientRequestId: plan.clientRequestId,
        ...(filled(spec?.culprit) ? { culprit: spec.culprit.trim() } : {}),
        fingerprint: plan.fingerprint,
        kind: 'ephemeral-worker',
        ...(link ? { link } : {}),
        spawned: true,
        ...(plan.step ? { step: plan.step } : {}),
        ...(threadId ? { threadId } : {}),
        ...(filled(spec?.tip) ? { tip: spec.tip.trim() } : {}),
        title: plan.title,
        wake: false,
        workerKind: plan.kind,
      });
    }

    return {
      action: 'spawned',
      clientRequestId: plan.clientRequestId,
      deduped: false,
      error: null,
      link,
      ok: true,
      reason: null,
      spawned: true,
      threadId,
      title: plan.title,
    };
  } catch (error) {
    return {
      action: 'fallback',
      clientRequestId: plan.clientRequestId,
      deduped: false,
      error: error instanceof Error ? error.message : String(error),
      link: null,
      ok: false,
      reason: 'mcp-unreachable',
      spawned: false,
      threadId: null,
      title: plan.title,
    };
  }
}

export async function dispatchCiRunEphemeralWorkers({
  callLocalMcp = callLocalT3McpTools,
  common = null,
  cwd = process.cwd(),
  emittedEvents = [],
  env = process.env,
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
    if (
      !event ||
      event.dry ||
      event.offNext ||
      event.known ||
      event.leftToMain
    ) {
      continue;
    }
    if (event.kind === 'flake' && filled(event.step)) {
      byStep.set(event.step, {
        event,
        kind: 'flake',
        shouldSpawn: rawWake,
      });
    } else if (event.kind === 'red' && filled(event.step)) {
      const prev = byStep.get(event.step);
      if (prev?.kind === 'flake') continue;
      byStep.set(event.step, {
        event: prev ? { ...prev.event, ...event } : event,
        kind: 'red',
        shouldSpawn: Boolean(prev?.shouldSpawn || rawWake),
      });
    } else if (event.kind === 'release' && rawWake) {
      releases.push(event);
    }
  }

  const redTargets = [...byStep.values()]
    .filter((entry) => entry.kind === 'red' && entry.shouldSpawn)
    .toSorted((a, b) => {
      const aBig =
        (Array.isArray(a.event.failures) ? a.event.failures.length : 0) >= 3 &&
        Boolean(a.event.culprit);
      const bBig =
        (Array.isArray(b.event.failures) ? b.event.failures.length : 0) >= 3 &&
        Boolean(b.event.culprit);
      if (aBig !== bBig) return aBig ? -1 : 1;
      return String(a.event.step).localeCompare(String(b.event.step));
    })
    .slice(0, Math.max(0, maxRedPerRun));

  const flakeTargets = [...byStep.values()].filter(
    (entry) => entry.kind === 'flake' && entry.shouldSpawn
  );

  const specs = [
    ...redTargets.map(({ event }) => ({
      author: event.author,
      culprit: event.culprit,
      failures: event.failures,
      kind: 'red',
      log: event.log,
      privateTip: event.privateTip,
      range: event.range,
      results: event.results,
      session: event.session,
      step: event.step,
      subject: event.subject,
      tip: event.tip,
    })),
    ...flakeTargets.map(({ event }) => ({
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

  const results = [];
  for (const spec of specs) {
    const res = await spawnEphemeralOpsWorker(spec, {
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
    });
    results.push({ res, spec });
    if (res.spawned) {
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
  }
  return results;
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
