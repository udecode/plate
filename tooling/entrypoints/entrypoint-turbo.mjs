import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { vitestSuiteOf, vitestSuites } from '../config/test-suites.mjs';
import {
  importClosure,
  isTypecheckedSource,
  tsconfigChain,
} from '../scripts/import-graph.mjs';
import {
  classifyEntrypoint,
  entrypointTaskPartition,
  entrypointDags,
  normalizePath,
  normalizeSourcePath,
  partitionSourceHashTask,
} from './entrypoint-dag.mjs';
import { testModuleEffects } from './test-module-effects.mjs';

const toolingRoot = path.dirname(fileURLToPath(import.meta.url));

export const repoRoot = path.resolve(toolingRoot, '../..');

const sourceFilePattern = /\.[cm]?[jt]sx?$/u;
const runtimeTestPattern = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;
const sourceTestPattern = /(?:\.(?:spec|test)|-contract)\.[cm]?[jt]sx?$/u;
const ignoredDirectoryNames = new Set([
  '.cache',
  '.turbo',
  'coverage',
  'dist',
  'node_modules',
]);
const sourceTestInputNegations = [
  '!src/**/*.spec.*',
  '!src/**/*.test.*',
  '!src/**/*-contract.*',
  '!src/**/__tests__/**',
];
// The preloads import package source, so the walk starts from them too.
export const testPreloadFiles = [
  'config/plite-source-aliases.ts',
  'config/plite-source-test-setup.ts',
  'tooling/config/bunTestSetup.ts',
].map((filename) => path.join(repoRoot, filename));
// Bun and Vitest read their config files without importing them, so the
// load trace cannot report them.
// Top-level files only: Playwright writes its results under tooling/config.
const runtimeTestHarnessInputs = () => [
  ...runnerInputs('tooling/scripts/run-entrypoint-task.mjs'),
  '$TURBO_ROOT$/bunfig.toml',
  '$TURBO_ROOT$/config/*',
  '$TURBO_ROOT$/tooling/config/*',
  'bunfig.toml',
  'vitest.config.*',
];
// Strict env mode hides any variable a task does not declare, so a replay
// seed, a run count or the plitejs law switch would never reach the test.
const partitionTestEnv = (packageName) => [
  'BENCH_MEASURE',
  'CI',
  'FAST_CHECK_SEED',
  ...({
    platejs: ['NODE_ENV', 'PLATE_*', 'PLITE_*', 'TZ'],
    plitejs: ['FILL_LAW_*', 'NODE_ENV', 'PLITE_*'],
  }[packageName] ?? []),
];
const packagesWithTypecheckedTests = new Set(['platejs', 'plitejs']);

const typecheckedExternalTestFiles = {
  platejs: ['test/plite-rebound-runtime.spec.tsx'],
  plitejs: [
    'test/authored-tree-recording-laws.spec.ts',
    'test/authored-tree-resolve-laws.spec.ts',
    'test/history/history-soak-contract.spec.ts',
    'test/index.spec.ts',
  ],
};
// ultracite runs oxlint and oxfmt, which load their configs, oxlint's plugins
// and the baseline by path, not by import.
const sharedLintInputs = () => [
  ...new Set([
    ...runnerInputs(
      'oxfmt.config.ts',
      'oxlint.config.ts',
      'tooling/oxlint/anti-slop-plugin.mjs',
      'tooling/oxlint/entrypoint-dag-plugin.mjs',
      'tooling/oxlint/plate-plugin.mjs'
    ),
    '$TURBO_ROOT$/tooling/oxlint/plate-baseline.json',
    '$TURBO_ROOT$/tooling/oxlint/plate-baseline.private.json',
    ...runnerInputs('tooling/scripts/run-entrypoint-task.mjs'),
  ]),
];
const aggregateTaskInputs = () =>
  runnerInputs('tooling/scripts/run-entrypoint-package-task.mjs');
const LINT_HARNESS_TASK = 'source-hash:lint-harness';
const TEST_HARNESS_TASK = 'source-hash:test-harness';
const TSCONFIG_HASH_TASK = 'source-hash:tsconfig';

const compareStrings = (left, right) => left.localeCompare(right, 'en');

const rootInput = (filename) =>
  `$TURBO_ROOT$/${normalizePath(path.relative(repoRoot, filename))}`;

const runnerInputs = (...runners) =>
  importClosure(runners.map((runner) => path.join(repoRoot, runner)))
    .map(rootInput)
    .sort(compareStrings);

const declaredEffects = (filename) => {
  const effects =
    testModuleEffects[normalizePath(path.relative(repoRoot, filename))];

  return typeof effects === 'object' ? effects : {};
};

