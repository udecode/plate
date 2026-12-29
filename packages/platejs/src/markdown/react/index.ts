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

import { MarkdownPlugin, serializeMarkdown } from '..';
import type { DocumentValue } from '../../core';
import {
  hasPlugin,
  provide,
  slotFacet,
  valueGet,
  valueReplace,
} from '../../core';
import {
  type EditableSiblingProps,
  type Editor,
  useEditor,
} from '../../react/primitives';
import { withReactExtensions } from '../../react/react-facets';
import { useCreateEditor } from '../../subpaths/editor/react/index';
import {
  LiveMarkdownPlugin as CoreLiveMarkdownPlugin,
  liveMarkdownGetMode,
} from '../live/plugin';
import {
  flushDeferred,
  observeReadLock,
  setPointerDragging,
  subscribeMode,
  syncReadLock,
  syncViewStore,
} from '../live/state';
import {
  createInternalSpanSession,
  type MarkdownSpanSessionOptions,
} from '../span-session';

const useIsoLayoutEffect =
  globalThis.document === undefined ? useEffect : useLayoutEffect;

const findScroller = (host: HTMLElement): HTMLElement | null => {
  for (let cur: HTMLElement | null = host; cur; cur = cur.parentElement) {
    const ov = cur.ownerDocument.defaultView?.getComputedStyle(cur).overflowY;
    if (
      (ov === 'auto' || ov === 'scroll') &&
      cur.scrollHeight > cur.clientHeight
    ) {
      return cur;
    }
  }
  return host.ownerDocument.scrollingElement as HTMLElement | null;
};

function LiveMarkdownViewSync({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  useIsoLayoutEffect(() => {
    syncReadLock(editor, syncViewStore(editor));
    const host = editableRef.current;
    let rafId = 0;
    const stopView = subscribeMode(editor, () => {
      const nextMode = liveMarkdownGetMode(editor);
      const scroller = host ? findScroller(host) : null;
      const savedTop = scroller?.scrollTop ?? 0;
      const win = host?.ownerDocument.defaultView;
      const savedY = win?.scrollY ?? 0;
      const doc = host?.ownerDocument;
      const focused = Boolean(
        host &&
        doc &&
        (doc.activeElement === host || host.contains(doc.activeElement))
      );
      syncReadLock(editor, nextMode);
      const restoreFocus = () => {
        if (
          focused &&
          host &&
          doc &&
          (!doc.activeElement || doc.activeElement === doc.body)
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
            scroller.scrollTop = savedTop;
          } else if (savedY > 0) win.scrollTo(win.scrollX, savedY);
        });
      }
    });
    const stopLock = observeReadLock(editor);
    if (!host) {
      return () => {
        stopView();
        stopLock();
        syncReadLock(editor, 'live');
      };
    }
    const win = host.ownerDocument.defaultView;
    const onDown = () => setPointerDragging(editor, true);
    const onEnd = () => setPointerDragging(editor, false);
    const onComp = () => flushDeferred(editor);
    host.addEventListener('pointerdown', onDown);
    host.addEventListener('compositionend', onComp);
    win?.addEventListener('pointerup', onEnd);
    win?.addEventListener('pointercancel', onEnd);
    return () => {
      if (rafId && win) win.cancelAnimationFrame(rafId);
      stopView();
      stopLock();
      host.removeEventListener('pointerdown', onDown);
      host.removeEventListener('compositionend', onComp);
      win?.removeEventListener('pointerup', onEnd);
      win?.removeEventListener('pointercancel', onEnd);
      setPointerDragging(editor, false);
      syncReadLock(editor, 'live');
    };
  }, [editableRef, editor]);
  return null;
}

/** React-mounted live Markdown preview plugin with view sync and drag reveal guard. */
export const LiveMarkdownPlugin =
  /*#__PURE__*/
  withReactExtensions(CoreLiveMarkdownPlugin, () => [
    provide(slotFacet, {
      component: LiveMarkdownViewSync,
      name: 'afterEditable',
      pluginKey: CoreLiveMarkdownPlugin.key,
    }),
  ]);

const SYNC_TAG = 'markdown-span-session-sync';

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

type SyncState = { editorMarkdown: string; pendingEmits: string[] };
const SYNC_STATES =
  /*#__PURE__*/
  new WeakMap<object, SyncState>();
