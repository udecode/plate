import { createViewportRect, type ViewportRect } from '../internal';
import { getFlatTreeParentElement } from './dom';

/**
 * Padding-box origin, axis-aligned CSS scale, and unscaled dimensions of a
 * reference container element in viewport coordinates.
 */
export type ContainerFrame = Readonly<{
  clientLeft: number;
  clientTop: number;
  container: HTMLElement;
  height: number;
  left: number;
  paddingOriginLeft: number;
  paddingOriginTop: number;
  rect: ViewportRect;
  scaleX: number;
  scaleY: number;
  top: number;
  width: number;
}>;

const parseTransformMatrix = (
  transform: string
): Readonly<{
  axisAligned: boolean;
  scaleX: number;
  scaleY: number;
}> | null => {
  if (!transform || transform === 'none') return null;

  if (typeof globalThis.DOMMatrixReadOnly === 'function') {
    try {
      const m = new globalThis.DOMMatrixReadOnly(transform);

      if (
        !Number.isFinite(m.m11) ||
        !Number.isFinite(m.m22) ||
        Math.abs(m.m12) > 1e-6 ||
        Math.abs(m.m13) > 1e-6 ||
        Math.abs(m.m14) > 1e-6 ||
        Math.abs(m.m21) > 1e-6 ||
        Math.abs(m.m23) > 1e-6 ||
        Math.abs(m.m24) > 1e-6 ||
        Math.abs(m.m31) > 1e-6 ||
        Math.abs(m.m32) > 1e-6 ||
        Math.abs(m.m34) > 1e-6
      ) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }

      return {
        axisAligned: true,
        scaleX: Math.abs(m.m11),
        scaleY: Math.abs(m.m22),
      };
    } catch {
      // Fall through to regex parser for environments with partial DOMMatrix.
    }
  }

  const m2d = transform.match(/^matrix\(([^)]+)\)$/);

  if (m2d) {
    const nums = m2d[1]
      .split(',')
      .map((part) => Number.parseFloat(part.trim()));

    if (nums.length === 6 && nums.every(Number.isFinite)) {
      const [a, b, c, d] = nums as [number, number, number, number];

      if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }

      return { axisAligned: true, scaleX: Math.abs(a), scaleY: Math.abs(d) };
    }
  }

  const m3d = transform.match(/^matrix3d\(([^)]+)\)$/);

  if (m3d) {
    const nums = m3d[1]
      .split(',')
      .map((part) => Number.parseFloat(part.trim()));

    if (nums.length === 16 && nums.every(Number.isFinite)) {
      const [m11, m12, m13, m14, m21, m22, m23, m24, m31, m32, , m34] = nums;

      if (
        Math.abs(m12) > 1e-6 ||
        Math.abs(m13) > 1e-6 ||
        Math.abs(m14) > 1e-6 ||
        Math.abs(m21) > 1e-6 ||
        Math.abs(m23) > 1e-6 ||
        Math.abs(m24) > 1e-6 ||
        Math.abs(m31) > 1e-6 ||
        Math.abs(m32) > 1e-6 ||
        Math.abs(m34) > 1e-6
      ) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }

      return {
        axisAligned: true,
        scaleX: Math.abs(m11),
        scaleY: Math.abs(m22),
      };
    }
  }

  const scaleFn = transform.match(
    /^scale\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)$/
  );

  if (scaleFn) {
    const sx = Number.parseFloat(scaleFn[1]);
    const sy = scaleFn[2] !== undefined ? Number.parseFloat(scaleFn[2]) : sx;

    if (Number.isFinite(sx) && Number.isFinite(sy)) {
      return { axisAligned: true, scaleX: Math.abs(sx), scaleY: Math.abs(sy) };
    }
  }

  if (/\b(?:rotate|skew|matrix)/i.test(transform)) {
    return { axisAligned: false, scaleX: 0, scaleY: 0 };
  }

  return null;
};

const parseCssZoom = (style: CSSStyleDeclaration): number => {
  const raw = (style as CSSStyleDeclaration & { zoom?: string }).zoom;

  if (!raw || raw === 'normal' || raw === '1') return 1;
  if (raw.endsWith('%')) {
    const pct = Number.parseFloat(raw.slice(0, -1));

    return Number.isFinite(pct) && pct > 0 ? pct / 100 : 1;
  }

  const numeric = Number.parseFloat(raw);

  return Number.isFinite(numeric) && numeric > 0 ? numeric : 1;
};

/**
 * Compute cumulative axis-aligned CSS `transform` and `zoom` scale for
 * `container`, returning `null` under rotated, skewed, or zero-scale
 * transforms.
 */
