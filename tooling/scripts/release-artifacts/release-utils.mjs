import { spawn } from 'node:child_process';
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  promises as fsPromises,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { builtinModules } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..'
);
export const temporaryRoot = join(repoRoot, '.tmp');
export const typescriptCompiler = join(repoRoot, 'node_modules', '.bin', 'tsc');
export const typescript5Compiler = join(
  repoRoot,
  'node_modules',
  'typescript5',
  'bin',
  'tsc'
);

function resolveNodeBinary() {
  if (process.env.PLATE_NODE_BIN) return process.env.PLATE_NODE_BIN;
  if (!globalThis.Bun) return process.execPath;
  const pathEntries = (process.env.PATH ?? '').split(
    process.platform === 'win32' ? ';' : ':'
  );
  const names = process.platform === 'win32' ? ['node.exe', 'node'] : ['node'];
  for (const dir of pathEntries) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'node';
}

export const nodeBinary = resolveNodeBinary();

export const identifierPattern = /^[A-Za-z_$][\w$]*$/;
export const javascriptExtensionPattern = /\.(?:c|m)?js$/;
export const leadingDotSlashPattern = /^\.\//;
export const exportAliasPattern = /\s+as\s+/;
export const builtins = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);

export const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

export const isFile = (filePath) =>
  existsSync(filePath) && statSync(filePath).isFile();

export const isExternalSpecifier = (specifier) =>
  !specifier.startsWith('.') &&
  !specifier.startsWith('/') &&
  !specifier.startsWith('#') &&
  !specifier.includes(':');

export function getDependencyName(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

export function getTypesTargetPackage(dependencyName) {
  if (!dependencyName.startsWith('@types/')) return null;
  const target = dependencyName.slice('@types/'.length);
  return target.includes('__') ? `@${target.replace('__', '/')}` : target;
}

export function normalizePackedPath(value) {
  const filePath = typeof value === 'string' ? value : value.path;
  return filePath.replace(leadingDotSlashPattern, '').split(sep).join('/');
}

export function resolvePackageTarget(packageDirectory, target) {
  const absolutePath = resolve(packageDirectory, target);
  if (!absolutePath.startsWith(`${packageDirectory}${sep}`)) {
    throw new Error(`${target}: package export escapes its package`);
  }
  return absolutePath;
}

export function readConditionalTarget(value, conditions) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;

  for (const condition of conditions) {
    const target = readConditionalTarget(value[condition], conditions);
    if (target) return target;
  }

  return null;
}

export function readPublicTypesTarget(value) {
  if (typeof value === 'string') {
    if (javascriptExtensionPattern.test(value)) {
      return value.replace(javascriptExtensionPattern, '.d.ts');
    }
    return value.endsWith('.json') ? value : null;
  }

  return readConditionalTarget(value, ['types']);
}

export function getPublicExports(packageJson) {
  const packageExports = packageJson.exports;
  if (!packageExports || typeof packageExports !== 'object') return [];

  return Object.entries(packageExports).map(([subpath, value]) => ({
    importTarget: readConditionalTarget(value, ['import', 'default']),
    specifier:
      subpath === '.'
        ? packageJson.name
        : `${packageJson.name}/${subpath.replace(leadingDotSlashPattern, '')}`,
    subpath,
    typesTarget: readPublicTypesTarget(value),
  }));
}

export function getOptionalPeerNames(packageJson) {
  return new Set(
    Object.entries(packageJson.peerDependenciesMeta ?? {})
      .filter(([, metadata]) => metadata?.optional === true)
      .map(([name]) => name)
  );
}

export function resolvePackageSubpathImport(packageJson, specifier) {
  const packageImports = packageJson?.imports;

  if (
    !packageImports ||
    typeof packageImports !== 'object' ||
    Array.isArray(packageImports) ||
    !specifier.startsWith('#')
  ) {
    return null;
  }

  if (Object.hasOwn(packageImports, specifier)) {
    return {
      key: specifier,
      substitution: null,
      value: packageImports[specifier],
    };
  }

  let bestMatch = null;

  for (const [key, value] of Object.entries(packageImports)) {
    if (!key.startsWith('#')) continue;
    const wildcardIndex = key.indexOf('*');
    if (wildcardIndex === -1 || key.includes('*', wildcardIndex + 1)) {
      continue;
    }

    const prefix = key.slice(0, wildcardIndex);
    const suffix = key.slice(wildcardIndex + 1);

    if (
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      specifier.length >= prefix.length + suffix.length &&
      (!bestMatch ||
        prefix.length > bestMatch.prefixLength ||
        (prefix.length === bestMatch.prefixLength &&
          suffix.length > bestMatch.suffixLength))
    ) {
      bestMatch = {
        key,
        prefixLength: prefix.length,
        substitution: specifier.slice(
          prefix.length,
          specifier.length - suffix.length
        ),
        suffixLength: suffix.length,
        value,
      };
    }
  }

  return bestMatch
    ? {
        key: bestMatch.key,
        substitution: bestMatch.substitution,
        value: bestMatch.value,
      }
    : null;
}

