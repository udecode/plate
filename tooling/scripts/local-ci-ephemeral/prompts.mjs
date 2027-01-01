// Ephemeral ops worker prompt and plan builders for red, flake, beta-release, and friction workers.
import { resolve } from 'node:path';

import { filled } from '../local-ci-settle-core.mjs';
import { normalizeRedStepEntry, resolveRedEpisodeKey } from './episodes.mjs';
import {
  earliestIso,
  EPHEMERAL_SELF_SETTLE_FOOTER,
  FLAKE_WORKER_COOLDOWN_MS,
  formatFailureLines,
  FRICTION_WORKER_COOLDOWN_MS,
  HARDEN_WORKER_COOLDOWN_MS,
  isCheckCliStep,
  MAX_OPS_REPAIR_ATTEMPTS,
  MAX_RED_WORKER_ATTEMPTS,
  sanitizeBranchPart,
  sanitizeToken,
  shortHash,
  shortSha,
} from './shared.mjs';

const formatEpisodeStepSection = (stepEntry) => {
  const lines = [`#### \`${stepEntry.step}\``];
  if (stepEntry.tip || stepEntry.privateTip) {
    lines.push(
      `- Tip: ${stepEntry.tip ? `\`${stepEntry.tip}\`` : 'unknown'}${stepEntry.privateTip ? ` (private: \`${stepEntry.privateTip}\`)` : ''}`
    );
  }
  if (stepEntry.log) lines.push(`- Log: \`${stepEntry.log}\``);
  if (stepEntry.results) {
    lines.push(`- Playwright results: \`${stepEntry.results}\``);
  }
  lines.push(`- Failures (${stepEntry.failures.length}):`);
  lines.push(formatFailureLines(stepEntry.failures, 15));
  return lines.join('\n');
};

export const buildRedEpisodeFollowUpMessage = (
  plan,
  addedSteps,
  existingSteps = []
) => {
  const stepNames = addedSteps.map((s) => s.step);
  const allStepNames = [
    ...new Set([...existingSteps, ...plan.stepNames, ...stepNames]),
  ].toSorted((a, b) => a.localeCompare(b));
  const checkSteps = allStepNames.filter(isCheckCliStep);
  const unionCmd =
    checkSteps.length > 0
      ? `pnpm check ${checkSteps.join(' ')}`
      : 'pnpm check --affected';

  return [
    `Additional Local CI step(s) failed in this same episode (\`${plan.fingerprint}\`): ${stepNames.map((s) => `\`${s}\``).join(', ')}.`,
    '',
    '### Newly Attached Failing Steps',
    ...addedSteps.map(formatEpisodeStepSection),
    '',
    '### Updated Verification Requirement',
    `- Include all red steps in this episode (${allStepNames.map((s) => `\`${s}\``).join(', ')}) in your diagnosis and verification.`,
    `- **Union-gated revert:** if you revert instead of forward-fixing, you MUST verify \`${unionCmd}\` PLUS \`pnpm check --affected\` (and \`typecheck\`) before landing. Never land a revert that only verifies one step.`,
  ].join('\n');
};

