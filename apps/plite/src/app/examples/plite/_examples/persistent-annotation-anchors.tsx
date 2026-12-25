import { type Anchor, type Range, rangeEquals } from 'platejs';
import { history } from 'platejs/history';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  type ResolvedAnchorEntry,
  createChildren,
} from './persistent-annotation-anchors/model';
import { AnchoredProjectionContent } from './persistent-annotation-anchors/projection-view';

const MountedPersistentAnnotationAnchors = ({
  annotation,
  onAddAnnotation,
  onClearAnnotation,
}: {
  annotation: Anchor<Range> | null;
  onAddAnnotation: (annotation: Anchor<Range>) => void;
  onClearAnnotation: () => void;
}) => {
  const editor = useEditor();
  const range = useEditorSelector(
    (currentEditor) => annotation?.resolve(currentEditor) ?? null,
    {
      equalityFn: (left, right) => rangeEquals(left, right),
    }
  );
  const entry: ResolvedAnchorEntry | null = annotation
    ? {
        data: {
          kind: 'annotation',
          label: 'Comment anchor',
          tone: 'persistent',
        },
        id: 'comment-anchor',
        range,
      }
    : null;

  return (
    <AnchoredProjectionContent
      annotation={annotation}
      editor={editor}
      entry={entry}
      onAddAnnotation={onAddAnnotation}
      onClearAnnotation={onClearAnnotation}
    />
  );
};

const PersistentAnnotationAnchorsExample = () => {
  const editor = useCreateEditor({
    plugins: [history()],
    initialValue: createChildren(),
  });
  const [annotation, setAnnotation] = useState<Anchor<Range> | null>(null);
  const annotationRef = useRef<Anchor<Range> | null>(null);
  const addAnnotation = useCallback((next: Anchor<Range>) => {
    if (annotationRef.current) {
      next.release();
      return;
    }

    annotationRef.current = next;
    setAnnotation(next);
  }, []);
  const clearAnnotation = useCallback(() => {
    const { current } = annotationRef;

    annotationRef.current = null;
    current?.release();
    setAnnotation(null);
  }, []);

  useEffect(
    () => () => {
      annotationRef.current?.release();
      annotationRef.current = null;
    },
    []
  );

  return (
    <EditorRoot editor={editor}>
      <MountedPersistentAnnotationAnchors
        annotation={annotation}
        onAddAnnotation={addAnnotation}
        onClearAnnotation={clearAnnotation}
      />
    </EditorRoot>
  );
};

export default PersistentAnnotationAnchorsExample;
