import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { trackedFiles } from '../private-files.mjs';
import { createStaticImportAnalyzer } from './static-imports.mjs';
import { traceStep } from './trace.mjs';

// The .env files that check-cache.mjs hashes into every record.
const isRecordedEnv = (file) =>
  path.basename(file).startsWith('.env') &&
  /^(?:\.|(?:apps|packages)\/[^/]+)$/u.test(path.dirname(file));

const under = (prefix, file) =>
  file === prefix.replace(/\/$/u, '') || file.startsWith(prefix);

const matchesIgnoredRead = (entry, file) =>
  entry instanceof RegExp ? entry.test(file) : under(entry, file);

export const createStepEvaluator = ({ checkModule, preload, root }) => {
  const { commandTokens, planAffected, planStepAffected, steps } = checkModule;
  const staticAnalyzer = createStaticImportAnalyzer({ commandTokens, root });
  const toolingCoveredByStep = new Map();
  const realRoot = realpathSync(root);
  const tracked = new Set(trackedFiles(root, { untracked: true }));
  const trackedDirs = new Set(
    [...tracked].flatMap((file) => {
      const dirs = [];
      for (let at = path.dirname(file); at !== '.'; at = path.dirname(at)) {
        dirs.push(at);
      }
      return dirs;
    })
  );

  /**
   * What a record knows of a path: `tracked` when a half tracks it, `ignored`
   * when it exists but no record hashes it, `missing` when it does not exist,
   * and null when it is a dependency, git's own data or a folder of tracked
   * files.
   */
  const kindOf = (file) => {
    if (
      file === '' ||
      file.startsWith('..') ||
      path.isAbsolute(file) ||
      file.split('/').includes('node_modules') ||
      /^\.git(?:-private)?(?:\/|$)/u.test(file) ||
      trackedDirs.has(file)
    ) {
      return null;
    }
    if (tracked.has(file)) return 'tracked';
    if (!statSync(path.join(root, file), { throwIfNoEntry: false })) {
      return 'missing';
    }
    return isRecordedEnv(file) ? null : 'ignored';
  };

  const reachedBy = new Map();
  const reachedByStep = new Map();

  /**
   * Whether a change to `file` selects `step`. A probe depends only on
   * whether the path exists, so it asks about the file being added or removed,
   * which is how the planner sees a path whose target changed.
   */
  const reaches = (step, file, how = 'reads') => {
    let toolingCovered = toolingCoveredByStep.get(step.name);
    if (!toolingCovered) {
      ({ toolingCovered } = staticAnalyzer.analyzeStep(step));
      toolingCoveredByStep.set(step.name, toolingCovered);
    }
    if (toolingCovered.has(file)) return true;
    if (planStepAffected) {
      const stepKey = `${step.name} ${how} ${file}`;
      if (!reachedByStep.has(stepKey)) {
        reachedByStep.set(
          stepKey,
          Boolean(
            planStepAffected(step, [file], how === 'probes' ? [file] : [])
          )
        );
      }
      return reachedByStep.get(stepKey);
    }
    const key = `${how} ${file}`;
    if (!reachedBy.has(key)) {
      reachedBy.set(
        key,
        new Set(
          planAffected([file], how === 'probes' ? [file] : [])
            .filter(({ command }) => command)
            .map(({ step: planned }) => planned.name)
        )
      );
    }
    return reachedBy.get(key).has(step.name);
  };

  // A step whose rule even the root manifest does not reach, such as
  // review-ledger, never runs under --affected; the daily full check runs it.
  const hasRule = (step) => reaches(step, 'package.json');

  return async (step, { cores } = {}) => {
    const declared = step.ignoredReads ?? [];
    const existedBefore = new Set(
      declared.filter(
        (entry) =>
          typeof entry === 'string' && existsSync(path.join(root, entry))
      )
    );
    const coveredBySteps = (step.readsCoveredBy ?? []).map((name) => {
      const owner = steps.find((candidate) => candidate.name === name);
      if (!owner) {
        throw new Error(
          `${step.name}: readsCoveredBy names unknown step "${name}"`
        );
      }
      if (owner.optIn || (step.land && !owner.land) || !hasRule(owner)) {
        throw new Error(
          `${step.name}: readsCoveredBy step "${name}" must be a non-optIn step with an affected rule in the same or broader tier`
        );
      }
      return owner;
    });
    const { complete, git, lines, tools, touched } = await traceStep(step, {
      cores,
      preload,
      realRoot,
      root,
    });
    const used = new Set();
    const probed = [];
    const gaps = [];
    const counts = { ignored: 0, missing: 0, tracked: 0 };
    const checkTracked = hasRule(step);
    for (const [file, { by, how }] of touched) {
      const kind = kindOf(file);
      if (kind) counts[kind] += 1;
      if (
        kind === 'tracked' &&
        checkTracked &&
        !reaches(step, file, how) &&
        !coveredBySteps.some((owner) => reaches(owner, file, how))
      ) {
        if (how === 'reads') {
          gaps.push(
            `${step.name}: its rule misses ${file}, which ${by} reads; add ${file} (or its directory) to the step's affected rule in tooling/scripts/check.mjs`
          );
        } else {
          probed.push(file);
        }
      } else if (kind === 'ignored') {
        const entry = declared.find((candidate) =>
          matchesIgnoredRead(candidate, file)
        );
        if (entry) {
          used.add(entry);
        } else {
          gaps.push(
            `${step.name}: ${by} ${how} ${file}, which git ignores, so no record covers it; list it in the step's ignoredReads with why it cannot make a pass stale, or drop the step's key`
          );
        }
      }
    }
    // A folder no build has written yet holds nothing to read, so listing it
    // is stale only when it already existed before the step ran.
    if (complete) {
      for (const entry of declared.filter(
        (candidate) =>
          !used.has(candidate) &&
          (candidate instanceof RegExp || existedBefore.has(candidate))
      )) {
        gaps.push(
          `${step.name}: ignoredReads lists ${entry}, which it no longer reads; remove ${entry} from ignoredReads in tooling/scripts/check.mjs`
        );
      }
    }
    if (step.filesOnly && git.size > 0) {
      gaps.push(
        `${step.name}: runs git ${[...git].join(', ')}, which can read HEAD or the index, but is filesOnly, so a commit that changes no file keeps its pass; drop filesOnly from the step in tooling/scripts/check.mjs`
      );
    }
    const probe =
      probed.length > 0
        ? `${step.name}: its rule misses ${probed.length} paths its scripts only probe, such as ${probed.slice(0, 3).join(', ')}`
        : null;
    lines.push(
      `[step-reads] ${step.name}: ${counts.tracked} tracked, ${counts.ignored} ignored and ${counts.missing} missing paths${tools.size > 0 ? `; not traced: ${[...tools].join(', ')}` : ''}${git.size > 0 ? `; git ${[...git].join(', ')}${step.filesOnly ? ' (filesOnly)' : ''}` : ''}`
    );
    for (const line of lines) console.info(line);
    return { gaps, probe };
  };
};
