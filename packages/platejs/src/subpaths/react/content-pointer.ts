import type { ContentBindings, DragBridge } from './content-events';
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
  isOwnedKeyTarget: DragBridge['isOwnedTarget']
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
  const onControllerFocusOrClick = (ev: Event) => {
    if (!controller || !controllerEntry) return;
    if (!isOwnedKeyTarget(ev.target)) return;
    controller.markUsed(controllerEntry, widgetOwner(ev.target));
  };
  const onControllerPointerDown = (ev: Event) => {
    if (!controller || !controllerEntry) return;
    if (!isOwnedKeyTarget(ev.target)) return;
    // Editable views switch on focusin (after any toolbar input blur commits);
    // read-only views don't focus so switch on pointerdown unless a native
    // text control is currently focused and still needs to commit on blur.
    if (el.isContentEditable) return;
    const active = el.ownerDocument.activeElement;
    if (isNativeTextControlTarget(active)) return;
    controller.markUsed(controllerEntry, widgetOwner(ev.target));
  };
  if (controller && controllerEntry) {
    el.addEventListener('focusin', onControllerFocusOrClick, true);
    el.addEventListener('click', onControllerFocusOrClick, true);
    el.addEventListener('pointerdown', onControllerPointerDown, true);
  }

  el.addEventListener('pointerdown', onTrailingPress);
  el.addEventListener('mousedown', activate, true);
  return {
    onClick,
    markContent,
    destroy() {
      el.removeEventListener('pointerdown', onTrailingPress);
      el.removeEventListener('mousedown', activate, true);
      stopTapOrder?.();
      if (controller && controllerEntry) {
        el.removeEventListener('focusin', onControllerFocusOrClick, true);
        el.removeEventListener('click', onControllerFocusOrClick, true);
        el.removeEventListener('pointerdown', onControllerPointerDown, true);
      }
      releaseControllerContent?.();
    },
  };
}
