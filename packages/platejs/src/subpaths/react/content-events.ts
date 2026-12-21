import type { RefObject } from 'react';

import {
  type Editor,
  HistoryReplayPort,
  mapSelection,
  type Selection,
  type TextSelection,
} from '../../core';
import { FORM_CONTROL_TAGS, isComposingKeyEvent } from '../../dom';
import { registerEditableKeyDownHandler } from '../../dom/editable-keydown.internal';
import { isCollapsedSelection } from '../../dom/input-helpers';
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
  notifyDomRuntime,
  setLastFocusedEditor,
  NOOP,
} from './dom-state';
import { getEditorHandlersByEvent, subscribeOptionalMouseMove } from './events';

export type DragBridge = {
  readonly dispatchDragOver: (
    ev: Event,
    reactEvent: React.DragEvent<HTMLDivElement>,
    propPrevented: boolean
  ) => boolean;
  readonly dispatchPluginOn: (
    handlerName: string,
    ev: Event,
    existingSynth?: Event
  ) => boolean;
  readonly isOwnedTarget: (target: EventTarget | null) => boolean;
};

type ContentEventHandlers = Pick<
  EditorContentProps,
  | 'onBlur'
  | 'onCopy'
  | 'onCut'
  | 'onDOMBeforeInput'
  | 'onDragEnd'
  | 'onDragLeave'
  | 'onDragOver'
  | 'onDragStart'
  | 'onDrop'
  | 'onFocus'
  | 'onHistoryReplay'
  | 'onInput'
  | 'onInputCapture'
  | 'onKeyDown'
  | 'onKeyDownCapture'
  | 'onMounted'
  | 'onPaste'
  | 'onPasteResult'
  | 'onPointerSelectionEnd'
>;

export type ContentBindings = {
  controller: EditorControllerStore | null;
  controllerEntry: EditorControllerEntry | null;
  dragBridgeRef: RefObject<DragBridge | null>;
  editor: Editor | null;
  el: HTMLDivElement;
  handlersRef: RefObject<ContentEventHandlers>;
  parentEditor: Editor | null;
  presentationStore: EditorPresentationStore | null;
  resolvedContentRoot?: string;
  standaloneEntryRef: RefObject<EditorPresentationStandaloneEntry | null>;
};

export function proxyEvent<
  TEvent extends object,
  TOverrides extends Record<PropertyKey, unknown>,
