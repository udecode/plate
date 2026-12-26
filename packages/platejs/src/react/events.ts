import type { DragEvent as ReactDragEvent, RefObject } from 'react';

import {
  type Commit,
  type CompiledPlugins,
  domEventFacet,
  type Editor,
  editOnlyFacet,
  facet,
  HistoryReplayPort,
  mapSelection,
  pathEquals,
  type Range,
  type Selection,
  selectionGet,
} from '../core';
import { editOnly } from '../core/edit-only';
import { getOrInit, isObj } from '../core/plugin-utils';
import { isComposingKeyEvent } from '../dom';
import { elOf } from '../dom/dom-tree';
import { registerEditableKeyDownHandler } from '../dom/editable-keydown.internal';
import { isEditableFocusedElement } from '../dom/editing-host';
import { historyKey } from '../dom/input/android';
import type {
  EditorControllerEntry,
  EditorControllerStore,
} from './controller';
import {
  getOrCreateDomRuntime,
  isNativeTextControlTarget,
  NOOP,
  notifyDomRuntime,
  setLastFocusedEditor,
} from './dom-state';
import type { PlateViewProps } from './plate-view-shared';
import { isReactOwnedDomNode } from './widget-host';

const OWNED_STOP_SEL =
  '[data-editor="true"],[data-foreign-surface],[data-editor-foreign-surface],input,textarea,select';
const DRAG_PROPS = ['onDragLeave', 'onDragOver', 'onDrop'] as const;
const DRAG_EVENTS = ['dragLeave', 'dragOver', 'drop'] as const;

type CompiledHandler = readonly [
  fn: (ctx: {
    readonly commit?: Commit;
    readonly editor: Editor;
    readonly event?: Event;
    readonly onPasteResult?: PlateViewProps['onPasteResult'];
    readonly selection?: Range;
  }) => unknown,
  pluginKey: string,
];

const EDITOR_HANDLERS =
  /*#__PURE__*/
  new WeakMap<
    Editor,
    readonly [CompiledPlugins, ReadonlyMap<string, readonly CompiledHandler[]>]
  >();
const EMPTY_HANDLERS: ReadonlyMap<string, readonly CompiledHandler[]> =
  /*#__PURE__*/
  new Map();

function getHandlers(
  editor: Editor | null | undefined
): ReadonlyMap<string, readonly CompiledHandler[]> {
  const plugins = editor?.state?.plugins;
  if (!editor || !plugins) return EMPTY_HANDLERS;
  const cached = EDITOR_HANDLERS.get(editor);
  if (cached?.[0] === plugins) return cached[1];
  const byEvent = new Map<string, CompiledHandler[]>();
  for (const { on, pluginKey } of plugins.getFacet(domEventFacet)) {
    if (!isObj(on)) continue;
    for (const [evName, raw] of Object.entries(on)) {
      for (const fn of Array.isArray(raw) ? raw : [raw]) {
        if (typeof fn !== 'function') continue;
        const list = getOrInit(byEvent, evName, () => []);
        if (!list.some((x) => x[0] === fn && x[1] === pluginKey)) {
          list.push([fn as CompiledHandler[0], pluginKey]);
        }
      }
    }
  }
  EDITOR_HANDLERS.set(editor, [plugins, byEvent]);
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
  handlersRef: RefObject<PlateViewProps>;
  onInteract?: (target?: EventTarget | null) => void;
};

function wrapEvent<T extends object, O extends Record<string, unknown>>(
  ev: T,
  over: O
): T & O {
  const out = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(over)
  ) as Record<PropertyKey, unknown>;
  const src = ev as Record<PropertyKey, unknown>;
  for (
    let c: object | null = ev;
    c && c !== Object.prototype;
    c = Object.getPrototypeOf(c)
  ) {
    for (const k of Object.getOwnPropertyNames(c)) {
      if (k !== 'constructor' && !Object.hasOwn(out, k)) {
        Object.defineProperty(out, k, {
          configurable: true,
          enumerable: true,
          get() {
            const v = src[k];
            return typeof v === 'function' ? v.bind(ev) : v;
          },
          set: (val) => {
            src[k] = val;
          },
        });
      }
    }
  }
  return out as T & O;
}