const effectInputs = (files) =>
  files.flatMap((filename) => {
    const { reads = [], runs = [] } = declaredEffects(filename);

    return [...reads, ...runs].map((glob) => `$TURBO_ROOT$/${glob}`);
  });

const walkFiles = (directory) => {
  if (!fs.existsSync(directory)) return [];

  const files = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectoryNames.has(entry.name)) continue;

    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...walkFiles(entryPath));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }

  return files;
};

const packageRoot = (packageName) =>
  path.join(repoRoot, entrypointDags[packageName].packageRoot);

const packageRelativePath = (packageName, filename) =>
  normalizePath(path.relative(packageRoot(packageName), filename));

const sourceFileCategory = (packageName, filename) => {
  if (
    packageName === 'platejs' &&
    normalizePath(filename).includes('/__tests__/') &&
    !sourceTestPattern.test(filename)
  ) {
    return 'ignored';
  }

  return sourceTestPattern.test(filename) ||
    normalizePath(filename).includes('/__tests__/')
    ? 'tests'
    : 'source';
};

const classifyExternalTest = (definition, relativePath) => {
  const normalizedRelativePath = normalizeSourcePath(relativePath);
  const candidates = Object.entries(definition.entrypoints)
    .filter(([, entrypoint]) => entrypoint.sourceKind !== 'root')
    .toSorted(
      ([, left], [, right]) => right.source.length - left.source.length
    );

  for (const [entrypointName, entrypoint] of candidates) {
    if (
      normalizedRelativePath === entrypoint.source ||
      normalizedRelativePath.startsWith(`${entrypoint.source}/`) ||
      normalizedRelativePath.startsWith(`${entrypoint.source}.`) ||
      normalizedRelativePath.startsWith(`${entrypoint.source}-`)
    ) {
      return entrypointName;
    }
  }

  return 'root';
};

export const classifyPackageFile = (packageName, filename) => {
  const definition = entrypointDags[packageName];
  const relativePath = packageRelativePath(packageName, filename);

  if (relativePath.startsWith('src/')) {
    return classifyEntrypoint(definition, relativePath.slice('src/'.length));
  }
  if (relativePath.startsWith('test/')) {
    return classifyExternalTest(definition, relativePath.slice('test/'.length));
  }

  return 'root';
};

export const getPackageSourceFiles = (
  packageName,
  { entrypointName, tests = false } = {}
) =>
  walkFiles(path.join(packageRoot(packageName), 'src'))
    .filter((filename) => sourceFilePattern.test(filename))
    .filter(
      (filename) =>
        sourceFileCategory(packageName, filename) ===
        (tests ? 'tests' : 'source')
    )
    .filter(
      (filename) =>
        entrypointName === undefined ||
        classifyPackageFile(packageName, filename) === entrypointName
    )
    .sort(compareStrings);

const partitionEntrypoints = (packageName, partitionName) =>
  entrypointDags[packageName].taskPartitions[partitionName];

const partitionOwnsFile = (packageName, partitionName, filename) =>
  partitionEntrypoints(packageName, partitionName).includes(
    classifyPackageFile(packageName, filename)
  );

export const getPackagePartitionSourceFiles = (
  packageName,
  partitionName,
  { tests = false } = {}
) =>
  getPackageSourceFiles(packageName, { tests }).filter((filename) =>
    partitionOwnsFile(packageName, partitionName, filename)
  );

export const getPackageRuntimeTestFiles = (packageName, partitionName) =>
  [
    ...walkFiles(path.join(packageRoot(packageName), 'src')),
    ...walkFiles(path.join(packageRoot(packageName), 'test')),
  ]
    .filter((filename) => runtimeTestPattern.test(filename))
    .filter((filename) =>
      partitionOwnsFile(packageName, partitionName, filename)
    )
    .sort(compareStrings);

export const packageTestFiles = () => {
  const files = new Map();
  for (const [packageName, definition] of Object.entries(entrypointDags)) {
    for (const partitionName of Object.keys(definition.taskPartitions)) {
      for (const file of getPackageRuntimeTestFiles(
        packageName,
        partitionName
      )) {
        files.set(path.relative(repoRoot, file), {
          browser: Boolean(
            vitestSuiteOf(
              packageName,
              partitionName,
              packageRelativePath(packageName, file)
            )?.browser
          ),
          packageName,
          partitionName,
        });
      }
    }
  }
  return files;
};

export const getTypecheckedExternalTestFiles = (packageName) =>
  (typecheckedExternalTestFiles[packageName] ?? []).map((filename) =>
    path.join(packageRoot(packageName), filename)
  );

export const getPackageLintFiles = (packageName, partitionName) =>
  walkFiles(packageRoot(packageName))
    .filter((filename) => {
      const relativePath = packageRelativePath(packageName, filename);

      return (
        !relativePath.startsWith('.') &&
        !relativePath.startsWith('dist/') &&
        !relativePath.startsWith('node_modules/')
      );
    })
    .filter((filename) =>
      partitionOwnsFile(packageName, partitionName, filename)
    )
    .sort(compareStrings);