export function collectSubpathImportRuntimeTargets(value, substitution = null) {
  const targets = new Set();
  const visit = (current) => {
    if (typeof current === 'string') {
      targets.add(
        substitution === null ? current : current.replaceAll('*', substitution)
      );
      return;
    }

    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }

    if (!current || typeof current !== 'object') return;

    for (const [condition, nested] of Object.entries(current)) {
      if (condition === 'types') continue;
      visit(nested);
    }
  };

  visit(value);

  return [...targets].sort(compareStrings);
}

export function cloneDirectory(
  source,
  destination,
  { prefix = '', skipNodeModules = false, skipRelativePaths } = {}
) {
  ensureDirectory(destination);

  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (skipNodeModules && entry.name === 'node_modules') continue;

    const relativeEntry = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (skipRelativePaths?.has(relativeEntry)) continue;

    const srcPath = join(source, entry.name);
    const dstPath = join(destination, entry.name);
    const resolvedSrc = entry.isSymbolicLink()
      ? realpathSync(srcPath)
      : srcPath;
    const stat = entry.isSymbolicLink() ? statSync(resolvedSrc) : null;

    if (entry.isDirectory() || stat?.isDirectory()) {
      cloneDirectory(resolvedSrc, dstPath, {
        prefix: relativeEntry,
        skipNodeModules,
        skipRelativePaths,
      });
    } else if (entry.isFile() || stat?.isFile()) {
      try {
        copyFileSync(resolvedSrc, dstPath, fsConstants.COPYFILE_FICLONE);
      } catch {
        copyFileSync(resolvedSrc, dstPath);
      }
    }
  }
}

const DARWIN_CP = '/bin/cp';
const POSIX_RM = '/bin/rm';
const CAN_USE_DARWIN_CLONE =
  process.platform === 'darwin' && existsSync(DARWIN_CP);
const CAN_USE_POSIX_RM = process.platform !== 'win32' && existsSync(POSIX_RM);

let darwinClonefileLoader = null;

function getDarwinClonefile() {
  if (process.platform !== 'darwin' || !globalThis.Bun) {
    return Promise.resolve(null);
  }
  if (!darwinClonefileLoader) {
    darwinClonefileLoader = import('bun:ffi')
      .then(({ dlopen }) => {
        const lib = dlopen('/usr/lib/libSystem.B.dylib', {
          clonefile: {
            args: ['cstring', 'cstring', 'int'],
            returns: 'int',
          },
        });
        return lib.symbols.clonefile;
      })
      .catch(() => null);
  }
  return darwinClonefileLoader;
}

export async function removeDirectoryAsync(directory) {
  if (!existsSync(directory)) return;
  if (CAN_USE_POSIX_RM) {
    const result = await spawnAsync(POSIX_RM, ['-rf', directory], {
      cwd: repoRoot,
      env: process.env,
    });
    if (!result.error && result.status === 0) return;
  }
  await fsPromises.rm(directory, { force: true, recursive: true });
}

export function removeDirectoryDetached(directory) {
  if (!existsSync(directory)) return;
  if (CAN_USE_POSIX_RM) {
    try {
      const child = spawn(POSIX_RM, ['-rf', directory], {
        cwd: repoRoot,
        detached: true,
        env: process.env,
        stdio: 'ignore',
      });
      child.unref();
      return;
    } catch {
      // Fall back to synchronous removal if detached spawn fails.
    }
  }
  fsPromises.rm(directory, { force: true, recursive: true }).catch(() => {});
}

async function copyFileFicloneAsync(srcPath, dstPath) {
  try {
    await fsPromises.copyFile(srcPath, dstPath, fsConstants.COPYFILE_FICLONE);
  } catch {
    await fsPromises.copyFile(srcPath, dstPath);
  }
}

