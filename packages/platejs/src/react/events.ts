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
  trailingBlockClickFacet,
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
import {
  captureTrailingBlockPointerDown,
  isEligibleTrailingBlockClick,
  isTrailingBlockScrollbarClick,
  type TrailingBlockPointerDown,
} from './trailing-block';
import { isReactOwnedDomNode } from './widget-host';

const OWNED_STOP =
  '[data-editor="true"],[data-foreign-surface],[data-editor-foreign-surface],input,textarea,select';
const DRAG_PROPS = ['onDragLeave', 'onDragOver', 'onDrop'] as const;
const DRAG_EVENTS = ['dragLeave', 'dragOver', 'drop'] as const;
const TAP_ORDER_MOUNT =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.tapOrderMount');

type CompiledHandler = readonly [
  (ctx: {
    readonly commit?: Commit;
    readonly editor: Editor;
    readonly event?: Event;
    readonly onPasteResult?: PlateViewProps['onPasteResult'];
    readonly selection?: Range;
  }) => unknown,
  string,
];

const HANDLERS_CACHE =
  /*#__PURE__*/
  new WeakMap<
    Editor,
    readonly [CompiledPlugins, ReadonlyMap<string, readonly CompiledHandler[]>]
  >();
const EMPTY: ReadonlyMap<string, readonly CompiledHandler[]> =
  /*#__PURE__*/
  new Map();

