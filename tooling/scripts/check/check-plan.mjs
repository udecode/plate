import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

import { changedSince, hasPrivateHalf } from '../private-files.mjs';
import {
  GLOBAL_PATHS,
  LOCKFILE,
  lockfileReach,
  matches,
  RESOLVER_CONFIG,
  root,
  saveRuntimeImports,
  toolingReach,
} from './affected.mjs';
import { selectSteps } from './check-cli.mjs';
import {
  computeTestShadowSelection as computeShadow,
  fastTestSuiteFiles,
  formatShadowTelemetry,
  resolveShadowBase,
} from './shadow.mjs';
import { activeFormalSteps, deepSteps, steps } from './steps.mjs';

const rootScripts = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf-8')
).scripts;

export const expand = (command, seen = new Set()) => {
  const parts = [command];
  for (const [, name] of command.matchAll(/pnpm (?:run )?([\w:.-]+)/gu)) {
    if (!rootScripts[name] || seen.has(name)) continue;
    seen.add(name);
    parts.push(expand(rootScripts[name], seen));
  }
  return parts.join('\n');
};

const expandedTokens = new Map();
export const commandTokens = (command) => {
  let tokens = expandedTokens.get(command);
  if (!tokens) {
    tokens = new Set(
      expand(command)
        .split(/[\s"'`;&|()]+/u)
        .filter(Boolean)
        .map((token) => basename(token))
    );
    expandedTokens.set(command, tokens);
  }
  return tokens;
};

/**
 * Active Local CI formal checks in `check.mjs` whose script or import closure
 * reaches any of `files`. Ignores resolver configs and `.gitprivate` so callers
 * such as `relapse.mjs` test real product coverage rather than global retargets.
 */
export const matchingFormalChecks = (files) => {
  const scoped = files.filter(
    (file) => !RESOLVER_CONFIG.test(file) && file !== '.gitprivate'
  );
  if (scoped.length === 0) return [];
  const matched = activeFormalSteps
    .filter((step) => Boolean(step.affected?.(scoped, [])))
    .map((step) => step.name);
  saveRuntimeImports();
  return matched;
};

/**
 * @returns {(step: object) => null | true | string[]} what a change to
 *   `files` needs from a step: nothing, its whole run, or the files to run
 *   it on
 */
const needs = (files, retargeted, versions) => {
  const manifests = files.includes(LOCKFILE)
    ? lockfileReach(versions?.(LOCKFILE))
    : [];
  const reached = [...files, ...(manifests ?? [])];
  const everything =
    manifests === null ||
    reached.some((file) => GLOBAL_PATHS.some((path) => matches(path, file)));
  let called;
  const calls = (step) => {
    called ??= new Set(
      files.flatMap((file) =>
        [...(toolingReach(file)?.scripts ?? [])].map((script) =>
          basename(script)
        )
      )
    );
    if (called.size === 0) return false;
    const tokens = commandTokens(step.run);
    for (const script of called) {
      if (tokens.has(script)) return true;
    }
    return false;
  };
  return (step) => {
    if (!step.affected) return true;
    if (files.length === 0) return null;
    if (everything && !step.onlyAffectedFiles) return true;
    const hit = step.affected(reached, retargeted, versions);
    if (!Array.isArray(hit)) {
      if (hit) return true;
      return !step.onlyAffectedFiles && calls(step) ? true : null;
    }
    if (!step.onlyAffectedFiles && calls(step)) return true;
    return hit.length > 0 ? hit : null;
  };
};

export const commandFor = (step, need) =>
  Array.isArray(need)
    ? `${step.scopedRun ?? step.run} ${need.map((file) => `'${file}'`).join(' ')}`
    : step.run;

/**
 * Command a single step needs for a change to `files`, or null when skipped.
 * Evaluates only `step`, avoiding unrelated steps' affected rules.
 */
export const planStepAffected = (
  step,
  files,
  retargeted = [],
  versions = () => null
) => {
  const needed = needs(files, retargeted, versions)(step);
  return needed === null ? null : commandFor(step, needed);
};

export const computeTestShadowSelection = (files, options = {}) =>
  computeShadow(files, { commandTokens, steps, ...options });

/** The base that covers `step`, or else the narrowest need its bases leave. */
export const planStep = (step, bases) => {
  let need = true;
  let needBase = null;
  // Tracing a changed tooling script to its callers reads every source, so
  // the base with the fewest changed files goes first and usually covers.
  const fewest = bases.toSorted((a, b) => a.files.length - b.files.length);
  for (const base of fewest) {
    if (base.kind === 'exact') return { cover: base };
    const needed = needs(base.files, base.retargeted, base.versions)(step);
    if (needed === null) return { cover: base };
    if (
      Array.isArray(needed) &&
      (!Array.isArray(need) || needed.length < need.length)
    ) {
      need = needed;
      needBase = base;
    } else if (!Array.isArray(need) && needBase === null) {
      needBase = base;
    }
  }
  return { base: needBase, need };
};

/**
 * Each default step with the command a change to `files` needs, or null.
 * `versions` gives a changed file's text before and after, as a cache base
 * does.
 */
export const planAffected = (files, retargeted = [], versions = () => null) => {
  const need = needs(files, retargeted, versions);
  return steps
    .filter((step) => !step.optIn)
    .map((step) => {
      const needed = need(step);
      return {
        step,
        command: needed === null ? null : commandFor(step, needed),
      };
    });
};

export const buildTestShadow = ({ affected, base, baseRef, need }) => {
  const fastFiles = fastTestSuiteFiles();
  const shadowEligibleCount = fastFiles.length;
  const noBase = () => ({
    reachedFiles: null,
    selectedFiles: null,
    shadowBase: null,
    shadowEligibleCount,
    shadowFallback: 'no-base',
    shadowSelected: fastFiles.length,
    shadowTotal: fastFiles.length,
  });
  if (affected) {
    if (Array.isArray(need)) {
      const fastSet = new Set(fastFiles);
      const reachedFiles = [...need].sort((a, b) => a.localeCompare(b));
      const selectedFiles = reachedFiles.filter((file) => fastSet.has(file));
      return {
        reachedFiles,
        selectedFiles,
        shadowBase: resolveShadowBase(root, { affected, base, baseRef }),
        shadowEligibleCount,
        shadowFallback: null,
        shadowSelected: selectedFiles.length,
        shadowTotal: fastFiles.length,
      };
    }
    if (base) {
      const computed = computeTestShadowSelection(base.files, {
        fastFiles,
        versions: base.versions,
      });
      return computed.shadowFallback === null
        ? noBase()
        : {
            ...computed,
            shadowBase: resolveShadowBase(root, { affected, base, baseRef }),
            shadowEligibleCount,
          };
    }
    return noBase();
  }
  const diffFiles = changedSince(root, 'HEAD~1');
  return diffFiles === null
    ? noBase()
    : {
        ...computeTestShadowSelection(diffFiles, { fastFiles }),
        shadowBase: resolveShadowBase(root, { affected }),
        shadowEligibleCount,
      };
};

export const chooseCheckSteps = ({
  affected,
  args,
  deep,
  light,
  names,
  preflight = false,
}) => {
  let chosen = affected
    ? steps.filter(
        (step) =>
          !step.optIn &&
          (!light || step.light) &&
          (!preflight || step.preflight)
      )
    : deep
      ? deepSteps
      : selectSteps(args);
  if (affected && !light && !preflight) {
    const later = chosen.filter((step) => !step.land);
    if (later.length > 0) {
      console.info(
        `  skip ${later.map((step) => step.name).join(', ')}: Local CI runs them on next after landing`
      );
    }
    chosen = chosen.filter((step) => step.land);
  }
  chosen = chosen.filter((step) => {
    if (!step.partOf) return true;
    const owners = Array.isArray(step.partOf) ? step.partOf : [step.partOf];
    return !owners.every((name) => chosen.some((other) => other.name === name));
  });
  if (!hasPrivateHalf(root)) {
    const asked = chosen.filter(
      (step) =>
        step.private && (names.includes(step.name) || args.includes(step.optIn))
    );
    if (asked.length > 0) {
      return {
        error: `[check] ${asked.map((step) => step.name).join(', ')} reads udecode/plate-private's files, which this checkout does not have; in a team clone, node tooling/scripts/git-private.mjs start puts them on disk.`,
      };
    }
    for (const step of chosen.filter((entry) => entry.private)) {
      console.info(
        `  skip ${step.name}: it reads udecode/plate-private's files`
      );
    }
    chosen = chosen.filter((step) => !step.private);
  }
  if (light) {
    chosen = chosen.map((step) => ({
      ...step,
      baseName: step.name,
      name: `${step.name} --light`,
      run: step.light === true ? step.run : step.light,
    }));
  }
  return { chosen };
};

export const planRunnableSteps = ({
  affected,
  baseRef,
  cache,
  chosen,
  logStep,
  near,
  writing,
}) => {
  const selected = [];
  for (const step of chosen) {
    const scope = {
      command: expand(step.run),
      filesOnly: step.filesOnly,
      key: step.key,
      name: step.name,
    };
    const {
      base,
      cover: covered,
      need,
    } = planStep(
      step,
      cache.bases(scope, { baseRef, mergeBase: affected, near })
    );
    const ran = Array.isArray(need) ? { ...scope, tests: need } : scope;
    const cover =
      covered ??
      (ran === scope ? null : planStep(step, cache.bases(ran, { near })).cover);
    if (cover) {
      console.info(
        `  skip ${step.name}: ${cover.label}${cover.files.length > 0 ? `, and none of the ${cover.files.length} files changed since reaches it` : ''}`
      );
      logStep({ step: step.name, covered: cover.label });
      continue;
    }
    const shadow =
      step.name === 'test' && !writing
        ? buildTestShadow({ affected, base, baseRef, need })
        : null;
    let effectiveNeed = need;
    if (
      step.name === 'test' &&
      affected &&
      !writing &&
      Array.isArray(need) &&
      shadow &&
      shadow.shadowFallback === null
    ) {
      if (shadow.selectedFiles.length === 0) {
        console.info(
          `  skip test: all ${need.length} reached test file(s) are in the slow lane for Local CI`
        );
        logStep({
          covered: 'slow-lane-only',
          step: step.name,
          ...formatShadowTelemetry(shadow, '', { exit: 0, root }),
        });
        continue;
      }
      effectiveNeed = shadow.selectedFiles;
    }
    selected.push({
      command: writing ? step.write : commandFor(step, effectiveNeed),
      scope: ran,
      shadow,
      step,
    });
  }
  saveRuntimeImports();
  return selected;
};
