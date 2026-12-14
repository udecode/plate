'use client';

import React from 'react';

import type { EditorApplicationSchema } from '../../core';
import type { AnyEditor, RuntimePluginReference, Value } from '../../facade';
import { resolveEditorUserId } from '../../lib/editor/editorUser.internal';
import type {
  GuaranteedPlugins,
  PlatePluginsFromTuple,
  RuntimePluginsFromTuple,
} from '../../lib/editor/withPlite';
import {
  type Editor,
  useCreateEditor,
  useIsomorphicLayoutEffect,
} from '../../react/core';
import {
  createMarkdownSpanSession,
  MarkdownPlugin,
  type MarkdownSpanSessionOptions,
  serializeMarkdown,
} from '../lib';

const MARKDOWN_SYNC_TAG = 'markdown-span-session-sync';

/** Options for `useMarkdownSpanSession`. */
export type UseMarkdownSpanSessionOptions<
  TPlugins extends readonly RuntimePluginReference[] =
    readonly RuntimePluginReference[],
> = Readonly<
  Omit<MarkdownSpanSessionOptions, 'initialSource' | 'plugins'> & {
    /** Initial Markdown source for uncontrolled usage. Defaults to `''`. */
    defaultValue?: string;
    /** Optional dependencies that recreate the session and editor when changed. */
    deps?: React.DependencyList;
    /** Stable logical identity forwarded to `useCreateEditor`. */
    id?: string;
    /** Called whenever Rich or Source edits produce a new Markdown string. */
    onChange?: (markdown: string) => void;
    /** Plugins whose schema and `formats.markdown` mappings drive both the editor and span session. */
    plugins: TPlugins;
    /**
     * Whether external or source Markdown changes sync into the editor automatically.
     * Pass `false` while the rich view is hidden (for example in Source-only mode)
     * to defer reparsing until returning to Rich or Split mode.
     * @default true
     */
    syncToEditor?: boolean;
    /** User identity forwarded to `useCreateEditor`. */
    userId?: string;
    /** Controlled Markdown source string. Omit for uncontrolled usage. */
    value?: string;
  }
>;

/** Controlled or uncontrolled Markdown span-session state paired with its Plate editor. */
export type UseMarkdownSpanSessionResult<
  TPlugins extends readonly RuntimePluginReference[] =
    readonly RuntimePluginReference[],
> = Readonly<{
  /** Plate editor initialized from and kept in sync with the Markdown span session. */
  editor: Editor<
    Value,
    RuntimePluginsFromTuple<GuaranteedPlugins<TPlugins>>,
    PlatePluginsFromTuple<GuaranteedPlugins<TPlugins>>,
    EditorApplicationSchema | undefined
  >;
  /** Current Markdown source string (controlled `value` or internal uncontrolled state). */
  markdown: string;
  /** Update the Markdown source (for example from a Source `<textarea>`) and invoke `onChange`. */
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

/**
 * Manage a controlled or uncontrolled span-preserving Markdown editing session
 * paired with a Plate editor, handling two-way Rich <-> Source synchronization
 * and echo suppression without focus theft or history pollution.
 */
export function useMarkdownSpanSession<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: UseMarkdownSpanSessionOptions<TPlugins>
): UseMarkdownSpanSessionResult<TPlugins> {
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
  } = options;

  const isControlled = value !== undefined;
  const userKey = resolveEditorUserId(userId);
  const identityToken = React.useMemo(
    () => ({}),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Match useCreateEditor's (id, userKey, ...deps) lifecycle so uncontrolled state and session reset in lockstep.
    [id, userKey, ...deps]
  );

  const [uncontrolledState, setUncontrolledState] = React.useState<{
    key: object;
    value: string;
  }>(() => ({ key: identityToken, value: defaultValue }));
  const [reconcileTick, setReconcileTick] = React.useState(0);

  const uncontrolledValue =
    uncontrolledState.key === identityToken
      ? uncontrolledState.value
      : defaultValue;
  const currentMarkdown = isControlled ? value : uncontrolledValue;

  const session = React.useMemo(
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
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Recreate the span session strictly when identityToken changes.
    [identityToken]
  );

  const editor = useCreateEditor(
    {
      ...(id !== undefined ? { id } : {}),
      initialValue: session.getBase().doc,
      plugins,
      ...(schema !== undefined ? { schema } : {}),
      ...(userId !== undefined ? { userId } : {}),
    },
    deps
  );

  const currentMarkdownRef = React.useRef(currentMarkdown);
  const identityTokenRef = React.useRef(identityToken);
  const isControlledRef = React.useRef(isControlled);
  const onChangeRef = React.useRef(onChange);
  const pluginsRef = React.useRef(plugins);
  const schemaRef = React.useRef(schema);
  const serializeOptionsRef = React.useRef(serializeOptions);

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
        // Parent echoed or caught up to a pending Rich emit; consume up to that
        // point without overwriting newer in-flight edits.
        syncState.pendingEmits.splice(0, matchIndex + 1);

        return;
      }

      // Parent rejected or transformed the Rich edit; clear stale pending queue
      // and reconcile editor to the controlled `value` below when syncToEditor is on.
      syncState.pendingEmits.length = 0;
    }

    if (!syncToEditor) return;
    if (currentMarkdown === syncState.editorMarkdown) return;

    const nextBase = session.parse(currentMarkdown);

    syncState.editorMarkdown = currentMarkdown;
    syncState.pendingEmits.length = 0;
    const targetEditor: AnyEditor = editor;

    targetEditor.update({ tags: MARKDOWN_SYNC_TAG }, (tx) => {
      tx.value.replace(nextBase.doc);
    });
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
      if (commit.tags.includes(MARKDOWN_SYNC_TAG)) return;
      if (!commit.changed.has('document')) return;

      const nextDoc = editor.read.value();
      const spanResult = session.serialize(nextDoc);

      let nextMarkdown: string;

      if (spanResult.ok) {
        nextMarkdown = spanResult.text;
      } else {
        const markdownPortal = editor.plugin(MarkdownPlugin);
        const fallback = markdownPortal.installed
          ? markdownPortal.api.serialize({
              lossPolicy: 'allow',
              ...serializeOptionsRef.current,
            })
          : serializeMarkdown(nextDoc, {
              lossPolicy: 'allow',
              ...serializeOptionsRef.current,
              plugins: pluginsRef.current,
              ...(schemaRef.current ? { schema: schemaRef.current } : {}),
            });

        if (!fallback.ok) return;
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

  const setMarkdown = React.useCallback((nextMarkdown: string) => {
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
