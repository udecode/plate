import React, { useCallback, useLayoutEffect, useRef } from 'react';

const PLACEHOLDER_BASE_ATTRS = {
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

export const renderPlaceholderEl = (
  render: (props: any) => React.ReactNode,
  ref: (el: HTMLElement | null) => void,
  children: string
) => render({ attributes: { ...PLACEHOLDER_BASE_ATTRS, ref }, children });

export const defaultRenderPlaceholder = ({
  attributes,
  children,
}: {
  readonly attributes?: Record<string, unknown>;
  readonly children?: React.ReactNode;
}): React.ReactElement =>
  React.createElement(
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
export function usePlaceholderMeasureRef(
  hostRef: React.RefObject<HTMLElement | null>,
  disabled?: boolean
) {
  const stopRef = useRef<(() => void) | null>(null);
  const detach = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
  }, []);
  const attach = useCallback(
    (el: HTMLElement | null) => {
      detach();
      const host = hostRef.current;
      if (!host || !el || disabled) return;
      const { minHeight } = host.style;
      const measure = () => {
        const { height } = el.getBoundingClientRect();
        const css = host.ownerDocument.defaultView?.getComputedStyle(host);
        const pad =
          css?.boxSizing === 'border-box'
            ? (Number.parseFloat(css.paddingTop) || 0) +
              (Number.parseFloat(css.paddingBottom) || 0)
            : 0;
        host.style.minHeight = height > 0 ? `${height + pad}px` : minHeight;
      };
      measure();
      const RO =
        el.ownerDocument?.defaultView?.ResizeObserver ?? ResizeObserver;
      const ro = typeof RO === 'function' ? new RO(measure) : null;
      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- Disconnected by detach() and caller useLayoutEffect cleanup.
      ro?.observe(el);
      stopRef.current = () => {
        ro?.disconnect();
        host.style.minHeight = minHeight;
      };
    },
    [detach, disabled, hostRef]
  );
  return [attach, detach, stopRef] as const;
}

const BLOCK_STYLE: React.CSSProperties = {
  display: 'block',
  inlineSize: '100%',
  maxInlineSize: '100%',
  verticalAlign: 'top',
};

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
  const [attach, detach, stopRef] = usePlaceholderMeasureRef(
    containerRef,
    disableDefaultStyles
  );
  useLayoutEffect(() => {
    if (!showPlaceholder) {
      detach();
      return undefined;
    }
    const found = !stopRef.current && findPlaceholderEl(anchorRef.current);
    if (found) attach(found);
    return detach;
  }, [
    attach,
    detach,
    disableDefaultStyles,
    placeholder,
    showPlaceholder,
    stopRef,
  ]);
  const flag = showPlaceholder ? 'true' : undefined;
  return React.createElement(
    'span',
    {
      'data-editor-placeholder-container': flag,
      ref: containerRef,
      style: BLOCK_STYLE,
    },
    React.createElement(
      'span',
      {
        'data-editor-placeholder-anchor': flag,
        ref: anchorRef,
        style: { ...BLOCK_STYLE, position: 'relative' },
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
            renderPlaceholderEl(renderPlaceholder, attach, placeholder)
          )
        : null
    )
  );
}
