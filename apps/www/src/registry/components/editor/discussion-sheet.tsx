'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import {
  softKeyboardUp,
  useOverlayPortalContainer,
  watchViewport,
} from '@/registry/components/editor/toolbar-overlay';
import { observeResize } from '@/registry/lib/resize-observer';

export function DiscussionSheet({
  children,
  host,
  onAfterClose,
  onDismiss,
  onElement,
  onFocus,
  onOpen,
  ref,
  title,
}: {
  children: React.ReactNode;
  host: HTMLElement;
  onAfterClose?: () => void;
  onDismiss: () => void;
  onElement?: (node: HTMLDivElement | null) => void;
  onFocus: React.FocusEventHandler<HTMLDivElement>;
  onOpen: () => void;
  ref: React.RefObject<HTMLDivElement | null>;
  title: string;
}) {
  const container = useOverlayPortalContainer(host);
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const placed = React.useEffectEvent(onOpen);
  const dismiss = React.useEffectEvent(onDismiss);
  const afterClose = React.useEffectEvent(() => onAfterClose?.());
  const setBodyRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      ref.current = node;
      onElement?.(node);
    },
    [onElement, ref]
  );
  React.useLayoutEffect(() => {
    const sheet = dialogRef.current;
    if (!sheet) return undefined;
    const doc = sheet.ownerDocument;
    const view = doc.defaultView;
    const viewport = view?.visualViewport;
    let backdropDown = false;
    const onBackdropDown = (event: Event) => {
      backdropDown = event.target === sheet;
    };
    const backdrop = (event: MouseEvent) => {
      if (event.target !== sheet) {
        backdropDown = false;
        return;
      }
      if (backdropDown || event.detail === 0) {
        backdropDown = false;
        dismiss();
      }
    };
    sheet.addEventListener('pointerdown', onBackdropDown);
    sheet.addEventListener('mousedown', onBackdropDown);
    sheet.addEventListener('click', backdrop);
    sheet.showModal();
    ref.current?.focus({ preventScroll: true });
    const focusFrame = view?.requestAnimationFrame(() => {
      if (sheet.open && !sheet.contains(doc.activeElement)) {
        ref.current?.focus({ preventScroll: true });
      }
    });
    placed();
    const stop = watchViewport(doc);
    // iOS positions bottom:0 against the large viewport behind the keyboard.
    const place = () => {
      if (!viewport || !view) return;
      const lifted =
        softKeyboardUp(doc) || view.innerHeight - viewport.height > 120;
      const max = Math.max(160, viewport.height - 16);
      const height = Math.min(sheet.offsetHeight, max);
      const top = viewport.offsetTop + viewport.height - height;
      Object.assign(sheet.style, {
        bottom: lifted ? 'auto' : '',
        top: lifted ? `${top}px` : '',
        maxHeight: lifted ? `${max}px` : '',
        paddingBottom: lifted ? '0px' : '',
        transform: lifted && !height ? 'translateY(-100%)' : '',
      });
      const active = doc.activeElement;
      if (lifted && active && sheet.contains(active)) {
        active.scrollIntoView({ block: 'nearest' });
      }
    };
    const off = observeResize(sheet, place);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    sheet.addEventListener('focusin', place);
    place();
    return () => {
      if (focusFrame !== undefined) view?.cancelAnimationFrame(focusFrame);
      off();
      stop?.();
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
      sheet.removeEventListener('focusin', place);
      sheet.removeEventListener('pointerdown', onBackdropDown);
      sheet.removeEventListener('mousedown', onBackdropDown);
      sheet.removeEventListener('click', backdrop);
      const active = doc.activeElement;
      const shouldRestore =
        !active ||
        active === doc.body ||
        active === doc.documentElement ||
        !active.isConnected ||
        sheet.contains(active);
      sheet.close();
      if (shouldRestore) afterClose();
    };
  }, [container, ref]);
  if (!container) return null;
  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="fixed inset-x-0 top-auto bottom-0 m-0 hidden max-h-[min(72dvh,calc(100dvh-4.5rem))] w-full max-w-none flex-col overflow-hidden overscroll-contain rounded-t-2xl border-0 bg-popover p-0 pb-[env(safe-area-inset-bottom)] text-popover-foreground shadow-xl ring-1 ring-border outline-none backdrop:bg-black/25 open:flex"
      data-discussion-popover=""
      data-discussion-sheet=""
      data-editor-keep-selection-visible=""
      onCancel={(event) => {
        event.preventDefault();
        if (
          !event.currentTarget.querySelector(
            '[role=menu], [role=listbox], [role=alertdialog]'
          )
        ) {
          onDismiss();
        }
      }}
    >
      <div
        ref={setBodyRef}
        className="flex min-h-0 flex-auto flex-col outline-none"
        tabIndex={-1}
        onFocus={onFocus}
      >
        <div
          aria-hidden
          className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/25"
        />
        <div className="flex shrink-0 items-center justify-between border-b px-4 py-2.5">
          <h2 className="text-sm font-semibold" id={titleId}>
            {title}
          </h2>
          <Button
            aria-label="Close discussion"
            onClick={onDismiss}
            size="sm"
            variant="ghost"
          >
            Done
          </Button>
        </div>
        <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain">
          {children}
        </div>
      </div>
    </dialog>,
    container
  );
}

export function useNarrowScreen(host: HTMLElement) {
  const view = host.ownerDocument.defaultView;
  const phone = view?.matchMedia('(max-width: 639px)');
  const coarseTablet = view?.matchMedia(
    '(pointer: coarse) and (max-width: 1024px)'
  );
  return React.useSyncExternalStore(
    (cb) => {
      phone?.addEventListener('change', cb);
      coarseTablet?.addEventListener('change', cb);
      return () => {
        phone?.removeEventListener('change', cb);
        coarseTablet?.removeEventListener('change', cb);
      };
    },
    () => Boolean(phone?.matches || coarseTablet?.matches),
    () => false
  );
}

export function listenForTaps<T>(
  host: HTMLElement,
  annotation: (
    target: EventTarget | null,
    clientX: number,
    clientY: number
  ) => T | null | undefined,
  activate: (hit: T) => boolean,
  signal: AbortSignal,
  suppressMouseFocus = true
) {
  let start: Touch | undefined;
  let time = 0;
  const down = (event: MouseEvent) => {
    if (
      event.button === 0 &&
      annotation(event.target, event.clientX, event.clientY)
    ) {
      event.preventDefault();
    }
  };
  const begin = (event: TouchEvent) => {
    start = event.touches.length === 1 ? event.touches[0] : undefined;
    time = event.timeStamp;
  };
  const release = (event: TouchEvent) => {
    const end = event.changedTouches[0];
    if (
      !start ||
      end.identifier !== start.identifier ||
      event.timeStamp - time > 350
    ) {
      return;
    }
    if (
      Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) > 10
    ) {
      return;
    }
    const hit = annotation(start.target, end.clientX, end.clientY);
    const selection = host.ownerDocument.getSelection();
    if (
      selection &&
      !selection.isCollapsed &&
      host.contains(selection.anchorNode)
    ) {
      return;
    }
    if (hit && activate(hit)) event.preventDefault();
  };
  if (suppressMouseFocus) host.addEventListener('mousedown', down, { signal });
  host.addEventListener('touchstart', begin, { signal, passive: true });
  host.addEventListener('touchend', release, { signal, passive: false });
}
