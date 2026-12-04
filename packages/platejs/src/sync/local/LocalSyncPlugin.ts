import {
  localSync,
  type LocalSyncPlugin as NativeLocalSyncPlugin,
  type LocalSyncPluginOptions,
} from 'plitejs/sync/local';

import { definePlugin } from '../../core';
import type { InternalBasePluginRuntimeExtension } from '../../lib/plugin/BasePlugin';
import { createBasePluginFactory } from '../../lib/plugin/basePluginFactory.internal';
import type { InternalPluginDefinitionOf } from '../../lib/plugin/pluginDefinitionLookup.internal';

const BaseLocalSyncBridge = definePlugin('localSync', {});

type BaseLocalSyncBridgeDefinition = InternalPluginDefinitionOf<
  typeof BaseLocalSyncBridge
>;

type PlateLocalSyncPlugin = InternalBasePluginRuntimeExtension<
  typeof BaseLocalSyncBridge,
  BaseLocalSyncBridgeDefinition,
  NativeLocalSyncPlugin
>;

interface LocalSyncPluginFactoryType {
  readonly input: LocalSyncPluginOptions;
  readonly output: PlateLocalSyncPlugin;
}

/**
 * Creates a headless Plate local-first sync plugin backed by a lock-free `StorageAdapter`,
 * causal `LocalOplog`, and optional zero-knowledge WebCrypto E2EE `BlindRelay`.
 */
export const LocalSyncPlugin =
  createBasePluginFactory<LocalSyncPluginFactoryType>((options) =>
    BaseLocalSyncBridge.extend(localSync(options))
  );
