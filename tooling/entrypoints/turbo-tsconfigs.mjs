import path from 'node:path';

import {
  entrypointDags,
  normalizePath,
  partitionSourceHashTask,
} from './entrypoint-dag.mjs';
import {
  classifyPackageFile,
  collectSourceTaskDependencies,
  compareStrings,
  getPackageSourceFiles,
  getTypecheckedExternalTestFiles,
  packageRoot,
  partitionSourceOwnerGlobs,
  repoRoot,
  sourceFilePattern,
  walkFiles,
} from './turbo-files.mjs';

const packagesWithTypecheckedTests = new Set(['platejs', 'plitejs']);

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

export const packageTsconfigs = (packageName) => [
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

export const createPartitionTsconfig = (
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

export const createPackageTestsTsconfig = (packageName) => {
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

export const createPackageContractsTsconfig = (packageName) => {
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
