// Direct green settle sweep and thread classification for verified ⚪ threads.
import { homedir } from 'node:os';

import {
  evaluateSettleCheck,
  RUNNING_STATUSES,
} from './local-ci-settle-core.mjs';
import { callLocalT3McpTools, isMcpCallResultOk } from './local-ci-t3-rpc.mjs';
import {
  listLocalT3ProjectThreads,
  readLocalT3LastMessage,
} from './local-ci-t3-threads.mjs';

const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/gu;
const URL_RE = /https?:\/\/\S+/gu;
const LEADING_WHITE_RE = /^(?:⚪\uFE0F?\s*)+/u;
const DETERMINISTIC_OWNER_CALL_PATTERNS = [
  /^#{1,4}\s*Your decisions\b/imu,
  /^\*\*Your decisions\b/imu,
  /^#{1,4}\s*Needs you\b/imu,
  /^\*\*Needs you\b/imu,
  /\bReply\s+["'`]?go["'`]?\s+to\s+accept\b/iu,
  /\breply\s+`?go\s*\/\s*alt\s*\/\s*drop`?/iu,
  /\bwaiting\s+(?:for|on)\s+(?:the\s+)?(?:owner|zbeyens)\b/iu,
  /\bneeds\s+owner\s+(?:approval|decision|sign[- ]?off)\b/iu,
];
const AMBIGUOUS_REPLY_PATTERNS = [
  /\b(?:should\s+i|which\s+(?:option|approach|path|one)|please\s+confirm|want\s+me\s+to|do\s+you\s+want|need(?:s)?\s+your\s+(?:input|approval|decision|ok|sign[- ]?off)|blocked\s+on\s+(?:you|owner|approval|credentials|login))\b/iu,
];

const hasOpenPullRequest = (thread) =>
  Boolean(
    (typeof thread?.openPullRequestCount === 'number' &&
      thread.openPullRequestCount > 0) ||
    (thread?.linkedPullRequest &&
      String(thread.linkedPullRequest.state ?? 'open').toLowerCase() ===
        'open') ||
    (Array.isArray(thread?.pullRequests) &&
      thread.pullRequests.some(
        (pr) => String(pr?.state ?? 'open').toLowerCase() === 'open'
      ))
  );

const isAmbiguousReplyText = (cleanedText) => {
  if (AMBIGUOUS_REPLY_PATTERNS.some((re) => re.test(cleanedText))) return true;
  const nonEmptyLines = cleanedText
    .split('\n')
    .map((line) => line.replace(URL_RE, '').trim())
    .filter(Boolean);
  const lastLine = nonEmptyLines.at(-1) ?? '';
  return /\?\s*$/u.test(lastLine);
};

const classifyGreenWhiteThread = (thread, readLastMessage) => {
  if (
    thread.waitingForInput === true ||
    (typeof thread.pendingRequestCount === 'number' &&
      thread.pendingRequestCount > 0)
  ) {
    return { kind: 'owner-call', reason: 'pending-request' };
  }
  if (hasOpenPullRequest(thread)) {
    return { kind: 'ambiguous', reason: 'open-pr' };
  }
  const status = String(thread.status ?? '')
    .trim()
    .toLowerCase();
  if (status && status !== 'completed' && status !== 'idle') {
    return { kind: 'ambiguous', reason: `status:${status}` };
  }
  let lastMsg = null;
  try {
    lastMsg =
      typeof readLastMessage === 'function'
        ? readLastMessage(thread.threadId)
        : null;
  } catch {
    return { kind: 'ambiguous', reason: 'last-message-unavailable' };
  }
  if (!lastMsg || typeof lastMsg.text !== 'string' || !lastMsg.text.trim()) {
    return { kind: 'ambiguous', reason: 'last-message-unavailable' };
  }
  if (lastMsg.role !== 'assistant') {
    return { kind: 'ambiguous', reason: 'last-message-not-assistant' };
  }
  const cleaned = lastMsg.text.replace(FENCED_CODE_BLOCK_RE, '');
  if (
    lastMsg.hasOwnerCall === true ||
    DETERMINISTIC_OWNER_CALL_PATTERNS.some((re) => re.test(cleaned))
  ) {
    return { kind: 'owner-call', reason: 'owner-call-text' };
  }
  if (isAmbiguousReplyText(cleaned)) {
    return { kind: 'ambiguous', reason: 'ambiguous-reply' };
  }
  return { kind: 'settle', reason: 'unambiguous-non-owner-call' };
};

const isGreenSweepCandidate = (thread) => {
  if (!thread || typeof thread !== 'object') return false;
  if (thread.parentThreadId || thread.archived || thread.pinned) return false;
  const tid = typeof thread.threadId === 'string' ? thread.threadId.trim() : '';
  if (!tid || tid.startsWith('workflow:')) return false;
  const trimmedTitle = String(thread.title ?? '').trimStart();
  if (trimmedTitle.startsWith('📌')) return false;
  if (!trimmedTitle.startsWith('⚪') && !trimmedTitle.startsWith('🔴')) {
    return false;
  }
  const status = String(thread.status ?? '')
    .trim()
    .toLowerCase();
  if (RUNNING_STATUSES.has(status)) return false;
  if (thread.blockedOnThreadWait) return false;
  if (
    Array.isArray(thread.pendingBackgroundTasks) &&
    thread.pendingBackgroundTasks.length > 0
  ) {
    return false;
  }
  return true;
};

export async function applyDirectGreenSettleSweep({
  callLocalMcp = callLocalT3McpTools,
  commitFiles,
  commits = [],
  cwd = process.cwd(),
  env = process.env,
  events = [],
  homeDir = homedir(),
  isAncestor = () => false,
  listThreads,
  readLastMessage,
  state = {},
  t3Home = null,
  tip = null,
} = {}) {
  const resolveList =
    listThreads ??
    (() => listLocalT3ProjectThreads(cwd, { env, homeDir, t3Home }));
  const resolveLastMsg =
    readLastMessage ??
    ((threadId) => readLocalT3LastMessage(threadId, { env, homeDir, t3Home }));

  let rawThreads;
  try {
    rawThreads = await resolveList(cwd);
  } catch (error) {
    return {
      ambiguous: [],
      attempted: false,
      demoted: [],
      eligibleCount: 0,
      error: error instanceof Error ? error.message : String(error),
      failed: [],
      needsOperatorWake: true,
      promotedOrange: [],
      settled: [],
      skipped: [],
    };
  }

  const candidates = (Array.isArray(rawThreads) ? rawThreads : []).filter(
    isGreenSweepCandidate
  );
  if (candidates.length === 0) {
    return {
      ambiguous: [],
      attempted: true,
      demoted: [],
      eligibleCount: 0,
      error: null,
      failed: [],
      needsOperatorWake: false,
      promotedOrange: [],
      settled: [],
      skipped: [],
    };
  }

  const effectiveTip = tip ?? state?.tip ?? null;
  const sweepState = effectiveTip
    ? { ...state, green: effectiveTip, tip: effectiveTip }
    : state;
  const sweepEvents = effectiveTip
    ? [
        ...(Array.isArray(events) ? events : []),
        { kind: 'green', tip: effectiveTip },
      ]
    : Array.isArray(events)
      ? events
      : [];

  const evaluation = evaluateSettleCheck({
    commitFiles,
    commits,
    events: sweepEvents,
    isAncestor,
    state: sweepState,
    threads: candidates,
  });

  const threadById = new Map(
    candidates.map((thread) => [String(thread.threadId).trim(), thread])
  );
  const ambiguous = [];
  const plannedOps = [];
  const calls = [];

  for (const entry of evaluation.eligible) {
    const thread = threadById.get(entry.threadId);
    if (!thread) continue;
    const trimmedTitle = String(thread.title ?? '').trimStart();
    if (!trimmedTitle.startsWith('⚪')) {
      ambiguous.push({
        reason: 'red-thread',
        threadId: entry.threadId,
        title: entry.title,
      });
      continue;
    }
    const classification = classifyGreenWhiteThread(thread, resolveLastMsg);
    if (classification.kind === 'ambiguous') {
      ambiguous.push({
        reason: classification.reason,
        threadId: entry.threadId,
        title: entry.title,
      });
      continue;
    }
    const cleanTitle =
      trimmedTitle.replace(LEADING_WHITE_RE, '').trim() || entry.threadId;
    if (classification.kind === 'owner-call') {
      const targetTitle = `🟠 ${cleanTitle}`;
      const callIndexes = [];
      if (thread.title !== targetTitle) {
        callIndexes.push({
          index: calls.length,
          tool: 't3_thread_update',
        });
        calls.push([
          't3_thread_update',
          { action: 'rename', threadId: entry.threadId, title: targetTitle },
        ]);
      }
      if (thread.settled) {
        callIndexes.push({
          index: calls.length,
          tool: 't3_thread_organize',
        });
        calls.push([
          't3_thread_organize',
          { action: 'unsettle', threadId: entry.threadId },
        ]);
      }
      plannedOps.push({
        callIndexes,
        kind: 'owner-call',
        reason: classification.reason,
        targetTitle,
        threadId: entry.threadId,
      });
      continue;
    }

    const callIndexes = [];
    if (thread.title !== cleanTitle) {
      callIndexes.push({
        index: calls.length,
        tool: 't3_thread_update',
      });
      calls.push([
        't3_thread_update',
        { action: 'rename', threadId: entry.threadId, title: cleanTitle },
      ]);
    }
    if (!thread.settled) {
      callIndexes.push({
        index: calls.length,
        tool: 't3_thread_organize',
      });
      calls.push([
        't3_thread_organize',
        { action: 'settle', threadId: entry.threadId },
      ]);
    }
    plannedOps.push({
      callIndexes,
      kind: 'settle',
      reason: classification.reason,
      targetTitle: cleanTitle,
      threadId: entry.threadId,
    });
  }

  const settled = [];
  const promotedOrange = [];
  const failed = [];
  let mcpError = null;

  if (calls.length > 0) {
    let results = null;
    try {
      results = await callLocalMcp(calls, {
        cwd,
        env,
        homeDir,
        label: 'local-ci-green-settle',
        t3Home,
      });
    } catch (error) {
      mcpError = error instanceof Error ? error.message : String(error);
    }

    for (const op of plannedOps) {
      const ok =
        !mcpError &&
        op.callIndexes.every(({ index, tool }) =>
          isMcpCallResultOk(results, index, tool)
        );
      if (!ok) {
        failed.push({
          kind: op.kind,
          reason: mcpError ? 'mcp-error' : 'mcp-failed',
          threadId: op.threadId,
          title: op.targetTitle,
        });
      } else if (op.kind === 'owner-call') {
        promotedOrange.push({
          reason: op.reason,
          threadId: op.threadId,
          title: op.targetTitle,
        });
      } else {
        settled.push({
          reason: op.reason,
          threadId: op.threadId,
          title: op.targetTitle,
        });
      }
    }
  } else {
    for (const op of plannedOps) {
      if (op.kind === 'owner-call') {
        promotedOrange.push({
          reason: op.reason,
          threadId: op.threadId,
          title: op.targetTitle,
        });
      } else {
        settled.push({
          reason: op.reason,
          threadId: op.threadId,
          title: op.targetTitle,
        });
      }
    }
  }

  const needsOperatorWake =
    Boolean(mcpError) ||
    failed.length > 0 ||
    ambiguous.length > 0 ||
    evaluation.demoteToPending.length > 0;

  return {
    ambiguous,
    attempted: true,
    demoted: evaluation.demoteToPending,
    eligibleCount: evaluation.eligible.length,
    error: mcpError,
    failed,
    needsOperatorWake,
    promotedOrange,
    settled,
    skipped: evaluation.skip,
  };
}
