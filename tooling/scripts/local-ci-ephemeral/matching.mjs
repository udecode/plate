// Thread dedupe matching, liveness checks, and delivered-step tracking.
import { filled } from '../local-ci-settle-core.mjs';
import {
  EPHEMERAL_ACTIVE_STATUSES,
  EPHEMERAL_TERMINAL_STATUSES,
  isNonRoutineStep,
  STATUS_EMOJI_PREFIX_RE,
} from './shared.mjs';

export {
  evaluateRedWorkerRetryState,
  isEphemeralWorkerInCooldown,
  sortRedRecoveryEntries,
} from './matching-retry.mjs';

const stripStatusEmojiPrefix = (title) =>
  String(title ?? '')
    .trimStart()
    .replace(STATUS_EMOJI_PREFIX_RE, '')
    .trim();

const matchesPrefixToken = (cleanedTitle, prefix) => {
  const lowerTitle = cleanedTitle.toLowerCase();
  const lowerPrefix = prefix.toLowerCase();
  if (lowerTitle === lowerPrefix) return true;
  if (!lowerTitle.startsWith(lowerPrefix)) return false;
  const nextChar = lowerTitle[lowerPrefix.length];
  return nextChar === ' ' || nextChar === '(' || nextChar === ':';
};

const extractTitleParenTag = (cleanedTitle) => {
  const match = /\(([^()]+)\)\s*$/u.exec(cleanedTitle);
  return match ? match[1].trim().toLowerCase() : '';
};