const sourceOwnerGlobs = (definition, entrypointName, prefix = 'src') => {
  const entrypoint = definition.entrypoints[entrypointName];
  const globs = [];

  if (entrypoint.sourceKind === 'root') {
    globs.push(`${prefix}/**`);
  } else if (entrypoint.sourceKind === 'directory') {
    globs.push(`${prefix}/${entrypoint.source}/**`);
  } else {
    globs.push(`${prefix}/${entrypoint.source}.*`);
  }

  for (const [otherName, other] of Object.entries(definition.entrypoints)) {
    if (otherName === entrypointName || other.sourceKind === 'root') continue;

    const isNested =
      entrypoint.sourceKind === 'root' ||
      (entrypoint.sourceKind === 'directory' &&
        other.source.startsWith(`${entrypoint.source}/`));

    if (!isNested) continue;

    globs.push(
      other.sourceKind === 'directory'
        ? `!${prefix}/${other.source}/**`
        : `!${prefix}/${other.source}.*`
    );
  }

  return globs;
};

const externalTestGlobs = (source) => [
  `test/${source}/**`,
  `test/${source}.*`,
  `test/${source}-*`,
];

const externalTestOwnerGlobs = (definition, entrypointName) => {
  const entrypoint = definition.entrypoints[entrypointName];
  const ownsUnmatchedTests =
    entrypointName === 'root' || entrypoint.sourceKind === 'root';
  const globs = ownsUnmatchedTests
    ? ['test/**']
    : externalTestGlobs(entrypoint.source);

  for (const [otherName, other] of Object.entries(definition.entrypoints)) {
    if (otherName === entrypointName || other.sourceKind === 'root') continue;

    const winsLongestPrefix =
      ownsUnmatchedTests ||
      (other.source.length > entrypoint.source.length &&
        other.source.startsWith(entrypoint.source));

    if (!winsLongestPrefix) continue;

    globs.push(...externalTestGlobs(other.source).map((glob) => `!${glob}`));
  }

  return globs;
};

const partitionOwnerGlobs = (definition, partitionName, ownerGlob, prefix) => {
  const globs = definition.taskPartitions[partitionName].flatMap(
    (entrypointName) => ownerGlob(definition, entrypointName, prefix)
  );
  const ownedGlobs = new Set(globs.filter((glob) => !glob.startsWith('!')));

  return [
    ...new Set(
      globs.filter(
        (glob) => !glob.startsWith('!') || !ownedGlobs.has(glob.slice(1))
      )
    ),
  ];
};

const partitionSourceOwnerGlobs = (definition, partitionName, prefix = 'src') =>
  partitionOwnerGlobs(definition, partitionName, sourceOwnerGlobs, prefix);

const partitionExternalTestOwnerGlobs = (definition, partitionName) =>
  partitionOwnerGlobs(definition, partitionName, externalTestOwnerGlobs);

const entrypointPackageOf = (filename) =>
  entrypointPackageNames.find(
    (packageName) =>
      !packageRelativePath(packageName, filename).startsWith('../')
  );

const sourceTaskFor = (filename, currentPackageName) => {
  const packageName = entrypointPackageOf(filename);
  const taskName = partitionSourceHashTask(
    entrypointTaskPartition(
      packageName,
      classifyPackageFile(packageName, filename)
    )
  );

  return packageName === currentPackageName
    ? taskName
    : `${packageName}#${taskName}`;
};

const taskImportClosure = (packageName, initialFiles, currentPartitionName) =>
  importClosure(
    initialFiles,
    (filename) =>
      !isTypecheckedSource(filename) ||
      (currentPartitionName !== undefined &&
        entrypointPackageOf(filename) === packageName &&
        partitionOwnsFile(packageName, currentPartitionName, filename))
  );

const collectSourceTaskDependencies = (
  packageName,
  initialFiles,
  { currentPartitionName, includeInitialOwners = false } = {}
) => {
  const dependencies = new Set(
    [
      ...taskImportClosure(
        packageName,
        initialFiles,
        currentPartitionName
      ).filter(isTypecheckedSource),
      ...(includeInitialOwners ? initialFiles : []),
    ].map((filename) => sourceTaskFor(filename, packageName))
  );

  if (currentPartitionName && !includeInitialOwners) {
    dependencies.delete(partitionSourceHashTask(currentPartitionName));
  }

  return [...dependencies].sort(compareStrings);
};

const managedScriptPattern = /^(?:lint|test)(?::partition:|$)|^typecheck$/u;
const managedCommandPattern =
  /run-entrypoint-(?:package-)?task\.mjs|tooling\/scripts\/typecheck\.mjs/u;

