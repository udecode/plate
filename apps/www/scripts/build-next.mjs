import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  promises as fs,
  readdirSync,
  realpathSync,
  renameSync,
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

const NEXT_TRASH_PREFIX = 'next-trash-';

function stageDistClean(distDir, trashParentDir) {
  if (!existsSync(distDir)) return [];

  let entries = [];
  try {
    entries = readdirSync(distDir).filter(
      (entry) => !NEXT_CLEAN_PRESERVED_ENTRIES.has(entry)
    );
  } catch {
    return [];
  }

  const cleanupTargets = [];
  if (existsSync(trashParentDir)) {
    try {
      for (const entry of readdirSync(trashParentDir)) {
        if (entry.startsWith(NEXT_TRASH_PREFIX)) {
          cleanupTargets.push(path.join(trashParentDir, entry));
        }
      }
    } catch {
      // Ignore stale trash enumeration failures.
    }
  }

  if (entries.length === 0) return cleanupTargets;

  const trashDir = path.join(
    trashParentDir,
    `${NEXT_TRASH_PREFIX}${process.pid}-${Math.random().toString(16).slice(2, 8)}`
  );
  mkdirSync(trashDir, { recursive: true });
  let movedAny = false;

  for (const entry of entries) {
    const src = path.join(distDir, entry);
    const dest = path.join(trashDir, entry);
    try {
      renameSync(src, dest);
      movedAny = true;
    } catch {
      rmSync(src, { force: true, recursive: true });
    }
  }

  if (movedAny) {
    cleanupTargets.push(trashDir);
  } else {
    rmSync(trashDir, { force: true, recursive: true });
  }

  return cleanupTargets;
}

async function deleteTrashTargets(targets) {
  if (targets.length === 0) return;
  await Promise.all(
    targets.map((target) => fs.rm(target, { force: true, recursive: true }))
  );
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

  const wwwCacheDir = path.join(appRoot, 'node_modules/.cache/plate-www');
  const trashTargets = cliArgs.includes('--experimental-build-mode')
    ? []
    : stageDistClean(distDir, wwwCacheDir);

  const compileCacheDir = path.join(wwwCacheDir, 'v8-compile-cache');
  const nextEnv = {
    ...process.env,
    ...(process.env.NODE_COMPILE_CACHE === undefined &&
    process.env.PLATE_WWW_COMPILE_CACHE !== '0'
      ? { NODE_COMPILE_CACHE: compileCacheDir }
      : {}),
    ...(shouldSkipFumadocsInit(appRoot, process.env)
      ? { _FUMADOCS_MDX: '1' }
      : {}),
    // Next reformats inherited flags for workers, so both spellings must agree.
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=${heapLimit} --max-old-space-size=${heapLimit}`,
  };

  console.log(`Next.js build heap limit: ${heapLimit} MiB`);
  const cleanupPromise = deleteTrashTargets(trashTargets);
  const nextExit = await new Promise((resolveExit, rejectExit) => {
    const child = spawn(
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
    child.once('error', rejectExit);
    child.once('close', (code, signal) => {
      resolveExit(signal ? 1 : (code ?? 1));
    });
  });

  await cleanupPromise;
  process.exit(nextExit);
}
