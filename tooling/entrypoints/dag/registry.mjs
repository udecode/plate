import {
  client,
  directory,
  headless,
  privateDirectory,
  root,
} from './builders.mjs';
import { platejsEntrypointDag } from './platejs.mjs';

export const entrypointDags = {
  platejs: platejsEntrypointDag,
  '@platejs/test': {
    entrypoints: {
      device: headless(
        privateDirectory(
          'device',
          ['playwright', 'root'],
          ['platejs/testing'],
          {
            peerDependencies: ['@playwright/test'],
          }
        )
      ),
      playwright: headless(
        directory('playwright', ['root'], ['platejs', 'platejs/testing'], {
          peerDependencies: ['@playwright/test'],
        })
      ),
      react: client(
        directory('react', [], ['platejs', 'platejs/react'], {
          peerDependencies: ['@testing-library/react', 'react', 'react-dom'],
        })
      ),
      root: headless(
        root(
          [],
          ['platejs', 'platejs/compiler', 'platejs/html', 'platejs/testing']
        )
      ),
    },
    packageRoot: 'packages/test',
    sourceMarker: '/packages/test/src/',
    taskPartitions: {
      device: ['device'],
      playwright: ['playwright'],
      react: ['react'],
      root: ['root'],
    },
  },
};
