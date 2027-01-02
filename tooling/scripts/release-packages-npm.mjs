import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(scriptDir, '..', '..');
const changesetConfigPath = path.join(repoRoot, '.changeset/config.json');

export function readFixedPackages(root = repoRoot) {
  const configPath = path.join(root, '.changeset/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf-8'));
  const fixedGroups = Array.isArray(config.fixed) ? config.fixed : [];
  const packages = fixedGroups
    .flat()
    .filter((name) => typeof name === 'string');

  if (packages.length === 0) {
    throw new Error(
      `No fixed release packages configured in ${changesetConfigPath}.`
    );
  }

  return [...new Set(packages)];
}

export function readPackageVersion(pkgName, root = repoRoot) {
  const folder = pkgName.startsWith('@platejs/')
    ? pkgName.slice('@platejs/'.length)
    : pkgName;
  const manifestPath = path.join(root, 'packages', folder, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));

  if (typeof manifest.version !== 'string' || !manifest.version) {
    throw new Error(`Missing version in ${manifestPath}.`);
  }

  return manifest.version;
}

export function readNpmDistTags(pkgName, env = process.env) {
  const result = spawnSync('npm', ['view', pkgName, 'dist-tags', '--json'], {
    cwd: repoRoot,
    encoding: 'utf-8',
    env: {
      ...env,
      NO_UPDATE_NOTIFIER: '1',
      npm_config_fund: 'false',
      npm_config_loglevel: 'error',
      npm_config_prefer_online: 'true',
    },
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `npm view ${pkgName} dist-tags failed: ${(result.stderr || result.stdout).trim()}`
    );
  }

  return JSON.parse(result.stdout);
}

export function ensureNpmAuth(env = process.env) {
  if (!env.NPM_TOKEN || !env.HOME) return;
  const npmrcPath = path.join(env.HOME, '.npmrc');
  const authLine = `//registry.npmjs.org/:_authToken=${env.NPM_TOKEN}\n`;
  if (existsSync(npmrcPath)) {
    const content = readFileSync(npmrcPath, 'utf-8');
    if (/^\s*\/\/registry\.npmjs\.org\/:[_-]authToken=/im.test(content)) return;
    appendFileSync(npmrcPath, `\n${authLine}`);
    return;
  }
  writeFileSync(npmrcPath, authLine, { mode: 0o600 });
}

export function runCommand(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.status}`
    );
  }
}
