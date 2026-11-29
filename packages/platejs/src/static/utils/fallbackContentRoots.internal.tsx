import React from 'react';

import type { Element } from '../../facade';
import type { Editor } from '../../lib/editor';

type ContentRootSlots = Readonly<{
  contentRoot?: (slot: string) => React.ReactNode;
}>;

/**
 * Render schema-declared named content roots when an `editOnly` element falls
 * back to a neutral wrapper, so read-only and static views keep root content.
 */
export const renderFallbackContentRoots = (
  editor: Editor,
  element: Element,
  slots: ContentRootSlots | undefined
): React.ReactNode => {
  const renderRoot = slots?.contentRoot;

  if (!renderRoot) return null;

  const slotNames = Object.keys(
    editor.read.schema.getElementContentRoots(element)
  );

  if (slotNames.length === 0) return null;

  return slotNames.map((slot) => (
    <React.Fragment key={slot}>{renderRoot(slot)}</React.Fragment>
  ));
};
