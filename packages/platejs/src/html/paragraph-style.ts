import { isUnsafeCssValue } from './core-html';

export { parseStyleDeclarations as parseInlineStyleDecls } from './html-parse';

type StyleKeys = { has: (key: string) => boolean };
const SIDES = ['top', 'right', 'bottom', 'left'] as const;

export function encodeParagraphStyle(
  node: Readonly<Record<string, unknown>>,
  keys: StyleKeys
) {
  const declarations: string[] = [];
  let between = false;
  let stroke: string | undefined;
  if (
    keys.has('paragraphBorder') &&
    node.paragraphBorder &&
    typeof node.paragraphBorder === 'object' &&
    !Array.isArray(node.paragraphBorder)
  ) {
    const b = node.paragraphBorder as Record<string, unknown>;
    const color =
      typeof b.color === 'string' && !isUnsafeCssValue(b.color)
        ? b.color
        : 'currentColor';
    const width = typeof b.width === 'number' ? b.width : 1;
    const style =
      typeof b.style === 'string' &&
      /^(solid|dashed|dotted|double)$/.test(b.style)
        ? b.style
        : 'solid';
    stroke = `${width}px ${style} ${color}`;
    for (const side of SIDES) {
      if (b[side]) declarations.push(`border-${side}: ${stroke}`);
    }
    if (typeof b.padding === 'number') {
      declarations.push(`padding: ${b.padding}px`);
    }
    if (b.between) between = true;
  }
  if (
    keys.has('paragraphShading') &&
    typeof node.paragraphShading === 'string' &&
    !isUnsafeCssValue(node.paragraphShading)
  ) {
    declarations.push(`background-color: ${node.paragraphShading}`);
  }
  return { between, declarations, stroke };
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
    const px = (size: string, unit: string) =>
      Number(size) * (unit === 'pt' ? 4 / 3 : 1);
    for (const side of [...SIDES, 'between'] as const) {
      const m = (
        side === 'between' && between ? betweenStroke : css[`border-${side}`]
      )?.match(/^([\d.]+)(px|pt)\s+(solid|dashed|dotted|double)\s+(.+)$/);
      if (!m || isUnsafeCssValue(m[4])) continue;
      border[side] = true;
      border.width = px(m[1], m[2]);
      border.style = m[3];
      border.color = m[4];
    }
    if (border.width) {
      if (between) border.between = true;
      const pad = css.padding?.match(/^([\d.]+)(px|pt)$/);
      if (pad) border.padding = px(pad[1], pad[2]);
      props.paragraphBorder = border;
    }
  }
  return props;
}
