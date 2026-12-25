import {
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  MediaEmbedPlugin,
  VideoPlugin,
} from 'platejs/media';

import { AudioElementStatic } from '@/registry/components/editor/media-audio-static';
import { MediaEmbedElementStatic } from '@/registry/components/editor/media-embed-static';
import { FileElementStatic } from '@/registry/components/editor/media-file-static';
import { ImageElementStatic } from '@/registry/components/editor/media-image-static';
import { VideoElementStatic } from '@/registry/components/editor/media-video-static';

export const BaseMediaKit = [
  ImagePlugin.configure({ component: ImageElementStatic }),
  VideoPlugin.configure({ component: VideoElementStatic }),
  AudioPlugin.configure({ component: AudioElementStatic }),
  FilePlugin.configure({ component: FileElementStatic }),
  MediaEmbedPlugin.configure({
    component: MediaEmbedElementStatic,
  }),
];