const aggregateScript = (packageName, taskName) =>
  `node ../../tooling/scripts/run-entrypoint-package-task.mjs ${packageName} ${taskName}`;

const partitionScript = (command, packageName, partitionName) =>
  `node ../../tooling/scripts/run-entrypoint-task.mjs ${command} ${packageName} ${partitionName}`;

export const createManagedPackageScripts = (packageName) => {
  const definition = entrypointDags[packageName];
  const scripts = {
    lint: aggregateScript(packageName, 'lint'),
    test: aggregateScript(packageName, 'test'),
    typecheck: `node ../../tooling/scripts/typecheck.mjs ${packageName}`,
  };

  for (const partitionName of Object.keys(definition.taskPartitions).sort(
    compareStrings
  )) {
    scripts[`lint:partition:${partitionName}`] = partitionScript(
      'lint',
      packageName,
      partitionName
    );
    if (getPackageRuntimeTestFiles(packageName, partitionName).length > 0) {
      scripts[`test:partition:${partitionName}`] = partitionScript(
        'test',
        packageName,
        partitionName
      );
    }
  }

  return Object.fromEntries(
    Object.entries(scripts).sort(([left], [right]) =>
      compareStrings(left, right)
    )
  );
};

export const withManagedPackageScripts = (packageName, manifest) => {
  const scripts = Object.fromEntries(
    Object.entries(manifest.scripts ?? {}).filter(
      ([scriptName, command]) =>
        !managedScriptPattern.test(scriptName) &&
        !managedCommandPattern.test(command)
    )
  );

  return {
    ...manifest,
    scripts: Object.fromEntries(
      Object.entries({
        ...scripts,
        ...createManagedPackageScripts(packageName),
      }).sort(([left], [right]) => compareStrings(left, right))
    ),
  };
};

const resolveTaskReference = (packageName, taskReference) => {
  const separatorIndex = taskReference.indexOf('#');
  const dependencyPackageName =
    separatorIndex === -1
      ? packageName
      : taskReference.slice(0, separatorIndex);
  const taskName =
    separatorIndex === -1
      ? taskReference
      : taskReference.slice(separatorIndex + 1);
  const partitionName = Object.keys(
    entrypointDags[dependencyPackageName].taskPartitions
  ).find((candidate) => partitionSourceHashTask(candidate) === taskName);

  if (!partitionName) {
    throw new Error(`Unknown partition task reference ${taskReference}.`);
  }

  return { packageName: dependencyPackageName, partitionName };
};

const partitionTsconfigPath = (packageName, partitionName) =>
  path.join(
    packageRoot(packageName),
    'tsconfig.entrypoints',
    `${partitionName}.json`
  );

const packageTestsTsconfigPath = (packageName) =>
  path.join(packageRoot(packageName), 'tsconfig.entrypoints/tests.json');

const packageContractsTsconfigPath = (packageName) =>
  path.join(packageRoot(packageName), 'tsconfig.entrypoints/contracts.json');

const packageTsconfigs = (packageName) => [
  ...Object.keys(entrypointDags[packageName].taskPartitions)
    .sort(compareStrings)
    .map((partitionName) => ({
      file: partitionTsconfigPath(packageName, partitionName),
      kind: 'partition',
      partitionName,
    })),
  ...(packagesWithTypecheckedTests.has(packageName)
    ? [{ file: packageTestsTsconfigPath(packageName), kind: 'tests' }]
    : []),
  { file: packageContractsTsconfigPath(packageName), kind: 'contracts' },
];

export const getEntrypointTypecheckProjects = (packageName) =>
  packageTsconfigs(packageName).map(({ file, kind }) => ({
    config: path.relative(repoRoot, file),
    kind,
    packageName,
    readsPrivateHalf: kind !== 'partition',
  }));

const packageTypecheckedTestFiles = (packageName) =>
  [
    ...getPackageSourceFiles(packageName, { tests: true }).filter((filename) =>
      Object.hasOwn(
        entrypointDags[packageName].entrypoints,
        classifyPackageFile(packageName, filename)
      )
    ),
    ...getTypecheckedExternalTestFiles(packageName),
  ].sort(compareStrings);

const packageTestsTsconfigFiles = (packageName, absoluteTestFiles) => {
  const configDirectory = path.dirname(packageTestsTsconfigPath(packageName));

  return [
    ...absoluteTestFiles
      .map((filename) =>
        normalizePath(path.relative(configDirectory, filename))
      )
      .sort(compareStrings),
    '../../../tooling/config/global.d.ts',
  ];
};

