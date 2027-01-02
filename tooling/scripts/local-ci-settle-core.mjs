// Pure thread settle-check evaluation against Local CI state, active reds, and
// touched repo areas.
import { decorationsAffected } from './decorations-owners.mjs';
import { activeRedEvents } from './local-ci-rules.mjs';
import { PLATEJS_TEST_SHARDS } from './platejs-test-shards.mjs';
import { failureFile } from './step-failures.mjs';
import { TEST_SLOW_SHARDS } from './test-slow-shards.mjs';

export const filled = (value) =>
  typeof value === 'string' && value.trim() !== '';

export const RUNNING_STATUSES = new Set([
  'active',
  'running',
  'starting',
  'streaming',
  'waiting_for_children',
  'working',
]);

const FOUNDATIONAL_BLOCKERS = {
  'browser-harness-typecheck': (file) =>
    file.startsWith('apps/browser-harness/') ||
    file.startsWith('packages/platejs/'),
  'device-typecheck': (file) =>
    file.startsWith('apps/browser-harness/') ||
    file.startsWith('packages/platejs/'),
  typecheck: (file) =>
    file.startsWith('packages/') ||
    file.startsWith('apps/') ||
    file.startsWith('tooling/') ||
    /^(?:package\.json|pnpm-lock\.yaml|tsconfig[^/]*\.json)$/u.test(file),
  'www-build': (file) =>
    file.startsWith('apps/www/') || file.startsWith('packages/platejs/'),
};

const STEP_AREAS = {
  'cli-test': ['packages/cli'],
  'deploy-beta': ['apps/www'],
  'docx-import-report': ['packages/platejs'],
  'docx-round-trip': ['packages/platejs'],
  'platejs-test': ['packages/platejs'],
  ...Object.fromEntries(
    PLATEJS_TEST_SHARDS.map((shard) => [shard.name, ['packages/platejs']])
  ),
  'ai-bundles': ['packages/platejs', 'tooling/gauntlet'],
  'decorations-bundles': ['packages/platejs', 'tooling/gauntlet'],
  'decorations-faults': ['packages/platejs', 'tooling/gauntlet'],
  'gauntlet-fault-anchors': ['packages/platejs', 'tooling/gauntlet'],
  'kernel-browser-faults': ['packages/platejs', 'tooling/gauntlet'],
  'kernel-browser-gauntlet': ['packages/platejs', 'tooling/gauntlet'],
  'pagination-bundles': ['packages/platejs', 'tooling/gauntlet'],
  'pagination-gauntlet': ['packages/platejs', 'tooling/gauntlet'],
  'plite-test': ['packages/platejs'],
  'surface-preflight': ['apps/www', 'packages/platejs'],
  'sync-template-agent': ['private-apps/agent'],
  'sync-template-paper': ['private-apps/paper'],
  'sync-template-space': ['private-apps/space'],
  'table-grid': ['packages/platejs'],
  ...Object.fromEntries(
    TEST_SLOW_SHARDS.map((shard) => [shard.name, shard.areas])
  ),
  'ws-db-bundles': ['packages/platejs', 'tooling/gauntlet'],
  'ws-db-faults': ['packages/platejs', 'tooling/gauntlet'],
  'ws-db-gauntlet': ['packages/platejs', 'tooling/gauntlet'],
  www: ['apps/www'],
  'www-clipboard-browser': ['apps/www'],
  'www-editor-browser': ['apps/www'],
  'www-tokens-browser': ['apps/www'],
};

export { decorationsAffected };
// A step that files of several areas can break names them itself.
const STEP_OWNERS = { 'decorations-gauntlet': decorationsAffected };

const fileArea = (file) => {
  const pkg = /^(?:apps|packages|tooling|benchmarks)\/[^/]+/u.exec(file);
  if (pkg) return pkg[0];
  const top = /^([^/]+)\//u.exec(file);
  return top ? top[1] : file;
};

export const sessionMatches = (a, b) => {
  if (!a || !b) return false;
  if (a === b) return true;
  return (
    a.length >= 8 &&
    b.length >= 8 &&
    (a.endsWith(`:${b}`) || b.endsWith(`:${a}`))
  );
};

const redAreasOf = (event) => {
  const files = (event.failures ?? [])
    .map((key) => (key.includes(' › ') ? failureFile(key) : key))
    .filter(Boolean);
  if (files.length > 0) return new Set(files.map(fileArea));
  return new Set(STEP_AREAS[event.step]);
};

