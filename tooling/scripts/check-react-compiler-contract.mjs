#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  enforceBaseline,
  groupFindings,
  readBaseline,
} from './finding-baseline.mjs';
import {
  auditRegistryReactSource,
  registryRoot,
  RENDER_STATE_READ,
} from './react-compiler-contract-ast.mjs';
import {
  auditCachedRegistryBailouts,
  auditCachedRegistryContract,
  auditReactCompilerBailouts,
  auditReactCompilerTextContract,
  COMPILER_BAILOUT,
} from './react-compiler-contract-bailouts.mjs';

export {
  auditCachedRegistryBailouts,
  auditReactCompilerBailouts,
  auditRegistryReactSource,
};

const repoRoot = resolve(import.meta.dirname, '../..');
const BASELINE = 'tooling/scripts/check-react-compiler-contract-baseline.json';
const skippedManifestRoots = [
  'apps/www/public/',
  'docs/transplant/',
  // Isolated non-workspace @0no-co/react-tla harness intentionally pinning React 19.3.1 alongside workspace 19.2.8.
  'tooling/formal/',
];

const walkRegistryTsFiles = (dir, relBase, out = []) => {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const nextRel = `${relBase}/${entry.name}`;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      walkRegistryTsFiles(full, nextRel, out);
    } else if (entry.isFile() && /\.tsx?$/u.test(entry.name)) {
      out.push(nextRel);
    }
  }
  return out;
};

const collectFiles = (...args) => {
  try {
    return execFileSync('rg', ['--files', ...args], {
      cwd: repoRoot,
      encoding: 'utf-8',
    })
      .trim()
      .split('\n')
      .filter(Boolean)
      .sort();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const paths = [];
  const globs = [];

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '-g' && index + 1 < args.length) {
      globs.push(args[index + 1]);
      index += 1;
    } else {
      paths.push(args[index]);
    }
  }

  const patterns = globs.map((glob) => {
    const escaped = glob
      .replaceAll(/[.+^${}()|[\]\\]/gu, '\\$&')
      .replaceAll('*', '[^/]*');

    return new RegExp(`(?:^|/)${escaped}$`, 'u');
  });

  return execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...paths],
    {
      cwd: repoRoot,
      encoding: 'utf-8',
    }
  )
    .trim()
    .split('\n')
    .filter(
      (file) =>
        Boolean(file) &&
        (patterns.length === 0 ||
          patterns.some((pattern) => pattern.test(file)))
    )
    .sort();
};

function auditReactCompilerContract() {
  const registryFiles = walkRegistryTsFiles(
    resolve(repoRoot, 'apps/www/src/registry'),
    'apps/www/src/registry'
  ).sort((a, b) => a.localeCompare(b));
  const { bailoutIssues, registryIssues } = auditCachedRegistryContract(
    registryFiles,
    repoRoot
  );
  const manifestFiles = collectFiles('-g', 'package.json').filter(
    (file) => !skippedManifestRoots.some((root) => file.startsWith(root))
  );
  const textIssues = auditReactCompilerTextContract({
    appConfigs: [
      {
        file: 'apps/www/next.config.ts',
        name: 'www',
        source: readFileSync(
          resolve(repoRoot, 'apps/www/next.config.ts'),
          'utf-8'
        ),
      },
      {
        file: 'apps/plite/next.config.ts',
        name: 'Plite',
        source: readFileSync(
          resolve(repoRoot, 'apps/plite/next.config.ts'),
          'utf-8'
        ),
      },
    ],
    lintConfig: {
      file: 'oxlint.config.ts',
      source: readFileSync(resolve(repoRoot, 'oxlint.config.ts'), 'utf-8'),
    },
    lockfile: {
      file: 'pnpm-lock.yaml',
      source: readFileSync(resolve(repoRoot, 'pnpm-lock.yaml'), 'utf-8'),
    },
    manifests: manifestFiles.map((file) => ({
      file,
      source: readFileSync(resolve(repoRoot, file), 'utf-8'),
    })),
  });

  return {
    fileCount: registryFiles.length + manifestFiles.length + 3,
    issues: [...registryIssues, ...bailoutIssues, ...textIssues],
  };
}

