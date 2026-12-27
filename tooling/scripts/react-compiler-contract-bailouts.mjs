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
import { privatePaths, resolveGitCommonDirFs } from './private-files.mjs';
import {
  auditRegistryReactSource,
  collectNoMemoLineRanges,
  copiedUiRoot,
  isStaticRenderer,
  registryHooksRoot,
} from './react-compiler-contract-ast.mjs';

export const COMPILER_BAILOUT = 'react-compiler-bailout';

const exactReactVersion = '19.2.8';
const CONTRACT_CACHE_SCHEMA_VERSION = 2;
const TEST_FILE_RE =
  /(?:\.(?:spec|test)\.[cm]?[jt]sx?|-test-support\.[cm]?[jt]sx?)$/u;

let cachedCompilerVersions = null;
const readReactCompilerVersions = (repoRoot) => {
  if (cachedCompilerVersions) return cachedCompilerVersions;
  const rootRequire = createRequire(resolve(repoRoot, 'package.json'));
  const platePkg = resolve(repoRoot, 'packages/platejs/package.json');
  const babelRequire = existsSync(platePkg)
    ? createRequire(platePkg)
    : rootRequire;
  const babelVersion =
    babelRequire('@babel/core/package.json').version ?? 'unknown';
  const compilerVersion =
    rootRequire('babel-plugin-react-compiler/package.json').version ??
    'unknown';
  cachedCompilerVersions = { babelVersion, compilerVersion };
  return cachedCompilerVersions;
};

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
  const { babelVersion, compilerVersion } = readReactCompilerVersions(repoRoot);
  cachedCompilerRuntime = { babel, babelVersion, compiler, compilerVersion };
  return cachedCompilerRuntime;
};

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const isBailoutTarget = (file) =>
  (file.startsWith(copiedUiRoot) || file.startsWith(registryHooksRoot)) &&
  !TEST_FILE_RE.test(file);

const resolveContractCachePath = (repoRoot) => {
  const common = resolveGitCommonDirFs(repoRoot);
  if (common) {
    return resolve(common, 'plate-cache/react-compiler-contract.json');
  }
  return resolve(
    repoRoot,
    'node_modules/.cache/plate-react-compiler-contract.json'
  );
};

let cachedAnalyzerHashes = null;
const readAnalyzerHashes = () => {
  if (cachedAnalyzerHashes) return cachedAnalyzerHashes;
  const astHash = sha256(
    `${readFileSync(
      resolve(import.meta.dirname, 'react-compiler-contract-ast.mjs'),
      'utf-8'
    )}\0${readFileSync(
      resolve(import.meta.dirname, 'react-compiler-contract-state-reads.mjs'),
      'utf-8'
    )}`
  );
  const bailoutHash = sha256(
    readFileSync(
      resolve(import.meta.dirname, 'react-compiler-contract-bailouts.mjs'),
      'utf-8'
    )
  );
  cachedAnalyzerHashes = { astHash, bailoutHash };
  return cachedAnalyzerHashes;
};

