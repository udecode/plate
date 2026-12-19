import {
  type DependencyList,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { DocumentValue } from '../../../core';
import {
  type MarkdownSpanSessionOptions,
  type MarkdownTextSourceSpan,
  type ParsedMarkdownBlockSpan,
  parseMarkdownWithSpans,
  serializeMarkdown,
  serializeMarkdownPreservingSpans,
} from '../../../markdown';
import { type Editor, useCreateEditor } from '../../react';

/** Options for `useMarkdownSpanSession`. */
export type UseMarkdownSpanSessionOptions<
  TPlugins extends readonly unknown[] = readonly unknown[],
> = Readonly<
  Omit<MarkdownSpanSessionOptions, 'initialSource' | 'plugins'> & {
    defaultValue?: string;
    deps?: DependencyList;
    id?: string;
    onChange?: (markdown: string) => void;
    plugins: TPlugins;
    syncToEditor?: boolean;
    userId?: string;
    value?: string;
  }
>;

/** Controlled or uncontrolled Markdown span-session state paired with its Plate editor. */
export type UseMarkdownSpanSessionResult = Readonly<{
  editor: Editor;
  markdown: string;
  setMarkdown: (nextMarkdown: string) => void;
}>;

type SpanBaseline = {
  baseDoc: DocumentValue;
  baseSpans: Readonly<Record<string, MarkdownTextSourceSpan>>;
  baseText: string;
};

const toSpanMap = (
  spans: readonly ParsedMarkdownBlockSpan[]
): Readonly<Record<string, MarkdownTextSourceSpan>> => {
  const map: Record<string, MarkdownTextSourceSpan> = {};
  for (const s of spans) {
    map[String(s.blockIndex)] = {
      endOffset: s.endOffset,
      startOffset: s.startOffset,
    };
  }
  return map;
};

const SYNC_ORIGIN = 'markdown-span-session:sync';

/** Manages a live React session mapping editor changes back to Markdown source spans. */
export function useMarkdownSpanSession<
  const TPlugins extends readonly unknown[],
>(
  options: UseMarkdownSpanSessionOptions<TPlugins>
): UseMarkdownSpanSessionResult;
export function useMarkdownSpanSession(
  initialMarkdown?: string
): UseMarkdownSpanSessionResult;
export function useMarkdownSpanSession(
  optionsOrInitial: UseMarkdownSpanSessionOptions | string = ''
): UseMarkdownSpanSessionResult {
  const opts: UseMarkdownSpanSessionOptions =
    typeof optionsOrInitial === 'string'
      ? { defaultValue: optionsOrInitial, plugins: [] }
      : optionsOrInitial;
  const {
    defaultValue = '',
    deps = [],
    id,
    onChange,
    plugins,
    syncToEditor = true,
    userId,
    value,
  } = opts;

  const isControlled = value !== undefined;
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const markdown = isControlled ? value : uncontrolled;
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const initialParsed = useMemo(
    () => parseMarkdownWithSpans(markdown, { plugins }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only compute initial parse when editor creation deps change.
    deps
  );
  const initialValue: DocumentValue = initialParsed.ok
    ? initialParsed.document
    : { children: [{ children: [{ text: '' }], type: 'paragraph' }] };

  const baselineRef = useRef<SpanBaseline | null>(
    initialParsed.ok
      ? {
          baseDoc: initialParsed.document,
          baseSpans: toSpanMap(initialParsed.blockSpans),
          baseText: markdown,
        }
      : null
  );
  const lastSyncedMarkdownRef = useRef<string>(markdown);
  const applyingFromMarkdownRef = useRef(false);

  const editor = useCreateEditor(
    {
      ...(id !== undefined ? { id } : {}),
      initialValue,
      plugins,
      ...(userId !== undefined ? { userId } : {}),
    },
    deps
  );

  // Editor commits -> Markdown string (preserving untouched block spans).
  useEffect(() => {
    const unsub = editor.subscribeCommit((commit) => {
      if (
        applyingFromMarkdownRef.current ||
        commit.meta.origin === SYNC_ORIGIN ||
        !commit.docChanged
      ) {
        return;
      }
      const nextDoc = editor.read.value();
      const base = baselineRef.current;
      let nextText: string;
      if (base) {
        const res = serializeMarkdownPreservingSpans({
          baseDoc: base.baseDoc,
          baseSpans: base.baseSpans,
          baseText: base.baseText,
          nextDoc,
        });
        if (res.ok) {
          nextText = res.text;
          baselineRef.current = {
            baseDoc: nextDoc,
            baseSpans: toSpanMap(res.blockSpans),
            baseText: res.text,
          };
        } else {
          nextText = serializeMarkdown(nextDoc);
          baselineRef.current = null;
        }
      } else {
        const mdApi = (
          editor.api as {
            readonly markdown?: {
              readonly serialize?: (doc?: DocumentValue) => string;
            };
          }
        ).markdown;
        nextText =
          typeof mdApi?.serialize === 'function'
            ? mdApi.serialize(nextDoc)
            : serializeMarkdown(nextDoc);
      }
      if (nextText === lastSyncedMarkdownRef.current) return;
      lastSyncedMarkdownRef.current = nextText;
      if (!isControlled) setUncontrolled(nextText);
      onChangeRef.current?.(nextText);
    });
    return unsub;
  }, [editor, isControlled]);

  // External markdown changes -> Editor document (when syncToEditor is enabled).
  useEffect(() => {
    if (!syncToEditor) return;
    if (markdown === lastSyncedMarkdownRef.current) return;
    const parsed = parseMarkdownWithSpans(markdown, {
      plugins,
      schema: editor.read.schema,
    });
    if (!parsed.ok) return;
    lastSyncedMarkdownRef.current = markdown;
    baselineRef.current = {
      baseDoc: parsed.document,
      baseSpans: toSpanMap(parsed.blockSpans),
      baseText: markdown,
    };
    applyingFromMarkdownRef.current = true;
    try {
      editor.tx(
        (tx) => {
          const curLen = tx.children().length;
          if (curLen > 0) tx.removeNodes([], 0, curLen);
          tx.insertNodes([], 0, parsed.document.children);
        },
        { origin: SYNC_ORIGIN, save: false }
      );
    } finally {
      applyingFromMarkdownRef.current = false;
    }
  }, [editor, markdown, plugins, syncToEditor]);

  const setMarkdown = useCallback(
    (nextMarkdown: string) => {
      if (!isControlled) setUncontrolled(nextMarkdown);
      onChangeRef.current?.(nextMarkdown);
    },
    [isControlled]
  );

  return {
    editor,
    markdown,
    setMarkdown,
  };
}
