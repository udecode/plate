import type {
  AnyPluginHandle,
  Commit,
  CompiledKit,
  Editor as CoreEditor,
  Range,
} from '../../core';
import { isObj } from '../../core/plugin-utils';
import type { EditorContentProps } from './content';
import { unwrapModelEditor } from './dom-state';

type CompiledPluginEventHandler = Readonly<{
  readonly fn: (ctx: {
    readonly api: unknown;
    readonly commit?: Commit;
    readonly editor: CoreEditor;
    readonly event?: Event;
    readonly onPasteResult?: EditorContentProps['onPasteResult'];
    readonly plugin?: AnyPluginHandle;
    readonly selection?: Range;
  }) => unknown;
  readonly handle: AnyPluginHandle;
}>;

const EDITOR_HANDLERS_BY_EVENT =
  /*#__PURE__*/
  new WeakMap<
    CoreEditor,
    {
      readonly byEvent: ReadonlyMap<
        string,
        readonly CompiledPluginEventHandler[]
      >;
      readonly kit: CompiledKit;
    }
  >();

const EMPTY_HANDLER_MAP: ReadonlyMap<
  string,
  readonly CompiledPluginEventHandler[]
> =
  /*#__PURE__*/
  new Map();

export function getEditorHandlersByEvent(
  editor: CoreEditor | null | undefined
): ReadonlyMap<string, readonly CompiledPluginEventHandler[]> {
  const kit = editor?.kit;
  if (!editor || !kit) return EMPTY_HANDLER_MAP;
  const cached = EDITOR_HANDLERS_BY_EVENT.get(editor);
  if (cached?.kit === kit) return cached.byEvent;
  const byEvent = new Map<string, CompiledPluginEventHandler[]>();
  const addFromMap = (
    handle: AnyPluginHandle,
    map: Readonly<Record<string, unknown>> | undefined,
    seenByEvent: Map<string, Set<unknown>>
  ) => {
    if (!isObj(map)) return;
    for (const [evName, raw] of Object.entries(map)) {
      let seen = seenByEvent.get(evName);
      if (!seen) seenByEvent.set(evName, (seen = new Set()));
      for (const fn of Array.isArray(raw) ? raw : [raw]) {
        if (typeof fn !== 'function' || seen.has(fn)) continue;
        seen.add(fn);
        let list = byEvent.get(evName);
        if (!list) byEvent.set(evName, (list = []));
        list.push({ fn: fn as CompiledPluginEventHandler['fn'], handle });
      }
    }
  };
  const owner = unwrapModelEditor(editor);
  for (const entry of kit.pluginsOrdered ?? []) {
    const seen = new Map<string, Set<unknown>>();
    const sources: Array<Record<string, unknown> | undefined> = [
      (entry.options as { on?: Record<string, unknown> })?.on,
    ];
    const visited = new Set<unknown>();
    for (
      let cur = entry.handle as
        | { base?: unknown; spec?: { on?: Record<string, unknown> } }
        | undefined;
      cur && !visited.has(cur);
      cur = isObj(cur.base) ? cur.base : undefined
    ) {
      visited.add(cur);
      sources.push(cur.spec?.on);
    }
    for (const target of owner !== editor ? [editor, owner] : [editor]) {
      if (typeof target.plugin === 'function') {
        sources.push(
          (target.plugin(entry.handle) as { on?: Record<string, unknown> })?.on
        );
      }
    }
    for (const src of sources) addFromMap(entry.handle, src, seen);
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
    if (want === attached) return;
    el[want ? 'addEventListener' : 'removeEventListener'](
      'mousemove',
      listener
    );
    attached = want;
  };
  sync();
  const unsub = editor?.subscribe((c) => {
    if (c.kitChanged) sync();
  });
  return () => {
    unsub?.();
    if (attached) {
      el.removeEventListener('mousemove', listener);
      attached = false;
    }
  };
}
