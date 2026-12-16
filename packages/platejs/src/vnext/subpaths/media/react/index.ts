import type { ElementNode } from '../../../core';
import {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseMediaEmbedPlugin,
  BaseVideoPlugin,
  type ImageElement,
  type MediaEmbedElement,
  type MediaEmbedPluginState,
  type MediaPluginState,
} from '../../../features/media';
import {
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
} from '../../react';

export interface AudioElement extends ElementNode {
  readonly type: 'audio';
  readonly url: string;
  readonly width?: number | string;
}

export interface FileElement extends ElementNode {
  readonly name?: string;
  readonly type: 'file';
  readonly url: string;
  readonly width?: number | string;
}

export interface VideoElement extends ElementNode {
  readonly provider?: string;
  readonly sourceUrl?: string;
  readonly textAlign?:
    | 'center'
    | 'end'
    | 'justify'
    | 'left'
    | 'right'
    | 'start';
  readonly type: 'video';
  readonly url: string;
  readonly width?: number | string;
}

export interface MediaEmbedReactElement extends MediaEmbedElement {
  readonly textAlign?:
    | 'center'
    | 'end'
    | 'justify'
    | 'left'
    | 'right'
    | 'start';
}

type TypedMediaReactPluginHandle<
  THandle extends import('../../../core').AnyPluginHandle,
  TNode extends ElementNode,
  TState extends MediaPluginState = MediaPluginState,
> = Omit<ReactPluginHandle<THandle>, '__nodeType' | 'configure'> & {
  readonly __nodeType?: TNode;
  readonly base: THandle;
  readonly configure: (
    config: ReactPluginConfigOptions & {
      readonly initialState?: Partial<TState>;
    }
  ) => ReturnType<ReactPluginHandle<THandle>['configure']>;
  readonly defaultOptions: THandle['defaultOptions'];
  readonly extend: ReactPluginHandle<THandle>['extend'];
  readonly key: THandle['key'];
  readonly name: THandle['key'];
  readonly of: THandle['of'];
  readonly spec: THandle['spec'];
};

export const ImagePlugin: TypedMediaReactPluginHandle<
  typeof BaseImagePlugin,
  ImageElement
> = toReactPlugin(BaseImagePlugin);
export const VideoPlugin: TypedMediaReactPluginHandle<
  typeof BaseVideoPlugin,
  VideoElement
> = toReactPlugin(BaseVideoPlugin);
export const AudioPlugin: TypedMediaReactPluginHandle<
  typeof BaseAudioPlugin,
  AudioElement
> = toReactPlugin(BaseAudioPlugin);
export const FilePlugin: TypedMediaReactPluginHandle<
  typeof BaseFilePlugin,
  FileElement
> = toReactPlugin(BaseFilePlugin);
export const MediaEmbedPlugin: TypedMediaReactPluginHandle<
  typeof BaseMediaEmbedPlugin,
  MediaEmbedReactElement,
  MediaEmbedPluginState
> = toReactPlugin(BaseMediaEmbedPlugin);

/** Exact React media descriptors accepted by shared media controls. */
export type MediaPlugin =
  | typeof AudioPlugin
  | typeof FilePlugin
  | typeof ImagePlugin
  | typeof MediaEmbedPlugin
  | typeof VideoPlugin;
