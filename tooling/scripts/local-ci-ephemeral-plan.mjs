// Ephemeral ops worker plan construction, thread dedupe matching, and cooldown checks.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import { filled } from './local-ci-settle-core.mjs';

export const FLAKE_WORKER_COOLDOWN_MS = 6 * 3_600_000;
export const FRICTION_WORKER_COOLDOWN_MS = 6 * 3_600_000;
export const MAX_EPHEMERAL_RED_WORKERS_PER_RUN = 3;

const EPHEMERAL_TERMINAL_FAILED_STATUSES = new Set([
  'cancelled',
  'failed',
  'rolled_back',
]);
const STATUS_EMOJI_PREFIX_RE = /^(?:(?:⚪|🔴|🟠|🔥|⏳|📌)\uFE0F?\s*)+/u;
const EPHEMERAL_SELF_SETTLE_FOOTER = (title) =>
  `When finished (after landing any fix via \`node .agents/pstack/land.mjs --check 'pnpm check --affected'\` or verifying no code edit is needed), call \`t3_thread_organize({ action: 'settle' })\` on yourself so this ephemeral worker closes cleanly. Send no team messages. Only if a genuine irreversible owner decision is required, rename yourself to \`🟠 ${title}\` via \`t3_thread_update\` and leave yourself unsettled.`;

const sanitizeToken = (value, maxLen = 40) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, maxLen) || 'item';

const sanitizeBranchPart = (value, maxLen = 28) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, maxLen) || 'ops';

const shortHash = (input, len = 6) =>
  createHash('sha256').update(String(input)).digest('hex').slice(0, len);

const formatFailureLines = (failures) => {
  const list = (Array.isArray(failures) ? failures : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean);
  if (list.length === 0) return 'none captured';
  const shown = list.slice(0, 25);
  const suffix =
    list.length > shown.length
      ? `\n- ... (+${list.length - shown.length} more)`
      : '';
  return `${shown.map((line) => `- ${line}`).join('\n')}${suffix}`;
};

