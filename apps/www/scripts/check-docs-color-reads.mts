import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { listDocPages } from '../../../tooling/scripts/docs-sources.mjs';
import { assertSourceColorReads } from './css-reads.mts';

for (const { file } of listDocPages(
  fileURLToPath(new URL('../../../', import.meta.url))
)) {
  await assertSourceColorReads(
    file,
    readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf-8')
  );
}

console.info('Docs color reads check passed.');