const buildRedWorkerPlan = (spec, mainRoot) => {
  const rawSteps =
    Array.isArray(spec?.steps) && spec.steps.length > 0
      ? spec.steps.map(normalizeRedStepEntry)
      : [normalizeRedStepEntry(spec)];
  const uniqueSteps = [
    ...new Map(rawSteps.map((entry) => [entry.step, entry])).values(),
  ].toSorted((a, b) => a.step.localeCompare(b.step));

  const primaryStep =
    (filled(spec?.step) &&
      uniqueSteps.find((s) => s.step === spec.step.trim())) ||
    uniqueSteps[0];
  const stepNames = uniqueSteps.map((s) => s.step);
  const culprit = filled(spec?.culprit)
    ? spec.culprit.trim()
    : (uniqueSteps.find((s) => filled(s.culprit))?.culprit ?? null);
  const tip = filled(spec?.tip)
    ? spec.tip.trim()
    : (uniqueSteps.find((s) => filled(s.tip))?.tip ?? null);
  const privateTip = filled(spec?.privateTip)
    ? spec.privateTip.trim()
    : (uniqueSteps.find((s) => filled(s.privateTip))?.privateTip ?? null);
  const redSince = earliestIso(
    spec?.redSince,
    ...uniqueSteps.map((s) => earliestIso(s.redSince, s.at))
  );
  const attempt =
    Number.isInteger(spec?.attempt) && spec.attempt > 0 ? spec.attempt : 0;

  const resolvedKey =
    filled(spec?.fingerprint) &&
    filled(spec?.episodeId) &&
    filled(spec?.episodeKind)
      ? {
          episodeId: spec.episodeId.trim(),
          episodeKind: spec.episodeKind.trim(),
          fingerprint: spec.fingerprint.trim(),
        }
      : resolveRedEpisodeKey({
          culprit,
          originPrivateTip: spec?.originPrivateTip ?? privateTip,
          originTip: spec?.originTip ?? tip,
          privateTip,
          step: primaryStep.step,
          tip,
        });

  const { episodeId, episodeKind, fingerprint } = resolvedKey;
  const titleTag =
    episodeKind === 'step-tip'
      ? episodeId.slice(primaryStep.step.length + 1)
      : episodeId;
  const stepSummary =
    stepNames.length > 1
      ? `${primaryStep.step} +${stepNames.length - 1}`
      : primaryStep.step;
  const title = `CI fix: ${stepSummary} (${titleTag})`;
  const branchSeed = attempt > 0 ? `${fingerprint}:r${attempt}` : fingerprint;
  const branchPart =
    episodeKind === 'culprit'
      ? shortSha(culprit) || primaryStep.step
      : primaryStep.step;
  const branch = `ci/fix-${sanitizeBranchPart(branchPart)}-${shortHash(branchSeed, 6)}`;
  const clientRequestId = `ephemeral-ops:${fingerprint
    .split(':')
    .map((part) => sanitizeToken(part))
    .join(':')}${attempt > 0 ? `:r${attempt}` : ''}`;

  const checkSteps = stepNames.filter(isCheckCliStep);
  const unionCheckCmd =
    checkSteps.length > 0
      ? `pnpm check ${checkSteps.join(' ')}`
      : 'pnpm check --affected';
  const stepListInline = stepNames.map((s) => `\`${s}\``).join(', ');
  const subject = filled(spec?.subject)
    ? spec.subject.trim()
    : (uniqueSteps.find((s) => filled(s.subject))?.subject ?? null);
  const range = filled(spec?.range)
    ? spec.range.trim()
    : (uniqueSteps.find((s) => filled(s.range))?.range ?? null);
  const author = filled(spec?.author)
    ? spec.author.trim()
    : (uniqueSteps.find((s) => filled(s.author))?.author ?? null);
  const session = filled(spec?.session)
    ? spec.session.trim()
    : (uniqueSteps.find((s) => filled(s.session))?.session ?? null);

  const retryNote =
    attempt >= MAX_RED_WORKER_ATTEMPTS - 1
      ? `Note: this is automatic recovery attempt ${attempt + 1}/${MAX_RED_WORKER_ATTEMPTS}; a prior fixer exited without clearing this red episode. If genuinely blocked on an owner decision or external outage you cannot fix, rename yourself to \`🟠 ${title}\` via \`t3_thread_update\` and leave yourself unsettled instead of settling.`
      : attempt > 0
        ? `Note: this is automatic recovery attempt ${attempt + 1}/${MAX_RED_WORKER_ATTEMPTS}; a prior fixer exited without clearing this red episode. Diagnose why ${stepListInline} still fail on \`origin/next\` and land a verified fix.`
        : null;

  const prompt = [
    `Local CI failed on \`origin/next\` (${stepNames.length === 1 ? `step ${stepListInline}` : `${stepNames.length} red steps: ${stepListInline}`}). Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\` and \`.agents/skills/operator/references/briefs.md\`.`,
    ...(retryNote ? ['', retryNote] : []),
    '',
    '### Episode Context',
    `- Episode: \`${fingerprint}\``,
    `- Culprit: ${culprit ? `\`${culprit}\`` : 'unbisected'}${subject ? ` (${subject})` : ''}`,
    `- Range: ${range ? `\`${range}\`` : tip ? `\`${tip}\`` : 'unknown'}`,
    `- Tip: ${tip ? `\`${tip}\`` : 'unknown'}${privateTip ? ` (private: \`${privateTip}\`)` : ''}`,
    ...(redSince ? [`- Red since: \`${redSince}\``] : []),
    ...(author ? [`- Author: ${author}`] : []),
    ...(session ? [`- Originating session: \`${session}\``] : []),
    `- Red steps (${stepNames.length}): ${stepListInline}`,
    '',
    '### Failing Steps',
    ...uniqueSteps.map(formatEpisodeStepSection),
    '',
    '### Instructions',
    `1. Check \`${mainRoot}/.git/plate-local-ci/events.jsonl\` first: if all red steps in this episode (${stepListInline}) already passed on a newer tip, stop and settle immediately.`,
    `2. Inspect every failing step's log and run \`${unionCheckCmd}\` (if already green on \`origin/next\`, stop and settle).`,
    '3. Follow the green-convergence loop (never cut sync tests, park, retry, or raise limits):',
    `   - **Union-gated revert** (when reverting ${culprit ? `\`${culprit}\`` : 'a culprit commit'} instead of forward-fixing, e.g. big red >=3 failures with bisected culprit): try clean code-only \`git revert ${culprit ?? '<culprit>'}\` (+ \`Lands-With:\`, skipping \`docs/plans/\` and \`.decisions.tsv\`). Before landing any revert, you MUST verify the union of ALL red steps for this episode (\`${unionCheckCmd}\`) PLUS \`pnpm check --affected\` (and \`typecheck\`) on the reverted tree — never land a blind revert that only verified one step and breaks other steps. If reverting fails any step in the union or affected checks, abort the revert and forward-fix the root cause instead.`,
    `   - **Forward fix** (small red, unknown culprit, or tangled/failing revert): diagnose root cause across all failing steps via \`.agents/playbooks/bug-fix.md\`, add/verify regression coverage, verify \`${unionCheckCmd}\` plus \`pnpm check --affected\`, and land via \`node .agents/pstack/land.mjs --check 'pnpm check --affected'\`.`,
    '   - For `deploy-beta` / `deploy-<template>`: inspect the deploy log (and `$passwords` before alerting on auth/secrets), fix, land, and redeploy if needed.',
    `4. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
  ].join('\n');

  return {
    attempt,
    branch,
    clientRequestId,
    cooldownMs: 0,
    culprit,
    episodeId,
    episodeKind,
    fingerprint,
    kind: 'red',
    privateTip,
    prompt,
    redSince,
    step: primaryStep.step,
    stepNames,
    steps: uniqueSteps,
    tip,
    title,
  };
};

const buildFlakeWorkerPlan = (spec, mainRoot, now) => {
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
    kind: 'flake',
    prompt,
    step,
    title,
  };
};

const buildBetaReleaseWorkerPlan = (spec, mainRoot, now) => {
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
    kind: 'beta-release',
    prompt,
    step: null,
    title,
  };
};

const buildFrictionWorkerPlan = (spec, mainRoot, now) => {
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
    kind: 'friction',
    prompt,
    step: null,
    title,
  };
};

const buildHardenWorkerPlan = (spec, mainRoot, now) => {
  const step = String(spec?.step ?? '').trim();
  if (!step) throw new Error('harden ephemeral worker requires step');
  const files = (Array.isArray(spec?.files) ? spec.files : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean);
  const finding = filled(spec?.finding) ? spec.finding.trim() : '';
  const windowBucket = Math.floor(now / HARDEN_WORKER_COOLDOWN_MS);
  const fingerprint = `harden:${step}`;
  const title = `CI harden: ${step}`;
  const branch = `ci/harden-${sanitizeBranchPart(step)}-${shortHash(`${fingerprint}:${windowBucket}`, 6)}`;
  const clientRequestId = `ephemeral-ops:harden:${sanitizeToken(step)}:${windowBucket}`;
  const prompt = [
    `Local CI step \`${step}\` recurred across distinct culprits on \`origin/next\`. Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\` and \`.agents/pstack/rules/shift-left.md\`.`,
    '',
    '### Recurrence Context',
    `- Step: \`${step}\``,
    `- Tip: ${spec?.tip ? `\`${spec.tip}\`` : 'unknown'}`,
    ...(spec?.substrate
      ? ['- Substrate: focus/selection/menu/DnD (2-strike 7d guard)']
      : []),
    ...(files.length > 0
      ? [`- Affected files (${files.length}):`, formatFailureLines(files)]
      : []),
    ...(finding ? ['', '### Recurrence Finding', finding] : []),
    '',
    '### Instructions',
    '1. Run `/pstack:correct` on this recurring failure class: inspect the past failure logs and commits in `events.jsonl` to find the shared root mistake.',
    '2. Make the mistake structurally impossible in priority order: architecture/types first, then a fast `<5s` pre-land lint/invariant/check (avoid adding slow Playwright suites or docs-only prose).',
    '3. Prove the new check fails against one of the past culprit failures (in a clean proof or unit test) and passes on `origin/next`. Do NOT escalate to `/verdict relapse` or `/sota` unless an existing `/pstack:correct` guard already failed to stop this same failure class.',
    "4. Land via `node .agents/pstack/land.mjs --check 'pnpm check --affected'`.",
    `5. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
  ].join('\n');
  return {
    branch,
    clientRequestId,
    cooldownMs: HARDEN_WORKER_COOLDOWN_MS,
    fingerprint,
    kind: 'harden',
    prompt,
    step,
    title,
  };
};

