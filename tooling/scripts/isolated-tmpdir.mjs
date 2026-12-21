import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const resolveIsolatedTempParent = ({
  hasSlashTmp = existsSync('/tmp'),
  osTmpdir = tmpdir(),
  platform = process.platform,
} = {}) => {
  if (platform !== 'win32' && hasSlashTmp) return '/tmp';
  return osTmpdir;
};

export const isolatedTempEnv = (
  baseEnv,
  tmpDir,
  { platform = process.platform } = {}
) => ({
  ...baseEnv,
  PLATE_ISOLATED_TMPDIR: '1',
  TMPDIR: tmpDir,
  ...(platform === 'win32' ? { TEMP: tmpDir, TMP: tmpDir } : {}),
});

export const createIsolatedTempRoot = ({
  prefix = 'plate-tmp-',
  subdirs = [],
  tempParent = resolveIsolatedTempParent(),
} = {}) => {
  const root = mkdtempSync(join(tempParent, prefix));
  const dirs = {};
  for (const name of subdirs) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    dirs[name] = dir;
  }
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    process.off('exit', cleanup);
    rmSync(root, { force: true, recursive: true });
  };
  process.once('exit', cleanup);
  return { cleanup, dirs, root };
};
