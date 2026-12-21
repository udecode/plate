import { chmodSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { assertPackageBuildArtifacts } from './check-package-build-artifacts.mjs';

const AOT_OMITTED_WARNING =
  'the .aot.ts files that --aot compiles a package from are left out';

export async function buildBunPackage({
  entrypoints,
  knownImportCycles = [],
  packageRoot = process.cwd(),
  runtimeImportBoundaries = [],
  splitting = true,
  target = 'node',
  tsconfig = 'tsconfig.build.json',
}) {
  const root = path.resolve(packageRoot);
  const srcDir = path.join(root, 'src');
  const distDir = path.join(root, 'dist');
  const resolvedEntries = entrypoints.map((entry) => path.resolve(root, entry));
  const tsconfigPath = path.resolve(root, tsconfig);

  rmSync(distDir, { force: true, recursive: true });

  const result = await Bun.build({
    dts: true,
    entrypoints: resolvedEntries,
    format: 'esm',
    minify: { identifiers: true, syntax: false, whitespace: false },
    outdir: distDir,
    packages: 'external',
    root: srcDir,
    sourcemap: process.env.CI ? 'none' : 'linked',
    splitting,
    target,
    throw: false,
    tsconfig: existsSync(tsconfigPath) ? tsconfigPath : undefined,
  });

  const actionableLogs = result.logs.filter(
    (log) =>
      !(
        (log.level === 'warn' || log.level === 'warning') &&
        typeof log.message === 'string' &&
        log.message.includes(AOT_OMITTED_WARNING)
      )
  );

  if (!result.success || actionableLogs.length > 0) {
    const formatted = actionableLogs
      .map((log) => {
        const loc = log.position
          ? `${log.position.file}:${log.position.line}:${log.position.column}: `
          : '';
        return `${log.level}: ${loc}${log.message}`;
      })
      .join('\n');
    throw new Error(
      `Bun.build failed for ${path.basename(root)}:\n${formatted || 'Unknown build failure'}`
    );
  }

  for (const output of result.outputs) {
    if (output.kind === 'aot-source') {
      rmSync(output.path, { force: true });
    }
  }

  const packageJson = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf-8')
  );
  const binTargets =
    typeof packageJson.bin === 'string'
      ? [packageJson.bin]
      : Object.values(packageJson.bin ?? {});

  for (const targetBin of binTargets) {
    if (typeof targetBin !== 'string') continue;
    const binPath = path.resolve(root, targetBin);
    if (existsSync(binPath)) chmodSync(binPath, 0o755);
  }

  assertPackageBuildArtifacts(root, {
    knownImportCycles,
    runtimeImportBoundaries,
  });
}