export const testsTsconfigDrift = (packageName, listedFiles) => {
  const configDirectory = path.dirname(packageTestsTsconfigPath(packageName));
  const expected = packageTestsTsconfigFiles(
    packageName,
    packageTypecheckedTestFiles(packageName)
  );
  const listed = new Set(listedFiles);
  const wanted = new Set(expected);
  const repoPaths = (files) =>
    files.map((filename) =>
      normalizePath(
        path.relative(repoRoot, path.resolve(configDirectory, filename))
      )
    );

  return {
    extra: repoPaths(listedFiles.filter((filename) => !wanted.has(filename))),
    missing: repoPaths(expected.filter((filename) => !listed.has(filename))),
  };
};

const createPartitionTsconfig = (
  packageName,
  partitionName,
  taskDependencies
) => {
  const definition = entrypointDags[packageName];
  const ownerGlobs = partitionSourceOwnerGlobs(
    definition,
    partitionName,
    '../src'
  );
  const toTsconfigGlob = (glob) => (glob.endsWith('/**') ? `${glob}/*` : glob);

  const isEdgeSafe = definition.taskPartitions[partitionName].every(
    (entrypointName) => definition.entrypoints[entrypointName].edgeSafe === true
  );

  return {
    compilerOptions: {
      composite: true,
      declaration: true,
      declarationMap: false,
      emitDeclarationOnly: true,
      incremental: true,
      ...(isEdgeSafe
        ? {
            lib: ['ES2023', 'DOM', 'DOM.Iterable'],
            types: [],
          }
        : {}),
      noEmit: false,
      outDir: `../.turbo/entrypoint-types/${partitionName}`,
      rootDir: '../src',
      sourceMap: false,
      tsBuildInfoFile: `../.turbo/entrypoint-types/${partitionName}.tsbuildinfo`,
    },
    exclude: [
      ...ownerGlobs
        .filter((glob) => glob.startsWith('!'))
        .map((glob) => toTsconfigGlob(glob.slice(1))),
      '../src/**/*.spec.*',
      '../src/**/*.test.*',
      '../src/**/*-contract.*',
      '../src/**/__tests__/**',
    ],
    extends: '../tsconfig.json',
    include: ownerGlobs
      .filter((glob) => !glob.startsWith('!'))
      .map(toTsconfigGlob),
    references: projectReferences(packageName, taskDependencies),
  };
};

const projectReferences = (packageName, taskDependencies) =>
  taskDependencies.map((taskReference) => {
    const dependency = resolveTaskReference(packageName, taskReference);

    return {
      path:
        dependency.packageName === packageName
          ? `./${dependency.partitionName}.json`
          : `../../${dependency.packageName}/tsconfig.entrypoints/${dependency.partitionName}.json`,
    };
  });

const createPackageTestsTsconfig = (packageName) => {
  const absoluteTestFiles = packageTypecheckedTestFiles(packageName);
  const taskDependencies = collectSourceTaskDependencies(
    packageName,
    absoluteTestFiles,
    { includeInitialOwners: true }
  );

  return {
    compilerOptions: {
      noEmit: true,
    },
    exclude: [],
    extends:
      packageName === 'platejs' ? '../tsconfig.test.json' : '../tsconfig.json',
    files: packageTestsTsconfigFiles(packageName, absoluteTestFiles),
    include: ['../src/**/*.d.ts'],
    references: projectReferences(packageName, taskDependencies),
  };
};

const packageContractFiles = (packageName) =>
  packageName === 'platejs'
    ? walkFiles(path.join(packageRoot(packageName), 'type-tests')).filter(
        (filename) => sourceFilePattern.test(filename)
      )
    : [path.join(packageRoot(packageName), 'test/public-api-contract.tsx')];

const createPackageContractsTsconfig = (packageName) => {
  const taskDependencies = collectSourceTaskDependencies(
    packageName,
    packageContractFiles(packageName)
  );

  return {
    extends:
      packageName === 'platejs'
        ? '../tsconfig.type-tests.json'
        : '../tsconfig.public-api.json',
    references: projectReferences(packageName, taskDependencies),
  };
};

const packageTaskInputs = (definition, partitionName) => [
  ...partitionSourceOwnerGlobs(definition, partitionName),
  ...partitionExternalTestOwnerGlobs(definition, partitionName),
];

// Turbo applies `!` negations across the whole `inputs` list, so `!test/sync/**`
// would drop an explicit helper like `test/sync/client-contract.ts` from
// the task hash. Relax any shadowed directory negation to exclude only test
// files under it so shared test helpers stay in the hash.
const narrowShadowedTestNegations = (baseInputs, explicitInputs) =>
  baseInputs.flatMap((glob) => {
    if (!glob.startsWith('!test/') || !glob.endsWith('/**')) return [glob];

    const prefix = glob.slice(1, -2);
    const shadowed = explicitInputs.filter((input) => input.startsWith(prefix));

    if (shadowed.length === 0) return [glob];
    if (shadowed.some((input) => runtimeTestPattern.test(input))) return [];

    return [`!${prefix}**/*.spec.*`, `!${prefix}**/*.test.*`];
  });

