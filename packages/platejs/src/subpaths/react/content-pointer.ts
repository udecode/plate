import type { ContentBindings } from './content-events';
import { isNativeTextControlTarget } from './shortcuts';
import { mountTapOrder } from './tap-order';
import {
  type TrailingBlockPointerDown,
  captureTrailingBlockPointerDown,
  isEligibleTrailingBlockClick,
  isTrailingBlockScrollbarClick,
  tryFocusOrAppendTrailingBlockBelow,
} from './trailing-block';

export function bindContentPointer(
  {
    controller,
    controllerEntry,
    editor,
    el,
    parentEditor,
    presentationStore,
    resolvedContentRoot,
    standaloneEntryRef,
  }: ContentBindings,
  isOwnedKeyTarget: (target: EventTarget | null) => boolean
) {
  const stopTapOrder = mountTapOrder(el.ownerDocument.defaultView);
  const widgetOwner = (target?: EventTarget | null) =>
    resolvedContentRoot &&
    target instanceof Element &&
    target.closest('button,input,select,[role="application"]')
      ? (parentEditor ?? undefined)
      : undefined;
  const markContent = (target?: EventTarget | null) => {
    const widget = widgetOwner(target);
    if (standaloneEntryRef.current && presentationStore) {
      presentationStore.markStandaloneUsed(standaloneEntryRef.current, !widget);
    }
    if (controller && controllerEntry) {
      controller.markUsed(controllerEntry, widget);
    }
  };

  const activate = (ev: Event) => {
    if (
      !ev.defaultPrevented &&
      (ev.target as Element)?.closest?.('[data-editor="true"]') === el
    ) {
      if (isNativeTextControlTarget(ev.target)) {
        queueMicrotask(() => {
          if (!ev.defaultPrevented) markContent(ev.target);
        });
      } else markContent(ev.target);
    }
  };
  let trailingPress: TrailingBlockPointerDown | null = null;
  const onTrailingPress: EventListener = (ev) => {
    trailingPress = captureTrailingBlockPointerDown(ev as PointerEvent, el);
  };

  const onClick = (ev: Event) => {
    const down = trailingPress;
    trailingPress = null;
    const mouse = ev as MouseEvent;
    if (
      editor &&
      isEligibleTrailingBlockClick(down, mouse, el) &&
      !isTrailingBlockScrollbarClick(el, mouse.clientX, mouse.clientY)
    ) {
      tryFocusOrAppendTrailingBlockBelow(editor, mouse.clientY);
    }
  };

  const releaseControllerContent =
    controller && controllerEntry
      ? controller.mountContent(controllerEntry)
      : undefined;
  const ac = new AbortController();
  const cap = { capture: true, signal: ac.signal };
  const markOwned = (ev: Event) => {
    if (controller && controllerEntry && isOwnedKeyTarget(ev.target)) {
      controller.markUsed(controllerEntry, widgetOwner(ev.target));
    }
  };
  if (controller && controllerEntry) {
    el.addEventListener('focusin', markOwned, cap);
    el.addEventListener('click', markOwned, cap);
    el.addEventListener(
      'pointerdown',
      (ev) => {
        if (
          !el.isContentEditable &&
          !isNativeTextControlTarget(el.ownerDocument.activeElement)
        ) {
          markOwned(ev);
        }
      },
      cap
    );
  }

  el.addEventListener('pointerdown', onTrailingPress, { signal: ac.signal });
  el.addEventListener('mousedown', activate, cap);
  return {
    onClick,
    markContent,
    destroy() {
      ac.abort();
      stopTapOrder?.();
      releaseControllerContent?.();
    },
  };
}
