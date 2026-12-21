import type { RefObject } from 'react';

import {
  type Editor,
  HistoryReplayPort,
  mapSelection,
  pathEquals,
  type Selection,
} from '../../core';
import { isComposingKeyEvent } from '../../dom';
import { registerEditableKeyDownHandler } from '../../dom/editable-keydown.internal';
import { historyKey } from '../../dom/input/android';
import type {
  EditorPresentationStandaloneEntry,
  EditorPresentationStore,
} from '../../react/context';
import type { EditorContentProps } from './content';
import type {
  EditorControllerEntry,
  EditorControllerStore,
} from './controller';
import {
  getOrCreateDomRuntime,
  isDomElementEditorFocused,
  NOOP,
  notifyDomRuntime,
  setLastFocusedEditor,
} from './dom-state';
import { getEditorHandlersByEvent, subscribeOptionalMouseMove } from './events';

const OWNED_STOP_SEL =
  '[data-editor="true"],[data-foreign-surface],[data-editor-foreign-surface],input,textarea,select';

export type DragBridge = (
  kind: 0 | 1 | 2,
  event: React.DragEvent<HTMLDivElement>
) => void;

export type ContentBindings = {
  controller: EditorControllerStore | null;
  controllerEntry: EditorControllerEntry | null;
  dragBridgeRef: RefObject<DragBridge | null>;
  editor: Editor | null;
  el: HTMLDivElement;
  handlersRef: RefObject<EditorContentProps>;
  parentEditor: Editor | null;
  presentationStore: EditorPresentationStore | null;
  resolvedContentRoot?: string;
  standaloneEntryRef: RefObject<EditorPresentationStandaloneEntry | null>;
};

