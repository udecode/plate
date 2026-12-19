'use client';

import {
  type DependencyList,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { DocumentValue } from '../../../core';
import {
  createMarkdownSpanSession,
  MarkdownPlugin,
  type MarkdownSpanSessionOptions,
  serializeMarkdown,
} from '../../../markdown';
import { type Editor, useCreateEditor } from '../../react';

const useIsomorphicLayoutEffect =
  globalThis.document === undefined ? useEffect : useLayoutEffect;

const MARKDOWN_SYNC_TAG = 'markdown-span-session-sync';

/** Options for `useMarkdownSpanSession`. */
export type UseMarkdownSpanSessionOptions<
  TPlugins extends MarkdownSpanSessionOptions['plugins'] =
    MarkdownSpanSessionOptions['plugins'],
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

type EditorSyncState = {
  editorMarkdown: string;
  pendingEmits: string[];
};

const EDITOR_SYNC_STATES = new WeakMap<object, EditorSyncState>();

const getEditorSyncState = (
  editor: object,
  initialMarkdown: string
): EditorSyncState => {
  let state = EDITOR_SYNC_STATES.get(editor);
  if (!state) {
    state = {
      editorMarkdown: initialMarkdown,
      pendingEmits: [],
    };
    EDITOR_SYNC_STATES.set(editor, state);
  }
  return state;
};

/** Manages a live React session mapping editor changes back to Markdown source spans. */
export function useMarkdownSpanSession<
  const TPlugins extends MarkdownSpanSessionOptions['plugins'],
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
    emptyDocument,
    id,
    idPrefix,
    onChange,
    parseOptions,
    plugins,
    schema,
    serializeOptions,
    syncToEditor = true,
    userId,
    value,
  } = opts;

  const isControlled = value !== undefined;
  const userKey = userId ?? '';
  const identityToken = useMemo(
    () => ({}),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Match useCreateEditor's lifecycle so uncontrolled state and session reset in lockstep.
    [id, userKey, ...deps]
  );

  const [uncontrolledState, setUncontrolledState] = useState<{
    key: object;
    value: string;
  }>(() => ({ key: identityToken, value: defaultValue }));
  const [reconcileTick, setReconcileTick] = useState(0);

  const uncontrolledValue =
    uncontrolledState.key === identityToken
      ? uncontrolledState.value
      : defaultValue;
  const currentMarkdown = isControlled ? value : uncontrolledValue;

  const session = useMemo(
    () =>
      createMarkdownSpanSession({
        ...(emptyDocument ? { emptyDocument } : {}),
        ...(idPrefix !== undefined ? { idPrefix } : {}),
        initialSource: currentMarkdown,
        ...(parseOptions ? { parseOptions } : {}),
        plugins,
        ...(schema ? { schema } : {}),
        ...(serializeOptions ? { serializeOptions } : {}),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Recreate session strictly when identityToken changes.
    [identityToken]
  );

  const editor = useCreateEditor(
    {
      ...(id !== undefined ? { id } : {}),
      initialValue: session.getBase().doc as DocumentValue,
      plugins,
      ...(schema !== undefined ? { schema } : {}),
      ...(userId !== undefined ? { userId } : {}),
    },
    deps
  );

  const currentMarkdownRef = useRef(currentMarkdown);
  const identityTokenRef = useRef(identityToken);
  const isControlledRef = useRef(isControlled);
  const onChangeRef = useRef(onChange);
  const pluginsRef = useRef(plugins);
  const schemaRef = useRef(schema);
  const serializeOptionsRef = useRef(serializeOptions);

  useIsomorphicLayoutEffect(() => {
    currentMarkdownRef.current = currentMarkdown;
    identityTokenRef.current = identityToken;
    isControlledRef.current = isControlled;
    onChangeRef.current = onChange;
    pluginsRef.current = plugins;
    schemaRef.current = schema;
    serializeOptionsRef.current = serializeOptions;
  });

  useIsomorphicLayoutEffect(() => {
    const syncState = getEditorSyncState(editor, session.getBase().text);

    if (isControlled && syncState.pendingEmits.length > 0) {
      const matchIndex = syncState.pendingEmits.indexOf(currentMarkdown);
      if (matchIndex !== -1) {
        syncState.pendingEmits.splice(0, matchIndex + 1);
        return;
      }
      syncState.pendingEmits.length = 0;
    }

    if (!syncToEditor) return;
    if (currentMarkdown === syncState.editorMarkdown) return;

    const nextBase = session.parse(currentMarkdown);
    syncState.editorMarkdown = currentMarkdown;
    syncState.pendingEmits.length = 0;

    const edWithUpdate = editor as unknown as {
      readonly tx?: (
        fn: (tx: {
          readonly children: () => readonly unknown[];
          readonly insertNodes: (
            path: readonly number[],
            index: number,
            nodes: readonly unknown[]
          ) => void;
          readonly removeNodes: (
            path: readonly number[],
            index: number,
            count: number
          ) => void;
        }) => void,
        meta?: {
          readonly origin?: string;
          readonly save?: boolean;
          readonly tags?: readonly string[];
        }
      ) => void;
      readonly update?: (
        meta: { readonly tags?: string | readonly string[] },
        fn: (tx: {
          readonly value?: { readonly replace?: (doc: unknown) => void };
        }) => void
      ) => void;
    };

    if (typeof edWithUpdate.update === 'function') {
      edWithUpdate.update({ tags: MARKDOWN_SYNC_TAG }, (tx) => {
        tx.value?.replace?.(nextBase.doc);
      });
    } else if (typeof edWithUpdate.tx === 'function') {
      edWithUpdate.tx(
        (tx) => {
          const curLen = tx.children().length;
          if (curLen > 0) tx.removeNodes([], 0, curLen);
          tx.insertNodes([], 0, nextBase.doc.children);
        },
        { origin: MARKDOWN_SYNC_TAG, save: false, tags: [MARKDOWN_SYNC_TAG] }
      );
    }
  }, [
    currentMarkdown,
    editor,
    isControlled,
    reconcileTick,
    session,
    syncToEditor,
  ]);

  useIsomorphicLayoutEffect(() => {
    const syncState = getEditorSyncState(editor, session.getBase().text);

    return editor.subscribeCommit((commit) => {
      const commitRec = commit as unknown as {
        readonly changed?: ReadonlySet<string>;
        readonly docChanged?: boolean;
        readonly meta?: { readonly origin?: string };
        readonly tags?: readonly string[];
      };
      if (
        commitRec.tags?.includes(MARKDOWN_SYNC_TAG) ||
        commitRec.meta?.origin === MARKDOWN_SYNC_TAG
      ) {
        return;
      }
      if (
        commitRec.changed
          ? !commitRec.changed.has('document')
          : !commitRec.docChanged
      ) {
        return;
      }

      const nextDoc = editor.read.value();
      const spanResult = session.serialize(nextDoc);

      let nextMarkdown: string;
      if (spanResult.ok) {
        nextMarkdown = spanResult.text;
      } else {
        const markdownPortal = (
          editor as unknown as {
            readonly plugin?: (p: unknown) => {
              readonly api?: {
                readonly serialize?: (opts?: Record<string, unknown>) => {
                  readonly data?: string;
                  readonly ok: boolean;
                };
              };
              readonly installed?: boolean;
            };
          }
        ).plugin?.(MarkdownPlugin);

        const fallback = markdownPortal?.installed
          ? markdownPortal.api?.serialize?.({
              lossPolicy: 'allow',
              ...serializeOptionsRef.current,
            })
          : serializeMarkdown(nextDoc, {
              lossPolicy: 'allow',
              ...serializeOptionsRef.current,
              plugins: pluginsRef.current,
              ...(schemaRef.current ? { schema: schemaRef.current } : {}),
            });

        if (!fallback || !fallback.ok || typeof fallback.data !== 'string') {
          return;
        }
        nextMarkdown = fallback.data;
      }

      if (nextMarkdown === syncState.editorMarkdown) return;
      syncState.editorMarkdown = nextMarkdown;

      if (isControlledRef.current) {
        syncState.pendingEmits.push(nextMarkdown);
        onChangeRef.current?.(nextMarkdown);
        setReconcileTick((tick) => tick + 1);
      } else {
        currentMarkdownRef.current = nextMarkdown;
        setUncontrolledState({
          key: identityTokenRef.current,
          value: nextMarkdown,
        });
        onChangeRef.current?.(nextMarkdown);
      }
    });
  }, [editor, session]);

  const setMarkdown = useCallback((nextMarkdown: string) => {
    if (nextMarkdown === currentMarkdownRef.current) return;
    if (!isControlledRef.current) {
      currentMarkdownRef.current = nextMarkdown;
      setUncontrolledState({
        key: identityTokenRef.current,
        value: nextMarkdown,
      });
    }
    onChangeRef.current?.(nextMarkdown);
  }, []);

  return {
    editor,
    markdown: currentMarkdown,
    setMarkdown,
  };
}