function getHandlers(
  editor: Editor | null | undefined
): ReadonlyMap<string, readonly CompiledHandler[]> {
  const plugins = editor?.state?.plugins;
  if (!editor || !plugins) return EMPTY;
  const c = HANDLERS_CACHE.get(editor);
  if (c?.[0] === plugins) return c[1];
  const byEv = new Map<string, CompiledHandler[]>();
  for (const { on, pluginKey } of plugins.getFacet(domEventFacet)) {
    if (!isObj(on)) continue;
    for (const [k, raw] of Object.entries(on)) {
      for (const fn of Array.isArray(raw) ? raw : [raw]) {
        if (typeof fn !== 'function') continue;
        const list = getOrInit(byEv, k, () => []);
        if (!list.some((x) => x[0] === fn && x[1] === pluginKey)) {
          list.push([fn as CompiledHandler[0], pluginKey]);
        }
      }
    }
  }
  HANDLERS_CACHE.set(editor, [plugins, byEv]);
  return byEv;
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

const wrapEvent = <T extends object, O extends Record<string, unknown>>(
  ev: T,
  over: O
): T & O =>
  new Proxy(ev, {
    get(target, prop) {
      if (prop in over) return Reflect.get(over, prop);
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
    set: (target, prop, val) => Reflect.set(target, prop, val, target),
  }) as T & O;

const consumeEv = (ev: Event) => {
  // native-override: plugin or view event handler returned true to consume this DOM event
  ev.preventDefault();
  if ((ev as KeyboardEvent).key === 'Escape') ev.stopPropagation();
};

export function bindContentEvents(options: ContentBindings) {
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
  const setFlag = (key: 'composing' | 'focused', val: boolean) => {
    if (!editor) return;
    getOrCreateDomRuntime(editor)[key] = val;
    if (key === 'focused' && val) setLastFocusedEditor(editor);
    notifyDomRuntime(editor);
  };
  const evFlags = new WeakMap<Event, number>();
  const hasFlag = (ev: Event, bit: number) =>
    Boolean((evFlags.get(ev) ?? 0) & bit);
  const setEvFlag = (ev: Event, bit: number) =>
    evFlags.set(ev, (evFlags.get(ev) ?? 0) | bit);
  const toSynth = <T extends Event>(ev: T, flags = 0) => {
    let stopped = false;
    let prevented = false;
    const cur = ev.currentTarget ?? el;
    const isPrev = () => prevented || (!(flags & 2) && ev.defaultPrevented);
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
        if (!(flags & 4)) {
          // native-override: synthetic event forwards explicit caller preventDefault to the native event
          ev.preventDefault();
        }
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
    const wasPrev = ev.defaultPrevented;
    const kd = name === 'keyDown';
    let shared = existing;
    const eo = facet(editor, editOnlyFacet);
    for (const [fn, pk] of list) {
      if (isRo() && editOnly(eo, pk, 'handlers')) continue;
      const synth = kd ? toSynth(ev, 4) : (shared ??= toSynth(ev));
      const res = fn({
        editor,
        event: synth,
        onPasteResult: h().onPasteResult,
      });
      if (res === true) return (consumeEv(ev), true);
      if (res === false) continue;
      if (!kd && synth.isPropagationStopped?.()) return true;
      if (!wasPrev && synth.defaultPrevented) {
        if (!ev.defaultPrevented) {
          // native-override: plugin handler called preventDefault on the synthetic event wrapper
          ev.preventDefault();
        }
        return true;
      }
    }
    return false;
  };
  const inEl = (t: EventTarget | null) =>
    elOf(t)?.closest('[data-editor="true"]') === el;
  const isOwned = (t: EventTarget | null): boolean => {
    if (!(t instanceof Node) || t === el) return true;
    const m = elOf(t)?.closest(OWNED_STOP);
    return !m || m === el;
  };
  const wOwner = getWidgetOwner ?? (() => undefined);
  const markContent = (t?: EventTarget | null) => {
    onInteract?.(t);
    if (controller && controllerEntry) {
      controller.markUsed(controllerEntry, wOwner(t));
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
    if (hasFlag(ev, 8)) return;
    setEvFlag(ev, 8);
    if (kind > 0 && !isOwned(ev.target)) return;
    let propPrev = false;
    const arg =
      kind === 1
        ? Object.create(event, {
            preventDefault: {
              value() {
                propPrev = true;
                // native-override: caller dragOver handler invoked preventDefault to control drop acceptance
                event.preventDefault();
              },
            },
          })
        : event;
    h()[DRAG_PROPS[kind]]?.(arg, { editor });
    if (propPrev) return;
    if (byEd) dispatchOn('dragOver', ev, toSynth(ev, 2));
    else if (!event.isDefaultPrevented() && !ev.defaultPrevented) {
      dispatchOn(DRAG_EVENTS[kind], ev, event);
    }
  };
  dragBridgeRef.current = (kind, event) =>
    dispatchDrag(
      kind,
      event.nativeEvent,
      event as any,
      kind === 1 && hasFlag(event.nativeEvent, 4)
    );
  const onNativeDrag =
    (kind: 0 | 1 | 2): EventListener =>
    (ev) => {
      const byEd = kind === 1 && !hasFlag(ev, 2) && ev.defaultPrevented;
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
      } else if (byEd) setEvFlag(ev, 4);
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
    const replay = !ev.defaultPrevented ? h().onHistoryReplay : undefined;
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

  const mountTap = (
    globalThis as Record<
      symbol,
      | ((view: Window | null | undefined) => (() => void) | undefined)
      | undefined
    >
  )[TAP_ORDER_MOUNT];
  const stopTap =
    mountTap &&
    (editor?.state.plugins.pluginKeys.has('authored') ||
      editor?.state.plugins.pluginKeys.has('comments'))
      ? mountTap(el.ownerDocument.defaultView)
      : undefined;
  let trailDown: TrailingBlockPointerDown | null = null;
  const trailingClick = editor
    ? facet(editor, trailingBlockClickFacet)
    : undefined;
  const unbindCtrl =
    controller && controllerEntry
      ? controller.mountContent(controllerEntry)
      : undefined;
  let pressed = false;
  const ac = new AbortController();
  const on = (type: string, fn: EventListener, capture = false) =>
    el.addEventListener(type, fn, { capture, signal: ac.signal });
  if (trailingClick) {
    on('pointerdown', (ev) => {
      trailDown = captureTrailingBlockPointerDown(ev as PointerEvent, el);
    });
  }
  if (controller && controllerEntry) {
    const markCtrl = (ev: Event) =>
      isOwned(ev.target) &&
      controller.markUsed(controllerEntry, wOwner(ev.target));
    on('focusin', markCtrl, true);
    on('click', markCtrl, true);
    on(
      'pointerdown',
      (ev) =>
        !el.isContentEditable &&
        !isNativeTextControlTarget(el.ownerDocument.activeElement) &&
        markCtrl(ev),
      true
    );
  }
  on(
    'mousedown',
    (ev) => {
      const { defaultPrevented: dp, target: t } = ev;
      if (!dp && inEl(t)) {
        if (isNativeTextControlTarget(t)) {
          queueMicrotask(() => !ev.defaultPrevented && markContent(t));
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
        !ev.defaultPrevented &&
        isOwned(ev.target) &&
        h().onDOMBeforeInput?.(ev as InputEvent, { editor }) === true
      ) {
        // native-override: caller returned true from onDOMBeforeInput to cancel native browser input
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
  on('dragover', (ev) => ev.defaultPrevented && setEvFlag(ev, 2), true);
  on(
    'focus',
    fwd('onFocus', () => setFlag('focused', true), false, 'focus')
  );
  on(
    'blur',
    fwd('onBlur', () => setFlag('focused', false), false, 'blur')
  );
  const isOwnedOrSelf = (n: Node | null | undefined) =>
    Boolean(n && (n === el || (el.contains(n) && isOwned(n))));
  on('focusin', (ev) => {
    if (inEl(ev.target)) markContent(ev.target);
    if (isOwned(ev.target)) setFlag('focused', true);
  });
  on(
    'dblclick',
    () =>
      isOwnedOrSelf(el.ownerDocument?.activeElement) && setFlag('focused', true)
  );
  for (const [ev, name, comp] of [
    ['compositionstart', 'compositionStart', true],
    ['compositionupdate', 'compositionUpdate', undefined],
    ['compositionend', 'compositionEnd', false],
    ['mouseleave', 'mouseLeave', undefined],
  ] as const) {
    on(ev, ownedPlg(name, comp));
  }
  on('mouseup', (ev) => {
    if (pressed && ev.target === el && !ev.defaultPrevented && !isRo()) {
      el.focus();
    }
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
    const eo = facet(editor, editOnlyFacet);
    try {
      for (const [fn, pk] of ls ?? []) {
        if (m?.kind !== 'text') return;
        if (!(isRo() && editOnly(eo, pk, 'handlers'))) {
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
    if (
      !isOwned(ev.target) ||
      dispatchOn('click', ev) ||
      !trailingClick ||
      !editor
    ) {
      return;
    }
    const prev = trailDown;
    trailDown = null;
    const m = ev as MouseEvent;
    if (
      isEligibleTrailingBlockClick(prev, m, el) &&
      !isTrailingBlockScrollbarClick(el, m.clientX, m.clientY)
    ) {
      trailingClick(editor, m.clientY);
    }
  });
  const flushStop: EventListener = (ev) => {
    if (hasFlag(ev, 1)) ev.stopPropagation();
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
  if (
    isEditableFocusedElement(el) &&
    isOwnedOrSelf(el.ownerDocument?.activeElement)
  ) {
    setFlag('focused', true);
    markContent();
  }
  return () => {
    stopTap?.();
    unbindCtrl?.();
    dragBridgeRef.current = null;
    unregKd();
    unsubMove?.();
    if (moveOn) el.removeEventListener('mousemove', onMove);
    ac.abort();
  };
}
