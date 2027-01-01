import { buildBunPackage } from '../../tooling/scripts/build-bun-package.mjs';

await buildBunPackage({
  entrypoints: [
    'src/bin.ts',
    'src/compiler/index.ts',
    'src/evaluation-worker.ts',
  ],
  packageRoot: import.meta.dirname,
  runtimeImportBoundaries: [
    {
      entry: 'dist/bin.js',
      forbiddenPackages: ['platejs', 'plitejs'],
    },
  ],
  target: 'node',
});
