import { AuthoredPlugin } from '../../../authored/plugin';
import { definePlugin } from '../../../core';
import { SyncPlugin } from '../../../sync';

/** Opt-in plugin pairing `AuthoredPlugin` with `SyncPlugin` for collaborative tracked changes and multiplayer replay. */
export const AuthoredCollabPlugin =
  /*#__PURE__*/
  definePlugin({
    key: 'authoredCollab',
    build: () => [AuthoredPlugin, SyncPlugin],
  });
