import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { listDocPages } from '../../../tooling/scripts/docs-sources.mjs';
import { assertSourceColorReads } from './css-reads.mts';

const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const scriptPath = fileURLToPath(import.meta.url);

export async function checkDocsColorReads({
  docsByRelPath,
  repoRoot = DEFAULT_REPO_ROOT,
}: {
  docsByRelPath?: ReadonlyMap<string, string>;
  repoRoot?: string;
} = {}) {
  for (const { file } of listDocPages(repoRoot)) {
    const content =
      docsByRelPath?.get(file) ??
      readFileSync(path.join(repoRoot, file), 'utf-8');
    await assertSourceColorReads(file, content);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(scriptPath)
) {
  await checkDocsColorReads();
  console.info('Docs color reads check passed.');
}
