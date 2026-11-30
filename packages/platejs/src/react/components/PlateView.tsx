import React, { useCallback } from 'react';

import {
  type EditorStaticProps,
  EditorStatic,
} from '../../static/components/EditorStatic';
import { getStaticDocumentView } from '../../static/internal/staticDocumentView';
import { writeStaticSelectionClipboardData } from './writeStaticSelectionClipboardData.internal';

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
        writeStaticSelectionClipboardData(
          view,
          event.clipboardData,
          event.currentTarget
        )
      ) {
        event.preventDefault();
      }
    },
    [view, onCopyProp]
  );

  return <EditorStatic {...props} onCopy={handleCopy} />;
};
