import { spawnSync } from 'node:child_process';
import { join, relative, resolve, sep } from 'node:path';

import {
  spawnAsync,
  truncateOutput,
  typescriptCompiler,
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
