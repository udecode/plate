import { spawnSync } from 'node:child_process';
import {
  existsSync,
  promises as fs,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NEXT_CLEAN_PRESERVED_ENTRIES = new Set([
  'cache',
  'dev',
  'diagnostics',
  'lock',
  'trace',
]);

const PARALLEL_CLEAN_STAGES = [
  ['server/chunks/ssr', 'server/app/docs/components', 'static/chunks'],
  ['server/chunks', 'server/app/docs', 'static'],
  ['server/app', 'server', 'types', 'build', 'node_modules'],
];

async function preCleanDistDir(distDir) {
  if (!existsSync(distDir)) return;

  for (const stage of PARALLEL_CLEAN_STAGES) {
    const targets = stage
      .map((rel) => path.join(distDir, rel))
      .filter((target) => existsSync(target));
    if (targets.length > 0) {
      await Promise.all(
        targets.map((target) => fs.rm(target, { force: true, recursive: true }))
      );
    }
  }

  let remaining = [];
  try {
    remaining = readdirSync(distDir).filter(
      (entry) => !NEXT_CLEAN_PRESERVED_ENTRIES.has(entry)
    );
  } catch {
    return;
  }

  if (remaining.length > 0) {
    await Promise.all(
      remaining.map((entry) =>
        fs.rm(path.join(distDir, entry), { force: true, recursive: true })
      )
    );
  }
}

const scriptPath = fileURLToPath(import.meta.url);
const defaultAppRoot = path.resolve(import.meta.dirname, '..');

export const resolveDocsSourceDir = (env = process.env) =>
  env.PLATE_WWW_DYNAMIC_DOCS === '1'
    ? '.source-dev'
    : env.PLATE_WWW_ASYNC_DOCS === '1'
      ? '.source-async'
      : '.source';

const hasNonEmptyFile = (filePath) => {
  if (!existsSync(filePath)) return false;
  try {
    return statSync(filePath).size > 0;
  } catch {
    return false;
  }
};

export const shouldSkipFumadocsInit = (
  appRoot = defaultAppRoot,
  env = process.env
) => {
  if (env.PLATE_WWW_FORCE_MDX_INIT === '1' || env._FUMADOCS_MDX === '0') {
    return false;
  }
  const docsSourceDir = resolveDocsSourceDir(env);
  const sourceRoot = path.join(appRoot, docsSourceDir);
  const entryFile =
    docsSourceDir === '.source-dev' ? 'dynamic.ts' : 'server.ts';
  return (
    hasNonEmptyFile(path.join(sourceRoot, 'source.config.mjs')) &&
    hasNonEmptyFile(path.join(sourceRoot, 'browser.ts')) &&
    hasNonEmptyFile(path.join(sourceRoot, entryFile))
  );
};

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(path.resolve(process.argv[1])) === realpathSync(scriptPath)
    );
  } catch {
    return path.resolve(process.argv[1]) === scriptPath;
  }
};

if (isMain()) {
  const appRoot = defaultAppRoot;
  const distDir = path.resolve(
    appRoot,
    process.env.PLATE_WWW_DIST_DIR ?? '.next'
  );
  const heapLimit = process.env.PLATE_BUILD_BASIC === '0' ? 8192 : 4096;
  const cliArgs = process.argv.slice(2);
  const useWebpack =
    process.env.PLATE_WWW_WEBPACK === '1' || cliArgs.includes('--webpack');
  const bundlerArgs = useWebpack
    ? cliArgs.includes('--webpack')
      ? []
      : ['--webpack']
    : cliArgs.includes('--turbopack')
      ? []
      : ['--turbopack'];
  const analyzeArgs =
    !useWebpack &&
    process.env.PLATE_WWW_ANALYZE === '1' &&
    !cliArgs.includes('--analyze')
      ? ['--analyze']
      : [];

  if (useWebpack) {
    rmSync(path.join(distDir, 'diagnostics/analyze'), {
      force: true,
      recursive: true,
    });
  } else {
    rmSync(path.join(distDir, 'page-load-report.json'), { force: true });
  }

  if (!cliArgs.includes('--experimental-build-mode')) {
    await preCleanDistDir(distDir);
  }

  const nextEnv = {
    ...process.env,
    ...(shouldSkipFumadocsInit(appRoot, process.env)
      ? { _FUMADOCS_MDX: '1' }
      : {}),
    // Next reformats inherited flags for workers, so both spellings must agree.
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=${heapLimit} --max-old-space-size=${heapLimit}`,
  };

  console.log(`Next.js build heap limit: ${heapLimit} MiB`);
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(import.meta.resolve('next/dist/bin/next')),
      'build',
      ...bundlerArgs,
      ...analyzeArgs,
      ...cliArgs,
    ],
    {
      env: nextEnv,
      stdio: 'inherit',
    }
  );

  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
