import type { NodeKey, PluginHandle } from '../../../core';
import {
  type BaseUploadOptions,
  BaseUploadPlugin,
  type UploadElement,
  type UploadPluginState,
  type UploadTask,
} from '../../../features/upload';
import {
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
} from '../../react';

export type UploadReactPluginState = Omit<UploadPluginState, 'tasks'> & {
  tasks: Partial<Record<NodeKey | string, UploadTask>>;
};

export interface UploadReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<UploadReactPluginState>;
}

type UploadReactBaseHandle = PluginHandle<
  'upload',
  BaseUploadOptions,
  UploadElement,
  Record<string, never>,
  Record<string, never>,
  UploadReactPluginState
>;

export type UploadReactPluginHandle = Omit<
  ReactPluginHandle<UploadReactBaseHandle>,
  '__nodeType' | 'configure'
> & {
  readonly __nodeType?: UploadElement;
  readonly base: UploadReactBaseHandle;
  readonly configure: (
    config: UploadReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<UploadReactBaseHandle>['configure']>;
  readonly defaultOptions: UploadReactBaseHandle['defaultOptions'];
  readonly extend: ReactPluginHandle<UploadReactBaseHandle>['extend'];
  readonly key: UploadReactBaseHandle['key'];
  readonly name: UploadReactBaseHandle['key'];
  readonly of: UploadReactBaseHandle['of'];
  readonly spec: UploadReactBaseHandle['spec'];
};

export const UploadPlugin: UploadReactPluginHandle = toReactPlugin(
  BaseUploadPlugin
) as unknown as UploadReactPluginHandle;

export type UploadDefinition = typeof UploadPlugin;
