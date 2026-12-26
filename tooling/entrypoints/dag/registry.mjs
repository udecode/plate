import { headless, root } from './builders.mjs';
import { platejsEntrypointDag } from './platejs.mjs';

export const entrypointDags = {
  '@platejs/playwright': {
    entrypoints: {
      root: headless(root([], ['platejs', 'platejs/test'])),
    },
    packageRoot: 'packages/playwright',
    sourceMarker: '/packages/playwright/src/',
    taskPartitions: {
      root: ['root'],
    },
  },
  platejs: platejsEntrypointDag,
};