export function auditReactCompilerBailouts(
  source,
  file = 'fixture.tsx',
  repoRoot = resolve(import.meta.dirname, '../..')
) {
  if (!isBailoutTarget(file)) {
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
  const usesStaticKit = source.includes('platejs/static');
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
              // The HTML writer invokes nested JSX helpers outside React too.
              const staticCache =
                usesStaticKit &&
                event.kind === 'CompileSuccess' &&
                event.memoSlots > 0 &&
                (isStaticRenderer(file) || event.fnName?.endsWith('Static'));
              if (
                !staticCache &&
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
              if (staticCache) {
                issues.push({
                  column,
                  file,
                  line,
                  reason: `React Compiler injects useMemoCache into ${event.fnName}. Add "use no memo" to the static renderer module or function so platejs/static can call it outside React.`,
                  rule: 'static-renderer-cache',
                });
                return;
              }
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

const readContractCache = (cachePath, versions, hashes) => {
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf-8'));
    if (
      raw?.schemaVersion === CONTRACT_CACHE_SCHEMA_VERSION &&
      raw?.files &&
      typeof raw.files === 'object'
    ) {
      return {
        astValid: raw.astHash === hashes.astHash,
        bailoutValid:
          raw.bailoutHash === hashes.bailoutHash &&
          raw.babelVersion === versions.babelVersion &&
          raw.compilerVersion === versions.compilerVersion,
        files: raw.files,
      };
    }
  } catch {
    // Seed bailouts from legacy v1 cache when upgrading to avoid a one-time cold Babel rebuild.
    try {
      const legacyPath = cachePath.replace(
        'react-compiler-contract.json',
        'react-compiler-bailouts.json'
      );
      if (legacyPath !== cachePath && existsSync(legacyPath)) {
        const legacy = JSON.parse(readFileSync(legacyPath, 'utf-8'));
        if (
          legacy?.babelVersion === versions.babelVersion &&
          legacy?.compilerVersion === versions.compilerVersion &&
          legacy?.files &&
          typeof legacy.files === 'object'
        ) {
          const seeded = {};
          for (const [file, entry] of Object.entries(legacy.files)) {
            if (entry?.sha256 && Array.isArray(entry.issues)) {
              seeded[file] = {
                bailoutIssues: entry.issues,
                sha256: entry.sha256,
              };
            }
          }
          return { astValid: false, bailoutValid: true, files: seeded };
        }
      }
    } catch {
      // Cache miss or corrupt cache rebuilds cleanly below.
    }
  }
  return { astValid: false, bailoutValid: false, files: {} };
};

const writeContractCache = (cachePath, payload) => {
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(payload)}\n`);
    renameSync(tmp, cachePath);
  } catch {
    // Cache persistence is best-effort; audit results remain authoritative.
  }
};

export function auditCachedRegistryContract(
  registryFiles,
  repoRoot,
  { partial = false } = {}
) {
  if (registryFiles.length === 0) {
    return { bailoutIssues: [], registryIssues: [] };
  }
  const bailoutTargets = registryFiles.filter(isBailoutTarget);
  const hidden =
    bailoutTargets.length > 0
      ? privatePaths(repoRoot, bailoutTargets)
      : new Set();
  const publicBailoutTargets = new Set(
    bailoutTargets.filter((file) => !hidden.has(file))
  );

  const versions = readReactCompilerVersions(repoRoot);
  const hashes = readAnalyzerHashes();
  const cachePath = resolveContractCachePath(repoRoot);
  const cache = readContractCache(cachePath, versions, hashes);

  let dirty = !cache.astValid || !cache.bailoutValid;
  const registryIssues = [];
  const bailoutIssues = [];
  const nextFiles = partial ? { ...cache.files } : {};

  for (const file of registryFiles) {
    const source = readFileSync(resolve(repoRoot, file), 'utf-8');
    const hash = sha256(source);
    const hit = cache.files[file];
    const sameSource = hit?.sha256 === hash;
    const needsBailout = publicBailoutTargets.has(file);

    let fileAstIssues;
    if (sameSource && cache.astValid && Array.isArray(hit.astIssues)) {
      fileAstIssues = hit.astIssues;
    } else {
      fileAstIssues = auditRegistryReactSource(source, file);
      dirty = true;
    }
    registryIssues.push(...fileAstIssues);

    let fileBailoutIssues;
    if (needsBailout) {
      if (
        sameSource &&
        cache.bailoutValid &&
        Array.isArray(hit.bailoutIssues)
      ) {
        fileBailoutIssues = hit.bailoutIssues;
      } else {
        fileBailoutIssues = auditReactCompilerBailouts(source, file, repoRoot);
        dirty = true;
      }
      bailoutIssues.push(...fileBailoutIssues);
    } else if (
      sameSource &&
      cache.bailoutValid &&
      Array.isArray(hit.bailoutIssues)
    ) {
      fileBailoutIssues = hit.bailoutIssues;
    }

    nextFiles[file] =
      fileBailoutIssues === undefined
        ? { astIssues: fileAstIssues, sha256: hash }
        : {
            astIssues: fileAstIssues,
            bailoutIssues: fileBailoutIssues,
            sha256: hash,
          };
  }

  if (dirty) {
    writeContractCache(cachePath, {
      ...hashes,
      ...versions,
      files: nextFiles,
      schemaVersion: CONTRACT_CACHE_SCHEMA_VERSION,
    });
  }
  return { bailoutIssues, registryIssues };
}

export function auditCachedRegistryBailouts(
  registryFiles,
  repoRoot,
  { partial = false } = {}
) {
  return auditCachedRegistryContract(registryFiles, repoRoot, { partial })
    .bailoutIssues;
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
