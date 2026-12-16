import {
  type DependencyList,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  type MarkdownSpanSessionOptions,
  parseMarkdownWithSpans,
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

  const parsed = parseMarkdownWithSpans(markdown);
  const initialValue = parsed.ok
    ? parsed.document
    : { children: [{ children: [{ text: '' }], type: 'paragraph' }] };

  const editor = useCreateEditor(
    {
      ...(id !== undefined ? { id } : {}),
      initialValue,
      plugins,
      ...(userId !== undefined ? { userId } : {}),
    },
    deps
  );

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
