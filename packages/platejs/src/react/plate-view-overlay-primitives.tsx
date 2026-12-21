import React, {
  createElement,
  useCallback,
  useLayoutEffect,
  useRef,
} from 'react';

import { observeElementResize } from '../dom/clip-rect';

const PLACEHOLDER_CONTAINER_STYLE: React.CSSProperties =
  /*#__PURE__*/
  Object.freeze({
    display: 'block',
    inlineSize: '100%',
    maxInlineSize: '100%',
    verticalAlign: 'top',
  });

const PLACEHOLDER_ANCHOR_STYLE: React.CSSProperties =
  /*#__PURE__*/
  Object.freeze({
    ...PLACEHOLDER_CONTAINER_STYLE,
    position: 'relative',
  });

const PLACEHOLDER_STYLE: React.CSSProperties =
  /*#__PURE__*/
  Object.freeze({
    display: 'block',
    left: 0,
    maxWidth: '100%',
    overflowWrap: 'break-word',
    pointerEvents: 'none',
    position: 'absolute',
    right: 0,
    textDecoration: 'none',
    top: 0,
    userSelect: 'none',
    width: '100%',
  });

export const PLACEHOLDER_BASE_ATTRS = {
  'aria-hidden': true as const,
  contentEditable: false as const,
  'data-editor-placeholder': true as const,
  style: PLACEHOLDER_STYLE,
  suppressContentEditableWarning: true,
} as const;

export function defaultRenderPlaceholder({
  attributes,
  children,
}: {
  readonly attributes?: Record<string, unknown>;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return createElement(
    'span',
    {
      ...attributes,
      style: {
        ...(attributes?.style && typeof attributes.style === 'object'
          ? (attributes.style as React.CSSProperties)
          : undefined),
        opacity: 0.333,
      },
    },
    children
  );
}

/** Both native blocks and registry widgets reserve space for a measured placeholder. */
export function usePlaceholderMeasure(
  containerRef: React.RefObject<HTMLElement | null>,
  disabled?: boolean
) {
  const cleanup = useRef<(() => void) | null>(null);
  const detachObserver = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
  }, []);
  const attachMeasure = useCallback(
    (element: HTMLElement | null) => {
      detachObserver();
      const host = containerRef.current;
      if (!host || !element || disabled) return;
      const { minHeight } = host.style;
      const measure = () => {
        const { height } = element.getBoundingClientRect();
        const css = host.ownerDocument.defaultView?.getComputedStyle(host);
        const padding =
          css?.boxSizing === 'border-box'
            ? (Number.parseFloat(css.paddingTop) || 0) +
              (Number.parseFloat(css.paddingBottom) || 0)
            : 0;
        host.style.minHeight = height > 0 ? `${height + padding}px` : minHeight;
      };
      measure();
      const stop = observeElementResize(element, measure);
      cleanup.current = () => {
        stop();
        host.style.minHeight = minHeight;
      };
    },
    [containerRef, detachObserver, disabled]
  );
  return { attachMeasure, detachObserver, cleanup };
}

export function PlaceholderPortalWrapper({
  children,
  disableDefaultStyles,
  placeholder,
  renderPlaceholder,
  showPlaceholder,
}: {
  readonly children?: React.ReactNode;
  readonly disableDefaultStyles?: boolean;
  readonly placeholder?: string;
  readonly renderPlaceholder: (props: any) => React.ReactNode;
  readonly showPlaceholder: boolean;
}) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const { attachMeasure, detachObserver, cleanup } = usePlaceholderMeasure(
    containerRef,
    disableDefaultStyles
  );

  useLayoutEffect(() => {
    if (!showPlaceholder) {
      detachObserver();
      return undefined;
    }
    if (!cleanup.current) {
      const found = anchorRef.current?.querySelector<HTMLElement>(
        '[data-editor-placeholder="true"]'
      );
      if (found) attachMeasure(found);
    }
    return detachObserver;
  }, [attachMeasure, cleanup, detachObserver, placeholder, showPlaceholder]);

  return React.createElement(
    'span',
    {
      'data-editor-placeholder-container': showPlaceholder ? 'true' : undefined,
      ref: containerRef,
      style: PLACEHOLDER_CONTAINER_STYLE,
    },
    React.createElement(
      'span',
      {
        'data-editor-placeholder-anchor': showPlaceholder ? 'true' : undefined,
        ref: anchorRef,
        style: PLACEHOLDER_ANCHOR_STYLE,
      },
      children,
      showPlaceholder && placeholder
        ? React.createElement(
            'span',
            {
              contentEditable: false,
              'data-foreign-surface': 'placeholder',
              style: {
                display: 'contents',
                pointerEvents: 'none',
                userSelect: 'none',
              },
              suppressContentEditableWarning: true,
            },
            renderPlaceholder({
              attributes: {
                ...PLACEHOLDER_BASE_ATTRS,
                ref: attachMeasure,
              },
              children: placeholder,
            })
          )
        : null
    )
  );
}
