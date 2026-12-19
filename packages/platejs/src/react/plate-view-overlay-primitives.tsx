import React, {
  createElement,
  useCallback,
  useLayoutEffect,
  useRef,
} from 'react';

const SHARED_RESIZE_OBSERVERS =
  /*#__PURE__*/
  new WeakMap<
    typeof ResizeObserver,
    {
      readonly callbacks: Map<Element, Set<() => void>>;
      readonly observer: ResizeObserver;
    }
  >();

export function observeElementResize(
  el: Element,
  callback: () => void
): () => void {
  const Ctor =
    el.ownerDocument?.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
  if (typeof Ctor !== 'function') return () => {};
  let pool = SHARED_RESIZE_OBSERVERS.get(Ctor);
  if (!pool) {
    const callbacks = new Map<Element, Set<() => void>>();
    pool = {
      callbacks,
      observer: new Ctor((entries) => {
        for (const entry of entries) {
          const set = callbacks.get(entry.target);
          if (set) for (const fn of [...set]) fn();
        }
      }),
    };
    SHARED_RESIZE_OBSERVERS.set(Ctor, pool);
  }
  let set = pool.callbacks.get(el);
  if (!set) {
    set = new Set();
    pool.callbacks.set(el, set);
    pool.observer.observe(el);
  }
  set.add(callback);
  return () => {
    const cur = pool.callbacks.get(el);
    if (!cur) return;
    cur.delete(callback);
    if (cur.size === 0) {
      pool.callbacks.delete(el);
      pool.observer.unobserve(el);
    }
  };
}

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

export const PLACEHOLDER_STYLE: React.CSSProperties =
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
  const measureStateRef = useRef<{
    el: HTMLElement | null;
    unobserve: (() => void) | null;
  }>({ el: null, unobserve: null });

  const detachObserver = useCallback(() => {
    measureStateRef.current.unobserve?.();
    measureStateRef.current.unobserve = null;
    measureStateRef.current.el = null;
    containerRef.current?.style.removeProperty('min-height');
  }, []);

  const attachMeasure = useCallback(
    (placeholderEl: HTMLElement | null) => {
      detachObserver();
      const container = containerRef.current;
      if (!placeholderEl || disableDefaultStyles || !container) return;
      measureStateRef.current.el = placeholderEl;
      const measure = () => {
        const h = placeholderEl.getBoundingClientRect().height;
        if (h > 0) container.style.minHeight = `${h}px`;
        else container.style.removeProperty('min-height');
      };
      measure();
      measureStateRef.current.unobserve = observeElementResize(
        placeholderEl,
        measure
      );
    },
    [detachObserver, disableDefaultStyles]
  );

  useLayoutEffect(() => {
    if (!showPlaceholder) {
      detachObserver();
      return undefined;
    }
    if (!measureStateRef.current.el) {
      const found = anchorRef.current?.querySelector<HTMLElement>(
        '[data-editor-placeholder="true"]'
      );
      if (found) attachMeasure(found);
    }
    return detachObserver;
  }, [attachMeasure, detachObserver, placeholder, showPlaceholder]);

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
            })
          )
        : null
    )
  );
}
