// Zero-dependency per-lane classifier for Local CI green refs derived directly
// from step `lane` metadata in tooling/scripts/check/steps-*.mjs so a red step
// in one blast radius (e.g., www browser, lint hygiene, or private app checks)
// never starves unrelated lanes (packages beta releases or beta.platejs.org).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PLATEJS_TEST_SHARDS } from './platejs-test-shards.mjs';
import { TEST_SLOW_SHARDS } from './test-slow-shards.mjs';

export const LEGACY_GREEN_REF = 'refs/pstack/local-ci-green';

export const GREEN_LANES = ['packages', 'www', 'pro'];

export const GREEN_LANE_REFS = {
  packages: 'refs/pstack/local-ci-green-packages',
  pro: 'refs/pstack/local-ci-green-pro',
  www: 'refs/pstack/local-ci-green-www',
};

const VALID_LANES = new Set(['non-gating', 'packages', 'pro', 'shared', 'www']);

const skipTriviaOrLiteral = (source, i) => {
  const ch = source[i];
  const next = source[i + 1];
  if (ch === '/' && next === '/') {
    const nl = source.indexOf('\n', i + 2);
    return nl === -1 ? source.length : nl + 1;
  }
  if (ch === '/' && next === '*') {
    const end = source.indexOf('*/', i + 2);
    return end === -1 ? source.length : end + 2;
  }
  if (ch === "'" || ch === '"' || ch === '`') {
    let j = i + 1;
    while (j < source.length) {
      if (source[j] === '\\') j += 2;
      else if (source[j] === ch) return j + 1;
      else j += 1;
    }
    return source.length;
  }
  return -1;
};

const extractLiteralProp = (topLevel, prop) => {
  const match = new RegExp(
    `(?:^|[,{\\s])${prop}\\s*:\\s*(['"])([^'"]+)\\1`,
    'u'
  ).exec(topLevel);
  return match ? match[2] : null;
};

const extractStepMetaFromSource = (source) => {
  const blocks = [];
  const stack = [];
  for (let i = 0; i < source.length;) {
    const skipped = skipTriviaOrLiteral(source, i);
    if (skipped !== -1) {
      i = skipped;
      continue;
    }
    if (source[i] === '{') stack.push(i);
    else if (source[i] === '}' && stack.length > 0) {
      blocks.push({ end: i + 1, start: stack.pop() });
    }
    i += 1;
  }

  const stripNested = (slice) => {
    let out = '';
    let depth = 0;
    for (let i = 0; i < slice.length;) {
      const ch = slice[i];
      if (ch === '/' && (slice[i + 1] === '/' || slice[i + 1] === '*')) {
        i = skipTriviaOrLiteral(slice, i);
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        const end = skipTriviaOrLiteral(slice, i);
        if (depth === 1) out += slice.slice(i, end);
        i = end;
        continue;
      }
      if (ch === '{') {
        depth += 1;
        if (depth === 1) out += ch;
      } else if (ch === '}') {
        if (depth === 1) out += ch;
        depth = Math.max(0, depth - 1);
      } else if (depth === 1) {
        out += ch;
      }
      i += 1;
    }
    return out;
  };

  const results = [];
  for (const block of blocks) {
    const slice = source.slice(block.start, block.end);
    if (!/\bname\s*:/u.test(slice) || !/\blane\s*:/u.test(slice)) continue;
    const top = stripNested(slice);
    const name = extractLiteralProp(top, 'name');
    const lane = extractLiteralProp(top, 'lane');
    if (!name || !lane) continue;
    const optIn = extractLiteralProp(top, 'optIn');
    results.push({ lane, name, optIn });
  }
  return results;
};

const loadStepDefinitions = () => {
  const checkDir = fileURLToPath(new URL('check', import.meta.url));
  const entries = [];
  if (existsSync(checkDir)) {
    const files = readdirSync(checkDir)
      .filter(
        (name) => /^steps-.*\.mjs$/u.test(name) && name !== 'steps-formal.mjs'
      )
      .sort((a, b) => a.localeCompare(b));
    for (const file of files) {
      entries.push(
        ...extractStepMetaFromSource(
          readFileSync(join(checkDir, file), 'utf-8')
        )
      );
    }
  }
  for (const shard of PLATEJS_TEST_SHARDS) {
    entries.push({ lane: 'packages', name: shard.name, optIn: null });
  }
  for (const shard of TEST_SLOW_SHARDS) {
    entries.push({
      lane: shard.name === 'test-slow-www' ? 'www' : 'non-gating',
      name: shard.name,
      optIn: null,
    });
  }
  return entries;
};

