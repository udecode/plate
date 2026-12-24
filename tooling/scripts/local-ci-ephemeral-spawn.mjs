// Ephemeral ops worker lookup, follow-up attachment, and T3 thread spawning.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildEphemeralOpsWorkerPlan,
  buildRedEpisodeFollowUpMessage,
  collectDeliveredStepsForThread,
  evaluateRedWorkerRetryState,
  findMatchingActiveEphemeralThread,
  groupRedEpisodes,
  hasDeadUnsettledRedThread,
  isEphemeralWorkerInCooldown,
  isLiveEphemeralThread,
  isOrangeEscalatedThread,
  isRedStepStale,
} from './local-ci-ephemeral-plan.mjs';
import { withDirLock } from './local-ci-locks.mjs';
import { filled } from './local-ci-settle-core.mjs';
import {
  appendLocalCiEvent,
  localCiFiles,
  readLocalCiEvents,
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
import { readActiveAntigravityInstanceId } from './local-ci-t3-threads.mjs';

const T3_THREAD_SEND_TIMEOUT_MS = 15_000;

export const recordEphemeralWorkerEvent = (common, payload) => {
  if (!common) return;
  const { home } = localCiFiles(common);
  withDirLock(join(home, 'events.lock'), () => {
    appendLocalCiEvent(common, payload);
  });
};

export const workerResult = (plan, fields) => ({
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

export const resolveProjectAndThreads = async ({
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
