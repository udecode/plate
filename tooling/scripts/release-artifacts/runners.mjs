import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import { DOCS_DIR, PLATE_SKILL_DIR } from '../build-package-docs.mjs';
import { materializeResolvedDependencyClosureAsync } from './peer-proofs.mjs';
import {
  cloneDirectoryAsync,
  ensureDirectory,
  getOptionalPeerNames,
  javascriptExtensionPattern,
  nodeBinary,
  repoRoot,
  runCommandAsync,
  spawnAsync,
  truncateOutput,
  typescriptCompiler,
  walkFiles,
  writeJson,
} from './release-utils.mjs';

const diagnosticStartPattern = /^(?:(.+?)\(\d+,\d+\): )?error TS\d+:/;

function filterTypeScriptConsumerDiagnostics(
  output,
  consumerDirectory,
  packageNames
) {
  const kept = [];
  let keepCurrent = false;
  const packagePaths = packageNames?.map((packageName) =>
    join('node_modules', ...packageName.split('/'))
  );

  for (const line of output.split('\n')) {
    const match = line.match(diagnosticStartPattern);

    if (match) {
      const filePath = match[1];

      if (!filePath) {
        keepCurrent = true;
      } else {
        const relativePath = relative(
          consumerDirectory,
          resolve(consumerDirectory, filePath)
        );
        const isConsumerPath =
          relativePath !== '..' &&
          !relativePath.startsWith(`..${sep}`) &&
          !relativePath.startsWith(sep);
        keepCurrent =
          isConsumerPath &&
          (!packagePaths ||
            relativePath === 'consumer.ts' ||
            packagePaths.some(
              (packagePath) =>
                relativePath === packagePath ||
                relativePath.startsWith(`${packagePath}${sep}`)
            ));
      }
    }

    if (keepCurrent) kept.push(line);
  }

  return kept.join('\n').trim();
}

export function writeTypeScriptConfigs(consumerDirectory) {
  const common = {
    compilerOptions: {
      allowSyntheticDefaultImports: true,
      esModuleInterop: true,
      jsx: 'react-jsx',
      lib: ['ESNext', 'DOM', 'DOM.Iterable'],
      noEmit: true,
      resolveJsonModule: true,
      skipDefaultLibCheck: true,
      skipLibCheck: false,
      strict: true,
      target: 'ES2022',
      types: ['node'],
    },
    files: ['./consumer.ts'],
  };

  writeJson(join(consumerDirectory, 'tsconfig.nodenext.json'), {
    ...common,
    compilerOptions: {
      ...common.compilerOptions,
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
    },
  });
  writeJson(join(consumerDirectory, 'tsconfig.bundler.json'), {
    ...common,
    compilerOptions: {
      ...common.compilerOptions,
      module: 'ESNext',
      moduleResolution: 'Bundler',
    },
  });
}

