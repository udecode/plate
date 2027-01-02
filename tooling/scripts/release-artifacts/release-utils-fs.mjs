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
import { dirname, join } from 'node:path';

import { repoRoot, spawnAsync } from './release-utils-process.mjs';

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

export const isFile = (filePath) =>
  existsSync(filePath) && statSync(filePath).isFile();

export function ensureDirectory(directory) {
  if (!existsSync(directory)) {
    mkdirSync(directory, { recursive: true });
  }
  if (!statSync(directory).isDirectory()) {
    throw new Error(`${directory} is not a directory`);
  }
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
      // Fall back to fs.promises.rm when detached spawn fails.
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

export function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

export function writeJson(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export function normalizeBundle(source) {
  return source.replace(/\/\/# sourceMappingURL=.*$/gm, '').trim();
}