const SHARED_STEPS = new Set();
const NON_GATING_STEPS = new Set();
const PRO_STEPS = new Set();
const WWW_STEPS = new Set();
const PACKAGES_STEPS = new Set();
const BROWSER_STEPS = new Set();

for (const step of loadStepDefinitions()) {
  if (step.optIn === '--browser') {
    BROWSER_STEPS.add(step.name);
  }
  if (!VALID_LANES.has(step.lane)) continue;
  if (step.lane === 'shared') SHARED_STEPS.add(step.name);
  else if (step.lane === 'non-gating') NON_GATING_STEPS.add(step.name);
  else if (step.lane === 'pro') PRO_STEPS.add(step.name);
  else if (step.lane === 'www') WWW_STEPS.add(step.name);
  else if (step.lane === 'packages') PACKAGES_STEPS.add(step.name);
}

export const DEFAULT_BROWSER_STEPS = Object.freeze([...BROWSER_STEPS]);

export const isBrowserStep = (stepName) =>
  typeof stepName === 'string' && BROWSER_STEPS.has(stepName);

export const isClassifiedStep = (stepName) =>
  typeof stepName === 'string' &&
  (SHARED_STEPS.has(stepName) ||
    NON_GATING_STEPS.has(stepName) ||
    PRO_STEPS.has(stepName) ||
    WWW_STEPS.has(stepName) ||
    PACKAGES_STEPS.has(stepName));

export const stepLanes = (stepName) => {
  if (typeof stepName !== 'string' || stepName === '') return [...GREEN_LANES];
  if (NON_GATING_STEPS.has(stepName)) return [];
  if (SHARED_STEPS.has(stepName)) return [...GREEN_LANES];
  if (PRO_STEPS.has(stepName)) return ['pro'];
  if (WWW_STEPS.has(stepName)) return ['www'];
  if (PACKAGES_STEPS.has(stepName)) return ['packages'];
  return [...GREEN_LANES];
};

export const passingGreenLanes = ({
  allOk = false,
  failedSteps = [],
  interruptedSteps = [],
  passedSteps = [],
  skippedSteps = [],
} = {}) => {
  if (interruptedSteps.length > 0) return [];
  const blocked = new Set();
  for (const step of [...failedSteps, ...skippedSteps]) {
    for (const lane of stepLanes(step)) {
      blocked.add(lane);
    }
  }
  if (
    allOk &&
    failedSteps.length === 0 &&
    skippedSteps.length === 0 &&
    passedSteps.length === 0
  ) {
    return [...GREEN_LANES];
  }
  if (passedSteps.length === 0) return [];
  const evidenced = new Set();
  for (const step of passedSteps) {
    const lanes = stepLanes(step);
    // Shared steps like typecheck gate every lane without proving any single
    // lane ran; require at least one lane-specific passing step per lane.
    if (lanes.length === 1) {
      evidenced.add(lanes[0]);
    }
  }
  return GREEN_LANES.filter(
    (lane) => !blocked.has(lane) && evidenced.has(lane)
  );
};

export const computeVerifiedDeployTargets = ({
  allOk = false,
  failedSteps = [],
  interruptedSteps = [],
  passedSteps = [],
  prev = {},
  privateTip = null,
  skippedSteps = [],
  targets = [],
  tip = null,
  verifiedAt = null,
} = {}) => {
  const next = { ...(prev && typeof prev === 'object' ? prev : {}) };
  if (!tip || !privateTip || targets.length === 0) return next;
  const failed = new Set([
    ...failedSteps,
    ...interruptedSteps,
    ...skippedSteps,
  ]);
  const passed = new Set(passedSteps);
  const prodGuardOk = allOk
    ? !failed.has('prod-guard')
    : passed.has('prod-guard') && !failed.has('prod-guard');
  if (!prodGuardOk) return next;
  for (const target of targets) {
    const stepOk = allOk
      ? !failed.has(target.step)
      : passed.has(target.step) && !failed.has(target.step);
    if (!stepOk) continue;
    next[target.name] = {
      privateTip,
      tip,
      ...(verifiedAt ? { verifiedAt } : {}),
    };
  }
  return next;
};