const runtimeTestClosure = (packageName, partitionName, roots) => {
  const files = taskImportClosure(packageName, roots, partitionName);
  const children = files
    .filter((filename) => !isTypecheckedSource(filename))
    .flatMap((filename) => declaredEffects(filename).runs ?? [])
    .map((runs) => path.join(repoRoot, runs))
    .filter((filename) => !files.includes(filename));

  return children.length === 0
    ? files
    : runtimeTestClosure(packageName, partitionName, [...files, ...children]);
};

// Vitest loads its config's setup files by path, so the walk starts from the
// config and its test-module-effects.mjs entry.
const vitestConfigFiles = (packageName, partitionName, runtimeTestFiles) =>
  (vitestSuites[packageName] ?? [])
    .filter((suite) =>
      runtimeTestFiles.some(
        (filename) =>
          vitestSuiteOf(
            packageName,
            partitionName,
            packageRelativePath(packageName, filename)
          ) === suite
      )
    )
    .map((suite) => path.join(packageRoot(packageName), suite.config));

const runtimeTestTaskGraph = (
  packageName,
  partitionName,
  runtimeTestFiles,
  sharedInputsSet
) => {
  const loadedFiles = runtimeTestClosure(packageName, partitionName, [
    ...runtimeTestFiles,
    ...testPreloadFiles,
    ...vitestConfigFiles(packageName, partitionName, runtimeTestFiles),
  ]);
  const testSideFiles = loadedFiles.filter(
    (filename) => !isTypecheckedSource(filename)
  );

  return {
    dependsOn: [
      ...new Set(
        [...loadedFiles.filter(isTypecheckedSource), ...runtimeTestFiles].map(
          (filename) => sourceTaskFor(filename, packageName)
        )
      ),
    ].sort(compareStrings),
    inputs: [
      ...new Set([
        ...testSideFiles.flatMap((filename) => {
          const relativePath = packageRelativePath(packageName, filename);

          if (relativePath.startsWith('../')) return [rootInput(filename)];

          return partitionOwnsFile(packageName, partitionName, filename)
            ? []
            : [relativePath];
        }),
        ...effectInputs(testSideFiles),
        ...loadedFiles.flatMap(tsconfigChain).map(rootInput),
      ]),
    ]
      .filter((input) => !sharedInputsSet.has(input))
      .sort(compareStrings),
  };
};

const sharedTestHarnessInputs = (packageName) => {
  const preloadLoaded = runtimeTestClosure(
    packageName,
    undefined,
    testPreloadFiles
  );
  const preloadTestSide = preloadLoaded.filter(
    (filename) => !isTypecheckedSource(filename)
  );

  return [
    ...new Set([
      ...runtimeTestHarnessInputs(),
      ...preloadTestSide.flatMap((filename) => {
        const relativePath = packageRelativePath(packageName, filename);

        return relativePath.startsWith('../') ? [rootInput(filename)] : [];
      }),
      ...effectInputs(preloadTestSide),
      ...preloadLoaded.flatMap(tsconfigChain).map(rootInput),
    ]),
  ].sort(compareStrings);
};

const packageTsconfigInputs = (packageName) =>
  [
    ...new Set(
      tsconfigChain(path.join(packageRoot(packageName), 'tsconfig.json')).map(
        rootInput
      )
    ),
  ].sort(compareStrings);

const canonicalTaskId = (packageName, taskRef) =>
  taskRef.includes('#') ? taskRef : `${packageName}#${taskRef}`;

let cachedSourcePartitionReachability = null;

const getSourcePartitionReachability = () => {
  if (cachedSourcePartitionReachability) {
    return cachedSourcePartitionReachability;
  }

  const directGraph = new Map();

  for (const pkgName of Object.keys(entrypointDags)) {
    for (const partName of Object.keys(
      entrypointDags[pkgName].taskPartitions
    )) {
      const id = `${pkgName}#${partitionSourceHashTask(partName)}`;
      const deps = collectSourceTaskDependencies(
        pkgName,
        getPackagePartitionSourceFiles(pkgName, partName),
        { currentPartitionName: partName }
      ).map((dep) => canonicalTaskId(pkgName, dep));

      directGraph.set(id, deps);
    }
  }

  const reachableFrom = new Map();
  const computeReachable = (startId) => {
    if (reachableFrom.has(startId)) return reachableFrom.get(startId);

    const seen = new Set();
    const visit = (currentId) => {
      for (const nextId of directGraph.get(currentId) ?? []) {
        if (seen.has(nextId)) continue;
        seen.add(nextId);
        visit(nextId);
      }
    };

    visit(startId);
    reachableFrom.set(startId, seen);
    return seen;
  };

  for (const id of directGraph.keys()) {
    computeReachable(id);
  }

  cachedSourcePartitionReachability = reachableFrom;
  return reachableFrom;
};

