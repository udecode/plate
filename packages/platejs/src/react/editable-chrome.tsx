import React, { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';

import {
  observeElementResize,
  PLACEHOLDER_STYLE,
} from './plate-view-overlay-primitives';

function createNativePlaceholderHostElement(
  editable: HTMLElement
): HTMLSpanElement {
  const host = editable.ownerDocument.createElement('span');
  host.setAttribute('contenteditable', 'false');
  host.setAttribute('data-editor-placeholder-anchor', 'true');
  host.setAttribute('data-foreign-surface', 'placeholder');
  host.style.position = 'absolute';
  host.style.pointerEvents = 'none';
  host.style.userSelect = 'none';
  host.style.display = 'block';
  return host;
}

function attachNativePlaceholderHostToBlock(
  firstBlock: HTMLElement,
  host: HTMLSpanElement
): () => void {
  const win = firstBlock.ownerDocument.defaultView;
  const cs = win?.getComputedStyle?.(firstBlock);
  const prevPosition = firstBlock.style.position;
  const changedPosition = cs?.position === 'static';
  if (changedPosition) {
    firstBlock.style.position = 'relative';
  }
  host.style.top = cs?.paddingTop || '0px';
  host.style.left = cs?.paddingLeft || '0px';
  host.style.right = cs?.paddingRight || '0px';
  firstBlock.appendChild(host);
  return () => {
    host.remove();
    if (changedPosition) {
      if (prevPosition) firstBlock.style.position = prevPosition;
      else firstBlock.style.removeProperty('position');
    }
  };
}

export function NativeBlockPlaceholderPortal({
  disableDefaultStyles,
  editable,
  placeholder,
  renderPlaceholder,
}: {
  readonly disableDefaultStyles?: boolean;
  readonly editable: HTMLElement;
  readonly placeholder: string;
  readonly renderPlaceholder: (props: any) => React.ReactNode;
}) {
  const portalHost = useMemo(
    () => createNativePlaceholderHostElement(editable),
    [editable]
  );
  const blockElRef = useRef<HTMLElement | null>(null);
  const unobserveRef = useRef<(() => void) | null>(null);
  const prevMinHeightRef = useRef<string>('');

  const detachObserver = useCallback(() => {
    unobserveRef.current?.();
    unobserveRef.current = null;
    const blockEl = blockElRef.current;
    if (blockEl) {
      if (prevMinHeightRef.current) {
        blockEl.style.minHeight = prevMinHeightRef.current;
      } else {
        blockEl.style.removeProperty('min-height');
      }
    }
  }, []);

  const attachMeasure = useCallback(
    (placeholderEl: HTMLElement | null) => {
      detachObserver();
      if (!placeholderEl || disableDefaultStyles) return;
      const blockEl = blockElRef.current;
      if (!blockEl) return;
      const win = blockEl.ownerDocument.defaultView;
      const measure = () => {
        const nextHeight = placeholderEl.getBoundingClientRect().height;
        if (nextHeight > 0) {
          const cs = win?.getComputedStyle?.(blockEl);
          const padTop = cs ? Number.parseFloat(cs.paddingTop) || 0 : 0;
          const padBottom = cs ? Number.parseFloat(cs.paddingBottom) || 0 : 0;
          const borderBox = cs?.boxSizing === 'border-box';
          const target = borderBox
            ? nextHeight + padTop + padBottom
            : nextHeight;
          blockEl.style.minHeight = `${target}px`;
        } else if (prevMinHeightRef.current) {
          blockEl.style.minHeight = prevMinHeightRef.current;
        } else {
          blockEl.style.removeProperty('min-height');
        }
      };
      measure();
      unobserveRef.current = observeElementResize(placeholderEl, measure);
    },
    [detachObserver, disableDefaultStyles]
  );

  useLayoutEffect(() => {
    const firstBlock =
      editable.querySelector<HTMLElement>(
        ':scope > [data-editor-node="element"], :scope > [data-editor-widget="element"]'
      ) ??
      (editable.firstElementChild instanceof HTMLElement
        ? editable.firstElementChild
        : null);
    if (!firstBlock || !firstBlock.isConnected) {
      blockElRef.current = null;
      portalHost.remove();
      return undefined;
    }
    blockElRef.current = firstBlock;
    prevMinHeightRef.current = firstBlock.style.minHeight;
    const detachHost = attachNativePlaceholderHostToBlock(
      firstBlock,
      portalHost
    );
    const found =
      portalHost.querySelector<HTMLElement>(
        '[data-editor-placeholder="true"]'
      ) ??
      (portalHost.firstElementChild instanceof HTMLElement
        ? portalHost.firstElementChild
        : null);
    if (found) attachMeasure(found);

    return () => {
      detachObserver();
      detachHost();
      blockElRef.current = null;
    };
  }, [attachMeasure, detachObserver, editable, placeholder, portalHost]);

  return createPortal(
    // oxlint-disable-next-line react/refs -- renderPlaceholder attaches the ref callback to its returned element and never invokes it during render
    renderPlaceholder({
      attributes: {
        'aria-hidden': true as const,
        contentEditable: false as const,
        'data-editor-placeholder': true as const,
        ref: attachMeasure,
        style: PLACEHOLDER_STYLE,
        suppressContentEditableWarning: true,
      },
      children: placeholder,
    }),
    portalHost
  );
}

export function subscribePrintMedia(
  setIsPrinting: (next: boolean) => void
): () => void {
  const mql =
    typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
  const syncPrint = () => setIsPrinting(Boolean(mql?.matches));
  const onBeforePrint = () => setIsPrinting(true);
  const onAfterPrint = () => setIsPrinting(false);
  syncPrint();
  if (mql) {
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', syncPrint);
    } else {
      const legacyAdd: unknown = Reflect.get(mql, 'addListener');
      if (typeof legacyAdd === 'function') {
        (legacyAdd as (cb: () => void) => void).call(mql, syncPrint);
      }
    }
  }
  window.addEventListener('beforeprint', onBeforePrint);
  window.addEventListener('afterprint', onAfterPrint);
  return () => {
    if (mql) {
      if (typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', syncPrint);
      } else {
        const legacyRemove: unknown = Reflect.get(mql, 'removeListener');
        if (typeof legacyRemove === 'function') {
          (legacyRemove as (cb: () => void) => void).call(mql, syncPrint);
        }
      }
    }
    window.removeEventListener('beforeprint', onBeforePrint);
    window.removeEventListener('afterprint', onAfterPrint);
  };
}