const stepVerifiedByPass = (red, shas, state, isAncestor) => {
  if (shas.length === 0) return false;
  const passedTips = [
    state?.passed?.[red.step],
    red.green,
    state?.green,
  ].filter(Boolean);
  return passedTips.some((passedTip) =>
    shas.every((sha) => isAncestor(sha, passedTip))
  );
};

export const evaluateSettleCheck = ({
  commitFiles,
  commits = [],
  events = [],
  isAncestor,
  state = {},
  threads = [],
}) => {
  const tip = state?.tip ?? null;
  const lastRunAt = state?.lastRunAt ?? null;
  const activeReds = activeRedEvents(state, events, isAncestor);
  const reds = [...activeReds.values()];
  const redSteps = [...activeReds.keys()].toSorted((a, b) =>
    a.localeCompare(b)
  );
  const eligible = [];
  const demoteToPending = [];
  const skip = [];

  for (const thread of threads) {
    const threadId = String(thread.threadId ?? '').trim();
    const title = typeof thread.title === 'string' ? thread.title : '';
    const settled = Boolean(thread.settled);
    const status = typeof thread.status === 'string' ? thread.status : '';
    const base = { settled, threadId, title };
    if (RUNNING_STATUSES.has(status.toLowerCase())) {
      skip.push({ ...base, commits: [], newest: null, reason: 'running' });
      continue;
    }
    const matched = commits.filter((commit) => {
      const sessions =
        commit.sessions ?? (commit.session ? [commit.session] : []);
      return sessions.some((session) => sessionMatches(session, threadId));
    });
    const shas = matched.map((commit) => commit.sha);
    const newest = shas[0] ?? null;
    const entry = { ...base, commits: shas, newest };

    const isRedTitle = title.trimStart().startsWith('🔴');

    if (!tip) {
      skip.push({ ...entry, reason: 'after-tip' });
      continue;
    }
    if (newest && !isAncestor(newest, tip)) {
      if (isRedTitle) demoteToPending.push({ ...entry, reason: 'after-tip' });
      else skip.push({ ...entry, reason: 'after-tip' });
      continue;
    }
    const shaSet = new Set(shas);
    const blamedReds = reds.filter(
      (red) =>
        sessionMatches(red.session, threadId) ||
        (red.culprit && shaSet.has(red.culprit))
    );
    if (blamedReds.length > 0) {
      const activeBlamed = blamedReds.find(
        (red) =>
          !newest ||
          !red.tip ||
          red.culprit === newest ||
          isAncestor(newest, red.tip)
      );
      if (activeBlamed) {
        skip.push({ ...entry, reason: `blamed-by:${activeBlamed.step}` });
        continue;
      }
      const pendingRetest = {
        ...entry,
        reason: `fix-after-red:${blamedReds[0].step}`,
      };
      if (isRedTitle) demoteToPending.push(pendingRetest);
      else skip.push(pendingRetest);
      continue;
    }
    const files = [
      ...new Set(
        matched.flatMap(
          (commit) => commit.files ?? commitFiles?.(commit.sha) ?? []
        )
      ),
    ];
    if (files.length > 0) {
      const unverifiedReds = reds.filter(
        (red) => !stepVerifiedByPass(red, shas, state, isAncestor)
      );
      const foundational = unverifiedReds.find(
        (red) =>
          FOUNDATIONAL_BLOCKERS[red.step] &&
          files.some(FOUNDATIONAL_BLOCKERS[red.step])
      );
      if (foundational) {
        const blocked = {
          ...entry,
          reason: `foundational-red:${foundational.step}`,
        };
        if (isRedTitle) demoteToPending.push(blocked);
        else skip.push(blocked);
        continue;
      }
      const touchedAreas = new Set(files.map(fileArea));
      const areaRed = unverifiedReds.find(
        (red) =>
          STEP_OWNERS[red.step]?.(files) ||
          [...redAreasOf(red)].some((area) => touchedAreas.has(area))
      );
      if (areaRed) {
        const blocked = {
          ...entry,
          reason: `area-red:${areaRed.step}`,
        };
        if (isRedTitle) demoteToPending.push(blocked);
        else skip.push(blocked);
        continue;
      }
    }
    eligible.push(entry);
  }

  return {
    demoteToPending,
    eligible,
    lastLine: events.length,
    lastRunAt,
    redSteps,
    skip,
    tip,
  };
};
