import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';

import { observePrintMedia } from '../dom/observer';
import {
  PLACEHOLDER_BASE_ATTRS,
  usePlaceholderMeasure,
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
    if (changedPosition) firstBlock.style.position = prevPosition;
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
  const { attachMeasure, detachObserver } = usePlaceholderMeasure(
    blockElRef,
    disableDefaultStyles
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
    renderPlaceholder({
      attributes: {
        ...PLACEHOLDER_BASE_ATTRS,
        ref: attachMeasure,
      },
      children: placeholder,
    }),
    portalHost
  );
}

export function subscribePrintMedia(
  setIsPrinting: (next: boolean) => void
): () => void {
  return observePrintMedia(window, setIsPrinting);
}
