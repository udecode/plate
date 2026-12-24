import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

import { lineIdentity } from './finding-baseline.mjs';
import { privatePaths } from './private-files.mjs';
import {
  collectNoMemoLineRanges,
  copiedUiRoot,
  registryHooksRoot,
} from './react-compiler-contract-ast.mjs';

export const COMPILER_BAILOUT = 'react-compiler-bailout';

const exactReactVersion = '19.2.8';
const TEST_FILE_RE =
  /(?:\.(?:spec|test)\.[cm]?[jt]sx?|-test-support\.[cm]?[jt]sx?)$/u;

let cachedCompilerRuntime = null;
const loadReactCompilerRuntime = (repoRoot) => {
  if (cachedCompilerRuntime) return cachedCompilerRuntime;
  const rootRequire = createRequire(resolve(repoRoot, 'package.json'));
  const platePkg = resolve(repoRoot, 'packages/platejs/package.json');
  const babelRequire = existsSync(platePkg)
    ? createRequire(platePkg)
    : rootRequire;
  const babel = babelRequire('@babel/core');
  const compiler = rootRequire('babel-plugin-react-compiler');
  const babelVersion = babel.version ?? 'unknown';
  const compilerVersion =
    rootRequire('babel-plugin-react-compiler/package.json').version ??
    'unknown';
  cachedCompilerRuntime = { babel, babelVersion, compiler, compilerVersion };
  return cachedCompilerRuntime;
};

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const resolveBailoutCachePath = (repoRoot) => {
  try {
    const common = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: repoRoot, encoding: 'utf-8' }
    ).trim();
    if (common) {
      return resolve(common, 'plate-cache/react-compiler-bailouts.json');
    }
  } catch {
    // Fall back to workspace node_modules cache outside git checkouts.
  }
  return resolve(
    repoRoot,
    'node_modules/.cache/plate-react-compiler-bailouts.json'
  );
};

export function auditReactCompilerBailouts(
  source,
  file = 'fixture.tsx',
  repoRoot = resolve(import.meta.dirname, '../..')
) {
  if (
    (!file.startsWith(copiedUiRoot) && !file.startsWith(registryHooksRoot)) ||
    TEST_FILE_RE.test(file)
  ) {
    return [];
  }
  const optOutRanges = collectNoMemoLineRanges(source, file);
  if (
    optOutRanges.some(
      ([start, end]) => start === 1 && end === Number.POSITIVE_INFINITY
    )
  ) {
    return [];
  }
  const { babel, compiler } = loadReactCompilerRuntime(repoRoot);
  const isTsx = file.endsWith('.tsx') || file.endsWith('.jsx');
  const issues = [];
  babel.transformSync(source, {
    ast: false,
    babelrc: false,
    code: false,
    configFile: false,
    filename: file,
    parserOpts: {
      plugins: isTsx
        ? [
            'decorators-legacy',
            'importAttributes',
            'jsx',
            ['typescript', { isTSX: true }],
          ]
        : ['decorators-legacy', 'importAttributes', 'typescript'],
      sourceType: 'module',
    },
    plugins: [
      [
        compiler,
        {
          logger: {
            logEvent(_filename, event) {
              if (
                event.kind !== 'CompileError' &&
                event.kind !== 'PipelineError'
              ) {
                return;
              }
              const loc = event.detail?.loc?.start ?? event.fnLoc?.start;
              const line = loc?.line ?? 1;
              if (
                optOutRanges.some(
                  ([start, end]) => line >= start && line <= end
                )
              ) {
                return;
              }
              const column = loc?.column === undefined ? 1 : loc.column + 1;
              const reason = String(
                event.detail?.reason ?? event.data ?? event.kind
              ).replaceAll(/\s+/gu, ' ');
              issues.push({
                column,
                file,
                identity: lineIdentity(source, line),
                line,
                reason: `React Compiler bailout: ${reason}`,
                rule: COMPILER_BAILOUT,
              });
            },
          },
          target: '19',
        },
      ],
    ],
  });
  return issues;
}

