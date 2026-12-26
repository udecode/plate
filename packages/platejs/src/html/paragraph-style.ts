import { isUnsafeCssValue } from '../core/render-spec';
import { canvasWhite } from './html-inline-style';

export { parseStyleDeclarations as parseInlineStyleDecls } from './html-parse';

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const BORDER_RE = /^([\d.]+)(px|pt)\s+(solid|dashed|dotted|double)\s+(.+)$/;
const px = (n: string, u: string) => Number(n) * (u === 'pt' ? 4 / 3 : 1);

export function encodeParagraphStyle(
  node: Readonly<Record<string, unknown>>,
  keys: { has: (k: string) => boolean }
) {
  const declarations: string[] = [];
  let between = false;
  let stroke: string | undefined;
  const b =
    keys.has('paragraphBorder') &&
    node.paragraphBorder &&
    typeof node.paragraphBorder === 'object' &&
    !Array.isArray(node.paragraphBorder)
      ? (node.paragraphBorder as Record<string, unknown>)
      : null;
  if (b) {
    stroke = `${typeof b.width === 'number' ? b.width : 1}px ${
      typeof b.style === 'string' &&
      /^(?:solid|dashed|dotted|double)$/.test(b.style)
        ? b.style
        : 'solid'
    } ${typeof b.color === 'string' && !isUnsafeCssValue(b.color) ? b.color : 'currentColor'}`;
    for (const s of SIDES) {
      if (b[s]) declarations.push(`border-${s}: ${stroke}`);
    }
    if (typeof b.padding === 'number') {
      declarations.push(`padding: ${b.padding}px`);
    }
    between = Boolean(b.between);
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
  keys: { has: (k: string) => boolean },
  between: boolean,
  betweenStroke?: string,
  clipboard = false
) {
  const props: Record<string, unknown> = {};
  const bg = css['background-color'];
  if (
    keys.has('paragraphShading') &&
    bg &&
    bg !== 'transparent' &&
    !(clipboard && canvasWhite(bg))
  ) {
    props.paragraphShading = bg;
  }
  if (keys.has('paragraphBorder')) {
    const border: Record<string, unknown> = {};
    for (const s of [...SIDES, 'between'] as const) {
      const m = BORDER_RE.exec(
        (s === 'between' && between ? betweenStroke : css[`border-${s}`]) ?? ''
      );
      if (!m || isUnsafeCssValue(m[4])) continue;
      border[s] = true;
      border.width = px(m[1], m[2]);
      border.style = m[3];
      border.color = m[4];
    }
    if (border.width) {
      if (between) border.between = true;
      const pad = /^([\d.]+)(px|pt)$/.exec(css.padding ?? '');
      if (pad) border.padding = px(pad[1], pad[2]);
      props.paragraphBorder = border;
    }
  }
  return props;
}