const buildOpsRepairWorkerPlan = (spec, mainRoot) => {
  const alarmKind = String(spec?.alarmKind ?? 'ops').trim() || 'ops';
  const alarmKey = String(spec?.alarmKey ?? alarmKind).trim() || alarmKind;
  const rawFingerprint =
    String(spec?.fingerprint ?? alarmKey).trim() || alarmKey;
  const attempt =
    Number.isInteger(spec?.attempt) && spec.attempt >= 0 ? spec.attempt : 0;
  const attemptNum = attempt + 1;
  const shortTag =
    filled(spec?.source) && filled(spec?.version)
      ? `${spec.source.trim()}@${spec.version.trim()}`
      : filled(spec?.version)
        ? spec.version.trim()
        : filled(spec?.binary) && filled(spec?.source)
          ? `${spec.source.trim()}:${spec.binary.trim()}`
          : filled(spec?.source)
            ? spec.source.trim()
            : shortHash(rawFingerprint, 6);
  const title = `CI fix: ops ${alarmKind} (${shortTag})`;
  const fingerprint = `ops-repair:${alarmKey}:${rawFingerprint}`;
  const branch = `ci/ops-repair-${sanitizeBranchPart(alarmKind)}-${shortHash(`${fingerprint}:a${attemptNum}`, 6)}`;
  const clientRequestId = `ephemeral-ops:ops-repair:${sanitizeToken(alarmKey)}:${shortHash(rawFingerprint, 10)}:a${attemptNum}`;
  const reason = filled(spec?.reason)
    ? spec.reason.trim()
    : 'Local CI ops failure detected';
  const detail = filled(spec?.detail) ? spec.detail.trim() : reason;
  const templateLogs = (
    Array.isArray(spec?.templateLogs) ? spec.templateLogs : []
  )
    .map((item) => String(item ?? '').trim())
    .filter(Boolean);
  const retryNote =
    attemptNum >= MAX_OPS_REPAIR_ATTEMPTS
      ? `Note: this is autonomous ops repair attempt ${attemptNum}/${MAX_OPS_REPAIR_ATTEMPTS} (final attempt before escalating to the owner). If genuinely blocked on credentials/sign-in, Stripe/payments, or an external npm/GitHub outage, rename yourself to \`🟠 ${title}\` via \`t3_thread_update\` and leave yourself unsettled.`
      : `Note: this is autonomous ops repair attempt ${attemptNum}/${MAX_OPS_REPAIR_ATTEMPTS}.`;

  const prompt = [
    `Local CI ops daemon (\`dev.plate.ops\`) hit a persistent \`${alarmKind}\` failure on \`origin/next\`. Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\` and \`.agents/skills/operator/SKILL.md\`.`,
    '',
    retryNote,
    '',
    '### Ops Failure Context',
    `- Alarm: \`${alarmKind}\` (\`${alarmKey}\`)`,
    `- Fingerprint: \`${rawFingerprint}\``,
    `- Reason: ${reason}`,
    ...(detail !== reason ? [`- Detail: ${detail}`] : []),
    ...(filled(spec?.version)
      ? [`- Beta version: \`${spec.version.trim()}\``]
      : []),
    ...(filled(spec?.binary)
      ? [`- Missing binary: \`${spec.binary.trim()}\``]
      : []),
    ...(filled(spec?.source) ? [`- Source: \`${spec.source.trim()}\``] : []),
    ...(filled(spec?.since) ? [`- First seen: \`${spec.since.trim()}\``] : []),
    ...(filled(spec?.tip) ? [`- origin/next tip: \`${spec.tip.trim()}\``] : []),
    ...(filled(spec?.opsLogPath)
      ? [`- Ops daemon log: \`${spec.opsLogPath.trim()}\``]
      : []),
    ...(filled(spec?.logPath)
      ? [`- Failure log: \`${spec.logPath.trim()}\``]
      : []),
    ...(templateLogs.length > 0
      ? [
          '- Template sync logs:',
          ...templateLogs.map((log) => `  - \`${log}\``),
        ]
      : []),
    '',
    '### Instructions',
    `1. Inspect \`${mainRoot}/.git/plate-local-ci/ops-state.json\`, \`${mainRoot}/.git/plate-local-ci/ops-launchd.log\`, and any linked failure log above. If this issue is already fixed on \`origin/next\`, stop and settle immediately.`,
    '2. Diagnose the root cause (e.g. retired package assumption, broken launchd PATH, unpinned template package, failing template sync typecheck/install, or stuck beta release tag).',
    `3. If the failure is an explicit owner-stop (missing credentials/sign-in, Stripe/payments, or an external npm/GitHub 5xx outage) that code cannot fix, do NOT hack around it: rename yourself to \`🟠 ${
      title
    }\` via \`t3_thread_update\` and leave yourself unsettled so Local CI alerts the owner.`,
    "4. Otherwise implement a permanent structural fix with regression tests (follow `pstack:principle-encode-lessons-in-structure`), run `pnpm check --affected` plus the affected ops/tooling tests, run an opposite-model blind review on the diff, and land via `node .agents/pstack/land.mjs --check 'pnpm check --affected'`.",
    `5. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
  ].join('\n');

  return {
    alarmKey,
    alarmKind,
    attempt,
    branch,
    clientRequestId,
    cooldownMs: 0,
    fingerprint,
    kind: 'ops-repair',
    prompt,
    step: filled(spec?.step) ? spec.step.trim() : null,
    tip: filled(spec?.tip) ? spec.tip.trim() : null,
    title,
  };
};

export const buildEphemeralOpsWorkerPlan = (
  spec,
  { cwd = process.cwd(), now = Date.now() } = {}
) => {
  const kind = String(spec?.kind ?? '').trim();
  const mainRoot = resolve(cwd);
  if (kind === 'red') return buildRedWorkerPlan(spec, mainRoot);
  if (kind === 'flake') return buildFlakeWorkerPlan(spec, mainRoot, now);
  if (kind === 'harden') return buildHardenWorkerPlan(spec, mainRoot, now);
  if (kind === 'ops-repair') return buildOpsRepairWorkerPlan(spec, mainRoot);
  if (kind === 'beta-release') {
    return buildBetaReleaseWorkerPlan(spec, mainRoot, now);
  }
  if (kind === 'friction') return buildFrictionWorkerPlan(spec, mainRoot, now);
  throw new Error(`Unsupported ephemeral ops worker kind: "${kind}"`);
};