const consumeEv = (ev: Event) => {
  // native-override: prevent native browser handling when handler explicitly consumes event
  ev.preventDefault();
  if ((ev as KeyboardEvent).key === 'Escape') ev.stopPropagation();
};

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
  const evFlags = new WeakMap<Event, number>();
  const hasEvFlag = (ev: Event, bit: number) =>
    Boolean((evFlags.get(ev) ?? 0) & bit);
  const setEvFlag = (ev: Event, bit: number) =>
    evFlags.set(ev, (evFlags.get(ev) ?? 0) | bit);
  const toSynth = <T extends Event>(ev: T, flags = 0) => {
    let stopped = false;
    let prevented = false;
    const cur = ev.currentTarget ?? el;
    const isPrev = () => prevented || (!(flags & 2) && isDefPrev(ev));
    return wrapEvent(ev, {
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
        if (flags & 1) setEvFlag(ev, 1);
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
    const editOnlyMap = facet(editor, editOnlyFacet);
    for (const [fn, pluginKey] of list) {
      if (isRo() && editOnly(editOnlyMap, pluginKey, 'handlers')) continue;
      const synth = kd ? toSynth(ev, 4) : (shared ??= toSynth(ev));
      const res = fn({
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

  const dispatchDrag = (
    kind: 0 | 1 | 2,
    ev: Event,
    event: Event & {
      readonly isDefaultPrevented: () => boolean;
      readonly preventDefault: () => void;
    },
    byEd: boolean
  ) => {
    if (hasEvFlag(ev, 8)) return;
    setEvFlag(ev, 8);
    if (kind > 0 && !isOwned(ev.target)) return;
    let propPrev = false;
    const arg =
      kind === 1
        ? Object.create(event, {
            preventDefault: {
              value() {
                propPrev = true;
                // native-override: forward synthetic preventDefault call from EditorContent onDragOver prop to underlying drag event
                event.preventDefault();
              },
            },
          })
        : event;
    h()[DRAG_PROPS[kind]]?.(arg, { editor });
    if (propPrev) return;
    if (byEd) dispatchOn('dragOver', ev, toSynth(ev, 2));
    else if (!event.isDefaultPrevented() && !isDefPrev(ev)) {
      dispatchOn(DRAG_EVENTS[kind], ev, event);
    }
  };
  dragBridgeRef.current = (kind, event) =>
    dispatchDrag(
      kind,
      event.nativeEvent,
      event as any,
      kind === 1 && hasEvFlag(event.nativeEvent, 4)
    );
  const onNativeDrag =
    (kind: 0 | 1 | 2): EventListener =>
    (ev) => {
      const byEd = kind === 1 && !hasEvFlag(ev, 2) && isDefPrev(ev);
      let portal = false;
      for (
        let c = ev.target instanceof Node ? ev.target : null;
        c && c !== el;
        c = c.parentNode
      ) {
        if (isReactOwnedDomNode(c)) {
          portal = true;
          break;
        }
      }
      if (!ev.bubbles || portal) {
        dispatchDrag(kind, ev, toSynth(ev, byEd ? 2 : 0), byEd);
      } else if (byEd) {
        setEvFlag(ev, 4);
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
        editor?.getPort(HistoryReplayPort) as { readonly pending?: () => any }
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
      ? controller.mountContent(controllerEntry)
      : undefined;
  let pressed = false;
  const ac = new AbortController();
  const on = (type: string, fn: EventListener, capture = false) =>
    el.addEventListener(type, fn, { capture, signal: ac.signal });
  if (controller && controllerEntry) {
    const markCtrl = (ev: Event) => {
      if (isOwned(ev.target)) {
        controller.markUsed(controllerEntry, widgetOwner(ev.target));
      }
    };
    on('focusin', markCtrl, true);
    on('click', markCtrl, true);
    on(
      'pointerdown',
      (ev) => {
        if (
          !el.isContentEditable &&
          !isNativeTextControlTarget(el.ownerDocument.activeElement)
        ) {
          markCtrl(ev);
        }
      },
      true
    );
  }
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
  on('dragover', (ev) => isDefPrev(ev) && setEvFlag(ev, 2), true);
  for (const [ev, prop, val] of [
    ['focus', 'onFocus', true],
    ['blur', 'onBlur', false],
  ] as const) {
    on(
      ev,
      fwd(prop, () => setFlag('focused', val), false, ev)
    );
  }
  const isOwnedOrSelf = (n: Node | null | undefined) =>
    Boolean(n && (n === el || (el.contains(n) && isOwned(n))));
  on('focusin', (ev) => {
    if (inEl(ev.target)) markContent(ev.target);
    if (isOwned(ev.target)) setFlag('focused', true);
  });
  on('dblclick', () => {
    if (isOwnedOrSelf(actEl())) setFlag('focused', true);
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
    const editOnlyMap = facet(editor, editOnlyFacet);
    try {
      for (const [fn, pluginKey] of ls ?? []) {
        if (m?.kind !== 'text') return;
        if (!(isRo() && editOnly(editOnlyMap, pluginKey, 'handlers'))) {
          fn({ editor, selection: { anchor: m.anchor, focus: m.focus } });
        }
      }
      if (m?.kind === 'text') onEnd?.({ anchor: m.anchor, focus: m.focus });
    } finally {
      stop();
    }
  });
  for (let i = 0; i < 3; i += 1) {
    on(DRAG_EVENTS[i].toLowerCase(), onNativeDrag(i as 0 | 1 | 2));
  }
  on('click', (ev) => {
    if (isOwned(ev.target) && !dispatchOn('click', ev)) pointer?.onClick(ev);
  });
  const flushStop: EventListener = (ev) => {
    if (hasEvFlag(ev, 1)) ev.stopPropagation();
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
  if (isEditableFocusedElement(el) && isOwnedOrSelf(actEl())) {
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
