import { platejsEntrypointsAF } from './platejs-entrypoints-a-f.mjs';
import { platejsEntrypointsFS } from './platejs-entrypoints-f-s.mjs';
import { platejsEntrypointsTZ } from './platejs-entrypoints-t-z.mjs';
import {
  platejsSourceOwners,
  platejsTaskPartitions,
} from './platejs-partitions.mjs';

export const rootFeatureDependencies = Object.freeze({
  'basic-nodes': [],
  'basic-styles': [],
  'code-block': [],
  indent: [],
  link: [],
  list: [],
});
export const publicFeatureDependencies = Object.freeze({
  board: [],
  callout: [],
  column: [],
  comments: [],
  database: [],
  date: [],
  details: [],
  dnd: [],
  field: [],
  find: [],
  footnote: [],
  ink: [],
  lint: [],
  lock: [],
  media: [],
  mention: [],
  'prompt-editor': [],
  reference: [],
  table: [],
  toc: [],
  upload: [],
});
export const publicFeatureReactEntrypoints = Object.freeze([
  'board',
  'comments',
  'database',
  'dnd',
  'field',
  'footnote',
  'ink',
  'lock',
  'table',
  'toc',
]);
export const publicReactOnlyEntrypoints = Object.freeze(['non-printing']);

export const platejsEntrypointDag = {
  entrypoints: {
    ...platejsEntrypointsAF,
    ...platejsEntrypointsFS,
    ...platejsEntrypointsTZ,
  },
  fallbackEntrypoint: 'root',
  packageRoot: 'packages/platejs',
  sourceMarker: '/packages/platejs/src/',
  sourceOwners: platejsSourceOwners,
  taskPartitions: platejsTaskPartitions,
};
