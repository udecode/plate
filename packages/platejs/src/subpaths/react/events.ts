import type {
  Editor as CoreEditor,
  Commit,
  AnyPluginHandle,
  Range,
  CompiledKit,
} from '../../core';
import type { EditorContentProps } from './content';
import { unwrapModelEditor } from './dom-state';

type CompiledPluginEventHandler = Readonly<{
  readonly fn: (ctx: {
    readonly api: unknown;
    readonly editor: CoreEditor;
    readonly event?: Event;
    readonly onPasteResult?: EditorContentProps['onPasteResult'];
    readonly commit?: Commit;
    readonly plugin?: AnyPluginHandle;
    readonly selection?: Range;
  }) => unknown;
  readonly handle: AnyPluginHandle;
}>;

const EDITOR_HANDLERS_BY_EVENT = new WeakMap<
  CoreEditor,
  {
    readonly byEvent: ReadonlyMap<
      string,
      readonly CompiledPluginEventHandler[]
    >;
    readonly kit: CompiledKit;
  }
>();

export function getEditorHandlersByEvent(
  editor: CoreEditor | null | undefined
): ReadonlyMap<string, readonly CompiledPluginEventHandler[]> {
  const kit = editor?.kit;
  if (!editor || !kit) return new Map();
  const cached = EDITOR_HANDLERS_BY_EVENT.get(editor);
  if (cached && cached.kit === kit) return cached.byEvent;
  const byEvent = new Map<string, CompiledPluginEventHandler[]>();
  const addFromMap = (
    handle: AnyPluginHandle,
    map: Readonly<Record<string, unknown>> | undefined,
    seenByEvent: Map<string, Set<unknown>>
  ) => {
    if (!map || typeof map !== 'object') return;
    for (const [evName, raw] of Object.entries(map)) {
      let seen = seenByEvent.get(evName);
      if (!seen) {
        seen = new Set();
        seenByEvent.set(evName, seen);
      }
      const pushFn = (candidate: unknown) => {
        if (typeof candidate !== 'function' || seen.has(candidate)) return;
        seen.add(candidate);
        let list = byEvent.get(evName);
        if (!list) {
          list = [];
          byEvent.set(evName, list);
        }
        list.push({
          fn: candidate as CompiledPluginEventHandler['fn'],
          handle,
        });
      };
      if (typeof raw === 'function') {
        pushFn(raw);
      } else if (Array.isArray(raw)) {
        for (const item of raw) pushFn(item);
      }
    }
  };
  const ownerEditor = unwrapModelEditor(editor);
  for (const entry of kit.pluginsOrdered ?? []) {
    const seenByEvent = new Map<string, Set<unknown>>();
    addFromMap(
      entry.handle,
      (
        entry.options as Readonly<{
          on?: Readonly<Record<string, unknown>>;
        }>
      )?.on,
      seenByEvent
    );
    let handleCursor:
      | {
          readonly base?: unknown;
          readonly spec?: { readonly on?: Readonly<Record<string, unknown>> };
        }
      | undefined = entry.handle as {
      readonly base?: unknown;
      readonly spec?: { readonly on?: Readonly<Record<string, unknown>> };
    };
    const visitedHandles = new Set<unknown>();
    while (handleCursor && !visitedHandles.has(handleCursor)) {
      visitedHandles.add(handleCursor);
      addFromMap(entry.handle, handleCursor.spec?.on, seenByEvent);
      handleCursor =
        handleCursor.base && typeof handleCursor.base === 'object'
          ? handleCursor.base
          : undefined;
    }
    if (typeof editor.plugin === 'function') {
      const pluginInstance = editor.plugin(entry.handle) as {
        readonly on?: Readonly<Record<string, unknown>>;
      };
      addFromMap(entry.handle, pluginInstance?.on, seenByEvent);
      if (ownerEditor !== editor && typeof ownerEditor.plugin === 'function') {
        const ownerPluginInstance = ownerEditor.plugin(entry.handle) as {
          readonly on?: Readonly<Record<string, unknown>>;
        };
        addFromMap(entry.handle, ownerPluginInstance?.on, seenByEvent);
      }
    }
  }
  EDITOR_HANDLERS_BY_EVENT.set(editor, { byEvent, kit });
  return byEvent;
}

export function subscribeOptionalMouseMove(
  el: HTMLElement,
  editor: CoreEditor | null | undefined,
  listener: EventListener
): () => void {
  let attached = false;
  const sync = () => {
    const want = Boolean(
      editor && getEditorHandlersByEvent(editor).has('mouseMove')
    );
    if (want && !attached) {
      el.addEventListener('mousemove', listener);
      attached = true;
    } else if (!want && attached) {
      el.removeEventListener('mousemove', listener);
      attached = false;
    }
  };
  sync();
  const unsub = editor
    ? editor.subscribe((commit) => {
        if (commit.kitChanged) sync();
      })
    : undefined;
  return () => {
    unsub?.();
    if (attached) {
      el.removeEventListener('mousemove', listener);
      attached = false;
    }
  };
}
