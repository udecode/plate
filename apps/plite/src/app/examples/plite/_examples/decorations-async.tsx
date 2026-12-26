import {
  type Descendant,
  type Path,
  type Range,
  isNode,
  isTextNode,
  nodeText,
} from 'platejs';
import { history } from 'platejs/history';
import {
  PlateView,
  EditorRoot,
  type Decoration,
  type DecorationSource,
  useCreateEditor,
} from 'platejs/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const INITIAL_TEXT = 'This is some text here about. there';
const DEFAULT_ASYNC_DECORATION_DELAY_MS = 500;

const readAsyncDecorationDelayMs = () => {
  if (typeof window === 'undefined') return DEFAULT_ASYNC_DECORATION_DELAY_MS;
  const raw = new URLSearchParams(window.location.search).get('delay');
  if (!raw) return DEFAULT_ASYNC_DECORATION_DELAY_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 20
    ? parsed
    : DEFAULT_ASYNC_DECORATION_DELAY_MS;
};

const getDocumentText = (value: readonly Descendant[]) =>
  nodeText({ children: value });

const createRange = (path: Path, start: number, end: number): Range => ({
  anchor: { path, offset: start },
  focus: { path, offset: end },
});

const collectAsyncHighlightDecorations = (
  node: Descendant,
  path: Path,
  decoratedLength: number
) => {
  if (!isTextNode(node)) {
    return [];
  }

  const decorations: Decoration[] = [];
  const pattern = /\b(?:here|there)\b/g;
  let match = pattern.exec(node.text);

  while (match) {
    const start = match.index;
    const end = start + match[0].length;

    if (end <= decoratedLength) {
      decorations.push({
        attributes: {
          className: 'editor-decorations-async-highlight',
          'data-cy': 'async-decoration-highlight',
        },
        key: `async-highlight:${path.join('.')}:${start}:${end}`,
        range: createRange(path, start, end),
      });
    }

    match = pattern.exec(node.text);
  }

  return decorations;
};

const AsyncDecorationsExample = () => {
  const editor = useCreateEditor({
    plugins: [history()],
    initialValue: [
      {
        type: 'paragraph',
        children: [{ text: INITIAL_TEXT }],
      },
    ],
  });
  const [decoratedLength, setDecoratedLength] = useState(INITIAL_TEXT.length);
  const timeoutRef = useRef<number | null>(null);
  const pendingFlushRef = useRef<(() => void) | null>(null);

  const decorationSource = useMemo<DecorationSource>(
    () => ({
      id: 'async-decoration',
      read: ({ entry: [node, path] }) =>
        isNode(node)
          ? collectAsyncHighlightDecorations(node, path, decoratedLength)
          : [],
    }),
    [decoratedLength]
  );

  const scheduleAsyncDecorations = useCallback(
    (value: readonly Descendant[]) => {
      const nextLength = getDocumentText(value).length;

      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
      }

      const commitDecoratedLength = () => {
        if (timeoutRef.current !== null) {
          window.clearTimeout(timeoutRef.current);
          timeoutRef.current = null;
        }
        pendingFlushRef.current = null;
        setDecoratedLength(nextLength);
      };

      pendingFlushRef.current = commitDecoratedLength;
      timeoutRef.current = window.setTimeout(
        commitDecoratedLength,
        readAsyncDecorationDelayMs()
      );
    },
    []
  );

  useEffect(() => {
    const flush = () => {
      pendingFlushRef.current?.();
    };
    Reflect.set(window, '__flushAsyncDecorations', flush);
    return () => {
      if (Reflect.get(window, '__flushAsyncDecorations') === flush) {
        Reflect.deleteProperty(window, '__flushAsyncDecorations');
      }
      pendingFlushRef.current = null;
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  return (
    <div className="editor-decorations-async-container">
      <h1 className="example-page-title editor-decorations-async-title">
        Async Decorations
      </h1>
      <div
        className="editor-decorations-async-status"
        data-testid="async-decoration-status"
      >
        decorated-length:{decoratedLength}
      </div>
      <EditorRoot
        decorations={[decorationSource]}
        editor={editor}
        onValueChange={({ value }) => {
          scheduleAsyncDecorations(value.children);
        }}
      >
        <PlateView
          className="editor-decorations-async-editor"
          id="decorations-async"
        />
      </EditorRoot>
    </div>
  );
};

export default AsyncDecorationsExample;
