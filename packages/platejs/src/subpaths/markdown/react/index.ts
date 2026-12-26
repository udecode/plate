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
  hasPlugin,
  provide,
  slotFacet,
  valueGet,
  valueReplace,
} from '../../../core';
import {
  createMarkdownSpanSession,
  MarkdownPlugin,
  markdownSerialize,
  type MarkdownSpanSessionOptions,
  serializeMarkdown,
} from '../../../markdown';
import {
  LiveMarkdownPlugin as CoreLiveMarkdownPlugin,
  liveMarkdownGetMode,
  type LiveMarkdownMode,
  type LiveMarkdownOptions,
  type LiveMarkdownReveal,
  liveMarkdownSetMode,
  type LiveMarkdownSyntaxOptions,
  type LiveMarkdownViewState,
} from '../../../markdown/live/BaseLiveMarkdownPlugin';
import {
  flushLiveMarkdownDeferred,
  observeLiveMarkdownReadLock,
  setLiveMarkdownPointerDragging,
  subscribeLiveMarkdownMode,
  syncLiveMarkdownReadMode,
  syncLiveMarkdownViewStore,
} from '../../../markdown/live/view-state.internal';
import {
  type EditableSiblingProps,
  type Editor,
  useEditor,
} from '../../../react/primitives';
import { withReactExtensions } from '../../../react/react-facets';
import { runtimeDecoratorOps } from '../../../react/runtime-decorators.internal';
import { useCreateEditor } from '../../editor/react/index';

export {
  liveMarkdownGetMode,
  type LiveMarkdownMode,
  type LiveMarkdownOptions,
  type LiveMarkdownReveal,
  liveMarkdownSetMode,
  type LiveMarkdownSyntaxOptions,
  type LiveMarkdownViewState,
};

function findScrollContainer(host: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = host;
  while (cur) {
    const win = cur.ownerDocument.defaultView;
    const overflowY = win?.getComputedStyle(cur).overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      cur.scrollHeight > cur.clientHeight
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return host.ownerDocument.scrollingElement as HTMLElement | null;
}

function LiveMarkdownViewSync({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();

  useIsomorphicLayoutEffect(() => {
    const resolved = syncLiveMarkdownViewStore(editor);
    syncLiveMarkdownReadMode(editor, resolved);
    const host = editableRef.current;
    let rafId = 0;
    const stopView = subscribeLiveMarkdownMode(editor, () => {
      const nextMode = liveMarkdownGetMode(editor);
      const scroller = host ? findScrollContainer(host) : null;
      const savedScrollTop = scroller?.scrollTop ?? 0;
      const win = host?.ownerDocument.defaultView;
      const savedWinY = win?.scrollY ?? 0;
      const doc = host?.ownerDocument;
      const wasFocused = Boolean(
        host &&
        doc &&
        (doc.activeElement === host || host.contains(doc.activeElement))
      );
      syncLiveMarkdownReadMode(editor, nextMode);
      const restoreFocus = () => {
        if (
          wasFocused &&
          host &&
          doc &&
          (doc.activeElement === null || doc.activeElement === doc.body)
        ) {
          host.focus({ preventScroll: true });
        }
      };
      if (host && win) {
        queueMicrotask(restoreFocus);
        if (rafId) win.cancelAnimationFrame(rafId);
        rafId = win.requestAnimationFrame(() => {
          rafId = 0;
          restoreFocus();
          if (scroller && scroller !== host.ownerDocument.scrollingElement) {
            scroller.scrollTop = savedScrollTop;
          } else if (savedWinY > 0) {
            win.scrollTo(win.scrollX, savedWinY);
          }
        });
      }
    });
    const stopReadLock = observeLiveMarkdownReadLock(editor);
    if (!host) {
      return () => {
        stopView?.();
        stopReadLock();
        syncLiveMarkdownReadMode(editor, 'live');
      };
    }
    const win = host.ownerDocument.defaultView;
    const onPointerDown = () => setLiveMarkdownPointerDragging(editor, true);
    const onPointerEnd = () => setLiveMarkdownPointerDragging(editor, false);
    const onCompositionEnd = () => flushLiveMarkdownDeferred(editor);
    host.addEventListener('pointerdown', onPointerDown);
    host.addEventListener('compositionend', onCompositionEnd);
    win?.addEventListener('pointerup', onPointerEnd);
    win?.addEventListener('pointercancel', onPointerEnd);
    return () => {
      if (rafId && win) win.cancelAnimationFrame(rafId);
      stopView?.();
      stopReadLock();
      host.removeEventListener('pointerdown', onPointerDown);
      host.removeEventListener('compositionend', onCompositionEnd);
      win?.removeEventListener('pointerup', onPointerEnd);
      win?.removeEventListener('pointercancel', onPointerEnd);
      setLiveMarkdownPointerDragging(editor, false);
      syncLiveMarkdownReadMode(editor, 'live');
    };
  }, [editableRef, editor]);

  return null;
}

/**
 * React-mounted Bear 2 / Obsidian-style live Markdown preview plugin.
 *
 * Attaches the runtime decorator slot and pointer-drag reveal guard so plain
 * `<EditorRoot><EditorContent /></EditorRoot>` renders live Markdown syntax
 * preview with zero extra stages or app providers.
 */
export const LiveMarkdownPlugin =
  /*#__PURE__*/
  withReactExtensions(CoreLiveMarkdownPlugin, () => [
    provide(slotFacet, {
      component: LiveMarkdownViewSync,
      name: 'afterEditable',
      pluginKey: CoreLiveMarkdownPlugin.key,
    }),
    provide(slotFacet, {
      component: runtimeDecoratorOps,
      name: 'runtimeDecorators',
      pluginKey: CoreLiveMarkdownPlugin.key,
    }),
  ]);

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
        valueReplace(tx as any, nextBase.doc);
      });
    } else if (typeof edWithUpdate.tx === 'function') {
      edWithUpdate.tx(
        (tx) => {
          valueReplace(tx as any, nextBase.doc);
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

      const nextDoc = valueGet(editor);
      const spanResult = session.serialize(nextDoc);

      let nextMarkdown: string;
      if (spanResult.ok) {
        nextMarkdown = spanResult.text;
      } else {
        const hasMarkdownPlugin = hasPlugin(editor, MarkdownPlugin);

        const fallback = hasMarkdownPlugin
          ? markdownSerialize(editor, {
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