export const computeAxisAlignedScale = (
  container: HTMLElement,
  containerRect: ViewportRect
): Readonly<{ scaleX: number; scaleY: number }> | null => {
  const view = container.ownerDocument.defaultView;
  let cssScaleX = 1;
  let cssScaleY = 1;
  let hasExplicitCssScale = false;

  if (view?.getComputedStyle) {
    let cur: Element | null = container;

    while (cur) {
      const style = view.getComputedStyle(cur);
      const parsed = parseTransformMatrix(style.transform);

      if (parsed) {
        if (!parsed.axisAligned) return null;
        cssScaleX *= parsed.scaleX;
        cssScaleY *= parsed.scaleY;
        if (
          Math.abs(parsed.scaleX - 1) > 1e-6 ||
          Math.abs(parsed.scaleY - 1) > 1e-6
        ) {
          hasExplicitCssScale = true;
        }
      }

      const zoom = parseCssZoom(style);

      if (Math.abs(zoom - 1) > 1e-6) {
        cssScaleX *= zoom;
        cssScaleY *= zoom;
        hasExplicitCssScale = true;
      }

      cur = getFlatTreeParentElement(cur);
    }
  }

  if (
    !Number.isFinite(cssScaleX) ||
    !Number.isFinite(cssScaleY) ||
    cssScaleX <= 1e-6 ||
    cssScaleY <= 1e-6
  ) {
    return null;
  }

  if (hasExplicitCssScale) {
    return { scaleX: cssScaleX, scaleY: cssScaleY };
  }

  let scaleX = 1;
  let scaleY = 1;

  if (
    container.offsetWidth > 0 &&
    Math.abs(containerRect.width - container.offsetWidth) > 0.501
  ) {
    scaleX = containerRect.width / container.offsetWidth;
  }
  if (
    container.offsetHeight > 0 &&
    Math.abs(containerRect.height - container.offsetHeight) > 0.501
  ) {
    scaleY = containerRect.height / container.offsetHeight;
  }

  if (
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY) ||
    scaleX <= 1e-6 ||
    scaleY <= 1e-6
  ) {
    return null;
  }

  return { scaleX, scaleY };
};

/**
 * Read `container`'s padding-box viewport origin, axis-aligned CSS scale, and
 * unscaled size in one `getBoundingClientRect()` call. Returns `null` under
 * non-axis-aligned (rotated/skewed) or zero-scale transforms.
 */
export const readContainerFrame = (
  container: HTMLElement
): ContainerFrame | null => {
  const domRect = container.getBoundingClientRect();
  const rect = createViewportRect(
    domRect.left,
    domRect.top,
    domRect.right,
    domRect.bottom
  );
  const scale = computeAxisAlignedScale(container, rect);

  if (!scale) return null;

  const view = container.ownerDocument.defaultView;
  const computed = view?.getComputedStyle?.(container) ?? null;
  const parsedBorderLeft = computed
    ? Number.parseFloat(computed.borderLeftWidth)
    : Number.NaN;
  const parsedBorderTop = computed
    ? Number.parseFloat(computed.borderTopWidth)
    : Number.NaN;
  // Under CSS zoom, integer clientLeft/clientTop round fractional borders.
  // Use unscaled computed border widths when no left/top scrollbar widens them.
  const borderLeft =
    Number.isFinite(parsedBorderLeft) &&
    parsedBorderLeft > 0 &&
    Math.abs(container.clientLeft - parsedBorderLeft) <= 1.5
      ? parsedBorderLeft
      : container.clientLeft;
  const borderTop =
    Number.isFinite(parsedBorderTop) &&
    parsedBorderTop > 0 &&
    Math.abs(container.clientTop - parsedBorderTop) <= 1.5
      ? parsedBorderTop
      : container.clientTop;
  const paddingOriginLeft = rect.left + borderLeft * scale.scaleX;
  const paddingOriginTop = rect.top + borderTop * scale.scaleY;

  return Object.freeze({
    clientLeft: borderLeft,
    clientTop: borderTop,
    container,
    height: rect.height / scale.scaleY,
    left: paddingOriginLeft,
    paddingOriginLeft,
    paddingOriginTop,
    rect,
    scaleX: scale.scaleX,
    scaleY: scale.scaleY,
    top: paddingOriginTop,
    width: rect.width / scale.scaleX,
  });
};

/**
 * Project a viewport rect into `frame`'s unscaled container padding-box
 * coordinate space. Returns `null` when `frame` is `null` (rotated/skewed/zero-scale).
 */
export const projectViewportRectToContainer = (
  rect: ViewportRect,
  frame: ContainerFrame | null
): ViewportRect | null => {
  if (!frame) return null;

  const left = (rect.left - frame.paddingOriginLeft) / frame.scaleX;
  const top = (rect.top - frame.paddingOriginTop) / frame.scaleY;
  const width = rect.width / frame.scaleX;
  const height = rect.height / frame.scaleY;

  return createViewportRect(left, top, left + width, top + height);
};