// Turbo hashes the transitive closure of `dependsOn`, so keeping only the
// transitive reduction of acyclic `source-hash:partition:*` edges preserves the
// exact task closure while stopping upstream import edits from churning every
// downstream task's `dependsOn` array.
const reduceSourceTaskDependencies = (packageName, deps) => {
  const reachability = getSourcePartitionReachability();
  const canonical = deps.map((dep) => ({
    id: canonicalTaskId(packageName, dep),
    raw: dep,
  }));

  return canonical
    .filter(
      ({ id }) =>
        !canonical.some(
          (other) => other.id !== id && reachability.get(other.id)?.has(id)
        )
    )
    .map(({ raw }) => raw)
    .sort(compareStrings);
};

const buildInputs = [
  'src/**',
  ...sourceTestInputNegations,
  '$TURBO_ROOT$/tooling/config/direct-package.config.mts',
  '$TURBO_ROOT$/tooling/config/tsdown.config.ts',
  '$TURBO_ROOT$/tooling/scripts/check-package-build-artifacts.mjs',
  'tsconfig.build.json',
  'tsdown.config.mts',
];

export const createPackageTurboConfig = (packageName) => {
  const definition = entrypointDags[packageName];
  const partitionNames = Object.keys(definition.taskPartitions).sort(
    compareStrings
  );
  const tasks = {
    build: {
      cache: true,
      dependsOn: ['^build'],
      env: ['CI'],
      inputs: buildInputs,
      outputLogs: 'errors-only',
      outputs: ['dist/**'],
    },
  };
  const lintTasks = [];
  const testTasks = [];
  const partitionTaskDependencies = new Map();
  const sharedTestInputs = sharedTestHarnessInputs(packageName);
  const sharedTestInputsSet = new Set(sharedTestInputs);
  const baseTsconfigInputs = packageTsconfigInputs(packageName);
  const baseTsconfigInputsSet = new Set(baseTsconfigInputs);

  tasks[LINT_HARNESS_TASK] = {
    cache: true,
    dependsOn: [],
    inputs: sharedLintInputs(),
    outputLogs: 'errors-only',
    outputs: [],
  };
  tasks[TSCONFIG_HASH_TASK] = {
    cache: true,
    dependsOn: [],
    inputs: baseTsconfigInputs,
    outputLogs: 'errors-only',
    outputs: [],
  };

  for (const partitionName of partitionNames) {
    const sourceFiles = getPackagePartitionSourceFiles(
      packageName,
      partitionName
    );
    const runtimeTestFiles = getPackageRuntimeTestFiles(
      packageName,
      partitionName
    );
    const lintTask = `lint:partition:${partitionName}`;
    const testTask = `test:partition:${partitionName}`;

    lintTasks.push(lintTask);

    tasks[lintTask] = {
      cache: true,
      dependsOn: [LINT_HARNESS_TASK],
      inputs: definition.taskPartitions[partitionName].includes('root')
        ? [
            '$TURBO_DEFAULT$',
            ...packageTaskInputs(definition, partitionName).slice(1),
          ]
        : packageTaskInputs(definition, partitionName),
      outputLogs: 'errors-only',
      outputs: [],
    };
    if (runtimeTestFiles.length > 0) {
      const testGraph = runtimeTestTaskGraph(
        packageName,
        partitionName,
        runtimeTestFiles,
        sharedTestInputsSet
      );

      testTasks.push(testTask);
      tasks[testTask] = {
        cache: true,
        dependsOn: [
          ...reduceSourceTaskDependencies(packageName, testGraph.dependsOn),
          TEST_HARNESS_TASK,
        ].sort(compareStrings),
        inputs: [
          ...narrowShadowedTestNegations(
            packageTaskInputs(definition, partitionName),
            testGraph.inputs
          ),
          ...testGraph.inputs,
        ],
        env: partitionTestEnv(packageName),
        outputLogs: 'errors-only',
        outputs: [],
      };
    }
    const sourceTaskDependencies = collectSourceTaskDependencies(
      packageName,
      sourceFiles,
      { currentPartitionName: partitionName }
    );

    partitionTaskDependencies.set(partitionName, sourceTaskDependencies);
    tasks[partitionSourceHashTask(partitionName)] = {
      cache: true,
      dependsOn: [
        ...reduceSourceTaskDependencies(packageName, sourceTaskDependencies),
        TSCONFIG_HASH_TASK,
      ].sort(compareStrings),
      inputs: [
        ...partitionSourceOwnerGlobs(definition, partitionName),
        ...sourceTestInputNegations,
        ...[
          ...new Set([
            ...effectInputs(sourceFiles),
            ...sourceFiles.flatMap(tsconfigChain).map(rootInput),
          ]),
        ]
          .filter((input) => !baseTsconfigInputsSet.has(input))
          .sort(compareStrings),
      ],
      outputLogs: 'errors-only',
      outputs: [],
    };
  }

  if (testTasks.length > 0) {
    tasks[TEST_HARNESS_TASK] = {
      cache: true,
      dependsOn: [],
      inputs: sharedTestInputs,
      outputLogs: 'errors-only',
      outputs: [],
    };
  }

  tasks.lint = {
    cache: true,
    dependsOn: lintTasks,
    inputs: aggregateTaskInputs(),
    outputLogs: 'errors-only',
    outputs: [],
  };
  tasks.test = {
    cache: true,
    dependsOn: testTasks,
    inputs: aggregateTaskInputs(),
    outputLogs: 'errors-only',
    outputs: [],
    passThroughEnv: partitionTestEnv(packageName),
  };
  tasks.typecheck = {
    cache: false,
    dependsOn: [],
    outputLogs: 'errors-only',
    outputs: [],
  };

  const createTsconfig = {
    contracts: () => createPackageContractsTsconfig(packageName),
    partition: (partitionName) =>
      createPartitionTsconfig(
        packageName,
        partitionName,
        partitionTaskDependencies.get(partitionName)
      ),
    tests: () => createPackageTestsTsconfig(packageName),
  };

  return {
    config: {
      $schema: 'https://turbo.build/schema.json',
      extends: ['//'],
      tasks: Object.fromEntries(
        Object.entries(tasks).sort(([left], [right]) =>
          compareStrings(left, right)
        )
      ),
    },
    tsconfigs: Object.fromEntries(
      packageTsconfigs(packageName).map(({ file, kind, partitionName }) => [
        file,
        createTsconfig[kind](partitionName),
      ])
    ),
  };
};

