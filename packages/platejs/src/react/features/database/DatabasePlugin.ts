import {
  BaseDatabasePlugin,
  type DatabaseData,
  type DatabaseSummary,
} from '../../../features/database';
import { toReactPlugin } from '../../core';

const getMissingDatabase: (databaseId: string) => DatabaseData = () => ({
  status: 'missing',
});

const EMPTY_DATABASES: readonly DatabaseSummary[] = [];
const getEmptyDatabaseList: () => readonly DatabaseSummary[] = () =>
  EMPTY_DATABASES;

/**
 * React database block plugin adding the `useDatabase` data-source injection
 * hook, `useDatabaseList` linked-view picker hook, and keyboard `Enter` focus handoff onto `BaseDatabasePlugin`.
 */
export const DatabasePlugin = toReactPlugin(BaseDatabasePlugin).extend(
  ({ schema: { type } }) => ({
    initialState: {
      entering: null as string | null,
      useDatabase: getMissingDatabase,
      useDatabaseList: getEmptyDatabaseList,
    },
    shortcuts: {
      enter: {
        handler: ({ editor }) => {
          const entry = editor.read.nodes.block({
            match: (node) => node.type === type,
            voids: true,
          });

          if (!entry) return false;

          editor
            .plugin(DatabasePlugin)
            .store.set({ entering: editor.key(entry[0]) });

          return true;
        },
        keys: 'enter',
      },
    },
  })
);
