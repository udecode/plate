'use client';

import {
  ImageRules,
  MediaEmbedRules,
  type AudioElement,
  AudioPlugin,
  type FileElement,
  FilePlugin,
  type ImageElement,
  ImagePlugin,
  type MediaEmbedElement,
  MediaEmbedPlugin,
  type VideoElement,
  VideoPlugin,
} from 'platejs/media';
import { type EditorElementProps, nodeView } from 'platejs/react';
import * as React from 'react';

import {
  barFallback,
  type LazyComponentLoader,
  lazyElement,
} from '@/registry/components/editor/lazy-kit-helpers';
import { MediaPreviewPlugin } from '@/registry/components/editor/media-preview-dialog';
import { MediaUrlPlugin } from '@/registry/components/editor/media-url-dialog';

export function createLazyMediaKit(
  lazyLoader: LazyComponentLoader = React.lazy
) {
  return [
    ImagePlugin.configure({
      inputRules: [ImageRules.autoImage({ variant: 'paste' })],
    }),
    nodeView({
      component: lazyElement<EditorElementProps<ImageElement>>(
        () =>
          import('@/registry/components/editor/media-image').then((m) => ({
            default: m.ImageElement,
          })),
        barFallback('py-2', 'h-32 rounded-sm bg-muted/40'),
        lazyLoader
      ),
      type: ImagePlugin.key,
    }),
    MediaPreviewPlugin,
    MediaUrlPlugin,
    VideoPlugin,
    nodeView({
      component: lazyElement<EditorElementProps<VideoElement>>(
        () =>
          import('@/registry/components/editor/media-video').then((m) => ({
            default: m.VideoElement,
          })),
        barFallback('py-2', 'h-32 rounded-sm bg-muted/40'),
        lazyLoader
      ),
      type: VideoPlugin.key,
    }),
    AudioPlugin,
    nodeView({
      component: lazyElement<EditorElementProps<AudioElement>>(
        () =>
          import('@/registry/components/editor/media-audio').then((m) => ({
            default: m.AudioElement,
          })),
        barFallback('py-2', 'h-12 rounded-sm bg-muted/40'),
        lazyLoader
      ),
      type: AudioPlugin.key,
    }),
    FilePlugin,
    nodeView({
      component: lazyElement<EditorElementProps<FileElement>>(
        () =>
          import('@/registry/components/editor/media-file').then((m) => ({
            default: m.FileElement,
          })),
        barFallback('py-1', 'h-10 rounded-sm bg-muted/40'),
        lazyLoader
      ),
      type: FilePlugin.key,
    }),
    MediaEmbedPlugin.configure({
      inputRules: [MediaEmbedRules.autoEmbed({ variant: 'paste' })],
    }),
    nodeView({
      component: lazyElement<EditorElementProps<MediaEmbedElement>>(
        () =>
          import('@/registry/components/editor/media-embed').then((m) => ({
            default: m.MediaEmbedElement,
          })),
        barFallback('py-2', 'h-32 rounded-sm bg-muted/40'),
        lazyLoader
      ),
      type: MediaEmbedPlugin.key,
    }),
  ];
}
