'use client';

import { remoteCursorDecoration } from 'plitejs/sync/react';

import { toReactPlugin } from '../../react/core';
import { createPluginFactory } from '../../react/plugin/pluginFactory.internal';
import type { InternalReactPluginAdapterResult } from '../../react/plugin/toReactPlugin';
import { SyncPlugin, type SyncPluginOptions } from '../SyncPlugin';

const syncRemoteCursorDecoration = {
  ...remoteCursorDecoration,
  decorate: {
    ...remoteCursorDecoration.decorate,
    static: false,
  },
};

type PlateSyncReactPlugin = InternalReactPluginAdapterResult<
  ReturnType<typeof SyncPlugin.create>,
  typeof syncRemoteCursorDecoration
>;

interface SyncReactPluginFactoryType {
  readonly input: SyncPluginOptions;
  readonly output: PlateSyncReactPlugin;
}

/**
 * Creates React-ready Plate sync plugins that pair `SyncPlugin` with
 * multi-leaf and multi-block remote collaborator selection decorations.
 */
export const SyncReactPlugin = createPluginFactory<SyncReactPluginFactoryType>(
  (options) =>
    toReactPlugin(SyncPlugin.create(options), syncRemoteCursorDecoration)
);
