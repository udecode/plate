import { PLUGINS } from 'platejs';

export const alignConfig = {
  targetPlugins: [
    PLUGINS.heading,
    PLUGINS.paragraph,
    PLUGINS.image,
    PLUGINS.mediaEmbed,
    PLUGINS.audio,
    PLUGINS.file,
    PLUGINS.upload,
    PLUGINS.video,
  ],
} as const;
