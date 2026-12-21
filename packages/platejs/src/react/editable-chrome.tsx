import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';

import {
  findPlaceholderEl,
  PLACEHOLDER_BASE_ATTRS,
  usePlaceholderMeasure,
} from './plate-view-overlay-primitives';
import { syncAttrs } from './plate-view-shared';

const attachHost = (first: HTMLElement, host: HTMLElement) => {
  const cs = first.ownerDocument.defaultView?.getComputedStyle?.(first);
  const prevPos = first.style.position;
  const changedPos = cs?.position === 'static';
  if (changedPos) first.style.position = 'relative';
  Object.assign(host.style, {
    left: cs?.paddingLeft || '0px',
    right: cs?.paddingRight || '0px',
    top: cs?.paddingTop || '0px',
  });
  first.appendChild(host);
  return () => {
    host.remove();
    if (changedPos) first.style.position = prevPos;
  };
};

export function NativeBlockPlaceholderPortal({
  attachKey,
  disableDefaultStyles,
  editable,
  placeholder,
  renderPlaceholder,
}: {
  readonly attachKey?: string | number;
  readonly disableDefaultStyles?: boolean;
  readonly editable: HTMLElement;
  readonly placeholder: string;
  readonly renderPlaceholder: (props: any) => React.ReactNode;
}) {
  const portalHost = useMemo(() => {
    const host = editable.ownerDocument.createElement('span');
    syncAttrs(host, [
      ['contenteditable', 'false'],
      ['data-editor-placeholder-anchor', 'true'],
      ['data-foreign-surface', 'placeholder'],
    ]);
    host.style.cssText =
      'display:block;pointer-events:none;position:absolute;user-select:none';
    return host;
  }, [editable]);
  const blockElRef = useRef<HTMLElement | null>(null);
  const { attachMeasure, detachObserver } = usePlaceholderMeasure(
    blockElRef,
    disableDefaultStyles
  );

  useLayoutEffect(() => {
    const first =
      editable.querySelector<HTMLElement>(
        ':scope > [data-editor-node="element"], :scope > [data-editor-widget="element"]'
      ) ??
      (editable.firstElementChild instanceof HTMLElement
        ? editable.firstElementChild
        : null);
    if (!first?.isConnected) {
      blockElRef.current = null;
      portalHost.remove();
      return undefined;
    }
    blockElRef.current = first;
    const detachHost = attachHost(first, portalHost);
    const found =
      findPlaceholderEl(portalHost) ??
      (portalHost.firstElementChild instanceof HTMLElement
        ? portalHost.firstElementChild
        : null);
    if (found) attachMeasure(found);
    return () => {
      detachObserver();
      detachHost();
      blockElRef.current = null;
    };
  }, [
    attachKey,
    attachMeasure,
    detachObserver,
    editable,
    placeholder,
    portalHost,
  ]);

  return createPortal(
    renderPlaceholder({
      attributes: { ...PLACEHOLDER_BASE_ATTRS, ref: attachMeasure },
      children: placeholder,
    }),
    portalHost
  );
}
