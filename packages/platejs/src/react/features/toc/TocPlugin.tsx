'use client';

import type { RefObject } from 'react';

import type { NodeKey } from '../../../core';
import { BaseTocPlugin } from '../../../features/toc/lib';
import {
  type PageBlockLocation,
  usePageOfBlock,
} from '../../../pagination/react';
import {
  toReactPlugin,
  useEditor,
  useEditorSelector,
  usePluginStore,
} from '../../core';

/** React table of contents plugin adapted from `BaseTocPlugin`. */
export const TocPlugin = toReactPlugin(BaseTocPlugin);

/**
 * Subscribe reactively to one TOC heading's resolved `PageBlockLocation`
 * (including headings nested inside containers like `details` or `blockquote`).
 * Returns `null` when pagination is inactive or the heading is unplaced.
 */
export function useTocHeadingPage(
  key: NodeKey | null | undefined,
  editableRef?: RefObject<HTMLElement | null>
): PageBlockLocation | null {
  const editor = useEditor();
  const blockKey = useEditorSelector(
    (currentEditor) => {
      if (!key) return null;
      const toc = currentEditor.plugin(BaseTocPlugin);

      return toc.installed ? toc.read.blockKey(key) : key;
    },
    { dependsOn: 'document' }
  );
  const liveLocation = usePageOfBlock(blockKey, editableRef);
  const configuredIntrospector = usePluginStore(
    TocPlugin,
    (state) => state.layoutIntrospector
  );

  if (liveLocation) return liveLocation;
  if (!key || !configuredIntrospector) return null;

  return editor
    .plugin(BaseTocPlugin)
    .read.pageOfHeading(key, configuredIntrospector);
}
