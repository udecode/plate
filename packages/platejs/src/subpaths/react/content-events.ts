import type { DragEvent as ReactDragEvent, RefObject } from 'react';

import {
  type AnyPluginHandle,
  type Commit,
  type CompiledKit,
  type Editor,
  HistoryReplayPort,
  mapSelection,
  pathEquals,
  type Range,
  type Selection,
  selectionGet,
} from '../../core';
import { isObj } from '../../core/plugin-utils';
import { isComposingKeyEvent } from '../../dom';
import { registerEditableKeyDownHandler } from '../../dom/editable-keydown.internal';
import { historyKey } from '../../dom/input/android';
import { isReactOwnedDomNode } from '../../react/widget-host';
import type { EditorContentProps } from './content';
import type {
  EditorControllerEntry,
  EditorControllerStore,
} from './controller';
import {
  getOrCreateDomRuntime,
  isDomElementEditorFocused,
  isNativeTextControlTarget,
  NOOP,
  notifyDomRuntime,
  setLastFocusedEditor,
  unwrapModelEditor,
} from './dom-state';

const OWNED_STOP_SEL =
  '[data-editor="true"],[data-foreign-surface],[data-editor-foreign-surface],input,textarea,select';
const DRAG_PROPS = ['onDragLeave', 'onDragOver', 'onDrop'] as const;
const DRAG_EVENTS = ['dragLeave', 'dragOver', 'drop'] as const;

type CompiledHandler = readonly [
  fn: (ctx: {
    readonly api: unknown;
    readonly commit?: Commit;
    readonly editor: Editor;
    readonly event?: Event;
    readonly onPasteResult?: EditorContentProps['onPasteResult'];
    readonly plugin?: AnyPluginHandle;
    readonly selection?: Range;
  }) => unknown,
  handle: AnyPluginHandle,
];

const EDITOR_HANDLERS =
  /*#__PURE__*/
  new WeakMap<
    Editor,
    readonly [CompiledKit, ReadonlyMap<string, readonly CompiledHandler[]>]
  >();
const EMPTY_HANDLERS: ReadonlyMap<string, readonly CompiledHandler[]> =
  /*#__PURE__*/
  new Map();

function getHandlers(
  editor: Editor | null | undefined
): ReadonlyMap<string, readonly CompiledHandler[]> {
  const kit = editor?.kit;
  if (!editor || !kit) return EMPTY_HANDLERS;
  const cached = EDITOR_HANDLERS.get(editor);
  if (cached?.[0] === kit) return cached[1];
  const byEvent = new Map<string, CompiledHandler[]>();
  const owner = unwrapModelEditor(editor);
  const targets = owner !== editor ? [editor, owner] : [editor];
  for (const entry of kit.pluginsOrdered ?? []) {
    const { handle } = entry;
    const add = (map: unknown) => {
      if (!isObj(map)) return;
      for (const [evName, raw] of Object.entries(map)) {
        for (const fn of Array.isArray(raw) ? raw : [raw]) {
          if (typeof fn !== 'function') continue;
          let list = byEvent.get(evName);
          if (!list) byEvent.set(evName, (list = []));
          if (!list.some((x) => x[0] === fn && x[1] === handle)) {
            list.push([fn as CompiledHandler[0], handle]);
          }
        }
      }
    };
    add((entry.options as { on?: unknown })?.on);
    const seen = new Set<unknown>();
    for (
      let cur = handle as
        | { base?: unknown; spec?: { on?: unknown } }
        | undefined;
      cur && !seen.has(cur);
      cur = isObj(cur.base) ? cur.base : undefined
    ) {
      seen.add(cur);
      add(cur.spec?.on);
    }
    for (const t of targets) {
      if (typeof t.plugin === 'function') add(t.plugin(handle)?.on);
    }
  }
  EDITOR_HANDLERS.set(editor, [kit, byEvent]);
  return byEvent;
}

export type DragBridge = (
  kind: 0 | 1 | 2,
  event: ReactDragEvent<HTMLDivElement>
) => void;

export type ContentBindings = {
  controller: EditorControllerStore | null;
  controllerEntry: EditorControllerEntry | null;
  dragBridgeRef: RefObject<DragBridge | null>;
  editor: Editor | null;
  el: HTMLDivElement;
  getWidgetOwner?: (target?: EventTarget | null) => Editor | undefined;
  handlersRef: RefObject<EditorContentProps>;
  onInteract?: (target?: EventTarget | null) => void;
};

const proxyEvent = <T extends object, O extends Record<string, unknown>>(
  ev: T,
  over: O
) =>
  new Proxy(ev, {
    get(t, p) {
      if (Object.hasOwn(over, p)) return over[p as string];
      const v = (t as Record<PropertyKey, unknown>)[p];
      return typeof v === 'function' ? v.bind(t) : v;
    },
    has: (t, p) => Object.hasOwn(over, p) || p in t,
  }) as T & O;