const getSync = (editor: object, initial: string): SyncState => {
  let s = SYNC_STATES.get(editor);
  if (!s) {
    s = { editorMarkdown: initial, pendingEmits: [] };
    SYNC_STATES.set(editor, s);
  }
  return s;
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
  // eslint-disable-next-line react-hooks/exhaustive-deps -- Reset uncontrolled state and session in lockstep with useCreateEditor.
  const identity = useMemo(() => ({}), [id, userId ?? '', ...deps]);
  const [uncontrolled, setUncontrolled] = useState(() => ({
    key: identity,
    value: defaultValue,
  }));
  const [tick, setTick] = useState(0);
  const current = isControlled
    ? value
    : uncontrolled.key === identity
      ? uncontrolled.value
      : defaultValue;

  const session = useMemo(
    () =>
      createInternalSpanSession({
        ...(emptyDocument ? { emptyDocument } : {}),
        ...(idPrefix !== undefined ? { idPrefix } : {}),
        initialSource: current,
        ...(parseOptions ? { parseOptions } : {}),
        plugins,
        ...(schema ? { schema } : {}),
        ...(serializeOptions ? { serializeOptions } : {}),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Recreate session strictly on identity change.
    [identity]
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
  const refs = useRef({
    current,
    identity,
    isControlled,
    onChange,
    plugins,
    schema,
    serializeOptions,
  });
  useIsoLayoutEffect(() => {
    refs.current = {
      current,
      identity,
      isControlled,
      onChange,
      plugins,
      schema,
      serializeOptions,
    };
  });

  useIsoLayoutEffect(() => {
    const sync = getSync(editor, session.getBase().text);
    if (isControlled && sync.pendingEmits.length) {
      const idx = sync.pendingEmits.indexOf(current);
      if (idx !== -1) {
        sync.pendingEmits.splice(0, idx + 1);
        return;
      }
      sync.pendingEmits.length = 0;
    }
    if (!syncToEditor || current === sync.editorMarkdown) return;
    const nextBase = session.parse(current);
    sync.editorMarkdown = current;
    sync.pendingEmits.length = 0;
    editor.tx(
      (tx) => {
        valueReplace(tx, nextBase.doc);
      },
      { origin: SYNC_TAG, save: false, tags: [SYNC_TAG] }
    );
  }, [current, editor, isControlled, session, syncToEditor, tick]);

  useIsoLayoutEffect(() => {
    const sync = getSync(editor, session.getBase().text);
    return editor.subscribeCommit((commit) => {
      const rec = commit as unknown as {
        changed?: ReadonlySet<string>;
        docChanged?: boolean;
        meta?: { origin?: string };
        tags?: readonly string[];
      };
      if (rec.tags?.includes(SYNC_TAG) || rec.meta?.origin === SYNC_TAG) return;
      if (rec.changed ? !rec.changed.has('document') : !rec.docChanged) return;
      const nextDoc = valueGet(editor);
      const span = session.serialize(nextDoc);
      let nextMd: string;
      if (span.ok) nextMd = span.text;
      else {
        const { plugins: p, schema: s, serializeOptions: so } = refs.current;
        const fb = hasPlugin(editor, MarkdownPlugin)
          ? serializeMarkdown(editor, { lossPolicy: 'allow', ...so })
          : serializeMarkdown(nextDoc, {
              lossPolicy: 'allow',
              ...so,
              plugins: p,
              ...(s ? { schema: s } : {}),
            });
        if (!fb.ok) return;
        nextMd = fb.data;
      }
      if (nextMd === sync.editorMarkdown) return;
      sync.editorMarkdown = nextMd;
      if (refs.current.isControlled) {
        sync.pendingEmits.push(nextMd);
        refs.current.onChange?.(nextMd);
        setTick((t) => t + 1);
      } else {
        refs.current.current = nextMd;
        setUncontrolled({ key: refs.current.identity, value: nextMd });
        refs.current.onChange?.(nextMd);
      }
    });
  }, [editor, session]);

  const setMarkdown = useCallback((nextMd: string) => {
    if (nextMd === refs.current.current) return;
    if (!refs.current.isControlled) {
      refs.current.current = nextMd;
      setUncontrolled({ key: refs.current.identity, value: nextMd });
    }
    refs.current.onChange?.(nextMd);
  }, []);

  return { editor, markdown: current, setMarkdown };
}
