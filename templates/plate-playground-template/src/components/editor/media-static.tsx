import {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseMediaEmbedPlugin,
  BaseVideoPlugin,
} from 'platejs/media';

import { AudioElementStatic } from '@/components/editor/media-audio-static';
import { MediaEmbedElementStatic } from '@/components/editor/media-embed-static';
import { FileElementStatic } from '@/components/editor/media-file-static';
import { ImageElementStatic } from '@/components/editor/media-image-static';
import { VideoElementStatic } from '@/components/editor/media-video-static';

export const BaseMediaKit = [
  BaseImagePlugin.configure({ component: ImageElementStatic }),
  BaseVideoPlugin.configure({ component: VideoElementStatic }),
  BaseAudioPlugin.configure({ component: AudioElementStatic }),
  BaseFilePlugin.configure({ component: FileElementStatic }),
  BaseMediaEmbedPlugin.configure({
    component: MediaEmbedElementStatic,
  }),
];