const readJson = (filename) => JSON.parse(fs.readFileSync(filename, 'utf-8'));

export const expectedEntrypointTurboState = (packageName) => {
  const root = packageRoot(packageName);
  const manifestPath = path.join(root, 'package.json');
  const generated = createPackageTurboConfig(packageName);

  return {
    manifest: withManagedPackageScripts(packageName, readJson(manifestPath)),
    manifestPath,
    tsconfigs: generated.tsconfigs,
    turboConfig: generated.config,
    turboPath: path.join(root, 'turbo.json'),
  };
};

const stableJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

export const assertEntrypointTurboGenerated = (packageName) => {
  const expected = expectedEntrypointTurboState(packageName);
  const actualManifest = readJson(expected.manifestPath);
  const actualTurbo = fs.existsSync(expected.turboPath)
    ? readJson(expected.turboPath)
    : null;

  if (!isDeepStrictEqual(actualManifest, expected.manifest)) {
    throw new Error(
      `${packageName} package scripts are stale. Run pnpm entrypoint:turbo:generate.`
    );
  }
  if (!isDeepStrictEqual(actualTurbo, expected.turboConfig)) {
    throw new Error(
      `${packageName} turbo.json is stale. Run pnpm entrypoint:turbo:generate.`
    );
  }

  for (const [configPath, config] of Object.entries(expected.tsconfigs)) {
    if (
      !fs.existsSync(configPath) ||
      !isDeepStrictEqual(readJson(configPath), config)
    ) {
      throw new Error(
        `${packageName} entrypoint tsconfig is stale. Run pnpm entrypoint:turbo:generate.`
      );
    }
  }
};

export const writeEntrypointTurboGenerated = (packageName) => {
  const expected = expectedEntrypointTurboState(packageName);

  fs.writeFileSync(expected.manifestPath, stableJson(expected.manifest));
  fs.writeFileSync(expected.turboPath, stableJson(expected.turboConfig));

  const tsconfigDirectory = path.join(
    packageRoot(packageName),
    'tsconfig.entrypoints'
  );

  fs.mkdirSync(tsconfigDirectory, { recursive: true });

  for (const [configPath, config] of Object.entries(expected.tsconfigs)) {
    fs.writeFileSync(configPath, stableJson(config));
  }

  const expectedConfigPaths = new Set(Object.keys(expected.tsconfigs));

  for (const filename of fs.readdirSync(tsconfigDirectory)) {
    const configPath = path.join(tsconfigDirectory, filename);

    if (filename.endsWith('.json') && !expectedConfigPaths.has(configPath)) {
      fs.rmSync(configPath);
    }
  }
};

export const entrypointPackageNames = Object.freeze(
  Object.keys(entrypointDags).sort(compareStrings)
);