function handleTypeScriptConsumerResult({
  args,
  command,
  consumerDirectory,
  packageNames,
  result,
}) {
  if (result.error) throw result.error;
  if (result.status === 0) return;

  const output = [result.stdout.trim(), result.stderr.trim()]
    .filter(Boolean)
    .join('\n');

  if (!output.split('\n').some((line) => diagnosticStartPattern.test(line))) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.status ?? result.signal} before printing a diagnostic\n${truncateOutput(output)}`
    );
  }

  const ownedDiagnostics = filterTypeScriptConsumerDiagnostics(
    output,
    consumerDirectory,
    packageNames
  );

  if (!ownedDiagnostics) return;

  throw new Error(
    `${command} ${args.join(' ')} exited with ${result.status}\n${truncateOutput(ownedDiagnostics)}`
  );
}

export function runTypeScriptConsumer(
  consumerDirectory,
  configName,
  { command = typescriptCompiler, packageNames } = {}
) {
  const args = ['-p', configName, '--pretty', 'false', '--noErrorTruncation'];
  const result = spawnSync(command, args, {
    cwd: consumerDirectory,
    encoding: 'utf-8',
    env: { ...process.env, CI: 'true' },
    stdio: 'pipe',
  });

  handleTypeScriptConsumerResult({
    args,
    command,
    consumerDirectory,
    packageNames,
    result,
  });
}

export async function runTypeScriptConsumerAsync(
  consumerDirectory,
  configName,
  { command = typescriptCompiler, goMaxProcs, packageNames } = {}
) {
  const args = ['-p', configName, '--pretty', 'false', '--noErrorTruncation'];
  // Cap Go worker threads on concurrent tsgo invocations so they do not starve
  // the single-threaded TypeScript 5 consumer on the critical path.
  const goMaxProcsEnv =
    command === typescriptCompiler && !process.env.GOMAXPROCS
      ? { GOMAXPROCS: String(goMaxProcs ?? '4') }
      : {};
  const result = await spawnAsync(command, args, {
    cwd: consumerDirectory,
    env: { ...process.env, CI: 'true', ...goMaxProcsEnv },
  });

  handleTypeScriptConsumerResult({
    args,
    command,
    consumerDirectory,
    packageNames,
    result,
  });
}

export async function verifyIsolatedPackedConsumerAsync({
  declarationPackageNames,
  directory,
  forbiddenPackages,
  goMaxProcs,
  omittedPackages,
  packageNames,
  packedPackages,
  requiredOptionalPackages,
  runtime,
  runtimeProofPeers = [],
  runtimeProofs = [],
  specifiers,
  stagedDepCache,
  stagedPackedDirs,
  typecheck = true,
  typePackages,
}) {
  ensureDirectory(join(directory, 'node_modules'));
  writeJson(join(directory, 'package.json'), {
    name: 'plite-isolated-release-consumer',
    private: true,
    type: 'module',
  });

  const packedByName = new Map(
    packedPackages.map((packedPackage) => [
      packedPackage.packageJson.name,
      packedPackage,
    ])
  );
  const requiredOptional = new Set(requiredOptionalPackages);
  const queue = [...packageNames];
  const installed = new Set();
  const packedCopyOps = [];
  const dependencyRequests = typePackages.map((name) => ({
    fromDirectory: repoRoot,
    name,
  }));

  while (queue.length > 0) {
    const packageName = queue.shift();
    if (installed.has(packageName)) continue;

    const packedPackage = packedByName.get(packageName);
    if (!packedPackage) {
      throw new Error(`Missing packed package ${packageName}.`);
    }

    const destination = join(
      directory,
      'node_modules',
      ...packageName.split('/')
    );
    const stagedSource = stagedPackedDirs?.get(packageName);
    packedCopyOps.push({
      destination,
      skipRelativePaths: stagedSource
        ? undefined
        : new Set([DOCS_DIR, PLATE_SKILL_DIR]),
      source: stagedSource ?? packedPackage.packageDirectory,
    });
    installed.add(packageName);

    const optionalPeers = getOptionalPeerNames(packedPackage.packageJson);
    const requiredDependencies = new Set([
      ...Object.keys(packedPackage.packageJson.dependencies ?? {}),
      ...Object.keys(packedPackage.packageJson.peerDependencies ?? {}).filter(
        (name) => !optionalPeers.has(name) || requiredOptional.has(name)
      ),
    ]);

    for (const dependencyName of requiredDependencies) {
      if (packedByName.has(dependencyName)) {
        queue.push(dependencyName);
        continue;
      }

      dependencyRequests.push({
        allowForbiddenTransitives:
          optionalPeers.has(dependencyName) &&
          requiredOptional.has(dependencyName),
        fromDirectory: join(repoRoot, packedPackage.packageContract.directory),
        name: dependencyName,
      });
    }
  }

  await Promise.all(
    packedCopyOps.map(({ destination, skipRelativePaths, source }) =>
      cloneDirectoryAsync(source, destination, {
        skipRelativePaths,
        symlinkFree: Boolean(stagedPackedDirs && !skipRelativePaths),
      })
    )
  );

  // Pre-staged packed packages were already verified physical and free of
  // forbidden packages before cloning into each isolated consumer.
  const verifiedPackageDirs = new Set(
    stagedPackedDirs
      ? packedCopyOps
          .filter(({ skipRelativePaths }) => !skipRelativePaths)
          .map(({ destination }) => destination)
      : []
  );

  const dependencyClosure = await materializeResolvedDependencyClosureAsync({
    destinationNodeModules: join(directory, 'node_modules'),
    forbiddenPackages,
    omittedPackages,
    requests: dependencyRequests,
    requiredOptionalPackages,
    stagedDepCache,
    verifiedPackageDirs,
  });

  const source = [
    ...(runtime === 'headless'
      ? [
          "import { equal as runtimeEqual } from 'node:assert/strict';",
          ...(runtimeProofs.includes('plate-plugin')
            ? [
                "import { createEditor as createPlateProofEditor } from 'platejs';",
                "import { isNominalPluginDescriptor as isPlateProofPlugin } from 'platejs/compiler';",
              ]
            : []),
          "runtimeEqual(typeof globalThis.document, 'undefined');",
          "runtimeEqual(typeof globalThis.window, 'undefined');",
        ]
      : []),
    ...specifiers.flatMap((specifier, index) => [
      `import * as packageExport${index} from ${JSON.stringify(specifier)};`,
      `Object.values(packageExport${index}).forEach((value) => void value);`,
      ...(runtimeProofs[index] === 'plate-plugin'
        ? [
            ...(runtimeProofPeers[index] ?? []).map(
              (peer, peerIndex) =>
                `import * as packageExport${index}Peer${peerIndex} from ${JSON.stringify(peer)};`
            ),
            `const platePlugins${index} = Object.values(packageExport${index}).filter(isPlateProofPlugin);`,
            `runtimeEqual(platePlugins${index}.length > 0, true);`,
            `createPlateProofEditor({ plugins: [...platePlugins${index}, ${(
              runtimeProofPeers[index] ?? []
            )
              .map(
                (_, peerIndex) =>
                  `...Object.values(packageExport${index}Peer${peerIndex}).filter(isPlateProofPlugin)`
              )
              .join(', ')}] });`,
          ]
        : []),
    ]),
  ].join('\n');

  writeFileSync(join(directory, 'consumer.ts'), `${source}\n`);
  writeFileSync(join(directory, 'runtime.mjs'), `${source}\n`);
  writeTypeScriptConfigs(directory);
  await Promise.all([
    ...(typecheck
      ? [
          runTypeScriptConsumerAsync(directory, 'tsconfig.nodenext.json', {
            goMaxProcs,
            packageNames: declarationPackageNames,
          }),
          runTypeScriptConsumerAsync(directory, 'tsconfig.bundler.json', {
            goMaxProcs,
            packageNames: declarationPackageNames,
          }),
        ]
      : []),
    runCommandAsync(nodeBinary, ['runtime.mjs'], { cwd: directory }),
  ]);

  return dependencyClosure;
}

export async function verifyPackedCliGenerateAsync({
  cliBinPath,
  consumerDirectory,
  module,
  moduleResolution,
  name,
}) {
  const projectDirectory = join(consumerDirectory, name);
  const entryPath = join(projectDirectory, 'editor.ts');
  const typesPath = join(projectDirectory, 'editor.generated.ts');
  const schemaPath = join(projectDirectory, 'editor.schema.json');

  ensureDirectory(projectDirectory);
  writeJson(join(projectDirectory, 'package.json'), {
    name: `plite-release-${name}`,
    private: true,
    type: 'module',
  });
  writeJson(join(projectDirectory, 'tsconfig.json'), {
    compilerOptions: {
      jsx: 'react-jsx',
      module,
      moduleResolution,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: 'ES2022',
    },
    include: ['./**/*'],
  });
  writeFileSync(
    entryPath,
    [
      "import { definePlugin, property, schema as s, schemaContribution } from 'platejs';",
      '',
      'const ParagraphPlugin = definePlugin({',
      '  build: () => [',
      '    schemaContribution(',
      '      {',
      '        element: {',
      "          content: s.content.text({ default: 'text', min: 1 }),",
      '          properties: {',
      '            meta: property.json({',
      '              validate: (value: unknown): value is { tag: string } =>',
      "                typeof value === 'object' && value !== null && 'tag' in value,",
      '              validationVersion: 1,',
      '            }),',
      '          },',
      "          type: 'paragraph',",
      '        },',
      '      },',
      "      'paragraph'",
      '    ),',
      '  ],',
      "  key: 'paragraph',",
      '});',
      '',
      'export const EditorKit = [ParagraphPlugin] as const;',
      '',
    ].join('\n')
  );

  await runCommandAsync(nodeBinary, [cliBinPath, 'generate', 'editor.ts'], {
    cwd: projectDirectory,
  });

  if (!existsSync(typesPath) || !existsSync(schemaPath)) {
    throw new Error(
      `${name}: packed @platejs/cli generate did not write editor.generated.ts and editor.schema.json.`
    );
  }

  const generatedTypes = readFileSync(typesPath, 'utf-8');
  const generatedSchema = readFileSync(schemaPath, 'utf-8');

  if (!generatedTypes.includes('readonly meta?: { readonly tag: string; };')) {
    throw new Error(
      `${name}: generated types did not materialize the JSON property shape.`
    );
  }

  const typesMtime = statSync(typesPath).mtimeMs;
  const schemaMtime = statSync(schemaPath).mtimeMs;
  const staleDirectory = join(consumerDirectory, `${name}-stale`);
  const staleTypesPath = join(staleDirectory, 'editor.generated.ts');
  await cloneDirectoryAsync(projectDirectory, staleDirectory, {
    symlinkFree: true,
  });
  const staleTypes = `${generatedTypes}\n// stale-release-check\n`;
  writeFileSync(staleTypesPath, staleTypes);

  const [, staleResult] = await Promise.all([
    runCommandAsync(
      nodeBinary,
      [cliBinPath, 'generate', '--check', 'editor.ts'],
      {
        cwd: projectDirectory,
      }
    ),
    spawnAsync(nodeBinary, [cliBinPath, 'generate', '--check', 'editor.ts'], {
      cwd: staleDirectory,
      env: { ...process.env, CI: 'true' },
    }),
  ]);

  if (
    statSync(typesPath).mtimeMs !== typesMtime ||
    statSync(schemaPath).mtimeMs !== schemaMtime ||
    readFileSync(typesPath, 'utf-8') !== generatedTypes ||
    readFileSync(schemaPath, 'utf-8') !== generatedSchema
  ) {
    throw new Error(
      `${name}: packed @platejs/cli generate --check rewrote clean artifacts.`
    );
  }

  if (staleResult.error) throw staleResult.error;
  if (staleResult.status !== 1) {
    throw new Error(
      `${name}: expected generate --check on stale artifact to exit 1, received ${staleResult.status ?? staleResult.signal}.`
    );
  }
  if (readFileSync(staleTypesPath, 'utf-8') !== staleTypes) {
    throw new Error(
      `${name}: packed @platejs/cli generate --check rewrote a stale artifact.`
    );
  }
}

