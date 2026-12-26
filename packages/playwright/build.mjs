import { buildBunPackage } from '../../tooling/scripts/build-bun-package.mjs';

await buildBunPackage({
  entrypoints: ['src/index.ts'],
  packageRoot: import.meta.dirname,
  target: 'node',
});
