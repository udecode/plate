import { ImageRules, MediaEmbedRules } from 'platejs/media';
import {
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  MediaEmbedPlugin,
  VideoPlugin,
} from 'platejs/media/react';

import { AudioElement } from '@/components/editor/media-audio';
import { MediaEmbedElement } from '@/components/editor/media-embed';
import { FileElement } from '@/components/editor/media-file';
import { ImageElement } from '@/components/editor/media-image';
import { MediaPreviewPlugin } from '@/components/editor/media-preview-dialog';
import { MediaUrlPlugin } from '@/components/editor/media-url-dialog';
import { VideoElement } from '@/components/editor/media-video';

export const MediaKit = [
  ImagePlugin.configure({
    component: ImageElement,
    inputRules: [ImageRules.autoImage({ variant: 'paste' })],
  }),
  MediaPreviewPlugin,
  MediaUrlPlugin,
  MediaEmbedPlugin.configure({
    component: MediaEmbedElement,
    inputRules: [MediaEmbedRules.autoEmbed({ variant: 'paste' })],
  }),
  VideoPlugin.configure({ component: VideoElement }),
  AudioPlugin.configure({ component: AudioElement }),
  FilePlugin.configure({ component: FileElement }),
];