const formatIssue = (issue) =>
  `- ${issue.file}:${issue.line}:${issue.column}: ${issue.reason}`;

function resolveScopedRegistryFiles(explicitFiles) {
  if (!Array.isArray(explicitFiles) || explicitFiles.length === 0) return null;
  const scoped = [];
  for (const rawFile of explicitFiles) {
    const rel = (isAbsolute(rawFile) ? relative(repoRoot, rawFile) : rawFile)
      .split(sep)
      .join('/')
      .replace(/^\.\//u, '');
    if (!rel.startsWith(registryRoot) || !/\.tsx?$/u.test(rel)) {
      return null;
    }
    if (existsSync(resolve(repoRoot, rel))) {
      scoped.push(rel);
    }
  }
  return [...new Set(scoped)].sort((a, b) => a.localeCompare(b));
}

export function auditScopedRegistryFiles(explicitFiles) {
  const scopedFiles = resolveScopedRegistryFiles(explicitFiles);
  if (scopedFiles === null) return null;
  const { bailoutIssues, registryIssues } = auditCachedRegistryContract(
    scopedFiles,
    repoRoot,
    { partial: true }
  );
  return {
    fileCount: scopedFiles.length,
    issues: [...registryIssues, ...bailoutIssues],
  };
}

function runAudit() {
  const explicitFiles = process.argv
    .slice(2)
    .filter((arg) => !arg.startsWith('-'));
  const isCheck = process.argv.includes('--check');
  const scopedResult =
    isCheck && explicitFiles.length > 0
      ? auditScopedRegistryFiles(explicitFiles)
      : null;
  const isScoped = scopedResult !== null;
  const { fileCount, issues } = scopedResult ?? auditReactCompilerContract();
  const baselinedRules = new Set([RENDER_STATE_READ, COMPILER_BAILOUT]);
  const baselined = issues.filter((issue) => baselinedRules.has(issue.rule));
  const failures = issues.filter((issue) => !baselinedRules.has(issue.rule));

  if (failures.length > 0) {
    console.error('React Compiler contract audit failed:');
    console.error(failures.map(formatIssue).join('\n'));
    console.error(
      'Invariant: copied editor UI must read reactive editor/plugin state through hooks or event handlers, never directly during render.'
    );
    console.error(
      'Fix: replace direct render-time state reads with a selector hook or move the read into an event handler/effect, then rerun node tooling/scripts/check-react-compiler-contract.mjs --check.'
    );
    process.exit(1);
  }

  const baselineData = readBaseline(BASELINE);
  const unknown = baselined.filter(
    (issue) => !baselineData[issue.rule]?.[issue.file]?.includes(issue.identity)
  );
  process.exitCode = enforceBaseline({
    file: BASELINE,
    found: {
      [COMPILER_BAILOUT]: {},
      [RENDER_STATE_READ]: {},
      ...groupFindings(baselined),
    },
    lowerCommand: 'node tooling/scripts/check-react-compiler-contract.mjs',
    mode: isScoped
      ? 'light'
      : isCheck
        ? 'check'
        : process.argv.includes('--init')
          ? 'init'
          : 'lower',
    newFindingsHelp: [
      'New React Compiler contract findings in shipped registry UI/hooks:',
      ...unknown.map(formatIssue),
      'Invariant: shipped registry components and hooks must compile cleanly under React Compiler without render-time reads or silent bailouts (use explicit "use no memo" only for justified opt-outs).',
      'Fix: resolve the render read or compiler bailout and rerun node tooling/scripts/check-react-compiler-contract.mjs --check.',
    ].join('\n'),
    rules: [RENDER_STATE_READ, COMPILER_BAILOUT],
  });
  if (process.exitCode === 0) {
    console.log(`React Compiler contract audit passed (${fileCount} files).`);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runAudit();
}