>(ev: TEvent, overrides: TOverrides): TEvent & TOverrides {
  return new Proxy(ev, {
    get(target, prop) {
      if (Object.hasOwn(overrides, prop)) return Reflect.get(overrides, prop);
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    has(target, prop) {
      return Object.hasOwn(overrides, prop) || Reflect.has(target, prop);
    },
  }) as TEvent & TOverrides;
}

/** Bind the active root's plugin handlers and controller to one editable. */
export function bindContentEvents(
  options: ContentBindings & {
    pointer?: typeof import('./content-pointer').bindContentPointer;
  }
) {
  const { editor, el, handlersRef, dragBridgeRef } = options;
  const setFlag = (key: 'composing' | 'focused', val: boolean) => {
    if (editor) {
      getOrCreateDomRuntime(editor)[key] = val;
      if (key === 'focused' && val) setLastFocusedEditor(editor);
      notifyDomRuntime(editor);
    }
  };
  const deferredStopPropagation = new WeakSet<Event>();
  const preventedBeforeEditable = new WeakSet<Event>();
  const preventedByEditable = new WeakSet<Event>();
  const toSyntheticEventLike = <TEvent extends Event>(
    ev: TEvent,
    deferStop = false,
    ignorePreexistingDefaultPrevented = false,
    deferDefault = false
  ) => {
    let propagationStopped = false;
    let locallyPrevented = false;
    const capturedCurrentTarget = ev.currentTarget ?? el;
    const isDefaultPrevented = () =>
      locallyPrevented ||
      (!ignorePreexistingDefaultPrevented && ev.defaultPrevented);
    const overrides = {
      get currentTarget() {
        return ev.currentTarget ?? capturedCurrentTarget;
      },
      get defaultPrevented() {
        return isDefaultPrevented();
      },
      isDefaultPrevented,
      isPropagationStopped: () => propagationStopped,
      nativeEvent: ev,
      persist: NOOP,
      preventDefault() {
        locallyPrevented = true;
        // native-override: a key handler can still decline by returning false.
        if (!deferDefault) ev.preventDefault();
      },
      stopPropagation() {
        propagationStopped = true;
        if (deferStop) deferredStopPropagation.add(ev);
        else ev.stopPropagation();
      },
    };

    return proxyEvent(ev, overrides);
  };
  const consumeEvent = (ev: Event) => {
    // native-override: prevent native browser handling when a handler explicitly consumes the event
    ev.preventDefault();
    if ((ev as KeyboardEvent).key === 'Escape') ev.stopPropagation();
  };
  const dispatchPluginOn = (
    handlerName: string,
    ev: Event,
    existingSynth?: Event & { readonly isPropagationStopped?: () => boolean }
  ): boolean => {
    if (!editor) return false;
    const list = getEditorHandlersByEvent(editor).get(handlerName);
    if (!list || list.length === 0) return false;
    const wasDefaultPrevented = ev.defaultPrevented;
    const keyDown = handlerName === 'keyDown';
    let shared = existingSynth;
    for (const item of list) {
      if (item.handle.spec.editOnly && editor.read.view.isReadOnly()) {
        continue;
      }
      const synth = keyDown
        ? toSyntheticEventLike(ev, false, false, true)
        : (shared ??= toSyntheticEventLike(ev));
      const res = item.fn({
        api: editor.plugin(item.handle).api,
        editor,
        event: synth,
        onPasteResult: handlersRef.current.onPasteResult,
      });
      if (res === true) {
        consumeEvent(ev);
        return true;
      }
      if (res === false) continue;
      if (!keyDown && synth.isPropagationStopped?.()) return true;
      if (!wasDefaultPrevented && synth.defaultPrevented) {
        // native-override: honor cancellation requested through the deferred plugin event.
        if (!ev.defaultPrevented) ev.preventDefault();
        return true;
      }
    }
    return false;
  };
  const fwd =
    (
      key: Exclude<
        keyof typeof handlersRef.current,
        | 'onDOMBeforeInput'
        | 'onHistoryReplay'
        | 'onKeyDown'
        | 'onMounted'
        | 'onPasteResult'
        | 'onPointerSelectionEnd'
      >,
      before?: (ev: Event) => void,
      requireOwnedTarget = false,
      pluginOnName?: string,
      deferStop = false
    ): EventListener =>
    (ev) => {
      if (requireOwnedTarget && !isOwnedKeyTarget(ev.target)) return;
      before?.(ev);
      const propHandler = handlersRef.current[key];
      const synth =
        propHandler || pluginOnName
          ? toSyntheticEventLike(ev, deferStop)
          : undefined;
      if (pluginOnName && dispatchPluginOn(pluginOnName, ev, synth)) return;
      if (propHandler && synth) propHandler(synth as any, { editor });
    };
  const isOwnedKeyTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Node)) return true;
    let cur: HTMLElement | null =
      target instanceof HTMLElement ? target : target.parentElement;
    while (cur && cur !== el) {
      if (
        cur.getAttribute('data-editor') === 'true' ||
        cur.hasAttribute('data-foreign-surface') ||
        cur.hasAttribute('data-editor-foreign-surface') ||
        FORM_CONTROL_TAGS.has(cur.tagName)
      ) {
        return false;
      }
      cur = cur.parentElement;
    }
    return true;
  };
  const onKeyDownAfterShortcuts = (ev: KeyboardEvent, composing: boolean) => {
    if (!isOwnedKeyTarget(ev.target)) return;
    if (composing) {
      if (dispatchPluginOn('compositionKeyDown', ev)) return;
      if (!ev.isComposing && ev.key === 'Process') {
        handlersRef.current.onKeyDown?.(toSyntheticEventLike(ev), { editor });
      }
      return;
    }
    if (dispatchPluginOn('keyDown', ev)) return;
    if (
      handlersRef.current.onKeyDown?.(toSyntheticEventLike(ev), {
        editor,
      }) === true
    ) {
      consumeEvent(ev);
      return;
    }
    if (
      !ev.defaultPrevented &&
      typeof handlersRef.current.onHistoryReplay === 'function'
    ) {
      const isRedo = historyKey(ev);
      if (isRedo !== undefined) {
        const histPort = editor?.getPort(HistoryReplayPort) as
          | { readonly pending?: () => 'redo' | 'undo' | null }
          | undefined;
        if (histPort?.pending?.() != null) {
          handlersRef.current.onHistoryReplay({
            direction: isRedo ? 'redo' : 'undo',
            result: { status: 'busy' },
          });
        }
      }
    }
  };
  dragBridgeRef.current = {
    dispatchDragOver: (ev, reactEvent, propPrevented) =>
      !propPrevented &&
      (preventedByEditable.has(ev)
        ? dispatchPluginOn(
            'dragOver',
            ev,
            toSyntheticEventLike(ev, false, true)
          )
        : !reactEvent.isDefaultPrevented() &&
          !ev.defaultPrevented &&
          dispatchPluginOn('dragOver', ev, reactEvent as unknown as Event)),
    dispatchPluginOn,
    isOwnedTarget: isOwnedKeyTarget,
  };
  const unregisterKeyDown = registerEditableKeyDownHandler(
    el,
    onKeyDownAfterShortcuts
  );
  const onBeforeInputCapture: EventListener = (ev) => {
    if (ev.defaultPrevented || !isOwnedKeyTarget(ev.target)) return;
    const handled = handlersRef.current.onDOMBeforeInput?.(ev as InputEvent, {
      editor,
    });
    if (handled === true) {
      // native-override: prevent native contenteditable mutation when onDOMBeforeInput prop explicitly consumes the event
      ev.preventDefault();
    }
  };
  const pointer = options.pointer?.(options, isOwnedKeyTarget);
  let pressed = false;
  const ownedOn =
    (name: string, before?: () => void): EventListener =>
    (ev) => {
      before?.();
      if (isOwnedKeyTarget(ev.target)) dispatchPluginOn(name, ev);
    };
  const onMouseDownCapture: EventListener = (ev) => {
    pressed = ev.target === el && !ev.defaultPrevented;
    if (isOwnedKeyTarget(ev.target)) dispatchPluginOn('mouseDownCapture', ev);
  };
  const onDragStartCapture: EventListener = (ev) => {
    pressed = false;
    const propHandler = handlersRef.current.onDragStart;
    if (!propHandler) return;
    if (propHandler(toSyntheticEventLike(ev) as any, { editor }) === true) {
      ev.stopImmediatePropagation();
    }
  };
  const onClickPlugin: EventListener = (ev) => {
    if (isOwnedKeyTarget(ev.target) && !dispatchPluginOn('click', ev)) {
      pointer?.onClick(ev);
    }
  };
  const flushDeferredStop: EventListener = (ev) => {
    if (deferredStopPropagation.has(ev)) ev.stopPropagation();
  };
  const onKeyDownCapture = fwd(
    'onKeyDownCapture',
    undefined,
    true,
    'keyDownCapture'
  );
  const onKeyCapture: EventListener = (ev) => {
    if (!isComposingKeyEvent(ev as KeyboardEvent)) onKeyDownCapture(ev);
  };
  const onPointerUp: EventListener = (ev) => {
    if (!editor || !isOwnedKeyTarget(ev.target)) return;
    const listeners = getEditorHandlersByEvent(editor).get(
      'pointerSelectionEnd'
    );
    if (!listeners && !handlersRef.current.onPointerSelectionEnd) return;
    let mapped: Selection | null = editor.read.selection();
    if (mapped?.kind !== 'text' || isCollapsedSelection(mapped)) {
      return;
    }
    const stop = editor.subscribe((commit) => {
      for (const step of commit.steps) mapped = mapSelection(mapped, step);
    });
    try {
      const rangeOf = (sel: TextSelection) => ({
        anchor: sel.anchor,
        focus: sel.focus,
      });
      for (const { handle, fn } of listeners ?? []) {
        if (mapped?.kind !== 'text') return;
        if (handle.spec.editOnly && editor.read.view.isReadOnly()) continue;
        fn({
          api: editor.plugin(handle).api,
          editor,
          selection: rangeOf(mapped),
        });
      }
      if (mapped?.kind === 'text') {
        handlersRef.current.onPointerSelectionEnd?.(rangeOf(mapped));
      }
    } finally {
      stop();
    }
  };
  const events: ReadonlyArray<readonly [string, EventListener, boolean?]> = [
    ['beforeinput', onBeforeInputCapture, true],
    ['keydown', onKeyCapture, true],
    ['input', fwd('onInputCapture', undefined, true, 'inputCapture'), true],
    ['mousedown', onMouseDownCapture, true],
    ['dragstart', onDragStartCapture, true],
    [
      'dragover',
      (ev) => {
        if (ev.defaultPrevented) preventedBeforeEditable.add(ev);
      },
      true,
    ],
    ['copy', fwd('onCopy', undefined, true, 'copy', true), true],
    ['cut', fwd('onCut', undefined, true, 'cut', true), true],
    ['paste', fwd('onPaste', undefined, true, 'paste', true), true],
    ['focus', fwd('onFocus', () => setFlag('focused', true), false, 'focus')],
    [
      'focusin',
      (ev) => {
        if ((ev.target as Element)?.closest?.('[data-editor="true"]') === el) {
          pointer?.markContent(ev.target);
        }
        if (isOwnedKeyTarget(ev.target)) setFlag('focused', true);
      },
    ],
    [
      'dblclick',
      () => {
        const active = el.ownerDocument.activeElement;
        if (
          active === el ||
          (active && el.contains(active) && isOwnedKeyTarget(active))
        ) {
          setFlag('focused', true);
        }
      },
    ],
    ['blur', fwd('onBlur', () => setFlag('focused', false), false, 'blur')],
    [
      'compositionstart',
      ownedOn('compositionStart', () => setFlag('composing', true)),
    ],
    ['compositionupdate', ownedOn('compositionUpdate')],
    [
      'compositionend',
      ownedOn('compositionEnd', () => setFlag('composing', false)),
    ],
    ['input', fwd('onInput', undefined, true)],
    [
      'mouseup',
      (ev) => {
        if (
          pressed &&
          ev.target === el &&
          !ev.defaultPrevented &&
          !editor?.read.view.isReadOnly()
        ) {
          el.focus();
        }
        pressed = false;
      },
    ],
    ['pointerup', onPointerUp],
    [
      'dragover',
      (ev) => {
        if (!preventedBeforeEditable.has(ev) && ev.defaultPrevented) {
          preventedByEditable.add(ev);
        }
      },
    ],
    ['dragend', fwd('onDragEnd')],
    ['copy', flushDeferredStop],
    ['cut', flushDeferredStop],
    ['paste', flushDeferredStop],
    ['click', onClickPlugin],
    ['mouseleave', ownedOn('mouseLeave')],
  ];
  const unsubKitMouseMove = subscribeOptionalMouseMove(
    el,
    editor,
    ownedOn('mouseMove')
  );
  for (const [name, fn, capture] of events) {
    el.addEventListener(name, fn, capture);
  }
  const activeAfterAttach = el.ownerDocument.activeElement;
  if (
    activeAfterAttach &&
    isDomElementEditorFocused(el) &&
    (activeAfterAttach === el || isOwnedKeyTarget(activeAfterAttach))
  ) {
    setFlag('focused', true);
    pointer?.markContent();
  }
  return () => {
    pointer?.destroy();
    dragBridgeRef.current = null;
    unregisterKeyDown();
    unsubKitMouseMove();
    for (const [name, fn, capture] of events) {
      el.removeEventListener(name, fn, capture);
    }
  };
}
