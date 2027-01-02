import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { trackedFiles } from '../private-files.mjs';
import { leaves, toolOf } from './trace.mjs';

const matchesPath = (prefix, file) =>
  prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix;

const fallbackCommandTokens = (command) =>
  new Set(
    String(command ?? '')
      .split(/[\s"'`;&|()]+/u)
      .filter(Boolean)
      .map((token) => path.basename(token))
  );

const CODE_RE = /\.(?:[cm]?[jt]sx?|sh)$/u;
const TEST_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const SCRIPT_TOKEN_RE = /\.[cm]?[jt]sx?$/u;
const GENERIC_AGENT_BASENAMES = new Set([
  'index.js',
  'index.mjs',
  'index.ts',
  'package.json',
  'tsconfig.json',
]);
const TEST_SUITE_RUNNERS = new Set([
  'tooling/scripts/test-suite.mjs',
  'tooling/scripts/test-suite/test-suite-jobs.mjs',
]);
const RESOLVE_EXTS = [
  '',
  '.mjs',
  '.js',
  '.ts',
  '.mts',
  '.tsx',
  '.cjs',
  '.json',
];
const INDEX_FILES = [
  'index.mjs',
  'index.js',
  'index.ts',
  'index.mts',
  'index.tsx',
];

const isToolingReachableScript = (rel) =>
  CODE_RE.test(rel) &&
  !TEST_RE.test(rel) &&
  (rel.startsWith('tooling/scripts/') ||
    rel.startsWith('tooling/entrypoints/') ||
    (rel.startsWith('.agents/') &&
      !GENERIC_AGENT_BASENAMES.has(path.basename(rel))));

const isTestSuiteNonRunnerSource = (rel) =>
  rel === 'tooling/entrypoints/entrypoint-dag.mjs' ||
  rel.startsWith('tooling/entrypoints/dag/');

/**
 * Strip `//` and `/*` comments while keeping string and template literal
 * contents intact so regex import extraction ignores commented-out imports.
 */
const stripComments = (source) => {
  let out = '';
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n') {
        lineComment = false;
        out += '\n';
      }
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i += 1;
        out += ' ';
      } else if (ch === '\n') {
        out += '\n';
      }
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    }
    out += ch;
  }
  return out;
};

const isAllTypeNamedClause = (clause) => {
  const trimmed = clause.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return true;
  return inner
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .every((part) => /^type\s+/u.test(part));
};

const FROM_IMPORT_RE =
  /\b(?:import|export)\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gu;
const SIDE_EFFECT_IMPORT_RE = /(?:^|[;\n])\s*import\s+['"]([^'"]+)['"]/gu;
const DYNAMIC_CALL_RE = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/gu;

export const extractRuntimeSpecifiers = (source) => {
  const cleaned = stripComments(source);
  const specifiers = new Set();

  for (const match of cleaned.matchAll(FROM_IMPORT_RE)) {
    const [, typeKw, clause, spec] = match;
    if (typeKw) continue;
    if (clause.includes(';')) continue;
    if (isAllTypeNamedClause(clause)) continue;
    specifiers.add(spec);
  }
  for (const match of cleaned.matchAll(SIDE_EFFECT_IMPORT_RE)) {
    specifiers.add(match[1]);
  }
  for (const match of cleaned.matchAll(DYNAMIC_CALL_RE)) {
    specifiers.add(match[1]);
  }
  return [...specifiers];
};

const isRegularFile = (absPath) => {
  const st = statSync(absPath, { throwIfNoEntry: false });
  return Boolean(st?.isFile());
};

const resolveCandidateBase = (root, fromAbs, specifier) => {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    return path.resolve(path.dirname(fromAbs), specifier);
  }
  if (specifier.startsWith('@/')) {
    const relFrom = path.relative(root, fromAbs).replaceAll('\\', '/');
    if (relFrom.startsWith('apps/www/')) {
      return path.resolve(root, 'apps/www/src', specifier.slice(2));
    }
  }
  return null;
};

const resolveLocalSpecifier = (root, fromAbs, specifier) => {
  const base = resolveCandidateBase(root, fromAbs, specifier);
  if (!base) return null;

  const candidates = [];
  for (const ext of RESOLVE_EXTS) candidates.push(`${base}${ext}`);
  if (base.endsWith('.js')) {
    candidates.push(base.replace(/\.js$/u, '.ts'));
    candidates.push(base.replace(/\.js$/u, '.tsx'));
  } else if (base.endsWith('.mjs')) {
    candidates.push(base.replace(/\.mjs$/u, '.mts'));
  } else if (base.endsWith('.cjs')) {
    candidates.push(base.replace(/\.cjs$/u, '.cts'));
  }
  for (const indexFile of INDEX_FILES) {
    candidates.push(path.join(base, indexFile));
  }

  for (const candidate of candidates) {
    if (isRegularFile(candidate)) return candidate;
  }
  return null;
};

