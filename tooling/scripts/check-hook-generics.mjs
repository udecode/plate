#!/usr/bin/env node
// TypeScript 7 exposes its checker only under `typescript/unstable/*`, so this
// gate uses the stable TypeScript 6 API.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { SUBPATH_SOURCE_MAP } from '../../packages/platejs/scripts/build-vnext.mjs';
import {
  entrypointDags,
  getPublicEntrypointRuntimeRows,
} from '../entrypoints/entrypoint-dag.mjs';
import { classifyPackageFile } from '../entrypoints/entrypoint-turbo.mjs';
import {
  enforceBaseline,
  groupFindings,
  readBaseline,
} from './finding-baseline.mjs';
import { analyzeHookGenericsFast } from './hook-generics/ast-analyzer.mjs';
import { runTypeCheckerFallback } from './hook-generics/ts-fallback.mjs';

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const PACKAGES = new Set(['platejs']);

const SCHEMALESS_VALUE_GENERICS = new Set([
  'packages/platejs/src/subpaths/editor/react/index.ts#useCreateEditor#_V',
  'packages/platejs/src/subpaths/editor/react/index.ts#useCreateEditor#_TValue',
]);

const BASELINE = 'tooling/scripts/check-hook-generics-baseline.json';
const RULE = 'hook-generics';

export function findHookGenerics({
  compilerOptions,
  entrypoints,
  exemptions = SCHEMALESS_VALUE_GENERICS,
  forceTypeChecker = false,
  repoRoot,
}) {
  let problems = [];
  let findings = [];
  let sources = [];
  let judgedKeys = new Set();
  let stats = {
    entrypoints: 0,
    hooks: 0,
    signatures: 0,
    tsFallbacks: 0,
    typeParameters: 0,
  };

  if (forceTypeChecker) {
    for (const { source, specifier } of entrypoints) {
      if (!source || !existsSync(source)) {
        problems.push(`${specifier}: no source file`);
      } else {
        sources.push({ source, specifier });
        stats.entrypoints += 1;
      }
    }
  } else {
    ({
      fallbackEntrypoints: sources,
      findings,
      judgedKeys,
      problems,
      stats,
    } = analyzeHookGenericsFast({
      compilerOptions,
      entrypoints,
      exemptions,
      repoRoot,
      rule: RULE,
      ts,
    }));
  }

  if (sources.length > 0) {
    runTypeCheckerFallback({
      compilerOptions,
      exemptions,
      findings,
      judgedKeys,
      problems,
      repoRoot,
      rule: RULE,
      sources,
      stats,
      ts,
    });
  }

  return { findings, problems, stats };
}

const resolveEntrypointSource = (repoRoot, paths, specifier) => {
  const mapped = paths[specifier]?.[0];
  if (mapped) return path.resolve(repoRoot, mapped);

  if (specifier === 'platejs' || specifier.startsWith('platejs/')) {
    const subpath =
      specifier === 'platejs' ? '.' : `./${specifier.slice('platejs/'.length)}`;
    const vnextRelative = SUBPATH_SOURCE_MAP[subpath];
    if (vnextRelative) {
      return path.resolve(repoRoot, 'packages/platejs/src', vnextRelative);
    }
  }

  return undefined;
};

const publicEntrypoints = (repoRoot, paths) =>
  getPublicEntrypointRuntimeRows()
    .filter(
      ({ packageName, runtime }) =>
        PACKAGES.has(packageName) &&
        (runtime === 'client' || runtime === 'headless' || runtime === 'ssr')
    )
    .map(({ specifier }) => ({
      source: resolveEntrypointSource(repoRoot, paths, specifier),
      specifier,
    }));

const readCompilerOptions = (repoRoot) => {
  const configPath = path.join(repoRoot, 'tsconfig.json');
  const { config, error } = ts.readConfigFile(configPath, (file) =>
    ts.sys.readFile(file)
  );

  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }

  const { errors, options } = ts.convertCompilerOptionsFromJson(
    config.compilerOptions ?? {},
    repoRoot
  );
  if (errors.length > 0) {
    throw new Error(
      errors
        .map((diag) => ts.flattenDiagnosticMessageText(diag.messageText, '\n'))
        .join('\n')
    );
  }

  return { ...options, types: [] };
};