const consumeEv = (ev: Event) => {
  // native-override: prevent native browser handling when handler explicitly consumes event
  ev.preventDefault();
  if ((ev as KeyboardEvent).key === 'Escape') ev.stopPropagation();
};

const elOf = (t: EventTarget | null) =>
  t instanceof Element ? t : t instanceof Node ? t.parentElement : null;
const isDefPrev = (ev: Event) => ev.defaultPrevented;

/** Bind the active root's plugin handlers and controller to one editable. */
export function bindContentEvents(
  options: ContentBindings & {
    pointer?: typeof import('./content-pointer').bindContentPointer;
  }
) {
  const {
    controller,
    controllerEntry,
    dragBridgeRef,
    editor,
    el,
    getWidgetOwner,
    handlersRef,
    onInteract,
  } = options;
  const h = () => handlersRef.current;
  const isRo = () => Boolean(editor?.state.readOnly);
  const actEl = () => el.ownerDocument?.activeElement;
  const setFlag = (key: 'composing' | 'focused', val: boolean) => {
    if (!editor) return;
    getOrCreateDomRuntime(editor)[key] = val;
    if (key === 'focused' && val) setLastFocusedEditor(editor);
    notifyDomRuntime(editor);
  };
  const deferredStop = new WeakSet<Event>();
  const prevBeforeEd = new WeakSet<Event>();
  const prevByEd = new WeakSet<Event>();
  const handledDrag = new WeakSet<Event>();
  const toSynth = <T extends Event>(ev: T, flags = 0) => {
    let stopped = false;
    let prevented = false;
    const cur = ev.currentTarget ?? el;
    const isPrev = () => prevented || (!(flags & 2) && isDefPrev(ev));
    return proxyEvent(ev, {
      get currentTarget() {
        return ev.currentTarget ?? cur;
      },
      get defaultPrevented() {
        return isPrev();
      },
      isDefaultPrevented: isPrev,
      isPropagationStopped: () => stopped,
      nativeEvent: ev,
      persist: NOOP,
      preventDefault() {
        prevented = true;
        // native-override: a key handler can still decline by returning false.
        if (!(flags & 4)) ev.preventDefault();
      },
      stopPropagation() {
        stopped = true;
        if (flags & 1) deferredStop.add(ev);
        else ev.stopPropagation();
      },
    });
  };
  const dispatchOn = (
    name: string,
    ev: Event,
    existing?: Event & { readonly isPropagationStopped?: () => boolean }
  ): boolean => {
    const list = getHandlers(editor).get(name);
    if (!editor || !list?.length) return false;
    const wasPrev = isDefPrev(ev);
    const kd = name === 'keyDown';
    let shared = existing;
    for (const [fn, handle] of list) {
      if (handle.spec.editOnly && isRo()) continue;
      const synth = kd ? toSynth(ev, 4) : (shared ??= toSynth(ev));
      const res = fn({
        api: Reflect.get(editor.plugin(handle), 'api'),
        editor,
        event: synth,
        onPasteResult: h().onPasteResult,
      });
      if (res === true) {
        consumeEv(ev);
        return true;
      }
      if (res === false) continue;
      if (!kd && synth.isPropagationStopped?.()) return true;
      if (!wasPrev && isDefPrev(synth)) {
        // native-override: honor cancellation requested through the deferred plugin event.
        if (!isDefPrev(ev)) ev.preventDefault();
        return true;
      }
    }
    return false;
  };
  const inEl = (t: EventTarget | null) =>
    elOf(t)?.closest('[data-editor="true"]') === el;
  const isOwned = (t: EventTarget | null): boolean => {
    if (!(t instanceof Node) || t === el) return true;
    const m = elOf(t)?.closest(OWNED_STOP_SEL);
    return !m || m === el;
  };
  const widgetOwner = getWidgetOwner ?? (() => undefined);
  const markContent = (t?: EventTarget | null) => {
    onInteract?.(t);
    if (controller && controllerEntry) {
      controller.markUsed(controllerEntry, widgetOwner(t));
    }
  };
  const fwd =
    (
      key:
        | 'onBlur'
        | 'onCopy'
        | 'onCut'
        | 'onDragEnd'
        | 'onFocus'
        | 'onInput'
        | 'onInputCapture'
        | 'onKeyDownCapture'
        | 'onPaste',
      before?: (ev: Event) => void,
      own = false,
      plg?: string,
      deferStop = false
    ): EventListener =>
    (ev) => {
      if (own && !isOwned(ev.target)) return;
      before?.(ev);
      const fn = h()[key];
      const synth = fn || plg ? toSynth(ev, deferStop ? 1 : 0) : undefined;
      if (plg && dispatchOn(plg, ev, synth)) return;
      if (fn && synth) fn(synth as any, { editor });
    };
  const ownedPlg =
    (name: string, comp?: boolean): EventListener =>
    (ev) => {
      if (comp !== undefined) setFlag('composing', comp);
      if (isOwned(ev.target)) dispatchOn(name, ev);
    };

  const isPortalTarget = (t: EventTarget | null): boolean => {
    let cur = t instanceof Node ? t : null;
    while (cur && cur !== el) {
      if (isReactOwnedDomNode(cur)) return true;
      cur = cur.parentNode;
    }
    return false;
  };
  const dispatchDrag = (
    kind: 0 | 1 | 2,
    ev: Event,
    event: Event & {
      readonly isDefaultPrevented: () => boolean;
      readonly preventDefault: () => void;
    },
    byEd: boolean
  ) => {
    if (handledDrag.has(ev)) return;
    handledDrag.add(ev);
    if (kind > 0 && !isOwned(ev.target)) return;
    let propPrev = false;
    const arg =
      kind === 1
        ? proxyEvent(event, {
            preventDefault() {
              propPrev = true;
              // native-override: forward synthetic preventDefault call from EditorContent onDragOver prop to underlying drag event
              event.preventDefault();
            },
          })
        : event;
    h()[DRAG_PROPS[kind]]?.(arg as unknown as ReactDragEvent<HTMLDivElement>, {
      editor,
    });
    if (propPrev) return;
    if (byEd) {
      dispatchOn('dragOver', ev, toSynth(ev, 2));
    } else if (!event.isDefaultPrevented() && !isDefPrev(ev)) {
      dispatchOn(DRAG_EVENTS[kind], ev, event);
    }
  };
  dragBridgeRef.current = (kind, event) =>
    dispatchDrag(
      kind,
      event.nativeEvent,
      event as unknown as Event & {
        readonly isDefaultPrevented: () => boolean;
        readonly preventDefault: () => void;
      },
      kind === 1 && prevByEd.has(event.nativeEvent)
    );
  const onNativeDrag =
    (kind: 0 | 1 | 2): EventListener =>
    (ev) => {
      const byEd = kind === 1 && !prevBeforeEd.has(ev) && isDefPrev(ev);
      // PlateView renders widget portals as fiber siblings of the editable, so React synthetic drag handlers on the editable skip portaled targets.
      if (!ev.bubbles || isPortalTarget(ev.target)) {
        dispatchDrag(kind, ev, toSynth(ev, byEd ? 2 : 0), byEd);
      } else if (byEd) {
        prevByEd.add(ev);
      }
    };

  const unregKd = registerEditableKeyDownHandler(el, (ev, composing) => {
    if (!isOwned(ev.target)) return;
    if (composing) {
      if (
        !dispatchOn('compositionKeyDown', ev) &&
        !ev.isComposing &&
        ev.key === 'Process'
      ) {
        h().onKeyDown?.(toSynth(ev), { editor });
      }
      return;
    }
    if (dispatchOn('keyDown', ev)) return;
    if (h().onKeyDown?.(toSynth(ev), { editor }) === true) {
      consumeEv(ev);
      return;
    }
    const replay = !isDefPrev(ev) ? h().onHistoryReplay : undefined;
    const isRedo = replay ? historyKey(ev) : undefined;
    if (
      replay &&
      isRedo !== undefined &&
      (
        editor?.getPort(HistoryReplayPort) as
          | { readonly pending?: () => any }
          | undefined
      )?.pending?.() != null
    ) {
      replay({
        direction: isRedo ? 'redo' : 'undo',
        result: { status: 'busy' },
      });
    }
  });

  const pointer = options.pointer?.(options);
  const unbindCtrl =
    controller && controllerEntry
      ? controller.bindEditable(el, controllerEntry, isOwned, widgetOwner)
      : undefined;
  let pressed = false;
  const ac = new AbortController();
  const on = (type: string, fn: EventListener, capture = false) =>
    el.addEventListener(type, fn, { capture, signal: ac.signal });
  on(
    'mousedown',
    (ev) => {
      const t = ev.target;
      const dp = isDefPrev(ev);
      if (!dp && inEl(t)) {
        if (isNativeTextControlTarget(t)) {
          queueMicrotask(() => {
            if (!isDefPrev(ev)) markContent(t);
          });
        } else markContent(t);
      }
      pressed = t === el && !dp;
      if (isOwned(t)) dispatchOn('mouseDownCapture', ev);
    },
    true
  );
  on(
    'beforeinput',
    (ev) => {
      if (
        !isDefPrev(ev) &&
        isOwned(ev.target) &&
        h().onDOMBeforeInput?.(ev as InputEvent, { editor }) === true
      ) {
        // native-override: prevent native contenteditable mutation when onDOMBeforeInput prop explicitly consumes the event
        ev.preventDefault();
      }
    },
    true
  );
  const onKeyCap = fwd('onKeyDownCapture', undefined, true, 'keyDownCapture');
  on(
    'keydown',
    (ev) => !isComposingKeyEvent(ev as KeyboardEvent) && onKeyCap(ev),
    true
  );
  on(
    'dragstart',
    (ev) => {
      pressed = false;
      if (h().onDragStart?.(toSynth(ev) as any, { editor }) === true) {
        ev.stopImmediatePropagation();
      }
    },
    true
  );
  on('dragover', (ev) => isDefPrev(ev) && prevBeforeEd.add(ev), true);
  for (const [ev, prop, val] of [
    ['focus', 'onFocus', true],
    ['blur', 'onBlur', false],
  ] as const) {
    on(
      ev,
      fwd(prop, () => setFlag('focused', val), false, ev)
    );
  }
  on('focusin', (ev) => {
    if (inEl(ev.target)) markContent(ev.target);
    if (isOwned(ev.target)) setFlag('focused', true);
  });
  on('dblclick', () => {
    const a = actEl();
    if (a === el || (a instanceof Node && el.contains(a) && isOwned(a))) {
      setFlag('focused', true);
    }
  });
  for (const [ev, name, comp] of [
    ['compositionstart', 'compositionStart', true],
    ['compositionupdate', 'compositionUpdate', undefined],
    ['compositionend', 'compositionEnd', false],
    ['mouseleave', 'mouseLeave', undefined],
  ] as const) {
    on(ev, ownedPlg(name, comp));
  }
  on('mouseup', (ev) => {
    if (pressed && ev.target === el && !isDefPrev(ev) && !isRo()) el.focus();
    pressed = false;
  });
  on('pointerup', (ev) => {
    if (!editor || !isOwned(ev.target)) return;
    const ls = getHandlers(editor).get('pointerSelectionEnd');
    const onEnd = h().onPointerSelectionEnd;
    if (!ls && !onEnd) return;
    let m: Selection | null = selectionGet(editor);
    if (
      m?.kind !== 'text' ||
      (m.anchor.offset === m.focus.offset &&
        pathEquals(m.anchor.path, m.focus.path))
    ) {
      return;
    }
    const stop = editor.subscribe((c) => {
      for (const s of c.steps) m = mapSelection(m, s);
    });
    try {
      for (const [fn, handle] of ls ?? []) {
        if (m?.kind !== 'text') return;
        if (handle.spec.editOnly && isRo()) continue;
        fn({
          api: Reflect.get(editor.plugin(handle), 'api'),
          editor,
          selection: { anchor: m.anchor, focus: m.focus },
        });
      }
      if (m?.kind === 'text') onEnd?.({ anchor: m.anchor, focus: m.focus });
    } finally {
      stop();
    }
  });
  on('dragleave', onNativeDrag(0));
  on('dragover', onNativeDrag(1));
  on('drop', onNativeDrag(2));
  on('click', (ev) => {
    if (isOwned(ev.target) && !dispatchOn('click', ev)) pointer?.onClick(ev);
  });
  const flushStop: EventListener = (ev) => {
    if (deferredStop.has(ev)) ev.stopPropagation();
  };
  for (const [ev, prop, own, plg, cap, def] of [
    ['input', 'onInputCapture', true, 'inputCapture', true, false],
    ['input', 'onInput', true, undefined, false, false],
    ['dragend', 'onDragEnd', false, undefined, false, false],
    ['copy', 'onCopy', true, 'copy', true, true],
    ['cut', 'onCut', true, 'cut', true, true],
    ['paste', 'onPaste', true, 'paste', true, true],
  ] as const) {
    on(ev, fwd(prop, undefined, own, plg, def), cap);
    if (def) on(ev, flushStop);
  }
  const onMove = ownedPlg('mouseMove');
  let moveOn = false;
  const syncMove = () => {
    const want = getHandlers(editor).has('mouseMove');
    if (want === moveOn) return;
    el[want ? 'addEventListener' : 'removeEventListener']('mousemove', onMove);
    moveOn = want;
  };
  syncMove();
  const unsubMove = editor?.subscribe((c) => c.kitChanged && syncMove());
  const active = actEl();
  if (
    active &&
    isDomElementEditorFocused(el) &&
    (active === el || isOwned(active))
  ) {
    setFlag('focused', true);
    markContent();
  }
  return () => {
    pointer?.destroy();
    unbindCtrl?.();
    dragBridgeRef.current = null;
    unregKd();
    unsubMove?.();
    if (moveOn) el.removeEventListener('mousemove', onMove);
    ac.abort();
  };
}
