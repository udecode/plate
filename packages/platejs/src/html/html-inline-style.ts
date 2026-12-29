const norm = (v: string) => v.toLowerCase().replaceAll(/\s/g, '');
export const canvasWhite = (value: string) =>
  ['rgb(255,255,255)', '#ffffff', '#fff', 'white'].includes(norm(value));
const NO_COLOR = /^(?:transparent|none|initial|unset)$/;
/** Whether an element has a color of its own behind its text. */
export const isShade = (css: Readonly<Record<string, string>>): boolean => {
  const color = (css['background-color'] ?? '').trim().toLowerCase();
  return color !== '' && !NO_COLOR.test(color) && !canvasWhite(color);
};

const HEADING_PT = ['11pt', '20pt', '16pt', '14pt', '12pt', '11pt', '11pt'];

const normalizeFontFamily = (value: string): string =>
  value
    .split(',')
    .map((part) => {
      const trimmed = part.trim();
      const single = /^'([^']+)'$/.exec(trimmed);
      if (single) {
        return /\s/.test(single[1]) ? `"${single[1]}"` : single[1];
      }
      return trimmed.replace(/^([\w-]+(?: [\w-]+)+)$/, '"$1"');
    })
    .join(', ');

const MONOSPACE_FONT_RE = /^(?:['"]?)(?:consolas|courier\s+new|monospace)\b/i;
const BOLD_FONT_NAME_RE = /\bbold\b/i;

export function htmlInlineMarks(
  base: Readonly<Record<string, unknown>>,
  tag: string,
  semantic: string | undefined,
  css: Readonly<Record<string, string>>,
  keys: ReadonlySet<string>,
  {
    clipboard = false,
    docs = false,
    heading = 0,
    inherited = 400,
    shaded = false,
    tab = false,
  }: {
    clipboard?: boolean;
    docs?: boolean;
    heading?: number;
    inherited?: number;
    shaded?: boolean;
    tab?: boolean;
  }
) {
  const marks = { ...base };
  if (semantic && semantic !== 'bold') marks[semantic] = true;
  const weight = css['font-weight'];
  let computed = semantic === 'bold' ? 700 : inherited;
  if (weight === 'normal' || weight === 'initial') computed = 400;
  else if (weight === 'bold') computed = 700;
  else if (weight === 'inherit' || weight === 'unset') computed = inherited;
  else if (weight === 'lighter') {
    computed = inherited >= 900 ? 700 : inherited >= 600 ? 400 : 100;
  } else if (weight === 'bolder') {
    computed = inherited < 350 ? 400 : inherited < 550 ? 700 : 900;
  } else if (weight && Number.isFinite(Number(weight))) {
    computed = Number(weight);
  }
  if (semantic === 'bold' || weight) {
    if (computed >= 600) marks.bold = true;
    else delete marks.bold;
  } else if (
    keys.has('bold') &&
    css['font-family'] &&
    BOLD_FONT_NAME_RE.test(css['font-family'])
  ) {
    marks.bold = true;
  }
  if (
    keys.has('code') &&
    css['font-family'] &&
    MONOSPACE_FONT_RE.test(css['font-family'].trim())
  ) {
    marks.code = true;
  }
  if (css['font-style'] === 'italic') marks.italic = true;
  if (css['font-style'] === 'normal') delete marks.italic;
  const dec = css['text-decoration-line'] ?? css['text-decoration'] ?? '';
  if (dec === 'none') {
    delete marks.underline;
    delete marks.strikethrough;
  }
  if (dec.includes('underline')) marks.underline = true;
  if (dec.includes('line-through')) marks.strikethrough = true;
  if (keys.has('script')) {
    if (css['vertical-align'] === 'sub' || tag === 'sub') marks.script = 'sub';
    if (css['vertical-align'] === 'super' || tag === 'sup') {
      marks.script = 'sup';
    }
    delete marks.subscript;
    delete marks.superscript;
  }
  const background = keys.has('backgroundColor') && css['background-color'];
  const hasBg = background && background !== 'transparent';
  const computedStyle =
    css['-webkit-text-stroke-width'] || css['font-variant-ligatures'];
  for (const [key, name] of [
    ['fontSize', 'font-size'],
    ['fontFamily', 'font-family'],
    ['color', 'color'],
    ['backgroundColor', 'background-color'],
  ]) {
    if (!keys.has(key)) continue;
    if (docs && !tab) delete marks[key];
    const value = css[name];
    if (!value) continue;
    const c = norm(value);
    if (
      (key === 'backgroundColor' &&
        (c === 'transparent' ||
          c === 'none' ||
          c === 'initial' ||
          c === 'unset')) ||
      (key === 'color' &&
        (c === 'windowtext' || c === 'initial' || c === 'unset'))
    ) {
      delete marks[key];
      continue;
    }
    if (docs) {
      if (key === 'fontFamily' && (c === 'arial' || c === 'arial,sans-serif')) {
        continue;
      }
      if (
        key === 'fontSize' &&
        ((heading === -1 &&
          c === '11pt' &&
          ['#666666', 'rgb(102,102,102)'].includes(
            css.color?.replaceAll(/\s/g, '')
          )) ||
          c === HEADING_PT[heading])
      ) {
        continue;
      }
      if (key === 'color' && !shaded && !hasBg) {
        if (c === '#000000' || c === 'rgb(0,0,0)') continue;
        if (heading === 3 && (c === '#434343' || c === 'rgb(67,67,67)')) {
          continue;
        }
        if (heading >= 4 && (c === '#666666' || c === 'rgb(102,102,102)')) {
          continue;
        }
      }
    }
    if (clipboard) {
      if (
        computedStyle &&
        ((key === 'fontFamily' && (c === 'times' || c === '"timesnewroman"')) ||
          (key === 'fontSize' && c === 'medium'))
      ) {
        continue;
      }
      if (key === 'backgroundColor' && canvasWhite(c)) continue;
      if (
        key === 'color' &&
        !shaded &&
        !marks.backgroundColor &&
        (!hasBg || canvasWhite(background)) &&
        (c === 'rgb(0,0,0)' ||
          (computedStyle &&
            /^rgb\(\d+,\d+,\d+\)$/.test(c) &&
            (() => {
              const rgb = c.slice(4, -1).split(',').map(Number);
              return Math.max(...rgb) - Math.min(...rgb) < 16;
            })()))
      ) {
        continue;
      }
    }
    marks[key] = key === 'fontFamily' ? normalizeFontFamily(value) : value;
  }
  return { computed, marks };
}