export async function bundleConsumerEntryAsync(
  consumerDirectory,
  entryName,
  externals
) {
  if (globalThis.Bun?.build) {
    const result = await globalThis.Bun.build({
      entrypoints: [join(consumerDirectory, entryName)],
      external: externals,
      format: 'esm',
      minify: true,
      target: 'node',
      tsconfig: join(consumerDirectory, 'tsconfig.bundler.json'),
    });
    if (!result.success) {
      const detail = result.logs.map((entry) => entry.message).join('\n');
      throw new Error(
        `${entryName}: Bun.build failed${detail ? `\n${detail}` : ''}`
      );
    }
    if (result.outputs.length !== 1) {
      throw new Error(
        `${entryName}: expected one bundled JavaScript output, found ${result.outputs.length}`
      );
    }
    return result.outputs[0].text();
  }

  const outputDirectory = join(
    consumerDirectory,
    `bundle-${entryName.replace(/\W+/g, '-')}`
  );

  const externalArguments = externals.flatMap((specifier) => [
    '--external',
    specifier,
  ]);

  await runCommandAsync(
    join(repoRoot, 'node_modules', '.bin', 'bun'),
    [
      'build',
      entryName,
      '--format=esm',
      '--target=node',
      '--outdir',
      outputDirectory,
      '--tsconfig-override=tsconfig.bundler.json',
      '--minify',
      ...externalArguments,
    ],
    { cwd: consumerDirectory }
  );

  const outputs = walkFiles(outputDirectory).filter((file) =>
    javascriptExtensionPattern.test(file)
  );

  if (outputs.length !== 1) {
    throw new Error(
      `${entryName}: expected one bundled JavaScript output, found ${outputs.length}`
    );
  }

  return readFileSync(outputs[0], 'utf-8');
}
