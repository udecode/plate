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
  'blackout-redaction-demo': React.lazy(
    () => import('@/previews/blackout-redaction/blackout-redaction-demo')
  ),
  'board-fairies-demo': React.lazy(
    () => import('@/previews/board-fairies/board-fairies-demo')
  ),
  'cursor-chat-demo': React.lazy(
    () => import('@/previews/cursor-chat/cursor-chat-demo')
  ),
  'doc-canvas-morph-demo': React.lazy(
    () => import('@/previews/doc-canvas-morph/doc-canvas-morph-demo')
  ),
  'editable-ai-reply-demo': React.lazy(
    () => import('@/previews/editable-ai-reply/editable-ai-reply-demo')
  ),
  'ink-gestures-demo': React.lazy(
    () => import('@/previews/ink-gestures/ink-gestures-demo')
  ),
  'ink-steer-chat-demo': React.lazy(
    () => import('@/previews/ink-steer-chat/ink-steer-chat-demo')
  ),
  'magic-ink-demo': React.lazy(
    () => import('@/previews/magic-ink/magic-ink-demo')
  ),
  'pengpt-demo': React.lazy(() => import('@/previews/pengpt/pengpt-demo')),
  'scrubbable-formatting-demo': React.lazy(
    () => import('@/previews/scrubbable-formatting/scrubbable-formatting-demo')
  ),
  'spaceink-demo': React.lazy(
    () => import('@/previews/spaceink/spaceink-demo')
  ),
  'sql-notebook-demo': React.lazy(
    () => import('@/previews/sql-notebook/sql-notebook-demo')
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
