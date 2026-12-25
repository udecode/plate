// Ephemeral ops worker T3 thread spawning.
import { homedir } from 'node:os';

import {
  buildEphemeralOpsWorkerPlan,
  evaluateRedWorkerRetryState,
  findMatchingActiveEphemeralThread,
  groupRedEpisodes,
  hasDeadUnsettledRedThread,
  isEphemeralWorkerInCooldown,
  isRedStepStale,
} from './local-ci-ephemeral-plan.mjs';
import {
  attachOrDedupeActiveThread,
  recordEphemeralWorkerEvent,
  resolveProjectAndThreads,
  workerResult,
} from './local-ci-ephemeral-spawn-lookup.mjs';
import { filled } from './local-ci-settle-core.mjs';
import { readLocalCiEvents } from './local-ci-store.mjs';
import {
  callLocalT3McpTools,
  extractMcpToolPayload,
  isMcpCallResultOk,
} from './local-ci-t3-rpc.mjs';
import { readActiveAntigravityInstanceId } from './local-ci-t3-threads.mjs';

export { recordEphemeralWorkerEvent, resolveProjectAndThreads, workerResult };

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
      return await attachOrDedupeActiveThread({
        activeThreads,
        callLocalMcp,
        common,
        cwd,
        env,
        existing,
        existingEvents,
        homeDir,
        mcpOpts,
        now,
        plan,
        t3Home,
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
