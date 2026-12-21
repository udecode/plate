import path from 'node:path';

import { evaluatePageLoad } from './page-load-analyze.ts';

const appRoot = path.join(import.meta.dirname, '..');
const distDir = path.join(appRoot, process.argv[2] ?? '.next');

const result = evaluatePageLoad({ appRoot, distDir });

for (const line of result.logs) console.log(line);
for (const line of result.errors) console.error(line);

if (result.exitCode !== 0) {
  process.exit(result.exitCode);
}