const extractTitleStepName = (cleanedTitle) => {
  const match = /^ci fix:\s+([^\s(+]+)/iu.exec(cleanedTitle);
  return match ? match[1].trim() : '';
};

export const isOrangeEscalatedThread = (thread) =>
  String(thread?.title ?? '')
    .trimStart()
    .startsWith('🟠');

const hasLiveSelfExecution = (thread) => {
  if (!thread || typeof thread !== 'object') return false;
  const status = String(thread.status ?? '')
    .trim()
    .toLowerCase();
  if (
    EPHEMERAL_ACTIVE_STATUSES.has(status) ||
    filled(thread.activeRunId) ||
    thread.blockedOnThreadWait === true ||
    thread.hasPendingChildRuns === true ||
    (Array.isArray(thread.pendingChildRuns) &&
      thread.pendingChildRuns.length > 0) ||
    (Array.isArray(thread.pendingBackgroundTasks) &&
      thread.pendingBackgroundTasks.length > 0)
  ) {
    return true;
  }
  return status === '';
};

export const isLiveEphemeralThread = (thread, threads = []) => {
  if (!thread || typeof thread !== 'object') return false;
  if (thread.archived || thread.settled || thread.parentThreadId) return false;
  if (hasLiveSelfExecution(thread)) return true;
  const status = String(thread.status ?? '')
    .trim()
    .toLowerCase();
  if (
    EPHEMERAL_TERMINAL_STATUSES.has(status) &&
    Array.isArray(threads) &&
    filled(thread.threadId)
  ) {
    return threads.some(
      (child) =>
        child?.parentThreadId === thread.threadId && hasLiveSelfExecution(child)
    );
  }
  return false;
};

export const countLiveRedFixerThreads = (threads = []) => {
  const list = Array.isArray(threads) ? threads : [];
  let count = 0;
  for (const thread of list) {
    if (!isLiveEphemeralThread(thread, list)) continue;
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (matchesPrefixToken(cleaned, 'CI fix:')) count += 1;
  }
  return count;
};

export const countLiveFlakeFixerThreads = (threads = []) => {
  const list = Array.isArray(threads) ? threads : [];
  let count = 0;
  for (const thread of list) {
    if (!isLiveEphemeralThread(thread, list)) continue;
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (matchesPrefixToken(cleaned, 'CI flake:')) count += 1;
  }
  return count;
};

export const countLiveHardenFixerThreads = (threads = []) => {
  const list = Array.isArray(threads) ? threads : [];
  let count = 0;
  for (const thread of list) {
    if (!isLiveEphemeralThread(thread, list)) continue;
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (matchesPrefixToken(cleaned, 'CI harden:')) count += 1;
  }
  return count;
};

const threadMatchesRedPlan = (cleaned, plan) => {
  if (!cleaned) return false;
  if (cleaned.toLowerCase() === plan.title.toLowerCase()) return true;
  if (!matchesPrefixToken(cleaned, 'CI fix:')) return false;
  const threadStep = extractTitleStepName(cleaned);
  if (plan.episodeKind === 'step-tip') {
    return Boolean(
      plan.step && matchesPrefixToken(cleaned, `CI fix: ${plan.step}`)
    );
  }
  if (threadStep && isNonRoutineStep(threadStep)) return false;
  const threadTag = extractTitleParenTag(cleaned);
  const planTag = String(plan.episodeId ?? '').toLowerCase();
  if (!threadTag || !planTag) return false;
  return (
    threadTag === planTag ||
    (plan.episodeKind === 'culprit' && threadTag.startsWith(`${planTag}+`)) ||
    (plan.episodeKind === 'tip' && planTag.startsWith(`${threadTag}+`))
  );
};

export const findMatchingActiveEphemeralThread = (threads, plan) => {
  const list = Array.isArray(threads) ? threads : [];
  for (const thread of list) {
    if (!thread || typeof thread !== 'object') continue;
    if (thread.archived || thread.settled || thread.parentThreadId) continue;
    if (
      !isLiveEphemeralThread(thread, list) &&
      !isOrangeEscalatedThread(thread)
    ) {
      continue;
    }
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (!cleaned) continue;
    if (plan.kind === 'red') {
      if (threadMatchesRedPlan(cleaned, plan)) return thread;
    } else if (cleaned.toLowerCase() === plan.title.toLowerCase()) {
      return thread;
    } else if (plan.kind === 'flake' && plan.step) {
      if (matchesPrefixToken(cleaned, `CI flake: ${plan.step}`)) return thread;
    } else if (plan.kind === 'harden' && plan.step) {
      if (matchesPrefixToken(cleaned, `CI harden: ${plan.step}`)) return thread;
    } else if (plan.kind === 'beta-release') {
      if (
        matchesPrefixToken(cleaned, 'Release (main)') ||
        matchesPrefixToken(cleaned, 'Beta release (next)')
      ) {
        return thread;
      }
    } else if (
      plan.kind === 'friction' &&
      plan.id &&
      cleaned.toLowerCase().includes(`(${plan.id.toLowerCase()})`)
    ) {
      return thread;
    }
  }
  return null;
};

export const hasDeadUnsettledRedThread = (threads, plan) => {
  if (!plan || plan.kind !== 'red') return false;
  const list = Array.isArray(threads) ? threads : [];
  for (const thread of list) {
    if (!thread || typeof thread !== 'object') continue;
    if (thread.archived || thread.settled || thread.parentThreadId) continue;
    if (
      isLiveEphemeralThread(thread, list) ||
      isOrangeEscalatedThread(thread)
    ) {
      continue;
    }
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (threadMatchesRedPlan(cleaned, plan)) return true;
  }
  return false;
};

export const collectDeliveredStepsForThread = (events, thread, plan) => {
  const delivered = new Set();
  const threadStep = extractTitleStepName(
    stripStatusEmojiPrefix(thread?.title)
  );
  if (threadStep) delivered.add(threadStep);
  const threadId = filled(thread?.threadId) ? thread.threadId.trim() : null;
  const list = Array.isArray(events) ? events : [];
  const planSteps = new Set(
    Array.isArray(plan?.stepNames)
      ? plan.stepNames
      : filled(plan?.step)
        ? [plan.step.trim()]
        : []
  );
  const uncleared = new Set(planSteps);

  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (!event || event.dry || event.offNext) continue;
    if (event.kind === 'passed' && filled(event.step)) {
      uncleared.delete(event.step.trim());
      if (uncleared.size === 0 && !threadId) break;
      continue;
    }
    if (event.kind === 'green') {
      for (const step of [...uncleared]) {
        if (!isNonRoutineStep(step)) uncleared.delete(step);
      }
      if (uncleared.size === 0 && !threadId) break;
      continue;
    }
    if (event.kind !== 'ephemeral-worker' || event.workerKind !== 'red') {
      continue;
    }
    const matchesThread =
      (threadId && event.threadId === threadId) ||
      (!threadId && event.fingerprint === plan?.fingerprint);
    if (!matchesThread) continue;
    if (filled(event.step)) delivered.add(event.step.trim());
    if (Array.isArray(event.steps)) {
      for (const step of event.steps) {
        if (filled(step)) delivered.add(step.trim());
      }
    }
  }
  return delivered;
};
