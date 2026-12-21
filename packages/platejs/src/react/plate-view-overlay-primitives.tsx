import React, {
  createElement,
  useCallback,
  useLayoutEffect,
  useRef,
} from 'react';

import { observeElementResize } from '../dom/clip-rect';

const BASE_SPAN_STYLE: React.CSSProperties = {
  display: 'block',
  inlineSize: '100%',
  maxInlineSize: '100%',
  verticalAlign: 'top',
};
const ANCHOR_STYLE: React.CSSProperties = {
  ...BASE_SPAN_STYLE,
  position: 'relative',
};
const OVERLAY_SPAN_STYLE: React.CSSProperties = {
  display: 'contents',
  pointerEvents: 'none',
  userSelect: 'none',
};

export const PLACEHOLDER_BASE_ATTRS = {
  'aria-hidden': true as const,
  contentEditable: false as const,
  'data-editor-placeholder': true as const,
  style: {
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
  } as React.CSSProperties,
  suppressContentEditableWarning: true,
} as const;

export const findPlaceholderEl = (root: HTMLElement | null) =>
  root?.querySelector<HTMLElement>('[data-editor-placeholder="true"]') ?? null;

export const defaultRenderPlaceholder = ({
  attributes,
  children,
}: {
  readonly attributes?: Record<string, unknown>;
  readonly children?: React.ReactNode;
}): React.ReactElement =>
  createElement(
    'span',
    {
      ...attributes,
      style: {
        ...(attributes?.style as React.CSSProperties | undefined),
        opacity: 0.333,
      },
    },
    children
  );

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
        const pad =
          css?.boxSizing === 'border-box'
            ? (Number.parseFloat(css.paddingTop) || 0) +
              (Number.parseFloat(css.paddingBottom) || 0)
            : 0;
        host.style.minHeight = height > 0 ? `${height + pad}px` : minHeight;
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
  return { attachMeasure, cleanup, detachObserver };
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
  const { attachMeasure, cleanup, detachObserver } = usePlaceholderMeasure(
    containerRef,
    disableDefaultStyles
  );

  useLayoutEffect(() => {
    if (!showPlaceholder) {
      detachObserver();
      return undefined;
    }
    if (!cleanup.current) {
      const found = findPlaceholderEl(anchorRef.current);
      if (found) attachMeasure(found);
    }
    return detachObserver;
  }, [attachMeasure, cleanup, detachObserver, placeholder, showPlaceholder]);

  const flag = showPlaceholder ? 'true' : undefined;
  return (
    <span
      ref={containerRef}
      style={BASE_SPAN_STYLE}
      data-editor-placeholder-container={flag}
    >
      <span
        ref={anchorRef}
        style={ANCHOR_STYLE}
        data-editor-placeholder-anchor={flag}
      >
        {children}
        {showPlaceholder && placeholder ? (
          <span
            style={OVERLAY_SPAN_STYLE}
            contentEditable={false}
            data-foreign-surface="placeholder"
            suppressContentEditableWarning
          >
            {renderPlaceholder({
              attributes: { ...PLACEHOLDER_BASE_ATTRS, ref: attachMeasure },
              children: placeholder,
            })}
          </span>
        ) : null}
      </span>
    </span>
  );
}
