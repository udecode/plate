import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Returns the web app subdirectory inside `private-apps/<name>`: `'apps/web'`
 * for Bun monorepo templates (e.g. Space) or `'.'` for flat web templates.
 * Auto-detects on disk so flat unit-test fixtures keep working unchanged.
 */
export function templateWebSubdir(root, name) {
  return existsSync(
    path.join(root, 'private-apps', name, 'apps', 'web', 'package.json')
  )
    ? 'apps/web'
    : '.';
}

export function templateWebRel(root, name, ...segments) {
  const subdir = templateWebSubdir(root, name);
  const parts =
    subdir === '.'
      ? ['private-apps', name, ...segments]
      : ['private-apps', name, subdir, ...segments];
  return parts.join('/');
}

export function templateWebAbs(root, name, ...segments) {
  return path.join(root, templateWebRel(root, name, ...segments));
}
