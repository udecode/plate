import type { HistoryApi, RuntimePluginTypeProviderOf } from '../../facade';
import {
  history,
  type HistoryPlugin as PliteHistoryPlugin,
  type HistoryStateApi,
  type HistoryTxApi,
} from '../../history/plite-history.internal';
import { definePlugin, type BasePlugin, type DefinitionOf } from '../plugin';

export type HistoryPluginState = {
  ignoredOrigins: readonly string[] | null;
  maxDepth: number;
  newBatchDelay: number;
  trackedOrigins: readonly string[] | null;
};

const BaseHistoryPlugin = definePlugin('history', {
  initialState: {
    ignoredOrigins: null,
    maxDepth: 100,
    newBatchDelay: 500,
    trackedOrigins: null,
  } satisfies HistoryPluginState,
});

type HistoryPluginDefinition = Readonly<{
  activate: true;
  api: HistoryApi;
  enabled: boolean;
  initialState: HistoryPluginState;
  name: 'history';
  on: true;
  read: HistoryStateApi;
  update: HistoryTxApi;
  validate: true;
}>;

type HistoryPluginDescriptor = BasePlugin<HistoryPluginDefinition> &
  RuntimePluginTypeProviderOf<PliteHistoryPlugin>;

const HistoryPluginImplementation = BaseHistoryPlugin.extend(({ store }) =>
  history({
    get ignoredOrigins() {
      return store.get('ignoredOrigins') ?? undefined;
    },
    get maxDepth() {
      return store.get('maxDepth');
    },
    get newBatchDelay() {
      return store.get('newBatchDelay');
    },
    get trackedOrigins() {
      return store.get('trackedOrigins') ?? undefined;
    },
  })
);

// Keep the exported descriptor finite; expanding the equivalent generic merge
// exhausts TypeScript when the complete package-integration graph is loaded.
export const HistoryPlugin =
  HistoryPluginImplementation as unknown as HistoryPluginDescriptor;

export type HistoryDefinition = DefinitionOf<typeof HistoryPlugin>;
