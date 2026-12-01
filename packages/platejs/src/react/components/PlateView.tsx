import React, { useCallback } from 'react';

import { isDOMElement } from '../../dom/plite-dom.internal';
import {
  type EditorStaticProps,
  EditorStatic,
} from '../../static/components/EditorStatic';
import { getStaticDocumentView } from '../../static/internal/staticDocumentView';
import { writeStaticSelectionClipboardData } from './writeStaticSelectionClipboardData.internal';

const isNativeInputTarget = (target: EventTarget | null) => {
  if (!isDOMElement(target)) return false;
  const view = target.ownerDocument.defaultView;

  return (
    (typeof HTMLInputElement === 'function' &&
      target instanceof HTMLInputElement) ||
    (typeof HTMLTextAreaElement === 'function' &&
      target instanceof HTMLTextAreaElement) ||
    (typeof view?.HTMLInputElement === 'function' &&
      target instanceof view.HTMLInputElement) ||
    (typeof view?.HTMLTextAreaElement === 'function' &&
      target instanceof view.HTMLTextAreaElement)
  );
};

export type EditorPreviewProps<E = EditorStaticProps['editor']> =
  EditorStaticProps<E>;

export const EditorPreview = <E,>(props: EditorPreviewProps<E>) => {
  const {
    document,
    editor,
    fragment,
    inertRemoteMedia,
    onCopy: onCopyProp,
    presentation,
  } = props;
  const view = getStaticDocumentView(editor as EditorStaticProps['editor'], {
    document,
    fragment,
    inertRemoteMedia,
    presentation,
  });
  const handleCopy = useCallback(
    (event: React.ClipboardEvent<HTMLDivElement>) => {
      onCopyProp?.(event);

      if (
        !event.defaultPrevented &&
        !isNativeInputTarget(event.target) &&
        event.clipboardData &&
        writeStaticSelectionClipboardData(
          view,
          event.clipboardData,
          event.currentTarget
        )
      ) {
        // native-override: copy event must preventDefault after writing cleaned HTML and Plate slice data to clipboardData so the browser does not overwrite it
        event.preventDefault();
      }
    },
    [view, onCopyProp]
  );

  return <EditorStatic {...props} onCopy={handleCopy} />;
};