const extractLeafScripts = (root, step) => {
  const entries = [];
  for (const { command, dir } of leaves(root, step.readsRun ?? step.run)) {
    if (toolOf(command)) continue;
    const tokens = command.split(/\s+/u);
    const scriptToken = tokens
      .slice(1)
      .find((token) => !token.startsWith('-') && SCRIPT_TOKEN_RE.test(token));
    if (!scriptToken) continue;
    const abs = path.resolve(root, dir, scriptToken);
    if (existsSync(abs)) {
      entries.push({
        abs,
        rel: path.relative(root, abs).replaceAll('\\', '/'),
      });
    }
  }
  return entries;
};

export const createStaticImportAnalyzer = ({
  commandTokens = fallbackCommandTokens,
  root,
}) => {
  const depsCache = new Map();

  const directDepsOf = (absPath) => {
    let deps = depsCache.get(absPath);
    if (deps) return deps;
    deps = [];
    if (!absPath.endsWith('.json')) {
      try {
        const text = readFileSync(absPath, 'utf-8');
        for (const specifier of extractRuntimeSpecifiers(text)) {
          const resolved = resolveLocalSpecifier(root, absPath, specifier);
          if (resolved) deps.push(resolved);
        }
      } catch {
        // Ignore unreadable files; runtime checks handle them.
      }
    }
    depsCache.set(absPath, deps);
    return deps;
  };

  /**
   * Walk static runtime imports from `step`'s entry scripts.
   * Tracks `by` (entry script rel path) and `viaToolingChain` (whether there
   * exists an import chain from a `step.run` tooling entry script staying
   * strictly inside `isToolingReachableScript`, which `calls(step)` already
   * covers without calling `toolingReach`).
   */
  const analyzeStep = (step) => {
    const entries = extractLeafScripts(root, step);
    const runTokens = step.onlyAffectedFiles
      ? new Set()
      : commandTokens(step.run);
    const imports = new Map();
    const toolingCovered = new Set();

    for (const entry of entries) {
      const entryViaTooling =
        !step.onlyAffectedFiles &&
        isToolingReachableScript(entry.rel) &&
        runTokens.has(path.basename(entry.rel));

      const stack = [{ abs: entry.abs, viaTooling: entryViaTooling }];
      const visitedNormal = new Set();
      const visitedTooling = new Set();

      while (stack.length > 0) {
        const { abs, viaTooling } = stack.pop();
        if (viaTooling) {
          if (visitedTooling.has(abs)) continue;
          visitedTooling.add(abs);
        } else {
          if (visitedNormal.has(abs) || visitedTooling.has(abs)) continue;
          visitedNormal.add(abs);
        }

        const rel = path.relative(root, abs).replaceAll('\\', '/');
        if (!imports.has(rel)) imports.set(rel, { by: entry.rel });
        if (viaTooling) toolingCovered.add(rel);

        for (const depAbs of directDepsOf(abs)) {
          const depRel = path.relative(root, depAbs).replaceAll('\\', '/');
          const nextViaTooling =
            viaTooling &&
            isToolingReachableScript(depRel) &&
            !(
              TEST_SUITE_RUNNERS.has(rel) && isTestSuiteNonRunnerSource(depRel)
            );
          stack.push({ abs: depAbs, viaTooling: nextViaTooling });
        }
      }
    }

    return { imports, toolingCovered };
  };

  return { analyzeStep };
};

const directAffectedHit = (step, file) => {
  if (!step.affected) return true;
  const hit = step.affected([file], []);
  return Array.isArray(hit) ? hit.length > 0 : Boolean(hit);
};

export const checkStaticStepImports = ({ checkModule, root, steps }) => {
  const {
    commandTokens = fallbackCommandTokens,
    GLOBAL_PATHS: globalPaths = ['package.json'],
    planAffected,
    planStepAffected,
    steps: allSteps,
  } = checkModule;
  const tracked = new Set(trackedFiles(root, { untracked: true }));
  const analyzer = createStaticImportAnalyzer({ commandTokens, root });
  const gaps = [];

  const slowReaches = (step, file) => {
    if (planStepAffected) {
      return Boolean(planStepAffected(step, [file], []));
    }
    return planAffected([file], []).some(
      ({ command, step: planned }) => command && planned.name === step.name
    );
  };

  const hasRule = (step) => slowReaches(step, 'package.json');

  for (const step of steps) {
    if (!hasRule(step)) continue;
    const coveredBySteps = (step.readsCoveredBy ?? [])
      .map((name) => allSteps.find((candidate) => candidate.name === name))
      .filter(Boolean);
    const { imports, toolingCovered } = analyzer.analyzeStep(step);

    for (const [rel, { by }] of imports) {
      if (!tracked.has(rel)) continue;
      if (toolingCovered.has(rel)) continue;
      if (
        !step.onlyAffectedFiles &&
        globalPaths.some((globalPath) => matchesPath(globalPath, rel))
      ) {
        continue;
      }
      if (directAffectedHit(step, rel)) continue;
      if (coveredBySteps.some((owner) => directAffectedHit(owner, rel))) {
        continue;
      }
      if (slowReaches(step, rel)) continue;
      if (coveredBySteps.some((owner) => slowReaches(owner, rel))) continue;
      gaps.push(
        `${step.name}: its rule misses ${rel}, which ${by} imports; add ${rel} (or its directory) to the step's affected rule in tooling/scripts/check.mjs`
      );
    }
  }

  return { gaps };
};