const affectedEntrypointsForFiles = (repoRoot, allEntrypoints, scopedFiles) => {
  const reverseDeps = { platejs: new Map() };
  for (const [ep, meta] of Object.entries(entrypointDags.platejs.entrypoints)) {
    for (const dep of meta.dependencies ?? []) {
      if (!reverseDeps.platejs.has(dep)) {
        reverseDeps.platejs.set(dep, new Set());
      }
      reverseDeps.platejs.get(dep).add(ep);
    }
  }

  const plateReached = new Set();
  const plateQueue = [];

  for (const rel of scopedFiles) {
    const normalized = path
      .relative(repoRoot, path.resolve(repoRoot, rel))
      .split(path.sep)
      .join('/');
    if (normalized.startsWith('packages/platejs/src/')) {
      const ep = classifyPackageFile(
        'platejs',
        path.join(repoRoot, normalized)
      );
      if (!ep) return null;
      plateQueue.push(ep);
    }
  }

  while (plateQueue.length > 0) {
    const ep = plateQueue.pop();
    if (plateReached.has(ep)) continue;
    plateReached.add(ep);
    for (const next of reverseDeps.platejs.get(ep) ?? []) {
      plateQueue.push(next);
    }
  }

  const wanted = new Set(
    [...plateReached].map((ep) => (ep === 'root' ? 'platejs' : `platejs/${ep}`))
  );
  return allEntrypoints.filter(({ source, specifier }) => {
    if (wanted.has(specifier)) return true;
    if (
      source &&
      (specifier === 'platejs' || specifier.startsWith('platejs/'))
    ) {
      const sourceEp = classifyPackageFile('platejs', source);
      return Boolean(sourceEp && plateReached.has(sourceEp));
    }
    return false;
  });
};

const main = () => {
  const repoRoot = path.resolve(import.meta.dirname, '../..');
  const argv = process.argv.slice(2);
  let scopedFiles = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--files') {
      scopedFiles ??= [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        i += 1;
        scopedFiles.push(argv[i]);
      }
    }
  }
  const compilerOptions = readCompilerOptions(repoRoot);
  const allEntrypoints = publicEntrypoints(
    repoRoot,
    compilerOptions.paths ?? {}
  );
  const entrypoints =
    scopedFiles !== null
      ? (affectedEntrypointsForFiles(repoRoot, allEntrypoints, scopedFiles) ??
        allEntrypoints)
      : allEntrypoints;

  if (scopedFiles !== null && entrypoints.length === 0) {
    return;
  }

  const { findings, problems } = findHookGenerics({
    compilerOptions,
    entrypoints,
    repoRoot,
  });

  if (allEntrypoints.length === 0) {
    problems.push(
      'no public entrypoints found for plitejs or platejs (check tsconfig.json paths and packages/{plitejs,platejs}/package.json exports)'
    );
  }
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exitCode = 1;
    return;
  }

  const known = readBaseline(BASELINE)[RULE] ?? {};
  let foundByRule = { [RULE]: {}, ...groupFindings(findings) };

  if (scopedFiles !== null && entrypoints.length < allEntrypoints.length) {
    const scopedRelSet = new Set(
      scopedFiles.map((file) =>
        path
          .relative(repoRoot, path.resolve(repoRoot, file))
          .split(path.sep)
          .join('/')
      )
    );
    const merged = {};
    for (const [file, identities] of Object.entries(known)) {
      if (!scopedRelSet.has(file)) {
        merged[file] = identities;
      }
    }
    for (const [file, identities] of Object.entries(foundByRule[RULE] ?? {})) {
      if (identities.length > 0) {
        merged[file] = identities;
      }
    }
    foundByRule = { [RULE]: merged };
  }

  process.exitCode = enforceBaseline({
    file: BASELINE,
    found: foundByRule,
    lowerCommand: 'node tooling/scripts/check-hook-generics.mjs',
    mode: process.argv.includes('--check')
      ? 'check'
      : process.argv.includes('--init')
        ? 'init'
        : 'lower',
    newFindingsHelp: [
      'New caller-chosen type parameters on hooks or createEditor:',
      ...findings
        .filter((finding) => !known[finding.file]?.includes(finding.identity))
        .map(
          (finding) =>
            `- ${finding.file}:${finding.line}: ${finding.symbol} ${finding.name}: ${finding.reason}`
        ),
      'Invariant: exported client hooks and createEditor infer types from arguments/schema instead of requiring caller-chosen type parameters.',
      'Fix: remove the caller-only generic parameter or infer it from a runtime argument, then rerun node tooling/scripts/check-hook-generics.mjs --check.',
    ].join('\n'),
    rules: [RULE],
  });
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