export async function cloneDirectoryAsync(
  source,
  destination,
  {
    prefix = '',
    skipNodeModules = false,
    skipRelativePaths,
    symlinkFree = false,
  } = {}
) {
  const canFastCloneWholeDir =
    CAN_USE_DARWIN_CLONE &&
    prefix === '' &&
    (!skipNodeModules || !existsSync(join(source, 'node_modules'))) &&
    !existsSync(destination);

  if (canFastCloneWholeDir) {
    await fsPromises.mkdir(dirname(destination), { recursive: true });
    if (symlinkFree) {
      const clonefile = await getDarwinClonefile();
      if (clonefile) {
        const status = clonefile(
          Buffer.from(`${source}\0`),
          Buffer.from(`${destination}\0`),
          0
        );
        if (status === 0) {
          if (skipRelativePaths?.size) {
            await Promise.all(
              [...skipRelativePaths].map((relPath) =>
                removeDirectoryAsync(join(destination, relPath))
              )
            );
          }
          return;
        }
      }
    }
    // Dereference symlinks (-L) + APFS copy-on-write (-c) into a physical tree.
    const result = await spawnAsync(DARWIN_CP, ['-cRL', source, destination], {
      cwd: repoRoot,
      env: process.env,
    });
    if (!result.error && result.status === 0) {
      if (skipRelativePaths?.size) {
        await Promise.all(
          [...skipRelativePaths].map((relPath) =>
            removeDirectoryAsync(join(destination, relPath))
          )
        );
      }
      return;
    }
  }

  await fsPromises.mkdir(destination, { recursive: true });
  const entries = await fsPromises.readdir(source, { withFileTypes: true });
  await Promise.all(
    entries.map(async (entry) => {
      if (skipNodeModules && entry.name === 'node_modules') return;
      const relativeEntry = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (skipRelativePaths?.has(relativeEntry)) return;

      const srcPath = join(source, entry.name);
      const dstPath = join(destination, entry.name);
      const resolvedSrc = entry.isSymbolicLink()
        ? await fsPromises.realpath(srcPath)
        : srcPath;
      const stat = entry.isSymbolicLink()
        ? await fsPromises.stat(resolvedSrc)
        : null;

      if (entry.isDirectory() || stat?.isDirectory()) {
        await cloneDirectoryAsync(resolvedSrc, dstPath, {
          prefix: relativeEntry,
          skipNodeModules,
          skipRelativePaths,
        });
      } else if (entry.isFile() || stat?.isFile()) {
        await copyFileFicloneAsync(resolvedSrc, dstPath);
      }
    })
  );
}

export function walkFiles(directory, files = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = join(directory, entry.name);
    if (entry.isDirectory()) {
      walkFiles(absolutePath, files);
    } else if (entry.isFile()) {
      files.push(absolutePath);
    }
  }
  return files;
}

export function ensureDirectory(directory) {
  if (!existsSync(directory)) {
    mkdirSync(directory, { recursive: true });
  }
  if (!statSync(directory).isDirectory()) {
    throw new Error(`${directory} is not a directory`);
  }
}

export function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

export function writeJson(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export function normalizeBundle(source) {
  return source.replace(/\/\/# sourceMappingURL=.*$/gm, '').trim();
}

export function resolveReleaseArtifactConcurrency() {
  const fromEnv = Number(process.env.CHECK_CORES);
  if (Number.isInteger(fromEnv) && fromEnv > 0) {
    return Math.min(fromEnv, 12);
  }
  return Math.min(8, Math.max(1, availableParallelism()));
}

export async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.max(1, Math.min(concurrency, items.length)) },
      runWorker
    )
  );
  return results;
}

export function spawnAsync(command, args, { cwd, env }) {
  return new Promise((resolveResult) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout?.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk) => stderrChunks.push(chunk));
    child.once('error', (error) => {
      resolveResult({
        error,
        signal: null,
        status: null,
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
      });
    });
    child.once('close', (status, signal) => {
      resolveResult({
        error: null,
        signal,
        status,
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
      });
    });
  });
}

export function truncateOutput(output, maxLength = 6000) {
  if (output.length <= maxLength) return output;
  const half = Math.floor(maxLength / 2);
  return `${output.slice(0, half)}\n... ${output.length - maxLength} characters omitted ...\n${output.slice(-half)}`;
}

export async function runCommandAsync(command, args, { cwd, env }) {
  const result = await spawnAsync(command, args, {
    cwd,
    env: { ...process.env, CI: 'true', ...env },
  });

  if (result.error) throw result.error;

  if (result.status !== 0) {
    const output = [result.stdout.trim(), result.stderr.trim()]
      .filter(Boolean)
      .join('\n');

    throw new Error(
      [
        `${command} ${args.join(' ')} exited with ${result.status}`,
        truncateOutput(output),
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  return result;
}

export async function captureProof(errors, label, proof) {
  try {
    await proof();
    console.log(`Verified ${label}.`);
  } catch (error) {
    errors.push(
      `${label}:\n${error instanceof Error ? error.message : String(error)}`
    );
  }
}