/** Bind the active root's plugin handlers and controller to one editable. */
export function bindContentEvents(
  options: ContentBindings & {
    pointer?: typeof import('./content-pointer').bindContentPointer;
  }
) {
  const { dragBridgeRef, editor, el, handlersRef } = options;
  const setFlag = (key: 'composing' | 'focused', val: boolean) => {
    if (!editor) return;
    getOrCreateDomRuntime(editor)[key] = val;
    if (key === 'focused' && val) setLastFocusedEditor(editor);
    notifyDomRuntime(editor);
  };
  const deferredStop = new WeakSet<Event>();
  const prevBeforeEd = new WeakSet<Event>();
  const prevByEd = new WeakSet<Event>();
  const proxyEvent = <T extends object, O extends Record<string, unknown>>(
    ev: T,
    overrides: O
  ) =>
    new Proxy(ev, {
      get(target, prop) {
        if (Object.hasOwn(overrides, prop)) {
          return Reflect.get(overrides, prop);
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
      has: (target, prop) => Object.hasOwn(overrides, prop) || prop in target,
    }) as T & O;
  const toSynth = <TEvent extends Event>(
    ev: TEvent,
    deferStop = false,
    ignorePre = false,
    deferDefault = false
  ) => {
    let stopped = false;
    let prevented = false;
    const curTarget = ev.currentTarget ?? el;
    const isDefaultPrevented = () =>
      prevented || (!ignorePre && ev.defaultPrevented);
    return proxyEvent(ev, {
      get currentTarget() {
        return ev.currentTarget ?? curTarget;
      },
      get defaultPrevented() {
        return isDefaultPrevented();
      },
      isDefaultPrevented,
      isPropagationStopped: () => stopped,
      nativeEvent: ev,
      persist: NOOP,
      preventDefault() {
        prevented = true;
        // native-override: a key handler can still decline by returning false.
        if (!deferDefault) ev.preventDefault();
      },
      stopPropagation() {
        stopped = true;
        if (deferStop) deferredStop.add(ev);
        else ev.stopPropagation();
      },
    });
  };
  const dispatchPluginOn = (
    name: string,
    ev: Event,
    existingSynth?: Event & { readonly isPropagationStopped?: () => boolean }
  ): boolean => {
    const list = editor ? getEditorHandlersByEvent(editor).get(name) : null;
    if (!editor || !list?.length) return false;
    const wasPrev = ev.defaultPrevented;
    const keyDown = name === 'keyDown';
    let shared = existingSynth;
    for (const item of list) {
      if (item.handle.spec.editOnly && editor.read.view.isReadOnly()) continue;
      const synth = keyDown
        ? toSynth(ev, false, false, true)
        : (shared ??= toSynth(ev));
      const res = item.fn({
        api: editor.plugin(item.handle).api,
        editor,
        event: synth,
        onPasteResult: handlersRef.current.onPasteResult,
      });
      if (res === true) {
        // native-override: prevent native browser handling when a plugin event handler explicitly consumes the event
        ev.preventDefault();
        if ((ev as KeyboardEvent).key === 'Escape') ev.stopPropagation();
        return true;
      }
      if (res === false) continue;
      if (!keyDown && synth.isPropagationStopped?.()) return true;
      if (!wasPrev && synth.defaultPrevented) {
        // native-override: honor cancellation requested through the deferred plugin event.
        if (!ev.defaultPrevented) ev.preventDefault();
        return true;
      }
    }
    return false;
  };
  const isOwned = (target: EventTarget | null): boolean => {
    if (!(target instanceof Node) || target === el) return true;
    const m = (
      target instanceof Element ? target : target.parentElement
    )?.closest(OWNED_STOP_SEL);
    return !m || m === el;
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
      requireOwned = false,
      pluginOn?: string,
      deferStop = false
    ): EventListener =>
    (ev) => {
      if (requireOwned && !isOwned(ev.target)) return;
      before?.(ev);
      const handler = handlersRef.current[key];
      const synth = handler || pluginOn ? toSynth(ev, deferStop) : undefined;
      if (pluginOn && dispatchPluginOn(pluginOn, ev, synth)) return;
      if (handler && synth) handler(synth as any, { editor });
    };
  const ownedPlugin =
    (name: string, composing?: boolean): EventListener =>
    (ev) => {
      if (composing !== undefined) setFlag('composing', composing);
      if (isOwned(ev.target)) dispatchPluginOn(name, ev);
    };

  dragBridgeRef.current = (kind, event) => {
    if (kind > 0 && !isOwned(event.target)) return;
    const ev = event.nativeEvent;
    if (kind === 1) {
      let propPrevented = false;
      handlersRef.current.onDragOver?.(
        proxyEvent(event, {
          preventDefault() {
            propPrevented = true;
            // native-override: forward synthetic preventDefault call from EditorContent onDragOver prop to underlying drag event
            event.preventDefault();
          },
        }),
        { editor }
      );
      if (propPrevented) return;
      if (prevByEd.has(ev)) {
        dispatchPluginOn('dragOver', ev, toSynth(ev, false, true));
      } else if (!event.isDefaultPrevented() && !ev.defaultPrevented) {
        dispatchPluginOn('dragOver', ev, event as unknown as Event);
      }
      return;
    }
    handlersRef.current[kind === 0 ? 'onDragLeave' : 'onDrop']?.(event, {
      editor,
    });
    if (!event.isDefaultPrevented() && !ev.defaultPrevented) {
      dispatchPluginOn(
        kind === 0 ? 'dragLeave' : 'drop',
        ev,
        event as unknown as Event
      );
    }
  };

  const unregisterKeyDown = registerEditableKeyDownHandler(
    el,
    (ev, composing) => {
      if (!isOwned(ev.target)) return;
      if (composing) {
        if (
          !dispatchPluginOn('compositionKeyDown', ev) &&
          !ev.isComposing &&
          ev.key === 'Process'
        ) {
          handlersRef.current.onKeyDown?.(toSynth(ev), { editor });
        }
        return;
      }
      if (dispatchPluginOn('keyDown', ev)) return;
      if (handlersRef.current.onKeyDown?.(toSynth(ev), { editor }) === true) {
        // native-override: the editable prop consumed the key.
        ev.preventDefault();
        if (ev.key === 'Escape') ev.stopPropagation();
        return;
      }
      if (
        !ev.defaultPrevented &&
        typeof handlersRef.current.onHistoryReplay === 'function'
      ) {
        const isRedo = historyKey(ev);
        if (
          isRedo !== undefined &&
          (
            editor?.getPort(HistoryReplayPort) as
              | { readonly pending?: () => 'redo' | 'undo' | null }
              | undefined
          )?.pending?.() != null
        ) {
          handlersRef.current.onHistoryReplay({
            direction: isRedo ? 'redo' : 'undo',
            result: { status: 'busy' },
          });
        }
      }
    }
  );

  const pointer = options.pointer?.(options, isOwned);
  let pressed = false;
  const ac = new AbortController();
  const flushStop: EventListener = (ev) => {
    if (deferredStop.has(ev)) ev.stopPropagation();
  };
  const onKeyCap = fwd('onKeyDownCapture', undefined, true, 'keyDownCapture');
  const on = (type: string, fn: EventListener, capture = false) =>
    el.addEventListener(type, fn, { capture, signal: ac.signal });
  on(
    'beforeinput',
    (ev) => {
      if (
        !ev.defaultPrevented &&
        isOwned(ev.target) &&
        handlersRef.current.onDOMBeforeInput?.(ev as InputEvent, { editor }) ===
          true
      ) {
        // native-override: prevent native contenteditable mutation when onDOMBeforeInput prop explicitly consumes the event
        ev.preventDefault();
      }
    },
    true
  );
  on(
    'keydown',
    (ev) => {
      if (!isComposingKeyEvent(ev as KeyboardEvent)) onKeyCap(ev);
    },
    true
  );
  on('input', fwd('onInputCapture', undefined, true, 'inputCapture'), true);
  on(
    'mousedown',
    (ev) => {
      pressed = ev.target === el && !ev.defaultPrevented;
      if (isOwned(ev.target)) dispatchPluginOn('mouseDownCapture', ev);
    },
    true
  );
  on(
    'dragstart',
    (ev) => {
      pressed = false;
      if (
        handlersRef.current.onDragStart?.(toSynth(ev) as any, { editor }) ===
        true
      ) {
        ev.stopImmediatePropagation();
      }
    },
    true
  );
  on(
    'dragover',
    (ev) => {
      if (ev.defaultPrevented) prevBeforeEd.add(ev);
    },
    true
  );
  on(
    'focus',
    fwd('onFocus', () => setFlag('focused', true), false, 'focus')
  );
  on('focusin', (ev) => {
    if ((ev.target as Element)?.closest?.('[data-editor="true"]') === el) {
      pointer?.markContent(ev.target);
    }
    if (isOwned(ev.target)) setFlag('focused', true);
  });
  on('dblclick', () => {
    const a = el.ownerDocument?.activeElement;
    if (a === el || (a instanceof Node && el.contains(a) && isOwned(a))) {
      setFlag('focused', true);
    }
  });
  on(
    'blur',
    fwd('onBlur', () => setFlag('focused', false), false, 'blur')
  );
  on('compositionstart', ownedPlugin('compositionStart', true));
  on('compositionupdate', ownedPlugin('compositionUpdate'));
  on('compositionend', ownedPlugin('compositionEnd', false));
  on('input', fwd('onInput', undefined, true));
  on('mouseup', (ev) => {
    if (
      pressed &&
      ev.target === el &&
      !ev.defaultPrevented &&
      !editor?.read.view.isReadOnly()
    ) {
      el.focus();
    }
    pressed = false;
  });
  on('pointerup', (ev) => {
    if (!editor || !isOwned(ev.target)) return;
    const listeners = getEditorHandlersByEvent(editor).get(
      'pointerSelectionEnd'
    );
    if (!listeners && !handlersRef.current.onPointerSelectionEnd) return;
    let mapped: Selection | null = editor.read.selection();
    if (
      mapped?.kind !== 'text' ||
      (mapped.anchor.offset === mapped.focus.offset &&
        pathEquals(mapped.anchor.path, mapped.focus.path))
    ) {
      return;
    }
    const stop = editor.subscribe((c) => {
      for (const step of c.steps) mapped = mapSelection(mapped, step);
    });
    try {
      for (const { fn, handle } of listeners ?? []) {
        if (mapped?.kind !== 'text') return;
        if (handle.spec.editOnly && editor.read.view.isReadOnly()) continue;
        fn({
          api: editor.plugin(handle).api,
          editor,
          selection: { anchor: mapped.anchor, focus: mapped.focus },
        });
      }
      if (mapped?.kind === 'text') {
        handlersRef.current.onPointerSelectionEnd?.({
          anchor: mapped.anchor,
          focus: mapped.focus,
        });
      }
    } finally {
      stop();
    }
  });
  on('dragover', (ev) => {
    if (!prevBeforeEd.has(ev) && ev.defaultPrevented) prevByEd.add(ev);
  });
  on('dragend', fwd('onDragEnd'));
  on('click', (ev) => {
    if (isOwned(ev.target) && !dispatchPluginOn('click', ev)) {
      pointer?.onClick(ev);
    }
  });
  on('mouseleave', ownedPlugin('mouseLeave'));
  for (const [ev, prop] of [
    ['copy', 'onCopy'],
    ['cut', 'onCut'],
    ['paste', 'onPaste'],
  ] as const) {
    on(ev, fwd(prop, undefined, true, ev, true), true);
    on(ev, flushStop);
  }
  const unsubMouseMove = subscribeOptionalMouseMove(
    el,
    editor,
    ownedPlugin('mouseMove')
  );
  const active = el.ownerDocument.activeElement;
  if (
    active &&
    isDomElementEditorFocused(el) &&
    (active === el || isOwned(active))
  ) {
    setFlag('focused', true);
    pointer?.markContent();
  }
  return () => {
    pointer?.destroy();
    dragBridgeRef.current = null;
    unregisterKeyDown();
    unsubMouseMove();
    ac.abort();
  };
}