export const buildEphemeralOpsWorkerPlan = (
  spec,
  { cwd = process.cwd(), now = Date.now() } = {}
) => {
  const kind = String(spec?.kind ?? '').trim();
  const mainRoot = resolve(cwd);

  if (kind === 'red') {
    const step = String(spec?.step ?? '').trim();
    if (!step) throw new Error('red ephemeral worker requires step');
    const culprit = filled(spec?.culprit) ? spec.culprit.trim() : null;
    const tip = filled(spec?.tip) ? spec.tip.trim() : null;
    const shortCulprit = culprit ? culprit.slice(0, 10) : '';
    const shortTip = tip ? tip.slice(0, 10) : '';
    const identity = shortCulprit || shortTip || 'unknown';
    const fingerprint = `red:${step}:${identity}`;
    const title = `CI fix: ${step}${shortCulprit ? ` (${shortCulprit})` : shortTip ? ` (${shortTip})` : ''}`;
    const branch = `ci/fix-${sanitizeBranchPart(step)}-${shortHash(fingerprint, 6)}`;
    const clientRequestId = `ephemeral-ops:red:${sanitizeToken(step)}:${identity}`;
    const failures = Array.isArray(spec?.failures) ? spec.failures : [];
    const prompt = [
      `Local CI step \`${step}\` failed on \`origin/next\`. Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\` and \`.agents/skills/operator/references/briefs.md\`.`,
      '',
      '### Failure Context',
      `- Step: \`${step}\``,
      `- Culprit: ${culprit ? `\`${culprit}\`` : 'unbisected'}${spec?.subject ? ` (${spec.subject})` : ''}`,
      `- Range: ${spec?.range ? `\`${spec.range}\`` : tip ? `\`${tip}\`` : 'unknown'}`,
      `- Tip: ${tip ? `\`${tip}\`` : 'unknown'}${spec?.privateTip ? ` (private: \`${spec.privateTip}\`)` : ''}`,
      ...(spec?.author ? [`- Author: ${spec.author}`] : []),
      ...(spec?.session ? [`- Originating session: \`${spec.session}\``] : []),
      ...(spec?.log ? [`- Log: \`${spec.log}\``] : []),
      ...(spec?.results ? [`- Playwright results: \`${spec.results}\``] : []),
      `- Failures (${failures.length}):`,
      formatFailureLines(failures),
      '',
      '### Instructions',
      `1. Check \`${mainRoot}/.git/plate-local-ci/events.jsonl\` first: if \`${step}\` already passed on a newer tip, stop and settle immediately.`,
      `2. Inspect the log and run \`pnpm check ${step}\` (if already green on \`origin/next\`, stop and settle).`,
      '3. Follow the 3-step green-convergence loop (never cut sync tests, park, retry, or raise limits):',
      '   - Big red (>=3 failures with bisected culprit): try clean code-only `git revert <culprit>` (+ `Lands-With:`, skipping `docs/plans/` and `.decisions.tsv`). If `typecheck` and the failing step pass, land via `land.mjs`.',
      '   - Small red (1-2 failures), unknown culprit, or tangled revert: diagnose root cause via `.agents/playbooks/bug-fix.md`, add/verify regression coverage, and land via `land.mjs`.',
      '   - For `deploy-beta` / `deploy-<template>`: inspect the deploy log (and `$passwords` before alerting on auth/secrets), fix, land, and redeploy if needed.',
      `4. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
    ].join('\n');
    return {
      branch,
      clientRequestId,
      cooldownMs: 0,
      fingerprint,
      kind,
      prompt,
      step,
      title,
    };
  }

  if (kind === 'flake') {
    const step = String(spec?.step ?? '').trim();
    if (!step) throw new Error('flake ephemeral worker requires step');
    const failures = (Array.isArray(spec?.failures) ? spec.failures : [])
      .map((item) => String(item ?? '').trim())
      .filter(Boolean)
      .toSorted();
    const sigHash = shortHash(`${step}\n${failures.join('\n')}`, 8);
    const windowBucket = Math.floor(now / FLAKE_WORKER_COOLDOWN_MS);
    const fingerprint = `flake:${step}:${sigHash}`;
    const title = `CI flake: ${step}`;
    const branch = `ci/flake-${sanitizeBranchPart(step)}-${shortHash(`${fingerprint}:${windowBucket}`, 6)}`;
    const clientRequestId = `ephemeral-ops:flake:${sanitizeToken(step)}:${sigHash}:${windowBucket}`;
    const prompt = [
      `Local CI step \`${step}\` flaked on \`origin/next\` (failed in the main run, passed in isolated rerun). Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\`.`,
      '',
      '### Flake Context',
      `- Step: \`${step}\``,
      `- Tip: ${spec?.tip ? `\`${spec.tip}\`` : 'unknown'}`,
      ...(spec?.load !== undefined
        ? [`- Host load: ${spec.load}${spec?.loaded ? ' (loaded)' : ''}`]
        : []),
      ...(spec?.log ? [`- Log: \`${spec.log}\``] : []),
      ...(spec?.results ? [`- Playwright results: \`${spec.results}\``] : []),
      `- Failure signature (${failures.length}):`,
      formatFailureLines(failures),
      '',
      '### Instructions',
      '1. Inspect the log and failure signature; locate the root timing, load, shared-state, or ordering nondeterminism.',
      '2. Fix the root cause cleanly (never skip tests, weaken assertions, add blind sleeps/retries, or inflate timeouts).',
      "3. Prove stability with 5 consecutive warm retry-free runs of the affected test/step, then land via `node .agents/pstack/land.mjs --check 'pnpm check --affected'`.",
      `4. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
    ].join('\n');
    return {
      branch,
      clientRequestId,
      cooldownMs: FLAKE_WORKER_COOLDOWN_MS,
      fingerprint,
      kind,
      prompt,
      step,
      title,
    };
  }

  if (kind === 'beta-release') {
    const green = filled(spec?.green)
      ? spec.green.trim()
      : filled(spec?.tip)
        ? spec.tip.trim()
        : null;
    const mode = spec?.mode === 'auto' ? 'auto' : 'manual';
    const keyPart = green
      ? green.slice(0, 10)
      : new Date(now).toISOString().slice(0, 13);
    const fingerprint = `beta-release:${keyPart}`;
    const title = 'Beta release (next)';
    const branch = `ci/beta-release-${shortHash(fingerprint, 6)}`;
    const clientRequestId = `ephemeral-ops:beta-release:${sanitizeToken(keyPart)}`;
    const prompt = [
      `Publish the next beta release from \`origin/next\`. Work from \`${mainRoot}\` (or this worktree); read \`AGENTS.md\` and \`.agents/skills/release-lanes/SKILL.md\`.`,
      '',
      '### Release Context',
      `- Mode: \`${mode}\``,
      `- Green tip: ${green ? `\`${green}\`` : 'resolve via `beta-release.mjs due`'}`,
      ...(spec?.reason ? [`- Trigger: ${spec.reason}`] : []),
      ...(spec?.why ? [`- Details: ${spec.why}`] : []),
      '',
      '### Instructions',
      '1. Run `node tooling/scripts/beta-release.mjs due` to inspect green tip, unreleased changesets, open `[Release] Version packages` PR, and any stuck tag state.',
      `2. Run \`node tooling/scripts/beta-release.mjs trigger --${mode}\` (or reconcile/merge the green-pinned \`[Release] Version packages\` PR per \`.agents/skills/release-lanes/SKILL.md\`).`,
      '3. Verify the published npm `beta` dist-tag, git tags, and GitHub pre-release state match cleanly.',
      `4. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
    ].join('\n');
    return {
      branch,
      clientRequestId,
      cooldownMs: 0,
      fingerprint,
      kind,
      prompt,
      step: null,
      title,
    };
  }

  if (kind === 'friction') {
    const category = String(spec?.category ?? 'tooling').trim() || 'tooling';
    const id = filled(spec?.id) ? spec.id.trim() : null;
    const sig = filled(spec?.sig) ? spec.sig.trim() : null;
    const detail = filled(spec?.detail) ? spec.detail.trim() : '';
    const lines = (Array.isArray(spec?.lines) ? spec.lines : [])
      .map((line) => String(line ?? '').trim())
      .filter(Boolean);
    const waiters = (Array.isArray(spec?.waiters) ? spec.waiters : [])
      .map((item) => String(item ?? '').trim())
      .filter(Boolean);
    const fingerprintSeed =
      sig || id || `${category}:${detail || lines.join('\n')}`;
    const sigHash = shortHash(fingerprintSeed, 10);
    const token = id || sigHash;
    const fingerprint = `friction:${token}`;
    const windowBucket = Math.floor(now / FRICTION_WORKER_COOLDOWN_MS);
    const title = `Friction fix: ${category}${id ? ` (${id})` : ''}`;
    const branch = `ci/friction-${sanitizeBranchPart(category)}-${shortHash(`${fingerprint}:${windowBucket}`, 6)}`;
    const clientRequestId = `ephemeral-ops:friction:${sanitizeToken(token)}`;
    const isZbotReport = lines.length > 0 && !sig;
    const prompt = [
      `Resolve reported agent/tooling friction. Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\` and \`.agents/skills/operator/SKILL.md\`.`,
      '',
      '### Friction Context',
      `- Category: \`${category}\``,
      ...(id ? [`- Item ID: \`${id}\``] : []),
      ...(sig ? [`- Signature: \`${sig}\``] : []),
      ...(spec?.from ? [`- Source: ${spec.from}`] : []),
      ...(detail ? [`- Detail: ${detail}`] : []),
      ...(lines.length > 0
        ? [`- Reported lines (${lines.length}):`, formatFailureLines(lines)]
        : []),
      ...(waiters.length > 0
        ? [`- Blocking waiter threads: ${waiters.join(', ')}`]
        : []),
      '',
      '### Instructions',
      ...(isZbotReport
        ? [
            `1. Inspect \`node ${mainRoot}/tooling/scripts/local-ci.mjs friction list\` and classify each unjudged line of \`${id ?? 'this report'}\` via \`friction judged\`.`,
            '2. Fix any opened item cleanly with a test, land via `land.mjs`, and close with `friction done --item <line-id> --commit <sha>` (or `--issue` / `--reason` if external).',
          ]
        : [
            `1. If this is an external T3 bug outside \`plate\`/\`ustack\`, do not edit repo code; close via \`node ${mainRoot}/tooling/scripts/local-ci.mjs friction done --item ${id ?? '<id>'} --reason "external-t3: <summary>"\`.`,
            `2. Otherwise fix the root cause with a test, land via \`node .agents/pstack/land.mjs --check 'pnpm check --affected'\`, and close via \`node ${mainRoot}/tooling/scripts/local-ci.mjs friction done --item ${id ?? '<id>'} --commit <sha>\`.`,
          ]),
      ...(waiters.length > 0
        ? [
            `3. Notify blocking waiter thread(s) (${waiters.join(', ')}) via \`t3_thread_send\` once closed.`,
          ]
        : []),
      `${waiters.length > 0 ? 4 : 3}. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
    ].join('\n');
    return {
      branch,
      clientRequestId,
      cooldownMs: FRICTION_WORKER_COOLDOWN_MS,
      fingerprint,
      id,
      kind,
      prompt,
      step: null,
      title,
    };
  }

  throw new Error(`Unsupported ephemeral ops worker kind: "${kind}"`);
};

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

export const findMatchingActiveEphemeralThread = (threads, plan) => {
  const list = Array.isArray(threads) ? threads : [];
  for (const thread of list) {
    if (!thread || typeof thread !== 'object') continue;
    if (thread.archived || thread.settled || thread.parentThreadId) continue;
    const status = String(thread.status ?? '')
      .trim()
      .toLowerCase();
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (!cleaned) continue;
    if (cleaned.toLowerCase() === plan.title.toLowerCase()) {
      return thread;
    }
    if (EPHEMERAL_TERMINAL_FAILED_STATUSES.has(status)) continue;
    if (plan.kind === 'red' && plan.step) {
      if (matchesPrefixToken(cleaned, `CI fix: ${plan.step}`)) return thread;
    } else if (plan.kind === 'flake' && plan.step) {
      if (matchesPrefixToken(cleaned, `CI flake: ${plan.step}`)) return thread;
    } else if (plan.kind === 'beta-release') {
      if (matchesPrefixToken(cleaned, 'Beta release (next)')) return thread;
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

export const isEphemeralWorkerInCooldown = (events, plan, now) => {
  if (!plan.cooldownMs || plan.cooldownMs <= 0) return false;
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (
      event?.kind !== 'ephemeral-worker' ||
      event.workerKind !== plan.kind ||
      event.spawned !== true
    ) {
      continue;
    }
    const atMs = Date.parse(event.at ?? '');
    if (!Number.isFinite(atMs)) continue;
    if (now - atMs >= plan.cooldownMs) continue;
    if (event.fingerprint === plan.fingerprint) return true;
    if (plan.kind === 'flake' && plan.step && event.step === plan.step) {
      return true;
    }
  }
  return false;
};
