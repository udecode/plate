export const canvasWhite = (value: string) =>
  ['rgb(255,255,255)', '#ffffff', '#fff', 'white'].includes(
    value.toLowerCase().replaceAll(/\s/g, '')
  );
function canvasNeutral(color: string) {
  const rgb = color.slice(4, -1).split(',').map(Number);
  return Math.max(...rgb) - Math.min(...rgb) < 16;
}
export function htmlInlineMarks(
  base: Readonly<Record<string, unknown>>,
  tag: string,
  semantic: string | undefined,
  css: Readonly<Record<string, string>>,
  keys: ReadonlySet<string>,
  {
    inherited = 400,
    heading = 0,
    docs = false,
    clipboard = false,
    shaded = false,
    tab = false,
  }: {
    inherited?: number;
    heading?: number;
    docs?: boolean;
    clipboard?: boolean;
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
  }
  if (css['font-style'] === 'italic') marks.italic = true;
  if (css['font-style'] === 'normal') delete marks.italic;
  const decoration =
    css['text-decoration-line'] ?? css['text-decoration'] ?? '';
  if (decoration === 'none') {
    delete marks.underline;
    delete marks.strikethrough;
  }
  if (decoration.includes('underline')) marks.underline = true;
  if (decoration.includes('line-through')) marks.strikethrough = true;
  if (keys.has('script')) {
    if (css['vertical-align'] === 'sub' || tag === 'sub') marks.script = 'sub';
    if (css['vertical-align'] === 'super' || tag === 'sup') {
      marks.script = 'sup';
    }
    delete marks.subscript;
    delete marks.superscript;
  }
  const background = keys.has('backgroundColor') && css['background-color'];
  const hasBackground = background && background !== 'transparent';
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
    if (!value || value === 'transparent') continue;
    const canonical = value.toLowerCase().replaceAll(/\s/g, '');
    if (docs) {
      if (
        key === 'fontFamily' &&
        ['arial', 'arial,sans-serif'].includes(canonical)
      ) {
        continue;
      }
      if (
        key === 'fontSize' &&
        ((heading === -1 &&
          canonical === '11pt' &&
          ['#666666', 'rgb(102,102,102)'].includes(
            css.color?.replaceAll(/\s/g, '')
          )) ||
          canonical ===
            ['11pt', '20pt', '16pt', '14pt', '12pt', '11pt', '11pt'][heading])
      ) {
        continue;
      }
      if (key === 'color' && !shaded && !hasBackground) {
        if (['#000000', 'rgb(0,0,0)'].includes(canonical)) continue;
        if (heading === 3 && ['#434343', 'rgb(67,67,67)'].includes(canonical)) {
          continue;
        }
        if (
          heading >= 4 &&
          ['#666666', 'rgb(102,102,102)'].includes(canonical)
        ) {
          continue;
        }
      }
    }
    if (clipboard) {
      if (
        computedStyle &&
        ((key === 'fontFamily' &&
          ['times', '"timesnewroman"'].includes(canonical)) ||
          (key === 'fontSize' && canonical === 'medium'))
      ) {
        continue;
      }
      if (key === 'backgroundColor' && canvasWhite(canonical)) continue;
      if (
        key === 'color' &&
        !shaded &&
        !marks.backgroundColor &&
        (!hasBackground || canvasWhite(background)) &&
        (canonical === 'rgb(0,0,0)' ||
          (computedStyle &&
            /^rgb\(\d+,\d+,\d+\)$/.test(canonical) &&
            canvasNeutral(canonical)))
      ) {
        continue;
      }
    }
    marks[key] =
      key === 'fontFamily'
        ? value.replace(/^([\w-]+(?: [\w-]+)+)(?=,|$)/, '"$1"')
        : value;
  }
  return { marks, computed };
}
