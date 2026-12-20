import {
  ImageRules,
  MediaEmbedRules,
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  MediaEmbedPlugin,
  VideoPlugin,
} from 'platejs/media';
import { toReactPlugin } from 'platejs/react';

import { AudioElement } from '@/registry/components/editor/media-audio';
import { MediaEmbedElement } from '@/registry/components/editor/media-embed';
import { FileElement } from '@/registry/components/editor/media-file';
import { ImageElement } from '@/registry/components/editor/media-image';
import { MediaPreviewPlugin } from '@/registry/components/editor/media-preview-dialog';
import { MediaUrlPlugin } from '@/registry/components/editor/media-url-dialog';
import { VideoElement } from '@/registry/components/editor/media-video';

export const MediaKit = [
  toReactPlugin(ImagePlugin).configure({
    component: ImageElement,
    inputRules: [ImageRules.autoImage({ variant: 'paste' })],
  }),
  MediaPreviewPlugin,
  MediaUrlPlugin,
  toReactPlugin(MediaEmbedPlugin).configure({
    component: MediaEmbedElement,
    inputRules: [MediaEmbedRules.autoEmbed({ variant: 'paste' })],
  }),
  toReactPlugin(VideoPlugin).configure({ component: VideoElement }),
  toReactPlugin(AudioPlugin).configure({ component: AudioElement }),
  toReactPlugin(FilePlugin).configure({ component: FileElement }),
];
