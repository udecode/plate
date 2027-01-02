import {
  ImageRules,
  MediaEmbedRules,
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  MediaEmbedPlugin,
  VideoPlugin,
} from 'platejs/media';
import { nodeView } from 'platejs/react';

import { AudioElement } from '@/registry/components/editor/media-audio';
import { MediaEmbedElement } from '@/registry/components/editor/media-embed';
import { FileElement } from '@/registry/components/editor/media-file';
import { ImageElement } from '@/registry/components/editor/media-image';
import { MediaPreviewPlugin } from '@/registry/components/editor/media-preview-dialog';
import { MediaUrlPlugin } from '@/registry/components/editor/media-url-dialog';
import { VideoElement } from '@/registry/components/editor/media-video';

export const MediaKit = [
  ImagePlugin.configure({
    inputRules: [ImageRules.autoImage({ variant: 'paste' })],
  }),
  nodeView({
    component: ImageElement,
    type: ImagePlugin.key,
  }),
  MediaPreviewPlugin,
  MediaUrlPlugin,
  MediaEmbedPlugin.configure({
    inputRules: [MediaEmbedRules.autoEmbed({ variant: 'paste' })],
  }),
  nodeView({
    component: MediaEmbedElement,
    type: MediaEmbedPlugin.key,
  }),
  VideoPlugin,
  nodeView({
    component: VideoElement,
    type: VideoPlugin.key,
  }),
  AudioPlugin,
  nodeView({
    component: AudioElement,
    type: AudioPlugin.key,
  }),
  FilePlugin,
  nodeView({ component: FileElement, type: FilePlugin.key }),
];