export function auditCachedRegistryBailouts(
  registryFiles,
  repoRoot,
  { partial = false } = {}
) {
  const targets = registryFiles.filter(
    (file) =>
      (file.startsWith(copiedUiRoot) || file.startsWith(registryHooksRoot)) &&
      !TEST_FILE_RE.test(file)
  );
  if (targets.length === 0) return [];
  const hidden = privatePaths(repoRoot, targets);
  const publicTargets = targets.filter((file) => !hidden.has(file));
  if (publicTargets.length === 0) return [];

  const { babelVersion, compilerVersion } = loadReactCompilerRuntime(repoRoot);
  const cachePath = resolveBailoutCachePath(repoRoot);
  let cache = { babelVersion, compilerVersion, files: {} };
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf-8'));
    if (
      raw?.babelVersion === babelVersion &&
      raw?.compilerVersion === compilerVersion &&
      raw?.files &&
      typeof raw.files === 'object'
    ) {
      cache = raw;
    }
  } catch {
    // Cache miss or corrupt cache rebuilds cleanly below.
  }

  let dirty = false;
  const issues = [];
  const nextFiles = partial ? { ...cache.files } : {};
  for (const file of publicTargets) {
    const source = readFileSync(resolve(repoRoot, file), 'utf-8');
    const hash = sha256(source);
    const hit = cache.files[file];
    if (hit && hit.sha256 === hash && Array.isArray(hit.issues)) {
      nextFiles[file] = hit;
      issues.push(...hit.issues);
    } else {
      const fileIssues = auditReactCompilerBailouts(source, file, repoRoot);
      nextFiles[file] = { issues: fileIssues, sha256: hash };
      issues.push(...fileIssues);
      dirty = true;
    }
  }

  if (dirty) {
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      const tmp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(
        tmp,
        `${JSON.stringify({ babelVersion, compilerVersion, files: nextFiles })}\n`
      );
      renameSync(tmp, cachePath);
    } catch {
      // Cache persistence is best-effort; audit results remain authoritative.
    }
  }
  return issues;
}

export function auditReactCompilerTextContract({
  appConfigs,
  lintConfig,
  lockfile,
  manifests,
}) {
  const issues = [];
  const report = (file, reason) =>
    issues.push({ column: 1, file, line: 1, reason });

  if (lintConfig) {
    const enabledReactRules = [
      'react/display-name',
      'react/immutability',
      'react/preserve-manual-memoization',
      'react/refs',
      'react/set-state-in-effect',
      'react/use-memo',
    ];
    const disabledCompilerRules = [
      ...lintConfig.source.matchAll(
        /['"]react\/(immutability|refs|set-state-in-effect|use-memo)['"]\s*:\s*['"]off['"]/g
      ),
    ];

    if (disabledCompilerRules.length > 0) {
      report(
        lintConfig.file,
        'React Compiler lint rules (immutability, refs, set-state-in-effect, use-memo) must not be disabled'
      );
    }
    for (const rule of enabledReactRules) {
      const escapedRule = rule.replace('/', '\\/');

      if (
        !new RegExp(`['"]${escapedRule}['"]\\s*:\\s*['"]error['"]`).test(
          lintConfig.source
        )
      ) {
        report(lintConfig.file, `${rule} must be explicitly enabled`);
      }
    }
    if (
      !/['"]react-doctor\/react-compiler-no-manual-memoization['"]\s*:\s*['"]off['"]/.test(
        lintConfig.source
      )
    ) {
      report(
        lintConfig.file,
        'the React Doctor manual-memoization ban must remain disabled'
      );
    }
  }

  for (const manifest of manifests) {
    const json = JSON.parse(manifest.source);
    for (const field of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
    ]) {
      const dependencies = json[field] ?? {};
      if ('react-compiler-runtime' in dependencies) {
        report(
          manifest.file,
          `React 19 manifests must not depend on react-compiler-runtime (${field})`
        );
      }
      for (const name of ['react', 'react-dom']) {
        const version = dependencies[name];
        if (
          /^\d+\.\d+\.\d+$/.test(version ?? '') &&
          version !== exactReactVersion
        ) {
          report(
            manifest.file,
            `exact ${name} versions must be ${exactReactVersion}, found ${version}`
          );
        }
      }
    }
  }

  if (lockfile.source.includes('react-compiler-runtime')) {
    report(
      lockfile.file,
      'the lockfile must not retain react-compiler-runtime'
    );
  }

  for (const appConfig of appConfigs) {
    for (const [pattern, reason] of [
      [/\breactCompiler:\s*true\b/, 'must enable React Compiler'],
      [
        /\bturbopackRustReactCompiler:\s*true\b/,
        'must enable the Turbopack Rust React Compiler',
      ],
      [/\btypedRoutes:\s*true\b/, 'must enable typed routes'],
      [
        /\bturbopack\s*:[\s\S]{0,600}?\broot\s*:/,
        'must declare the Turbopack repository root',
      ],
    ]) {
      if (!pattern.test(appConfig.source)) {
        report(appConfig.file, `${appConfig.name} ${reason}`);
      }
    }
  }

  return issues;
}
