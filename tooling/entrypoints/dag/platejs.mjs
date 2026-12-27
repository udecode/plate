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
  callout: [],
  'code-block': [],
  column: [],
  date: [],
  details: [],
  find: [],
  footnote: [],
  indent: [],
  link: [],
  list: [],
  math: [],
  mention: [],
  'non-printing': [],
  toc: [],
});
export const publicFeatureDependencies = Object.freeze({
  comments: [],
  database: [],
  dnd: [],
  field: [],
  'labs/board': [],
  'labs/ink': [],
  'labs/lint': [],
  'labs/prompt-editor': [],
  'labs/reference': [],
  lock: [],
  media: [],
  table: [],
  upload: [],
});
export const publicFeatureReactEntrypoints = Object.freeze([
  'comments',
  'database',
  'dnd',
  'field',
  'labs/board',
  'labs/ink',
  'lock',
  'table',
]);
export const publicReactOnlyEntrypoints = Object.freeze([]);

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
