import { isUnsafeCssValue, isUnsafeStyleAttr } from '../html/core-html';
import { isSafeObjectKey } from './clone';

export function parseInlineStyleDecls(
  raw: string | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key && val && isSafeObjectKey(key) && !isUnsafeStyleAttr(part)) {
      out[key] = val;
    }
  }
  return out;
}

type StyleKeys = { has: (key: string) => boolean };

export function encodeParagraphStyle(
  node: Readonly<Record<string, unknown>>,
  keys: StyleKeys
) {
  const blockStyle: string[] = [];
  let between = false;
  let stroke: string | undefined;
  if (
    keys.has('paragraphBorder') &&
    node.paragraphBorder &&
    typeof node.paragraphBorder === 'object' &&
    !Array.isArray(node.paragraphBorder)
  ) {
    const border = node.paragraphBorder as Record<string, unknown>;
    const color =
      typeof border.color === 'string' && !isUnsafeCssValue(border.color)
        ? border.color
        : 'currentColor';
    const width = typeof border.width === 'number' ? border.width : 1;
    const style =
      typeof border.style === 'string' &&
      /^(solid|dashed|dotted|double)$/.test(border.style)
        ? border.style
        : 'solid';
    stroke = `${width}px ${style} ${color}`;
    for (const side of ['top', 'right', 'bottom', 'left']) {
      if (border[side]) blockStyle.push(`border-${side}: ${stroke}`);
    }
    if (typeof border.padding === 'number') {
      blockStyle.push(`padding: ${border.padding}px`);
    }
    if (border.between) {
      between = true;
    }
  }
  if (
    keys.has('paragraphShading') &&
    typeof node.paragraphShading === 'string' &&
    !isUnsafeCssValue(node.paragraphShading)
  ) {
    blockStyle.push(`background-color: ${node.paragraphShading}`);
  }
  return { declarations: blockStyle, between, stroke };
}

export function decodeParagraphStyle(
  css: Readonly<Record<string, string>>,
  keys: StyleKeys,
  between: boolean,
  betweenStroke?: string
) {
  const props: Record<string, unknown> = {};
  if (
    keys.has('paragraphShading') &&
    css['background-color'] &&
    css['background-color'] !== 'transparent'
  ) {
    props.paragraphShading = css['background-color'];
  }
  if (keys.has('paragraphBorder')) {
    const border: Record<string, unknown> = {};
    const pixels = (size: string, unit: string) =>
      Number(size) * (unit === 'pt' ? 4 / 3 : 1);

    for (const side of ['top', 'right', 'bottom', 'left', 'between']) {
      const stroke =
        side === 'between' && between ? betweenStroke : css[`border-${side}`];
      const match = stroke?.match(
        /^([\d.]+)(px|pt)\s+(solid|dashed|dotted|double)\s+(.+)$/
      );
      if (!match || isUnsafeCssValue(match[4])) continue;
      border[side] = true;
      border.width = pixels(match[1], match[2]);
      border.style = match[3];
      border.color = match[4];
    }
    if (border.width) {
      if (between) border.between = true;
      const padding = css.padding?.match(/^([\d.]+)(px|pt)$/);
      if (padding) border.padding = pixels(padding[1], padding[2]);
      props.paragraphBorder = border;
    }
  }
  return props;
}
