import * as React from 'react';

import {
  APP_PREVIEW_MANIFEST,
  type AppPreviewMetadata,
  getAllAppPreviewNames,
  getAppPreviewMetadata,
  isAppPreview,
} from './manifest';

export type { AppPreviewMetadata };
export { getAllAppPreviewNames, getAppPreviewMetadata, isAppPreview };

export type AppPreviewEntry = AppPreviewMetadata &
  Readonly<{
    component: React.LazyExoticComponent<React.ComponentType>;
  }>;

const APP_PREVIEW_COMPONENTS: Readonly<
  Record<string, React.LazyExoticComponent<React.ComponentType>>
> = {
  'artifact-fork-remix-demo': React.lazy(
    () => import('@/previews/artifact-fork-remix/artifact-fork-remix-demo')
  ),
  'blackout-redaction-demo': React.lazy(
    () => import('@/previews/blackout-redaction/blackout-redaction-demo')
  ),
  'board-fairies-demo': React.lazy(
    () => import('@/previews/board-fairies/board-fairies-demo')
  ),
  'card-studio-demo': React.lazy(
    () => import('@/previews/card-studio/card-studio-demo')
  ),
  'chat-table-morph-demo': React.lazy(
    () => import('@/previews/chat-table-morph/chat-table-morph-demo')
  ),
  'cursor-chat-demo': React.lazy(
    () => import('@/previews/cursor-chat/cursor-chat-demo')
  ),
  'element-pick-composer-demo': React.lazy(
    () => import('@/previews/element-pick-composer/element-pick-composer-demo')
  ),
  'ink-gestures-demo': React.lazy(
    () => import('@/previews/ink-gestures/ink-gestures-demo')
  ),
  'ink-steer-chat-demo': React.lazy(
    () => import('@/previews/ink-steer-chat/ink-steer-chat-demo')
  ),
  'markdown-vault-bridge-demo': React.lazy(
    () => import('@/previews/markdown-vault-bridge/markdown-vault-bridge-demo')
  ),
  'meeting-to-spec-demo': React.lazy(
    () => import('@/previews/meeting-to-spec/meeting-to-spec-demo')
  ),
  'mobile-diff-demo': React.lazy(
    () => import('@/previews/mobile-diff/mobile-diff-demo')
  ),
  'pengpt-demo': React.lazy(() => import('@/previews/pengpt/pengpt-demo')),
  'screenshot-to-table-demo': React.lazy(
    () => import('@/previews/screenshot-to-table/screenshot-to-table-demo')
  ),
  'sketch-to-block-demo': React.lazy(
    () => import('@/previews/sketch-to-block/sketch-to-block-demo')
  ),
  'tone-morph-demo': React.lazy(
    () => import('@/previews/tone-morph/tone-morph-demo')
  ),
  'voice-ledger-demo': React.lazy(
    () => import('@/previews/voice-ledger/voice-ledger-demo')
  ),
  'voice-suggestions-demo': React.lazy(
    () => import('@/previews/voice-suggestions/voice-suggestions-demo')
  ),
  'writing-replay-demo': React.lazy(
    () => import('@/previews/writing-replay/writing-replay-demo')
  ),
};

export const APP_PREVIEWS: Readonly<Record<string, AppPreviewEntry>> =
  Object.fromEntries(
    Object.entries(APP_PREVIEW_MANIFEST).map(([key, meta]) => [
      key,
      { ...meta, component: APP_PREVIEW_COMPONENTS[key] },
    ])
  );

export function getAppPreview(name: string): AppPreviewEntry | undefined {
  return APP_PREVIEWS[name];
}
